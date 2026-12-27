//! Isolated Windows active-profile reader, bound to a live permit, retained
//! file identities and a private strict read-only VFS. Not a production entry.
use super::{
    catalog_batch,
    catalog_lifecycle::ReadLease,
    catalog_schema,
    error::{CatalogError, Result},
};
use std::{
    fs::{File, OpenOptions},
    io::{Read, Seek, SeekFrom},
    os::windows::fs::OpenOptionsExt,
    path::{Path, PathBuf},
    sync::atomic::{AtomicBool, Ordering},
    time::{Duration, Instant},
};
const MAIN_LIMIT: u64 = 128 * 1024 * 1024;
const WAL_LIMIT: u64 = 64 * 1024 * 1024;
const SHM_LIMIT: u64 = 4 * 1024 * 1024;
pub(super) fn rejected(code: &str) -> CatalogError {
    CatalogError::new(
        code,
        "active Catalog access denied; original profile preserved",
    )
}
fn check_budget(deadline: Instant, cancel: &AtomicBool) -> Result<()> {
    if cancel.load(Ordering::Acquire) {
        return Err(rejected("cancelled"));
    }
    if Instant::now() >= deadline {
        return Err(rejected("timeout"));
    }
    Ok(())
}
struct PinnedFile {
    path: PathBuf,
    file: File,
    id: (u32, u64),
    limit: u64,
}
impl PinnedFile {
    fn open(path: PathBuf, limit: u64) -> Result<Self> {
        if !catalog_schema::plain_file_exists(&path)? {
            return Err(rejected("database-recovery-required"));
        }
        // No create/write/delete access. Retain sharing for the legitimate
        // writer's existing handles, but deny removal or replacement until drop.
        let file = OpenOptions::new()
            .read(true)
            .share_mode(3)
            .custom_flags(0x00200000)
            .open(&path)
            .map_err(|_| rejected("database-recovery-required"))?;
        let id = catalog_schema::windows_file_id(&path)
            .map_err(|_| rejected("database-recovery-required"))?;
        let result = Self {
            path,
            file,
            id,
            limit,
        };
        result.validate()?;
        Ok(result)
    }
    fn validate(&self) -> Result<u64> {
        let meta = self.file.metadata()?;
        if !meta.is_file()
            || catalog_schema::reparse(&meta)
            || catalog_schema::windows_file_id(&self.path)? != self.id
        {
            return Err(rejected("database-recovery-required"));
        }
        if meta.len() > self.limit {
            return Err(rejected("query-budget"));
        }
        Ok(meta.len())
    }
}
// Bundled SQLite 3.53.2 win32 WAL dead-man-switch byte (WIN_SHM_DMS).
// Observe another open DMS participant before retaining our shared lock; this
// lock plus readonly_shm prevents the native direct Win32 truncate path even
// if the authenticated writer disappears during xShmMap.
mod dms {
    use super::*;
    use std::{ffi::c_void, os::windows::io::AsRawHandle, ptr::null_mut};
    #[repr(C)]
    struct Overlapped {
        internal: usize,
        internal_high: usize,
        offset: u32,
        offset_high: u32,
        event: *mut c_void,
    }
    fn region() -> Overlapped {
        Overlapped {
            internal: 0,
            internal_high: 0,
            offset: 128,
            offset_high: 0,
            event: null_mut(),
        }
    }
    #[link(name = "kernel32")]
    extern "system" {
        fn LockFileEx(
            handle: *mut c_void,
            flags: u32,
            reserved: u32,
            low: u32,
            high: u32,
            overlapped: *mut Overlapped,
        ) -> i32;
        fn UnlockFileEx(
            handle: *mut c_void,
            reserved: u32,
            low: u32,
            high: u32,
            overlapped: *mut Overlapped,
        ) -> i32;
    }
    pub(super) fn hold(file: &File) -> Result<()> {
        // WIN_SHM_DMS is an implementation detail. A SQLite upgrade must
        // requalify this exact offset and read-only behavior; never assume it.
        if rusqlite::version_number() != 3_053_002 {
            return Err(rejected("query-unavailable"));
        }
        // SAFETY: valid retained file handle and initialized OVERLAPPED, synchronous
        // nonblocking one-byte lock on pinned SHM. No data I/O or manual recovery.
        let probe = unsafe { LockFileEx(file.as_raw_handle(), 3, 0, 1, 0, &mut region()) };
        if probe != 0 {
            release(file);
            return Err(rejected("database-recovery-required"));
        }
        if std::io::Error::last_os_error().raw_os_error() != Some(33) {
            return Err(rejected("query-unavailable"));
        }
        if unsafe { LockFileEx(file.as_raw_handle(), 1, 0, 1, 0, &mut region()) } == 0 {
            return Err(rejected("query-unavailable"));
        }
        Ok(())
    }
    pub(super) fn release(file: &File) {
        // SAFETY: release only the exact byte and exact owned handle.
        unsafe {
            UnlockFileEx(file.as_raw_handle(), 0, 1, 0, &mut region());
        }
    }
}
/// Retains the actual reader-process lease and all three native file handles
/// before a reader could enter SQLite. Never captures a stale mtime/length as
/// an authority, since the legitimate writer may commit while a lease exists.
pub(super) struct ActiveReadGuard {
    root: PathBuf,
    main: PinnedFile,
    wal: PinnedFile,
    shm: PinnedFile,
    deadline: Instant,
    lease: ReadLease,
}
impl Drop for ActiveReadGuard {
    fn drop(&mut self) {
        dms::release(&self.shm.file);
    }
}
impl ActiveReadGuard {
    pub(super) fn prepare(
        lease: ReadLease,
        profile: &Path,
        deadline: Instant,
        cancel: &AtomicBool,
    ) -> Result<Self> {
        let deadline = deadline.min(Instant::now() + Duration::from_secs(2));
        check_budget(deadline, cancel)?;
        let root = profile.join("catalog");
        lease.check_profile(&root)?;
        let target = root.join("catalog.sqlite3");
        let mut main = PinnedFile::open(target.clone(), MAIN_LIMIT)?;
        check_budget(deadline, cancel)?;
        let mut header = [0u8; 100];
        main.file.seek(SeekFrom::Start(0))?;
        main.file
            .read_exact(&mut header)
            .map_err(|_| rejected("database-recovery-required"))?;
        if &header[..16] != b"SQLite format 3\0" || header[18..20] != [2, 2] {
            return Err(rejected("database-recovery-required"));
        }
        // Header user_version may lag committed WAL; verify actual version
        // and logical page_count*page_size only in a qualified transaction.
        let wal = PinnedFile::open(catalog_schema::sidecar(&target, "-wal"), WAL_LIMIT)?;
        let shm = PinnedFile::open(catalog_schema::sidecar(&target, "-shm"), SHM_LIMIT)?;
        if shm.validate()? < 32 * 1024 {
            return Err(rejected("database-recovery-required"));
        }
        lease.check_profile(&root)?;
        dms::hold(&shm.file)?;
        let guard = Self {
            lease,
            root,
            main,
            wal,
            shm,
            deadline,
        };
        guard.validate(cancel)?;
        Ok(guard)
    }
    pub(super) fn check_live(&self, cancel: &AtomicBool) -> Result<()> {
        check_budget(self.deadline, cancel)?;
        if !self.lease.is_live() {
            return Err(rejected("query-unavailable"));
        }
        Ok(())
    }
    fn path_matches(expected: &Path, actual: &str) -> bool {
        fn normalize(s: &str) -> String {
            let s = s.replace('/', "\\");
            let s = s.strip_prefix(r"\\?\").unwrap_or(&s);
            let s = if s.starts_with('\\') && s.as_bytes().get(2) == Some(&b':') {
                &s[1..]
            } else {
                s
            };
            s.to_owned()
        }
        expected
            .to_str()
            .is_some_and(|expected| normalize(expected).eq_ignore_ascii_case(&normalize(actual)))
    }
    pub(super) fn matches_open_path(&self, path: &str, is_main: bool) -> bool {
        Self::path_matches(
            if is_main {
                &self.main.path
            } else {
                &self.wal.path
            },
            path,
        )
    }
    pub(super) fn matches_access_path(&self, path: &str) -> bool {
        self.matches_open_path(path, true)
            || self.matches_open_path(path, false)
            || Self::path_matches(&self.shm.path, path)
            || Self::path_matches(&catalog_schema::sidecar(&self.main.path, "-journal"), path)
    }
    pub(super) fn shm_region_exists(&self, region: i32, size: i32) -> bool {
        let end = u64::try_from(region)
            .ok()
            .and_then(|n| n.checked_add(1))
            .and_then(|n| {
                u64::try_from(size)
                    .ok()
                    .and_then(|size| n.checked_mul(size))
            });
        end.zip(self.shm.validate().ok())
            .is_some_and(|(end, actual)| end > 0 && end <= actual && end <= SHM_LIMIT)
    }
    pub(super) fn validate(&self, cancel: &AtomicBool) -> Result<()> {
        check_budget(self.deadline, cancel)?;
        self.lease.check_profile(&self.root)?;
        if catalog_schema::plain_file_exists(&catalog_schema::sidecar(&self.main.path, "-journal"))?
            || catalog_schema::plain_file_exists(
                &self.main.path.with_extension("recovery-required"),
            )?
        {
            return Err(rejected("database-recovery-required"));
        }
        if self.main.validate()? < 100 {
            return Err(rejected("database-recovery-required"));
        }
        self.wal.validate()?;
        if self.shm.validate()? < 32 * 1024 {
            return Err(rejected("database-recovery-required"));
        }
        check_budget(self.deadline, cancel)?;
        self.lease.check_profile(&self.root)
    }
}
/// No transport output while SQLite or the reader lease remain owned.
#[cfg(test)]
pub(super) fn active_batch(
    lease: ReadLease,
    profile: &Path,
    input: &[u8],
    deadline: Instant,
    cancel: &AtomicBool,
) -> Result<Vec<u8>> {
    active_batch_with_hook(lease, profile, input, deadline, cancel, || {})
}
pub(super) fn active_batch_with_hook(
    lease: ReadLease,
    profile: &Path,
    input: &[u8],
    deadline: Instant,
    cancel: &AtomicBool,
    on_snapshot: impl FnOnce(),
) -> Result<Vec<u8>> {
    active_batch_inner(lease, profile, input, deadline, cancel, on_snapshot, |_| {})
}
/// Deliberately keep a fixed read-only statement unfinalized in the owned
/// validation reader process, to exercise SQLite's actual BUSY close path.
#[cfg(test)]
pub(super) fn active_batch_close_fault(
    lease: ReadLease,
    profile: &Path,
    input: &[u8],
    deadline: Instant,
    cancel: &AtomicBool,
) -> Result<Vec<u8>> {
    active_batch_inner(
        lease,
        profile,
        input,
        deadline,
        cancel,
        || {},
        |db| {
            let mut stmt = std::ptr::null_mut();
            // SAFETY: active isolated DB handle; fixed read-only SQL. Intentionally
            // retain statement to force real sqlite3_close BUSY and reader fail-stop.
            let rc = unsafe {
                rusqlite::ffi::sqlite3_prepare_v2(
                    db.handle(),
                    c"SELECT 1".as_ptr(),
                    -1,
                    &mut stmt,
                    std::ptr::null_mut(),
                )
            };
            assert_eq!(rc, rusqlite::ffi::SQLITE_OK);
            assert!(!stmt.is_null());
        },
    )
}
fn active_batch_inner(
    lease: ReadLease,
    profile: &Path,
    input: &[u8],
    deadline: Instant,
    cancel: &AtomicBool,
    on_snapshot: impl FnOnce(),
    before_close: impl FnOnce(&rusqlite::Connection),
) -> Result<Vec<u8>> {
    use rusqlite::{config::DbConfig, Connection, OpenFlags};
    let deadline = deadline.min(Instant::now() + Duration::from_secs(2));
    check_budget(deadline, cancel)?;
    let request = catalog_batch::parse_request(input)?;
    let guard = ActiveReadGuard::prepare(lease, profile, deadline, cancel)?;
    let vfs = super::catalog_active_vfs::ActiveVfs::register(&guard, cancel)?;
    let uri = catalog_schema::sqlite_readonly_uri(&guard.main.path, false)?;
    let mut db = Connection::open_with_flags_and_vfs(
        uri,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_URI,
        vfs.name(),
    )
    .map_err(|_| rejected("query-unavailable"))?;
    // Every path after open, including setup failure and a synthetic hook panic,
    // must explicitly close before dropping the borrowed VFS state and lease.
    let protected =
        std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| -> Result<Vec<u8>> {
            // Independently reject automatic last-connection checkpoint, even if
            // the host dies. The adapter also forbids exclusive DB locks and delete.
            if !db.set_db_config(DbConfig::SQLITE_DBCONFIG_NO_CKPT_ON_CLOSE, true)? {
                return Err(rejected("query-unavailable"));
            }
            guard.check_live(cancel)?;
            let remain = guard.deadline.saturating_duration_since(Instant::now());
            db.busy_timeout(remain.min(Duration::from_millis(500)))?;
            db.pragma_update(None, "query_only", "ON")?;
            db.pragma_update(None, "trusted_schema", "OFF")?;
            db.pragma_update(None, "temp_store", "MEMORY")?;
            let done = AtomicBool::new(false);
            let interrupt = db.get_interrupt_handle();
            struct Done<'a>(&'a AtomicBool);
            impl Drop for Done<'_> {
                fn drop(&mut self) {
                    self.0.store(true, Ordering::Release);
                }
            }
            std::thread::scope(|scope| {
                let _done = Done(&done);
                scope.spawn(|| {
                    while !done.load(Ordering::Acquire) {
                        // An interrupt may land in the gap between SQLite calls.
                        // Keep interrupting until the owner actually completes.
                        if guard.check_live(cancel).is_err() {
                            interrupt.interrupt();
                        }
                        std::thread::sleep(Duration::from_millis(5));
                    }
                });
                let tx = db.transaction()?;
                super::catalog_store::generation(&tx)?;
                on_snapshot();
                guard.check_live(cancel)?;
                let mode: String = tx.pragma_query_value(None, "journal_mode", |r| r.get(0))?;
                if mode != "wal" {
                    return Err(rejected("database-recovery-required"));
                }
                let pages: i64 = tx.pragma_query_value(None, "page_count", |r| r.get(0))?;
                let size: i64 = tx.pragma_query_value(None, "page_size", |r| r.get(0))?;
                if pages <= 0
                    || size <= 0
                    || pages
                        .checked_mul(size)
                        .is_none_or(|n| n > MAIN_LIMIT as i64)
                {
                    return Err(rejected("query-budget"));
                }
                guard.check_live(cancel)?;
                #[cfg(test)]
                super::catalog_readonly::VERIFY_READS.with(|count| count.set(count.get() + 1));
                catalog_schema::verify_full(&tx)?;
                guard.check_live(cancel)?;
                let output = catalog_batch::collect_request(&tx, profile, request)?;
                guard.check_live(cancel)?;
                tx.commit()?;
                Ok(output)
            })
        }));
    // This entry is compiled exclusively for the isolated reader subprocess.
    // Fail-stop the *current* reader if SQLite returns a still-live Connection.
    // OS teardown retains ownership until process exit; do not unregister or
    // free the adapter while SQLite might still have pointers into it.
    let close_probe = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| before_close(&db)));
    if let Err((_still_open, _error)) = db.close() {
        std::process::exit(70);
    }
    if let Err(panic) = close_probe {
        std::panic::resume_unwind(panic);
    }
    guard.validate(cancel)?;
    let result = match protected {
        Ok(result) => result,
        Err(panic) => std::panic::resume_unwind(panic),
    };
    let output = result.map_err(|e| rejected(&e.code))?;
    vfs.verify_use()?;
    drop(vfs);
    drop(guard);
    Ok(output)
}
