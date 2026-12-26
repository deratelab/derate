//! Windows-only local permit transport. No database or path requests pass through it.
//! A caller must pin the known executable before its peer is launched. This is
//! cooperative same-user admission, not a sandbox against a malicious user process.
use super::error::{CatalogError, Result};
use serde::{de::DeserializeOwned, Serialize};
use std::{
    ffi::c_void,
    fs::{File, OpenOptions},
    io,
    os::windows::fs::OpenOptionsExt,
    path::{Path, PathBuf},
    ptr::{null, null_mut},
    sync::atomic::{AtomicBool, Ordering},
    time::{Duration, Instant},
};

type Handle = *mut c_void;
const INVALID: isize = -1;
const MAX_MESSAGE: usize = 4096;
#[cfg(test)]
const PIPE_PREFIX: &str = r"\\.\pipe\derate-catalog-validation-";
#[cfg(not(test))]
const PIPE_PREFIX: &str = r"\\.\pipe\derate-catalog-active-";
const WAIT_TIMEOUT: u32 = 258;
#[repr(C)]
struct SecurityAttributes {
    length: u32,
    descriptor: *mut c_void,
    inherit: i32,
}
#[repr(C)]
#[derive(Default)]
struct FileTime {
    low: u32,
    high: u32,
}
#[link(name = "kernel32")]
extern "system" {
    fn CreateNamedPipeW(
        name: *const u16,
        open_mode: u32,
        pipe_mode: u32,
        instances: u32,
        out_size: u32,
        in_size: u32,
        timeout: u32,
        security: *const SecurityAttributes,
    ) -> Handle;
    fn ConnectNamedPipe(pipe: Handle, overlapped: *mut c_void) -> i32;
    fn CreateFileW(
        name: *const u16,
        desired_access: u32,
        share: u32,
        security: *const SecurityAttributes,
        creation: u32,
        flags: u32,
        template: Handle,
    ) -> Handle;
    fn SetNamedPipeHandleState(
        pipe: Handle,
        mode: *const u32,
        max_count: *const u32,
        timeout: *const u32,
    ) -> i32;
    fn ReadFile(
        handle: Handle,
        bytes: *mut c_void,
        size: u32,
        read: *mut u32,
        overlapped: *mut c_void,
    ) -> i32;
    fn WriteFile(
        handle: Handle,
        bytes: *const c_void,
        size: u32,
        written: *mut u32,
        overlapped: *mut c_void,
    ) -> i32;
    fn PeekNamedPipe(
        pipe: Handle,
        buffer: *mut c_void,
        size: u32,
        read: *mut u32,
        available: *mut u32,
        left: *mut u32,
    ) -> i32;
    fn CloseHandle(handle: Handle) -> i32;
    fn GetNamedPipeClientProcessId(pipe: Handle, id: *mut u32) -> i32;
    fn GetNamedPipeServerProcessId(pipe: Handle, id: *mut u32) -> i32;
    fn OpenProcess(access: u32, inherit: i32, pid: u32) -> Handle;
    fn GetCurrentProcess() -> Handle;
    fn GetProcessTimes(
        process: Handle,
        creation: *mut FileTime,
        exit: *mut FileTime,
        kernel: *mut FileTime,
        user: *mut FileTime,
    ) -> i32;
    fn QueryFullProcessImageNameW(
        process: Handle,
        flags: u32,
        name: *mut u16,
        size: *mut u32,
    ) -> i32;
    fn ProcessIdToSessionId(pid: u32, session: *mut u32) -> i32;
    fn WaitForSingleObject(handle: Handle, millis: u32) -> u32;
    fn LocalFree(memory: *mut c_void) -> *mut c_void;
}
#[link(name = "advapi32")]
extern "system" {
    fn OpenProcessToken(process: Handle, access: u32, token: *mut Handle) -> i32;
    fn GetTokenInformation(
        token: Handle,
        class: u32,
        buffer: *mut c_void,
        bytes: u32,
        needed: *mut u32,
    ) -> i32;
    fn ConvertSidToStringSidW(sid: *mut c_void, string: *mut *mut u16) -> i32;
    fn ConvertStringSecurityDescriptorToSecurityDescriptorW(
        string: *const u16,
        revision: u32,
        descriptor: *mut *mut c_void,
        size: *mut u32,
    ) -> i32;
}
fn denied() -> CatalogError {
    CatalogError::new("catalog-permit-denied", "Local Catalog permit unavailable")
}
fn timely(deadline: Instant) -> Result<()> {
    if Instant::now() >= deadline {
        Err(denied())
    } else {
        Ok(())
    }
}
fn pause(deadline: Instant) -> Result<()> {
    timely(deadline)?;
    std::thread::sleep(
        Duration::from_millis(5).min(deadline.saturating_duration_since(Instant::now())),
    );
    timely(deadline)
}
fn wide(text: &str) -> Vec<u16> {
    text.encode_utf16().chain(std::iter::once(0)).collect()
}
fn errno() -> i32 {
    io::Error::last_os_error()
        .raw_os_error()
        .unwrap_or_default()
}
struct OwnedHandle(Handle);
// SAFETY: owned kernel handles are process-wide and can be closed on a
// different thread; callers require exclusive mutable channel I/O.
unsafe impl Send for OwnedHandle {}
// SAFETY: shared references retain the kernel handle and only probe immutable
// process/pipe state; mutable protocol I/O still requires exclusive &mut Channel.
unsafe impl Sync for OwnedHandle {}
impl OwnedHandle {
    fn new(handle: Handle) -> Result<Self> {
        if handle.is_null() || handle as isize == INVALID {
            Err(denied())
        } else {
            Ok(Self(handle))
        }
    }
}
impl Drop for OwnedHandle {
    fn drop(&mut self) {
        // SAFETY: exactly one owned kernel handle.
        unsafe {
            CloseHandle(self.0);
        }
    }
}
struct LocalMemory(*mut c_void);
impl Drop for LocalMemory {
    fn drop(&mut self) {
        // SAFETY: obtained from a documented LocalFree-allocated conversion API.
        unsafe {
            LocalFree(self.0);
        }
    }
}

/// Read only the OS-assigned TokenUser SID. No credentials or broader token
/// capabilities are requested or logged.
fn user_sid(process: Handle) -> Result<String> {
    let mut token = null_mut();
    // SAFETY: process handle remains valid; TOKEN_QUERY only and initialized out pointer.
    if unsafe { OpenProcessToken(process, 0x0008, &mut token) } == 0 {
        return Err(denied());
    }
    let token = OwnedHandle::new(token)?;
    let mut needed = 0u32;
    // SAFETY: documented size-query form, TokenUser enumeration value 1.
    unsafe {
        GetTokenInformation(token.0, 1, null_mut(), 0, &mut needed);
    }
    if !(std::mem::size_of::<usize>() as u32..=65536).contains(&needed) {
        return Err(denied());
    }
    // TOKEN_USER begins with SID_AND_ATTRIBUTES whose first field is PSID.
    let mut storage = vec![0usize; (needed as usize).div_ceil(std::mem::size_of::<usize>())];
    // SAFETY: aligned buffer with at least the required byte length.
    if unsafe { GetTokenInformation(token.0, 1, storage.as_mut_ptr().cast(), needed, &mut needed) }
        == 0
    {
        return Err(denied());
    }
    let sid = storage[0] as *mut c_void;
    if sid.is_null() {
        return Err(denied());
    }
    let mut string = null_mut();
    // SAFETY: SID points inside TokenUser allocation which remains alive.
    if unsafe { ConvertSidToStringSidW(sid, &mut string) } == 0 || string.is_null() {
        return Err(denied());
    }
    let _memory = LocalMemory(string.cast());
    // SAFETY: ConvertSidToStringSidW supplies a NUL-terminated allocated SID string.
    let mut len = 0usize;
    while len < 185 && unsafe { *string.add(len) } != 0 {
        len += 1
    }
    if len == 185 {
        return Err(denied());
    }
    let value = String::from_utf16(unsafe { std::slice::from_raw_parts(string, len) })
        .map_err(|_| denied())?;
    if !value.starts_with("S-1-")
        || !value
            .bytes()
            .all(|b| b.is_ascii_digit() || b == b'S' || b == b'-')
    {
        return Err(denied());
    }
    Ok(value)
}
fn current_sid() -> Result<String> {
    // SAFETY: pseudo handle for current process; never close.
    user_sid(unsafe { GetCurrentProcess() })
}
fn session(pid: u32) -> Result<u32> {
    let mut id = 0;
    // SAFETY: initialized out pointer and process ID from Windows.
    if unsafe { ProcessIdToSessionId(pid, &mut id) } == 0 {
        Err(denied())
    } else {
        Ok(id)
    }
}
fn creation_time(process: Handle) -> Result<u64> {
    let (mut create, mut exit, mut kernel, mut user) = (
        FileTime::default(),
        FileTime::default(),
        FileTime::default(),
        FileTime::default(),
    );
    // SAFETY: each FILETIME matches the Win32 layout; process handle remains valid.
    if unsafe { GetProcessTimes(process, &mut create, &mut exit, &mut kernel, &mut user) } == 0 {
        return Err(denied());
    }
    Ok((u64::from(create.high) << 32) | u64::from(create.low))
}
fn process_image(process: Handle) -> Result<PathBuf> {
    let mut path = vec![0u16; 32768];
    let mut size = path.len() as u32;
    // SAFETY: writable UTF-16 buffer and size in WCHARs.
    if unsafe { QueryFullProcessImageNameW(process, 0, path.as_mut_ptr(), &mut size) } == 0
        || size == 0
        || size as usize > path.len()
    {
        return Err(denied());
    }
    let image = String::from_utf16(&path[..size as usize]).map_err(|_| denied())?;
    std::fs::canonicalize(image).map_err(|_| denied())
}

/// An expected executable chosen by the native owner, never by a permit frame.
pub(super) struct VerifiedImage {
    path: PathBuf,
    file_id: (u32, u64),
    _parent_guards: Vec<File>,
    _pin: File,
}
impl VerifiedImage {
    pub(super) fn pin(path: &Path) -> Result<Self> {
        // Reuse the fixed NTFS / ancestor identity and no-reparse guard.
        let guards = super::catalog_readonly::guard_windows_parent(path).map_err(|_| denied())?;
        let file = OpenOptions::new()
            .read(true)
            .share_mode(1)
            .custom_flags(0x0020_0000)
            .open(path)
            .map_err(|_| denied())?;
        let metadata = file.metadata().map_err(|_| denied())?;
        if !metadata.is_file() || super::catalog_schema::reparse(&metadata) {
            return Err(denied());
        }
        let file_id = super::catalog_schema::windows_file_id(path).map_err(|_| denied())?;
        let canonical = std::fs::canonicalize(path).map_err(|_| denied())?;
        Ok(Self {
            path: canonical,
            file_id,
            _parent_guards: guards,
            _pin: file,
        })
    }
}
pub(super) struct PeerProof {
    process: OwnedHandle,
    pid: u32,
    created: u64,
}
impl PeerProof {
    pub(super) fn is_alive(&self) -> bool {
        // SAFETY: held process handle obtained with SYNCHRONIZE.
        (unsafe { WaitForSingleObject(self.process.0, 0) }) == WAIT_TIMEOUT
            && creation_time(self.process.0).is_ok_and(|value| value == self.created)
    }
    pub(super) fn process_identity(&self) -> (u32, u64) {
        (self.pid, self.created)
    }
}
fn peer(pipe: Handle, expect: &VerifiedImage, server_side: bool) -> Result<PeerProof> {
    let mut pid = 0u32;
    // SAFETY: valid connected pipe and initialized PID out pointer.
    let got = unsafe {
        if server_side {
            GetNamedPipeClientProcessId(pipe, &mut pid)
        } else {
            GetNamedPipeServerProcessId(pipe, &mut pid)
        }
    };
    if got == 0 || pid == 0 || session(pid)? != session(std::process::id())? {
        return Err(denied());
    }
    // SAFETY: query limited process information + SYNCHRONIZE, no termination/write access.
    let process = OwnedHandle::new(unsafe { OpenProcess(0x0010_1000, 0, pid) })?;
    let actual_image = process_image(process.0)?;
    if user_sid(process.0)? != current_sid()?
        || actual_image != expect.path
        || super::catalog_schema::windows_file_id(&actual_image).map_err(|_| denied())?
            != expect.file_id
    {
        return Err(denied());
    }
    let created = creation_time(process.0)?;
    let proof = PeerProof {
        process,
        pid,
        created,
    };
    if !proof.is_alive() {
        return Err(denied());
    }
    Ok(proof)
}
pub(in crate::desktop) fn is_valid_pipe_name(name: &str) -> bool {
    name.strip_prefix(PIPE_PREFIX)
        .is_some_and(|tail| tail.len() == 32 && tail.bytes().all(|b| b.is_ascii_hexdigit()))
}
#[cfg(not(test))]
pub(in crate::desktop) fn sibling_exe(file_name: &str) -> Result<PathBuf> {
    let current = std::env::current_exe().map_err(|_| denied())?;
    let normalized = match current.to_str().and_then(|s| s.strip_prefix(r"\\?\")) {
        Some(rest) if rest.as_bytes().get(1) == Some(&b':') => PathBuf::from(rest),
        _ => current,
    };
    let dir = normalized.parent().ok_or_else(denied)?;
    Ok(dir.join(file_name))
}
fn create_pipe_instance(name: &str, max_instances: u32, first: bool) -> Result<OwnedHandle> {
    let sddl = wide(&format!("D:P(A;;GA;;;SY)(A;;GA;;;{})", current_sid()?));
    let mut descriptor = null_mut();
    // SAFETY: valid UTF-16 SDDL with explicit DACL, initialized allocation pointer.
    if unsafe {
        ConvertStringSecurityDescriptorToSecurityDescriptorW(
            sddl.as_ptr(),
            1,
            &mut descriptor,
            null_mut(),
        )
    } == 0
        || descriptor.is_null()
    {
        return Err(denied());
    }
    let _memory = LocalMemory(descriptor);
    let attrs = SecurityAttributes {
        length: std::mem::size_of::<SecurityAttributes>() as u32,
        descriptor,
        inherit: 0,
    };
    let open_mode = if first { 0x0008_0003 } else { 0x0000_0003 };
    // SAFETY: live descriptor and name. PIPE_ACCESS_DUPLEX (with FIRST_INSTANCE on first),
    // byte, NOWAIT, REJECT_REMOTE_CLIENTS; no inherited handle and small bounded buffers.
    let handle = unsafe {
        CreateNamedPipeW(
            wide(name).as_ptr(),
            open_mode,
            0x0000_0009,
            max_instances,
            8192,
            8192,
            0,
            &attrs,
        )
    };
    OwnedHandle::new(handle)
}
pub(super) struct Server {
    name: String,
    pipe: Option<OwnedHandle>,
}
impl Server {
    pub(super) fn bind() -> Result<Self> {
        let name = format!("{PIPE_PREFIX}{}", uuid::Uuid::new_v4().simple());
        let pipe = create_pipe_instance(&name, 1, true)?;
        Ok(Self {
            name,
            pipe: Some(pipe),
        })
    }
    pub(super) fn name(&self) -> &str {
        &self.name
    }
    #[cfg(test)]
    pub(super) fn accept(&mut self, expect: &VerifiedImage, deadline: Instant) -> Result<Channel> {
        let never = AtomicBool::new(false);
        self.accept_until(expect, deadline, &never)
    }
    pub(super) fn accept_until(
        &mut self,
        expect: &VerifiedImage,
        deadline: Instant,
        stop: &AtomicBool,
    ) -> Result<Channel> {
        let pipe = self.pipe.take().ok_or_else(denied)?;
        loop {
            if stop.load(Ordering::Acquire) {
                return Err(denied());
            }
            timely(deadline)?;
            // SAFETY: owned PIPE_NOWAIT handle; no overlapped operation.
            if unsafe { ConnectNamedPipe(pipe.0, null_mut()) } != 0 {
                break;
            }
            match errno() {
                535 => break,            // ERROR_PIPE_CONNECTED (a client won the connect race)
                536 => pause(deadline)?, // ERROR_PIPE_LISTENING
                _ => return Err(denied()),
            }
        }
        let proof = peer(pipe.0, expect, true)?;
        Ok(Channel { pipe, proof })
    }
}

#[cfg(not(feature = "workbench-validation"))]
pub(super) struct ControlListener {
    name: String,
    max_instances: u32,
    next: Option<OwnedHandle>,
}
#[cfg(not(feature = "workbench-validation"))]
impl ControlListener {
    pub(super) fn bind(max_instances: u32) -> Result<Self> {
        if !(1..=8).contains(&max_instances) {
            return Err(denied());
        }
        let name = format!("{PIPE_PREFIX}{}", uuid::Uuid::new_v4().simple());
        let first = create_pipe_instance(&name, max_instances, true)?;
        Ok(Self {
            name,
            max_instances,
            next: Some(first),
        })
    }
    pub(super) fn name(&self) -> &str {
        &self.name
    }
    pub(super) fn try_accept(&mut self, expect: &VerifiedImage) -> Result<Option<Channel>> {
        if self.next.is_none() {
            match create_pipe_instance(&self.name, self.max_instances, false) {
                Ok(handle) => self.next = Some(handle),
                Err(_) if errno() == 231 => return Ok(None),
                Err(error) => return Err(error),
            }
        }
        let Some(handle) = self.next.as_ref() else {
            return Ok(None);
        };
        // SAFETY: owned PIPE_NOWAIT handle; no overlapped operation.
        let connected = unsafe { ConnectNamedPipe(handle.0, null_mut()) } != 0 || errno() == 535;
        if connected {
            let pipe = self.next.take().ok_or_else(denied)?;
            // Reject unauthorized peer without taking down the listener.
            match peer(pipe.0, expect, true) {
                Ok(proof) => return Ok(Some(Channel { pipe, proof })),
                Err(_) => return Ok(None),
            }
        }
        match errno() {
            536 => Ok(None), // ERROR_PIPE_LISTENING
            _ => {
                self.next = None;
                Err(denied())
            }
        }
    }
}

pub(super) struct Channel {
    pipe: OwnedHandle,
    proof: PeerProof,
}
impl Channel {
    pub(super) fn connect(name: &str, expect: &VerifiedImage, deadline: Instant) -> Result<Self> {
        if !is_valid_pipe_name(name) {
            return Err(denied());
        }
        let name = wide(name);
        let pipe = loop {
            timely(deadline)?;
            // SAFETY: fixed local UUID pipe grammar, GENERIC_READ|WRITE, OPEN_EXISTING,
            // SECURITY_SQOS_PRESENT|SECURITY_IDENTIFICATION (no impersonation authority).
            let handle = unsafe {
                CreateFileW(
                    name.as_ptr(),
                    0xc000_0000,
                    0,
                    null(),
                    3,
                    0x0011_0000,
                    null_mut(),
                )
            };
            if let Ok(pipe) = OwnedHandle::new(handle) {
                break pipe;
            }
            match errno() {
                2 | 231 => pause(deadline)?,
                _ => return Err(denied()),
            }
        };
        let mode = 1u32; // PIPE_NOWAIT
                         // SAFETY: valid connected handle and initialized mode.
        if unsafe { SetNamedPipeHandleState(pipe.0, &mode, null(), null()) } == 0 {
            return Err(denied());
        }
        let proof = peer(pipe.0, expect, false)?;
        Ok(Self { pipe, proof })
    }
    pub(super) fn peer(&self) -> &PeerProof {
        &self.proof
    }
    /// Non-consuming local pipe state check. A live peer process by itself
    /// cannot keep an already-disconnected permit alive.
    pub(super) fn is_live(&self) -> bool {
        // SAFETY: valid owned pipe handle, all PeekNamedPipe outputs optional;
        // no bytes are read, buffering does not consume the protocol frame.
        self.proof.is_alive()
            && unsafe {
                PeekNamedPipe(
                    self.pipe.0,
                    null_mut(),
                    0,
                    null_mut(),
                    null_mut(),
                    null_mut(),
                )
            } != 0
    }
    #[cfg(not(feature = "workbench-validation"))]
    pub(super) fn has_bytes(&self) -> Result<bool> {
        if !self.proof.is_alive() {
            return Err(denied());
        }
        let mut available = 0u32;
        // SAFETY: valid owned pipe handle; non-consuming byte count probe.
        if unsafe {
            PeekNamedPipe(
                self.pipe.0,
                null_mut(),
                0,
                null_mut(),
                &mut available,
                null_mut(),
            )
        } == 0
        {
            return Err(denied());
        }
        Ok(available > 0)
    }
    fn check(&self, deadline: Instant) -> Result<()> {
        timely(deadline)?;
        if !self.is_live() {
            return Err(denied());
        }
        Ok(())
    }
    pub(super) fn send<T: Serialize>(&mut self, value: &T, deadline: Instant) -> Result<()> {
        let payload = serde_json::to_vec(value).map_err(|_| denied())?;
        if payload.is_empty() || payload.len() > MAX_MESSAGE {
            return Err(denied());
        }
        let mut frame = Vec::with_capacity(payload.len() + 4);
        frame.extend_from_slice(&(payload.len() as u32).to_be_bytes());
        frame.extend_from_slice(&payload);
        let mut offset = 0;
        while offset < frame.len() {
            self.check(deadline)?;
            let mut written = 0;
            // SAFETY: PIPE_NOWAIT is set; byte slice remains valid for synchronous call.
            let success = unsafe {
                WriteFile(
                    self.pipe.0,
                    frame[offset..].as_ptr().cast(),
                    (frame.len() - offset) as u32,
                    &mut written,
                    null_mut(),
                )
            };
            if success == 0 && errno() != 232 {
                return Err(denied());
            }
            if written as usize > frame.len() - offset {
                return Err(denied());
            }
            offset += written as usize;
            if written == 0 {
                pause(deadline)?;
            }
        }
        Ok(())
    }
    fn read_exact(&mut self, bytes: &mut [u8], deadline: Instant) -> Result<()> {
        let mut offset = 0;
        while offset < bytes.len() {
            self.check(deadline)?;
            let mut read = 0;
            // SAFETY: valid writable bounded slice and PIPE_NOWAIT.
            let success = unsafe {
                ReadFile(
                    self.pipe.0,
                    bytes[offset..].as_mut_ptr().cast(),
                    (bytes.len() - offset) as u32,
                    &mut read,
                    null_mut(),
                )
            };
            if success == 0 && errno() != 232 {
                return Err(denied());
            }
            if read as usize > bytes.len() - offset {
                return Err(denied());
            }
            offset += read as usize;
            if read == 0 {
                pause(deadline)?;
            }
        }
        Ok(())
    }
    pub(super) fn receive<T: DeserializeOwned>(&mut self, deadline: Instant) -> Result<T> {
        let mut size = [0u8; 4];
        self.read_exact(&mut size, deadline)?;
        let size = u32::from_be_bytes(size) as usize;
        if size == 0 || size > MAX_MESSAGE {
            return Err(denied());
        }
        let mut payload = vec![0; size];
        self.read_exact(&mut payload, deadline)?;
        serde_json::from_slice(&payload).map_err(|_| denied())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::process::{Command, Stdio};

    const TEST_NAME: &str = "desktop::catalog::catalog_permit_transport::tests::peer_child";
    #[test]
    fn peer_child() {
        let Ok(name) = std::env::var("DERATE_ISOLATED_PERMIT_TEST_PIPE") else {
            return;
        };
        let expected = VerifiedImage::pin(&std::env::current_exe().unwrap()).unwrap();
        let deadline = Instant::now() + Duration::from_secs(5);
        let mut channel = Channel::connect(&name, &expected, deadline).unwrap();
        let value: serde_json::Value = channel.receive(deadline).unwrap();
        assert_eq!(value, json!({"challenge":"synthetic-test"}));
        channel.send(&json!({"ack":true}), deadline).unwrap();
        let done: serde_json::Value = channel.receive(deadline).unwrap();
        assert_eq!(done, json!({"done":true}));
    }

    #[test]
    fn local_pipe_mutual_process_identity_and_bounded_frames() {
        let exe = std::env::current_exe().unwrap();
        let image = VerifiedImage::pin(&exe).unwrap();
        let mut server = Server::bind().unwrap();
        let mut child = Command::new(&exe)
            .args(["--exact", TEST_NAME])
            .env("DERATE_ISOLATED_PERMIT_TEST_PIPE", server.name())
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .unwrap();
        let outcome = (|| {
            let deadline = Instant::now() + Duration::from_secs(5);
            let mut channel = server.accept(&image, deadline)?;
            assert_eq!(channel.peer().process_identity().0, child.id());
            assert!(channel.peer().is_alive());
            channel.send(&json!({"challenge":"synthetic-test"}), deadline)?;
            let ack: serde_json::Value = channel.receive(deadline)?;
            assert_eq!(ack, json!({"ack":true}));
            assert!(channel
                .send(&"x".repeat(MAX_MESSAGE + 1), deadline)
                .is_err());
            channel.send(&json!({"done":true}), deadline)?;
            Ok::<_, CatalogError>(())
        })();
        if outcome.is_err() {
            let _ = child.kill();
        }
        let status = child.wait().unwrap();
        outcome.unwrap();
        assert!(status.success());
    }

    #[test]
    fn missing_peer_has_bounded_wait_and_nonlocal_name_is_rejected() {
        let expected = VerifiedImage::pin(&std::env::current_exe().unwrap()).unwrap();
        let mut server = Server::bind().unwrap();
        let before = Instant::now();
        assert!(server
            .accept(&expected, before + Duration::from_millis(80))
            .is_err());
        assert!(before.elapsed() < Duration::from_secs(1));
        assert!(Channel::connect(
            r"\\unrelated-host\pipe\other",
            &expected,
            Instant::now() + Duration::from_secs(1)
        )
        .is_err());
    }
}
