//! Desktop-only, non-owning Windows handle queries. Policy stays with callers.
use std::{
    ffi::{c_void, OsStr},
    fs::File,
    io,
    os::windows::{ffi::OsStrExt, io::AsRawHandle},
    path::Path,
};

pub(crate) fn wide(value: &OsStr) -> Vec<u16> {
    value.encode_wide().chain(std::iter::once(0)).collect()
}

/// NUL-terminated Windows path without embedded NUL (which would truncate it).
pub(crate) fn wide_checked(value: &OsStr) -> io::Result<Vec<u16>> {
    let result = wide(value);
    if result[..result.len() - 1].contains(&0) {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "path contains NUL",
        ));
    }
    Ok(result)
}

const REPARSE_POINT: u32 = 0x400;
const DIRECTORY: u32 = 0x10;
#[repr(C)]
#[derive(Default)]
struct ByHandleFileInformation {
    attributes: u32,
    times: [u32; 6],
    volume: u32,
    size: [u32; 2],
    links: u32,
    high: u32,
    low: u32,
}
#[repr(C)]
#[derive(Default)]
struct FileIdInfo {
    volume_serial_number: u64,
    file_id: [u8; 16],
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct FileInfo {
    #[cfg(not(feature = "workbench-validation"))]
    pub(crate) legacy_id: (u32, u64),
    pub(crate) links: u32,
    pub(crate) directory: bool,
    pub(crate) reparse: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct FileIdentity(u64, [u8; 16]);

#[cfg(all(test, not(feature = "workbench-validation")))]
impl FileIdentity {
    /// Synthetic FILE_ID_INFO observations for runtime collision tests.
    pub(crate) const fn test_from_parts(volume: u64, file_id: [u8; 16]) -> Self {
        Self(volume, file_id)
    }
}

#[link(name = "kernel32")]
extern "system" {
    fn GetDriveTypeW(root: *const u16) -> u32;
    fn GetFileInformationByHandle(handle: *mut c_void, info: *mut ByHandleFileInformation) -> i32;
    fn GetFileInformationByHandleEx(
        handle: *mut c_void,
        class: u32,
        info: *mut c_void,
        bytes: u32,
    ) -> i32;
}

pub(crate) fn local_drive(root: &Path) -> bool {
    // SAFETY: the lexical root remains NUL-terminated through the query.
    matches!(
        unsafe { GetDriveTypeW(wide(root.as_os_str()).as_ptr()) },
        2 | 3 | 6
    )
}

pub(crate) fn file_info(file: &File) -> io::Result<FileInfo> {
    let mut info = ByHandleFileInformation::default();
    // SAFETY: the caller owns the open File and the output has the Win32 layout.
    if unsafe { GetFileInformationByHandle(file.as_raw_handle(), &mut info) } == 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(FileInfo {
        #[cfg(not(feature = "workbench-validation"))]
        legacy_id: (
            info.volume,
            (u64::from(info.high) << 32) | u64::from(info.low),
        ),
        links: info.links,
        directory: info.attributes & DIRECTORY != 0,
        reparse: info.attributes & REPARSE_POINT != 0,
    })
}

/// ReFS identifiers are 128-bit. Do not truncate them when comparing actual
/// open handles. The old 64-bit observation is retained only for disk stamps.
pub(crate) fn file_identity(file: &File) -> io::Result<FileIdentity> {
    const FILE_ID_INFO: u32 = 18;
    let mut info = FileIdInfo::default();
    // SAFETY: FILE_ID_INFO has a 64-bit volume serial and 16-byte file identifier.
    if unsafe {
        GetFileInformationByHandleEx(
            file.as_raw_handle(),
            FILE_ID_INFO,
            (&mut info as *mut FileIdInfo).cast(),
            std::mem::size_of::<FileIdInfo>() as u32,
        )
    } == 0
    {
        return Err(io::Error::last_os_error());
    }
    Ok(FileIdentity(info.volume_serial_number, info.file_id))
}

#[cfg(not(feature = "workbench-validation"))]
mod notifications {
    use super::*;
    // State-directory change notification is only a wake-up hint. Callers always
    // read current authoritative state after registration and after each wake.
    use super::pipe::{CreateEventW, WaitForMultipleObjects};
    use std::ptr::null;
    use std::time::Duration;
    type RawHandle = *mut c_void;
    #[link(name = "kernel32")]
    extern "system" {
        fn SetEvent(event: RawHandle) -> i32;
        fn FindFirstChangeNotificationW(path: *const u16, subtree: i32, filter: u32) -> RawHandle;
        fn FindNextChangeNotification(handle: RawHandle) -> i32;
        fn FindCloseChangeNotification(handle: RawHandle) -> i32;
    }
    pub(crate) struct StopEvent(super::OwnedHandle);
    impl StopEvent {
        pub(crate) fn raw(&self) -> RawHandle {
            self.0 .0
        }
        pub(crate) fn new() -> io::Result<Self> {
            let h = unsafe { CreateEventW(null(), 1, 0, null()) };
            super::OwnedHandle::new(h).map(Self)
        }
        pub(crate) fn set(&self) {
            unsafe {
                SetEvent(self.0 .0);
            }
        }
    }
    pub(crate) enum ChangeWake {
        Stopped,
        Changed,
        Deadline,
    }
    pub(crate) struct DirectoryChange(RawHandle);
    unsafe impl Send for DirectoryChange {}
    unsafe impl Sync for DirectoryChange {}
    impl DirectoryChange {
        pub(crate) fn new(path: &Path) -> io::Result<Self> {
            let h = unsafe {
                FindFirstChangeNotificationW(wide(path.as_os_str()).as_ptr(), 0, 0x1 | 0x10)
            };
            if h.is_null() || h == (-1isize as RawHandle) {
                Err(io::Error::last_os_error())
            } else {
                Ok(Self(h))
            }
        }
        pub(crate) fn wait(&self, stop: &StopEvent, timeout: Duration) -> io::Result<ChangeWake> {
            let handles = [stop.0 .0, self.0];
            match unsafe {
                WaitForMultipleObjects(
                    2,
                    handles.as_ptr(),
                    0,
                    timeout.as_millis().min(u32::MAX as u128 - 1) as u32,
                )
            } {
                0 => Ok(ChangeWake::Stopped),
                1 => {
                    if unsafe { FindNextChangeNotification(self.0) } == 0 {
                        return Err(io::Error::last_os_error());
                    }
                    Ok(ChangeWake::Changed)
                }
                258 => Ok(ChangeWake::Deadline),
                _ => Err(io::Error::last_os_error()),
            }
        }
    }
    impl Drop for DirectoryChange {
        fn drop(&mut self) {
            unsafe {
                FindCloseChangeNotification(self.0);
            }
        }
    }
}
#[cfg(not(feature = "workbench-validation"))]
pub(crate) use notifications::{ChangeWake, DirectoryChange, StopEvent};

#[cfg(any(test, not(feature = "workbench-validation")))]
mod objects {
    use super::*;
    use std::{mem::size_of, path::PathBuf, ptr::null_mut};
    type Handle = *mut c_void;
    #[repr(C)]
    pub(crate) struct SecurityAttributes {
        length: u32,
        descriptor: Handle,
        inherit: i32,
    }
    impl SecurityAttributes {
        pub(crate) fn new(descriptor: Handle, inherit: bool) -> Self {
            Self {
                length: size_of::<Self>() as u32,
                descriptor,
                inherit: i32::from(inherit),
            }
        }
    }
    #[repr(C)]
    #[derive(Default)]
    struct FileTime {
        low: u32,
        high: u32,
    }
    #[link(name = "kernel32")]
    extern "system" {
        fn CloseHandle(handle: Handle) -> i32;
        fn LocalFree(memory: Handle) -> Handle;
        fn GetCurrentProcess() -> Handle;
        fn OpenProcess(access: u32, inherit: i32, pid: u32) -> Handle;
        fn WaitForSingleObject(handle: Handle, millis: u32) -> u32;
        fn GetProcessTimes(
            process: Handle,
            created: *mut FileTime,
            exit: *mut FileTime,
            kernel: *mut FileTime,
            user: *mut FileTime,
        ) -> i32;
        fn ProcessIdToSessionId(pid: u32, session: *mut u32) -> i32;
        fn QueryFullProcessImageNameW(
            process: Handle,
            flags: u32,
            name: *mut u16,
            size: *mut u32,
        ) -> i32;
    }
    #[link(name = "advapi32")]
    extern "system" {
        fn OpenProcessToken(process: Handle, access: u32, token: *mut Handle) -> i32;
        fn GetTokenInformation(
            token: Handle,
            class: u32,
            buffer: Handle,
            bytes: u32,
            needed: *mut u32,
        ) -> i32;
        fn ConvertSidToStringSidW(sid: Handle, string: *mut *mut u16) -> i32;
        fn ConvertStringSecurityDescriptorToSecurityDescriptorW(
            string: *const u16,
            revision: u32,
            descriptor: *mut Handle,
            size: *mut u32,
        ) -> i32;
    }
    pub(crate) struct OwnedHandle(pub(crate) Handle);
    // SAFETY: kernel handles are process-wide and retained until their owner drops.
    // Mutable protocol operations still belong to a single caller.
    unsafe impl Send for OwnedHandle {}
    unsafe impl Sync for OwnedHandle {}
    impl OwnedHandle {
        pub(crate) fn new(raw: Handle) -> io::Result<Self> {
            if raw.is_null() || raw as isize == -1 {
                Err(io::Error::last_os_error())
            } else {
                Ok(Self(raw))
            }
        }
        #[cfg(not(feature = "workbench-validation"))]
        pub(crate) fn into_file(self) -> File {
            use std::os::windows::io::FromRawHandle;
            let raw = self.0;
            std::mem::forget(self);
            // SAFETY: unique native file ownership is transferred.
            unsafe { File::from_raw_handle(raw) }
        }
    }
    impl Drop for OwnedHandle {
        fn drop(&mut self) {
            unsafe {
                CloseHandle(self.0);
            }
        }
    }
    pub(crate) struct LocalMemory(pub(crate) Handle);
    impl Drop for LocalMemory {
        fn drop(&mut self) {
            if !self.0.is_null() {
                unsafe {
                    LocalFree(self.0);
                }
            }
        }
    }
    fn invalid() -> io::Error {
        io::Error::new(io::ErrorKind::InvalidData, "invalid Windows identity")
    }
    /// Read-only process identity and synchronization, never termination access.
    pub(crate) fn open_query_process(pid: u32) -> io::Result<OwnedHandle> {
        const PROCESS_QUERY_LIMITED_INFORMATION: u32 = 0x1000;
        const SYNCHRONIZE: u32 = 0x0010_0000;
        // SAFETY: the returned non-inheritable handle is uniquely owned.
        OwnedHandle::new(unsafe {
            OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION | SYNCHRONIZE, 0, pid)
        })
    }

    /// True only when the held process has exited; wait errors are not exit proof.
    pub(crate) fn process_signaled(process: &OwnedHandle) -> io::Result<bool> {
        // SAFETY: the owner keeps a process handle with SYNCHRONIZE alive.
        match unsafe { WaitForSingleObject(process.0, 0) } {
            0 => Ok(true),
            258 => Ok(false),
            _ => Err(io::Error::last_os_error()),
        }
    }

    pub(crate) fn current_process() -> Handle {
        // SAFETY: pseudo-handle must never be closed.
        unsafe { GetCurrentProcess() }
    }
    pub(crate) fn security_descriptor(sddl: &OsStr) -> io::Result<LocalMemory> {
        let mut descriptor = null_mut();
        // SAFETY: valid NUL-terminated SDDL and initialized LocalFree output.
        if unsafe {
            ConvertStringSecurityDescriptorToSecurityDescriptorW(
                wide(sddl).as_ptr(),
                1,
                &mut descriptor,
                null_mut(),
            )
        } == 0
            || descriptor.is_null()
        {
            return Err(io::Error::last_os_error());
        }
        Ok(LocalMemory(descriptor))
    }
    #[cfg(not(feature = "workbench-validation"))]
    pub(crate) fn job_active_processes(job: Handle) -> io::Result<u32> {
        #[repr(C)]
        #[derive(Default)]
        struct Accounting {
            total_user: i64,
            total_kernel: i64,
            period_user: i64,
            period_kernel: i64,
            faults: u32,
            total: u32,
            active: u32,
            terminated: u32,
        }
        #[link(name = "kernel32")]
        extern "system" {
            fn QueryInformationJobObject(
                job: Handle,
                class: u32,
                info: Handle,
                size: u32,
                needed: *mut u32,
            ) -> i32;
        }
        let mut info = Accounting::default();
        // SAFETY: buffer exactly matches JobObjectBasicAccountingInformation.
        if unsafe {
            QueryInformationJobObject(
                job,
                1,
                (&mut info as *mut Accounting).cast(),
                size_of::<Accounting>() as u32,
                null_mut(),
            )
        } == 0
        {
            return Err(io::Error::last_os_error());
        }
        Ok(info.active)
    }
    /// Read only the OS-assigned TokenUser SID. No credentials or broader token
    /// capabilities are requested or logged.
    pub(crate) fn process_sid(process: Handle) -> io::Result<String> {
        let mut token = null_mut();
        // SAFETY: process handle remains valid; TOKEN_QUERY only and initialized out pointer.
        if unsafe { OpenProcessToken(process, 0x0008, &mut token) } == 0 {
            return Err(invalid());
        }
        let token = OwnedHandle::new(token)?;
        let mut needed = 0u32;
        // SAFETY: documented size-query form, TokenUser enumeration value 1.
        unsafe {
            GetTokenInformation(token.0, 1, null_mut(), 0, &mut needed);
        }
        if !(std::mem::size_of::<usize>() as u32..=65536).contains(&needed) {
            return Err(invalid());
        }
        // TOKEN_USER begins with SID_AND_ATTRIBUTES whose first field is PSID.
        let mut storage = vec![0usize; (needed as usize).div_ceil(std::mem::size_of::<usize>())];
        // SAFETY: aligned buffer with at least the required byte length.
        if unsafe {
            GetTokenInformation(token.0, 1, storage.as_mut_ptr().cast(), needed, &mut needed)
        } == 0
        {
            return Err(invalid());
        }
        let sid = storage[0] as *mut c_void;
        if sid.is_null() {
            return Err(invalid());
        }
        // SAFETY: SID points inside the retained TokenUser allocation.
        unsafe { sid_string(sid) }
    }
    pub(crate) fn current_sid() -> io::Result<String> {
        // SAFETY: pseudo handle for current process; never close.
        process_sid(current_process())
    }
    pub(crate) fn process_session(pid: u32) -> io::Result<u32> {
        let mut id = 0;
        // SAFETY: initialized out pointer and process ID from Windows.
        if unsafe { ProcessIdToSessionId(pid, &mut id) } == 0 {
            Err(invalid())
        } else {
            Ok(id)
        }
    }
    pub(crate) fn process_creation(process: Handle) -> io::Result<u64> {
        let (mut create, mut exit, mut kernel, mut user) = (
            FileTime::default(),
            FileTime::default(),
            FileTime::default(),
            FileTime::default(),
        );
        // SAFETY: each FILETIME matches the Win32 layout; process handle remains valid.
        if unsafe { GetProcessTimes(process, &mut create, &mut exit, &mut kernel, &mut user) } == 0
        {
            return Err(invalid());
        }
        Ok((u64::from(create.high) << 32) | u64::from(create.low))
    }
    pub(crate) fn process_image(process: Handle) -> io::Result<PathBuf> {
        let mut path = vec![0u16; 32768];
        let mut size = path.len() as u32;
        // SAFETY: writable UTF-16 buffer and size in WCHARs.
        if unsafe { QueryFullProcessImageNameW(process, 0, path.as_mut_ptr(), &mut size) } == 0
            || size == 0
            || size as usize > path.len()
        {
            return Err(invalid());
        }
        let image = String::from_utf16(&path[..size as usize]).map_err(|_| invalid())?;
        std::fs::canonicalize(image).map_err(|_| invalid())
    }

    /// # Safety
    /// The caller supplies a live OS SID pointer.
    pub(crate) unsafe fn sid_string(sid: Handle) -> io::Result<String> {
        if sid.is_null() {
            return Err(invalid());
        }
        let mut string = null_mut();
        // SAFETY: caller supplies the live SID.
        if unsafe { ConvertSidToStringSidW(sid, &mut string) } == 0 || string.is_null() {
            return Err(invalid());
        }
        let _memory = LocalMemory(string.cast());
        // SAFETY: ConvertSidToStringSidW supplies a NUL-terminated allocated SID string.
        let mut len = 0usize;
        while len < 185 && unsafe { *string.add(len) } != 0 {
            len += 1
        }
        if len == 185 {
            return Err(invalid());
        }
        let value = String::from_utf16(unsafe { std::slice::from_raw_parts(string, len) })
            .map_err(|_| invalid())?;
        if !value.starts_with("S-1-")
            || !value
                .bytes()
                .all(|b| b.is_ascii_digit() || b == b'S' || b == b'-')
        {
            return Err(invalid());
        }
        Ok(value)
    }
}
#[cfg(not(feature = "workbench-validation"))]
pub(crate) use objects::{current_process, job_active_processes, sid_string, LocalMemory};
#[cfg(any(test, not(feature = "workbench-validation")))]
pub(crate) use objects::{
    current_sid, open_query_process, process_creation, process_image, process_session, process_sid,
    process_signaled, security_descriptor, OwnedHandle, SecurityAttributes,
};

#[cfg(any(test, not(feature = "workbench-validation")))]
#[repr(C)]
pub(crate) struct Overlapped {
    pub(crate) internal: usize,
    pub(crate) internal_high: usize,
    pub(crate) offset: u32,
    pub(crate) offset_high: u32,
    pub(crate) event: *mut c_void,
}

#[cfg(any(test, not(feature = "workbench-validation")))]
pub(crate) mod pipe {
    use super::{c_void, Overlapped, SecurityAttributes};
    type Handle = *mut c_void;
    #[link(name = "kernel32")]
    extern "system" {
        pub(crate) fn CreateNamedPipeW(
            name: *const u16,
            open_mode: u32,
            pipe_mode: u32,
            instances: u32,
            out_size: u32,
            in_size: u32,
            timeout: u32,
            security: *const SecurityAttributes,
        ) -> Handle;
        pub(crate) fn ConnectNamedPipe(pipe: Handle, overlapped: *mut c_void) -> i32;
        pub(crate) fn CreateFileW(
            name: *const u16,
            desired_access: u32,
            share: u32,
            security: *const SecurityAttributes,
            creation: u32,
            flags: u32,
            template: Handle,
        ) -> Handle;
        pub(crate) fn CreateEventW(
            attrs: *const c_void,
            manual: i32,
            initial: i32,
            name: *const u16,
        ) -> Handle;
        pub(crate) fn ReadFile(
            handle: Handle,
            bytes: *mut c_void,
            size: u32,
            read: *mut u32,
            overlapped: *mut Overlapped,
        ) -> i32;
        pub(crate) fn WriteFile(
            handle: Handle,
            bytes: *const c_void,
            size: u32,
            written: *mut u32,
            overlapped: *mut Overlapped,
        ) -> i32;
        pub(crate) fn GetOverlappedResult(
            handle: Handle,
            overlapped: *mut Overlapped,
            written: *mut u32,
            wait: i32,
        ) -> i32;
        pub(crate) fn CancelIoEx(handle: Handle, overlapped: *const Overlapped) -> i32;
        pub(crate) fn WaitForMultipleObjects(
            count: u32,
            handles: *const Handle,
            all: i32,
            timeout: u32,
        ) -> u32;
        pub(crate) fn PeekNamedPipe(
            pipe: Handle,
            buffer: *mut c_void,
            size: u32,
            read: *mut u32,
            available: *mut u32,
            left: *mut u32,
        ) -> i32;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn checked_wide_path_rejects_nul_without_losing_unicode() {
        let path = OsStr::new("目录\\文件");
        assert_eq!(wide_checked(path).unwrap(), wide(path));
        for path in ["before\0after", "trailing\0"] {
            let error = wide_checked(OsStr::new(path)).unwrap_err();
            assert_eq!(error.kind(), io::ErrorKind::InvalidInput);
            assert_eq!(error.to_string(), "path contains NUL");
        }
    }

    #[test]
    fn query_process_preserves_live_and_invalid_pid_results() {
        let process = open_query_process(std::process::id()).unwrap();
        assert!(!process_signaled(&process).unwrap());
        assert_eq!(
            open_query_process(0).err().unwrap().raw_os_error(),
            Some(87)
        );
    }
}
