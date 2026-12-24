//! Explicit, bounded, read-only queries against an inactive v6 desktop profile.
use super::{
    catalog_native_store::{
        check_public_key, read_public_lookup, read_public_page, read_public_summary,
    },
    catalog_schema::{self, GroupSnapshot, SIDECARS},
    error::{CatalogError, Result},
};
use rusqlite::{Connection, OpenFlags};
use std::{fs::File, io::Read, path::Path, time::Duration};

#[cfg(test)]
std::thread_local! { pub(super) static VERIFY_READS: std::cell::Cell<usize> = const { std::cell::Cell::new(0) }; }

fn rejected(code: &str) -> CatalogError {
    CatalogError::new(
        code,
        "read-only Catalog query rejected; original profile preserved",
    )
}

fn clean(target: &Path) -> Result<(GroupSnapshot, bool)> {
    for suffix in SIDECARS {
        if catalog_schema::plain_file_exists(&catalog_schema::sidecar(target, suffix))? {
            return Err(rejected("database-recovery-required"));
        }
    }
    if catalog_schema::plain_file_exists(&target.with_extension("recovery-required"))? {
        return Err(rejected("database-recovery-required"));
    }
    let snapshot = GroupSnapshot::capture(target)?;
    if !snapshot.has_main() {
        return Err(rejected("query-unavailable"));
    }
    if snapshot.main_len() < 100 {
        return Err(rejected("database-recovery-required"));
    }
    if snapshot.main_len() > 128 * 1024 * 1024 {
        return Err(rejected("query-budget"));
    }
    let mut header = [0u8; 100];
    File::open(target)?.read_exact(&mut header)?;
    let wal = header[18..20] == [2, 2];
    if &header[..16] != b"SQLite format 3\0" || (header[18..20] != [1, 1] && !wal) {
        return Err(rejected("database-recovery-required"));
    }
    let user_version = u32::from_be_bytes([header[60], header[61], header[62], header[63]]);
    if user_version != 6 {
        return Err(rejected("database-version-unsupported"));
    }
    Ok((snapshot, wal))
}

#[cfg(windows)]
pub(super) fn guard_windows_parent(target: &Path) -> Result<Vec<File>> {
    use std::os::windows::{ffi::OsStrExt, fs::OpenOptionsExt};
    use std::path::{Component, Prefix};
    const READ: u32 = 1;
    const WRITE: u32 = 2;
    const BACKUP: u32 = 0x02000000;
    const REPARSE: u32 = 0x00200000;
    #[link(name = "kernel32")]
    extern "system" {
        fn GetDriveTypeW(root: *const u16) -> u32;
        fn GetVolumeInformationW(
            root: *const u16,
            name: *mut u16,
            name_len: u32,
            serial: *mut u32,
            max_component: *mut u32,
            flags: *mut u32,
            fs: *mut u16,
            fs_len: u32,
        ) -> i32;
    }
    let mut components = target.components();
    if !matches!(components.next(),Some(Component::Prefix(prefix)) if matches!(prefix.kind(),Prefix::Disk(_)))
        || !target.is_absolute()
        || components.any(|c| matches!(c, Component::ParentDir))
    {
        return Err(rejected("database-recovery-required"));
    }
    let root = target
        .ancestors()
        .last()
        .ok_or_else(|| rejected("database-recovery-required"))?;
    let root_wide: Vec<_> = root
        .as_os_str()
        .encode_wide()
        .chain(std::iter::once(0))
        .collect();
    // SAFETY: root_wide is NUL-terminated and kept alive for this call.
    if unsafe { GetDriveTypeW(root_wide.as_ptr()) } != 3 {
        return Err(rejected("database-recovery-required"));
    }
    let mut fs_name = [0u16; 32];
    // SAFETY: the root string and writable output buffer live for this call.
    if unsafe {
        GetVolumeInformationW(
            root_wide.as_ptr(),
            std::ptr::null_mut(),
            0,
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            fs_name.as_mut_ptr(),
            fs_name.len() as u32,
        )
    } == 0
        || String::from_utf16_lossy(&fs_name).trim_end_matches('\0') != "NTFS"
    {
        return Err(rejected("database-recovery-required"));
    }
    let mut guards = Vec::new();
    let parent = target
        .parent()
        .ok_or_else(|| rejected("database-recovery-required"))?;
    let mut ancestors: Vec<_> = parent.ancestors().collect();
    ancestors.reverse();
    for ancestor in ancestors {
        let handle = std::fs::OpenOptions::new()
            .read(true)
            .share_mode(READ | WRITE)
            .custom_flags(BACKUP | REPARSE)
            .open(ancestor)?;
        let meta = handle.metadata()?;
        if !meta.is_dir() || catalog_schema::reparse(&meta) {
            return Err(rejected("database-recovery-required"));
        }
        guards.push(handle);
    }
    Ok(guards)
}

#[cfg(windows)]
fn frozen_windows_group(target: &Path) -> Result<Vec<File>> {
    use std::os::windows::fs::OpenOptionsExt;
    let mut guards = guard_windows_parent(target)?;
    let handle = std::fs::OpenOptions::new()
        .read(true)
        .share_mode(1)
        .custom_flags(0x00200000)
        .open(target)
        .map_err(|_| rejected("database-unavailable"))?;
    let meta = handle.metadata()?;
    if !meta.is_file() || catalog_schema::reparse(&meta) {
        return Err(rejected("database-recovery-required"));
    }
    guards.push(handle);
    Ok(guards)
}

#[cfg(not(windows))]
fn frozen_windows_group(_: &Path) -> Result<Vec<File>> {
    Err(rejected("database-recovery-required"))
}

pub(super) fn read_profile<T>(
    profile: &Path,
    operation: impl FnOnce(&Connection) -> Result<T>,
) -> Result<T> {
    let root = profile.join("catalog");
    catalog_schema::check_plain_dir(profile)?;
    catalog_schema::check_plain_dir(&root)?;
    let lock_path = root.join("catalog-host.lock");
    #[cfg(windows)]
    let _path_guards = if super::catalog_lifecycle::Lifecycle::has_assets(&root)? {
        Some(guard_windows_parent(&lock_path)?)
    } else {
        None
    };
    if !catalog_schema::plain_file_exists(&lock_path)? {
        return Err(rejected("query-unavailable"));
    }
    let mut options = std::fs::OpenOptions::new();
    options.read(true);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        options.share_mode(3).custom_flags(0x00200000);
    }
    let lock = options.open(&lock_path)?;
    let meta = lock.metadata()?;
    if !meta.is_file() || catalog_schema::reparse(&meta) {
        return Err(rejected("database-recovery-required"));
    }
    #[cfg(windows)]
    catalog_schema::windows_file_id(&lock_path)?;
    fs2::FileExt::try_lock_shared(&lock).map_err(|_| rejected("catalog-profile-in-use"))?;
    #[cfg(windows)]
    let _maintenance = super::catalog_lifecycle::Lifecycle::existing(&root)?;
    let target = root.join("catalog.sqlite3");
    let (before, wal) = clean(&target)?;
    // Only an independently frozen Windows file group may use immutable WAL reads.
    let _freeze = if wal {
        Some(frozen_windows_group(&target)?)
    } else {
        None
    };
    if clean(&target)? != (before.clone(), wal) {
        return Err(rejected("database-unavailable"));
    }
    let uri = catalog_schema::sqlite_readonly_uri(&target, wal)?;
    let mut db = Connection::open_with_flags(
        uri,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_URI,
    )?;
    db.busy_timeout(Duration::from_millis(250))?;
    db.pragma_update(None, "query_only", "ON")?;
    db.pragma_update(None, "trusted_schema", "OFF")?;
    let tx = db.transaction()?;
    // Rollback mode uses the original SQLite read transaction; immutable WAL mode
    // requires the independent retained filesystem guards above.
    #[cfg(test)]
    VERIFY_READS.with(|count| count.set(count.get() + 1));
    let pages: i64 = tx.pragma_query_value(None, "page_count", |r| r.get(0))?;
    let size: i64 = tx.pragma_query_value(None, "page_size", |r| r.get(0))?;
    if pages <= 0
        || size <= 0
        || pages
            .checked_mul(size)
            .is_none_or(|n| n > 128 * 1024 * 1024)
    {
        return Err(rejected("query-budget"));
    }
    catalog_schema::verify_full(&tx)?;
    let result = operation(&tx)?;
    // POSIX close of a second inode handle can invalidate SQLite process locks.
    #[cfg(windows)]
    if clean(&target)? != (before.clone(), wal) {
        return Err(rejected("database-unavailable"));
    }
    tx.commit()?;
    drop(db);
    if clean(&target)? != (before, wal) {
        return Err(rejected("database-unavailable"));
    }
    Ok(result)
}

/// The caller chooses an existing profile; there is no implicit profile lookup,
/// create, recovery, arbitrary SQL, mutation, or trust grant.
pub fn query_profile(
    profile: &Path,
    generation: u64,
    offset: u32,
    limit: u32,
) -> Result<serde_json::Value> {
    if !(1..=200).contains(&limit) {
        return Err(rejected("query-invalid"));
    }
    read_profile(profile, |tx| {
        read_public_page(tx, generation, offset, limit)
    })
    .map_err(|error| rejected(&error.code))
}

pub fn summary_profile(profile: &Path) -> Result<serde_json::Value> {
    read_profile(profile, |tx| {
        read_public_summary(tx, catalog_schema::detect_legacy_databases(profile)?)
    })
    .map_err(|error| rejected(&error.code))
}

pub fn lookup_profile(
    profile: &Path,
    generation: u64,
    keys: &[String],
) -> Result<serde_json::Value> {
    if !(1..=50).contains(&keys.len()) {
        return Err(rejected("query-invalid"));
    }
    for key in keys {
        check_public_key(key).map_err(|error| rejected(&error.code))?;
    }
    read_profile(profile, |tx| read_public_lookup(tx, generation, keys))
        .map_err(|error| rejected(&error.code))
}
