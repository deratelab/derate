//! Private Windows SQLite VFS adapter for isolated active readers. It delegates
//! ordinary read and native SHM locking to the bundled win32 VFS but never
//! delegates a mutation, creation, deletion, writable map or recovery request.
//! The registered adapter and each file are bound to one retained ReadLease.
use super::catalog_active_read::{rejected, ActiveReadGuard};
use super::error::Result;
use rusqlite::ffi as f;
use std::{
    cell::Cell,
    ffi::{c_char, c_int, c_void, CStr, CString},
    mem::size_of,
    ptr,
    sync::atomic::AtomicBool,
};

#[repr(C, align(8))]
struct WrappedFile {
    file: f::sqlite3_file,
    native: *mut f::sqlite3_file,
    state: *const c_void,
}
#[repr(C)]
struct State<'a> {
    vfs: f::sqlite3_vfs,
    base: *mut f::sqlite3_vfs,
    name: CString,
    guard: &'a ActiveReadGuard,
    cancel: &'a AtomicBool,
    main: Cell<u32>,
    wal: Cell<u32>,
    shm: Cell<u32>,
    denied: Cell<u32>,
}
/// The sqlite3_vfs object and callback state remain pinned until after explicit
/// Connection::close. This wrapper is not Send and cannot outlive the lease.
pub(super) struct ActiveVfs<'a> {
    state: Box<State<'a>>,
}
impl<'a> ActiveVfs<'a> {
    pub(super) fn register(guard: &'a ActiveReadGuard, cancel: &'a AtomicBool) -> Result<Self> {
        guard.validate(cancel)?;
        // SAFETY: sqlite3_vfs_find returns the static bundled native VFS.
        let base = unsafe { f::sqlite3_vfs_find(c"win32".as_ptr()) };
        if base.is_null() {
            return Err(rejected("query-unavailable"));
        }
        let mut vfs = unsafe { *base };
        if vfs.iVersion < 2 || vfs.szOsFile <= 0 {
            return Err(rejected("query-unavailable"));
        }
        let name = CString::new(format!("derate-active-{}", uuid::Uuid::new_v4().simple()))
            .map_err(|_| rejected("query-unavailable"))?;
        vfs.szOsFile = vfs
            .szOsFile
            .checked_add(size_of::<WrappedFile>() as c_int)
            .ok_or_else(|| rejected("query-unavailable"))?;
        vfs.iVersion = 2;
        vfs.pNext = ptr::null_mut();
        vfs.zName = name.as_ptr();
        vfs.pAppData = ptr::null_mut();
        vfs.xOpen = Some(open);
        vfs.xDelete = Some(delete);
        vfs.xAccess = Some(access);
        vfs.xFullPathname = Some(full_path);
        vfs.xDlOpen = None;
        vfs.xDlError = None;
        vfs.xDlSym = None;
        vfs.xDlClose = None;
        vfs.xRandomness = Some(randomness);
        vfs.xSleep = Some(sleep);
        vfs.xCurrentTime = Some(current_time);
        vfs.xGetLastError = Some(last_error);
        vfs.xCurrentTimeInt64 = Some(current_time64);
        vfs.xSetSystemCall = None;
        vfs.xGetSystemCall = None;
        vfs.xNextSystemCall = None;
        let mut state = Box::new(State {
            vfs,
            base,
            name,
            guard,
            cancel,
            main: Cell::new(0),
            wal: Cell::new(0),
            shm: Cell::new(0),
            denied: Cell::new(0),
        });
        // SAFETY: boxed first field stable; non-default unique VFS registered
        // only for this isolated connection. Drop unregisters after close.
        if unsafe { f::sqlite3_vfs_register(&mut state.vfs, 0) } != f::SQLITE_OK {
            return Err(rejected("query-unavailable"));
        }
        Ok(Self { state })
    }
    pub(super) fn name(&self) -> &str {
        self.state.name.to_str().expect("ASCII generated VFS name")
    }
    pub(super) fn verify_use(&self) -> Result<()> {
        if self.state.main.get() != 1
            || self.state.wal.get() != 1
            || self.state.shm.get() == 0
            || self.state.denied.get() != 0
        {
            return Err(rejected("query-unavailable"));
        }
        Ok(())
    }
}
impl Drop for ActiveVfs<'_> {
    fn drop(&mut self) {
        // SAFETY: caller has closed/dropped connection before this adapter.
        if unsafe { f::sqlite3_vfs_unregister(&mut self.state.vfs) } != f::SQLITE_OK {
            // Never free callback storage still registered with SQLite.
            std::process::exit(70);
        }
    }
}
// All following functions are SQLite callbacks. SQLite owns a zero-initialized
// file allocation of szOsFile bytes; our repr(C,align(8)) header is followed by
// the native file slot at its original 8-byte allocator alignment. The wrapper
// retains native methods through the underlying file; no layout guessing.
unsafe fn state<'a>(v: *mut f::sqlite3_vfs) -> &'a State<'a> {
    &*v.cast::<State<'a>>()
}
unsafe fn wrapped<'a>(p: *mut f::sqlite3_file) -> &'a WrappedFile {
    &*p.cast::<WrappedFile>()
}
unsafe fn context<'a>(p: *mut f::sqlite3_file) -> &'a State<'a> {
    &*wrapped(p).state.cast::<State<'a>>()
}
unsafe fn methods<'a>(
    p: *mut f::sqlite3_file,
) -> (&'a f::sqlite3_io_methods, *mut f::sqlite3_file) {
    let n = wrapped(p).native;
    (&*(*n).pMethods, n)
}
fn deny(s: &State<'_>) -> c_int {
    s.denied.set(s.denied.get().saturating_add(1));
    f::SQLITE_READONLY
}
fn live(s: &State<'_>) -> bool {
    s.guard.check_live(s.cancel).is_ok()
}
unsafe fn denied_file(p: *mut f::sqlite3_file) -> c_int {
    deny(context(p))
}
unsafe extern "C" fn open(
    v: *mut f::sqlite3_vfs,
    z: *const c_char,
    p: *mut f::sqlite3_file,
    flags: c_int,
    out: *mut c_int,
) -> c_int {
    let s = state(v);
    (*p).pMethods = ptr::null();
    if z.is_null() || !live(s) {
        return f::SQLITE_CANTOPEN;
    }
    let Ok(path) = CStr::from_ptr(z).to_str() else {
        return f::SQLITE_CANTOPEN;
    };
    let is_main = flags & f::SQLITE_OPEN_MAIN_DB != 0;
    let is_wal = flags & f::SQLITE_OPEN_WAL != 0;
    if is_main == is_wal
        || !s.guard.matches_open_path(path, is_main)
        || s.guard.validate(s.cancel).is_err()
    {
        return f::SQLITE_CANTOPEN;
    }
    if is_main && f::sqlite3_uri_boolean(z, c"readonly_shm".as_ptr(), 0) != 1 {
        return f::SQLITE_CANTOPEN;
    }
    if flags & f::SQLITE_OPEN_DELETEONCLOSE != 0 {
        return f::SQLITE_CANTOPEN;
    }
    let flags = (flags
        & !(f::SQLITE_OPEN_READWRITE | f::SQLITE_OPEN_CREATE | f::SQLITE_OPEN_EXCLUSIVE))
        | f::SQLITE_OPEN_READONLY;
    let native = p
        .cast::<u8>()
        .add(size_of::<WrappedFile>())
        .cast::<f::sqlite3_file>();
    let mut actual = 0;
    let Some(native_open) = (*s.base).xOpen else {
        return f::SQLITE_CANTOPEN;
    };
    let rc = native_open(s.base, z, native, flags, &mut actual);
    if rc != f::SQLITE_OK
        || actual & f::SQLITE_OPEN_READONLY == 0
        || actual & (f::SQLITE_OPEN_READWRITE | f::SQLITE_OPEN_CREATE) != 0
        || (*native).pMethods.is_null()
    {
        if !(*native).pMethods.is_null() {
            if let Some(close) = (*(*native).pMethods).xClose {
                close(native);
            }
        }
        return if rc == f::SQLITE_OK {
            f::SQLITE_CANTOPEN
        } else {
            rc
        };
    }
    // Native window VFS must support actual read-only SHM callbacks; no downgrade.
    if is_main
        && ((*(*native).pMethods).iVersion < 2
            || (*(*native).pMethods).xShmMap.is_none()
            || (*(*native).pMethods).xShmLock.is_none()
            || (*(*native).pMethods).xShmUnmap.is_none()
            || (*(*native).pMethods).xShmBarrier.is_none())
    {
        if let Some(close) = (*(*native).pMethods).xClose {
            close(native);
        }
        return f::SQLITE_CANTOPEN;
    }
    ptr::write(
        p.cast::<WrappedFile>(),
        WrappedFile {
            file: f::sqlite3_file { pMethods: &IO },
            native,
            state: s as *const State<'_> as *const c_void,
        },
    );
    if !out.is_null() {
        *out = actual;
    }
    let count = if is_main { &s.main } else { &s.wal };
    count.set(count.get().saturating_add(1));
    f::SQLITE_OK
}
unsafe extern "C" fn delete(v: *mut f::sqlite3_vfs, _: *const c_char, _: c_int) -> c_int {
    deny(state(v))
}
unsafe extern "C" fn access(
    v: *mut f::sqlite3_vfs,
    z: *const c_char,
    flags: c_int,
    out: *mut c_int,
) -> c_int {
    let s = state(v);
    if z.is_null() || out.is_null() || !live(s) {
        return f::SQLITE_IOERR;
    }
    if !CStr::from_ptr(z)
        .to_str()
        .is_ok_and(|path| s.guard.matches_access_path(path))
    {
        *out = 0;
        return f::SQLITE_OK;
    }
    (*s.base)
        .xAccess
        .map_or(f::SQLITE_IOERR, |call| call(s.base, z, flags, out))
}
unsafe extern "C" fn full_path(
    v: *mut f::sqlite3_vfs,
    z: *const c_char,
    n: c_int,
    out: *mut c_char,
) -> c_int {
    let s = state(v);
    if z.is_null()
        || !live(s)
        || !CStr::from_ptr(z)
            .to_str()
            .is_ok_and(|path| s.guard.matches_open_path(path, true))
    {
        return f::SQLITE_CANTOPEN;
    }
    (*s.base)
        .xFullPathname
        .map_or(f::SQLITE_CANTOPEN, |call| call(s.base, z, n, out))
}
unsafe extern "C" fn randomness(v: *mut f::sqlite3_vfs, n: c_int, out: *mut c_char) -> c_int {
    let s = state(v);
    (*s.base).xRandomness.map_or(0, |call| call(s.base, n, out))
}
unsafe extern "C" fn sleep(v: *mut f::sqlite3_vfs, n: c_int) -> c_int {
    let s = state(v);
    (*s.base).xSleep.map_or(0, |call| call(s.base, n))
}
unsafe extern "C" fn current_time(v: *mut f::sqlite3_vfs, out: *mut f64) -> c_int {
    let s = state(v);
    (*s.base)
        .xCurrentTime
        .map_or(f::SQLITE_IOERR, |call| call(s.base, out))
}
unsafe extern "C" fn current_time64(v: *mut f::sqlite3_vfs, out: *mut i64) -> c_int {
    let s = state(v);
    (*s.base)
        .xCurrentTimeInt64
        .map_or(f::SQLITE_IOERR, |call| call(s.base, out))
}
unsafe extern "C" fn last_error(v: *mut f::sqlite3_vfs, n: c_int, out: *mut c_char) -> c_int {
    let s = state(v);
    (*s.base)
        .xGetLastError
        .map_or(0, |call| call(s.base, n, out))
}
unsafe extern "C" fn close(p: *mut f::sqlite3_file) -> c_int {
    let (m, n) = methods(p);
    let rc = m.xClose.map_or(f::SQLITE_IOERR, |call| call(n));
    (*p).pMethods = ptr::null();
    rc
}
unsafe extern "C" fn read(p: *mut f::sqlite3_file, out: *mut c_void, n: c_int, off: i64) -> c_int {
    if !live(context(p)) {
        return f::SQLITE_IOERR;
    }
    let (m, file) = methods(p);
    m.xRead
        .map_or(f::SQLITE_IOERR, |call| call(file, out, n, off))
}
unsafe extern "C" fn write(p: *mut f::sqlite3_file, _: *const c_void, _: c_int, _: i64) -> c_int {
    denied_file(p)
}
unsafe extern "C" fn truncate(p: *mut f::sqlite3_file, _: i64) -> c_int {
    denied_file(p)
}
unsafe extern "C" fn sync(p: *mut f::sqlite3_file, _: c_int) -> c_int {
    denied_file(p)
}
unsafe extern "C" fn file_size(p: *mut f::sqlite3_file, out: *mut i64) -> c_int {
    if !live(context(p)) {
        return f::SQLITE_IOERR;
    }
    let (m, n) = methods(p);
    m.xFileSize.map_or(f::SQLITE_IOERR, |call| call(n, out))
}
unsafe extern "C" fn lock(p: *mut f::sqlite3_file, level: c_int) -> c_int {
    if level > f::SQLITE_LOCK_SHARED {
        return denied_file(p);
    }
    if !live(context(p)) {
        return f::SQLITE_IOERR;
    }
    let (m, n) = methods(p);
    m.xLock.map_or(f::SQLITE_IOERR, |call| call(n, level))
}
unsafe extern "C" fn unlock(p: *mut f::sqlite3_file, level: c_int) -> c_int {
    let (m, n) = methods(p);
    m.xUnlock.map_or(f::SQLITE_IOERR, |call| call(n, level))
}
unsafe extern "C" fn check_reserved(p: *mut f::sqlite3_file, out: *mut c_int) -> c_int {
    let (m, n) = methods(p);
    m.xCheckReservedLock
        .map_or(f::SQLITE_IOERR, |call| call(n, out))
}
unsafe extern "C" fn control(p: *mut f::sqlite3_file, op: c_int, arg: *mut c_void) -> c_int {
    // Only the read-only file identity observation may use native control.
    if op == f::SQLITE_FCNTL_HAS_MOVED {
        let (m, n) = methods(p);
        m.xFileControl
            .map_or(f::SQLITE_NOTFOUND, |call| call(n, op, arg))
    } else {
        f::SQLITE_NOTFOUND
    }
}
unsafe extern "C" fn sector(p: *mut f::sqlite3_file) -> c_int {
    let (m, n) = methods(p);
    m.xSectorSize.map_or(0, |call| call(n))
}
unsafe extern "C" fn characteristics(p: *mut f::sqlite3_file) -> c_int {
    let (m, n) = methods(p);
    m.xDeviceCharacteristics.map_or(0, |call| call(n))
}
unsafe extern "C" fn shm_map(
    p: *mut f::sqlite3_file,
    region: c_int,
    size: c_int,
    extend: c_int,
    out: *mut *mut c_void,
) -> c_int {
    let s = context(p);
    if out.is_null() {
        return f::SQLITE_IOERR;
    }
    *out = ptr::null_mut();
    if extend != 0 || !live(s) || !s.guard.shm_region_exists(region, size) {
        return f::SQLITE_IOERR_SHMMAP;
    }
    let (m, n) = methods(p);
    let rc = m
        .xShmMap
        .map_or(f::SQLITE_IOERR, |call| call(n, region, size, 0, out));
    // Win32 read-only mappings return SQLITE_READONLY + non-null region. Any
    // CANTINIT, missing region or writable mapping is rejected, preventing
    // SQLite's private heap-index recovery fallback as well as file rebuild.
    if rc != f::SQLITE_READONLY || (*out).is_null() {
        *out = ptr::null_mut();
        return f::SQLITE_IOERR_SHMMAP;
    }
    s.shm.set(s.shm.get().saturating_add(1));
    rc
}
unsafe extern "C" fn shm_lock(
    p: *mut f::sqlite3_file,
    offset: c_int,
    nlock: c_int,
    flags: c_int,
) -> c_int {
    let valid = [
        f::SQLITE_SHM_LOCK | f::SQLITE_SHM_SHARED,
        f::SQLITE_SHM_LOCK | f::SQLITE_SHM_EXCLUSIVE,
        f::SQLITE_SHM_UNLOCK | f::SQLITE_SHM_SHARED,
        f::SQLITE_SHM_UNLOCK | f::SQLITE_SHM_EXCLUSIVE,
    ];
    if offset < 0
        || nlock <= 0
        || offset.checked_add(nlock).is_none_or(|end| end > 8)
        || !valid.contains(&flags)
        || (nlock > 1 && flags & f::SQLITE_SHM_EXCLUSIVE == 0)
    {
        return f::SQLITE_IOERR_SHMLOCK;
    }
    if flags & f::SQLITE_SHM_LOCK != 0
        && (flags & f::SQLITE_SHM_EXCLUSIVE != 0 || !live(context(p)))
    {
        return f::SQLITE_READONLY_RECOVERY;
    }
    let (m, n) = methods(p);
    m.xShmLock
        .map_or(f::SQLITE_IOERR, |call| call(n, offset, nlock, flags))
}
unsafe extern "C" fn shm_barrier(p: *mut f::sqlite3_file) {
    let (m, n) = methods(p);
    if let Some(call) = m.xShmBarrier {
        call(n);
    }
}
unsafe extern "C" fn shm_unmap(p: *mut f::sqlite3_file, delete_requested: c_int) -> c_int {
    if delete_requested != 0 {
        denied_file(p);
    }
    let (m, n) = methods(p);
    m.xShmUnmap.map_or(f::SQLITE_IOERR, |call| call(n, 0))
}
static IO: f::sqlite3_io_methods = f::sqlite3_io_methods {
    iVersion: 2,
    xClose: Some(close),
    xRead: Some(read),
    xWrite: Some(write),
    xTruncate: Some(truncate),
    xSync: Some(sync),
    xFileSize: Some(file_size),
    xLock: Some(lock),
    xUnlock: Some(unlock),
    xCheckReservedLock: Some(check_reserved),
    xFileControl: Some(control),
    xSectorSize: Some(sector),
    xDeviceCharacteristics: Some(characteristics),
    xShmMap: Some(shm_map),
    xShmLock: Some(shm_lock),
    xShmBarrier: Some(shm_barrier),
    xShmUnmap: Some(shm_unmap),
    xFetch: None,
    xUnfetch: None,
};
