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

fn clean(target: &Path) -> Result<GroupSnapshot> {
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
    if &header[..16] != b"SQLite format 3\0" || header[18..20] != [1, 1] {
        return Err(rejected("database-recovery-required"));
    }
    let user_version = u32::from_be_bytes([header[60], header[61], header[62], header[63]]);
    if user_version != 6 {
        return Err(rejected("database-version-unsupported"));
    }
    Ok(snapshot)
}

pub(super) fn read_profile<T>(
    profile: &Path,
    operation: impl FnOnce(&Connection) -> Result<T>,
) -> Result<T> {
    let root = profile.join("catalog");
    catalog_schema::check_plain_dir(profile)?;
    catalog_schema::check_plain_dir(&root)?;
    let lock_path = root.join("catalog-host.lock");
    if !catalog_schema::plain_file_exists(&lock_path)? {
        return Err(rejected("query-unavailable"));
    }
    let lock = File::open(lock_path)?;
    fs2::FileExt::try_lock_shared(&lock).map_err(|_| rejected("catalog-profile-in-use"))?;
    let target = root.join("catalog.sqlite3");
    let before = clean(&target)?;
    let uri = catalog_schema::sqlite_readonly_uri(&target, false)?;
    let mut db = Connection::open_with_flags(
        uri,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_URI,
    )?;
    db.busy_timeout(Duration::from_millis(250))?;
    db.pragma_update(None, "query_only", "ON")?;
    db.pragma_update(None, "trusted_schema", "OFF")?;
    let tx = db.transaction()?;
    // First read obtains a regular SQLite shared lock (never immutable). A cooperative
    // writer cannot replace committed rows while validation and pagination share this snapshot.
    #[cfg(test)]
    VERIFY_READS.with(|count| count.set(count.get() + 1));
    catalog_schema::verify_full(&tx)?;
    let result = operation(&tx)?;
    if clean(&target)? != before {
        return Err(rejected("database-unavailable"));
    }
    tx.commit()?;
    drop(db);
    if clean(&target)? != before {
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
