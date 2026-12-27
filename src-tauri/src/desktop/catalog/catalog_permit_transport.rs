//! Windows-only local permit transport. No database or path requests pass through it.
//! A caller must pin the known executable before its peer is launched. This is
//! cooperative same-user admission, not a sandbox against a malicious user process.
use super::error::{CatalogError, Result};
use crate::desktop::win32::pipe::{
    CancelIoEx, ConnectNamedPipe, CreateEventW, CreateFileW, CreateNamedPipeW, GetOverlappedResult,
    PeekNamedPipe, ReadFile, WaitForMultipleObjects, WriteFile,
};
use crate::desktop::win32::{self, Overlapped, OwnedHandle, SecurityAttributes};
use serde::{de::DeserializeOwned, Serialize};
use std::{
    ffi::{c_void, OsStr},
    fs::{File, OpenOptions},
    io,
    os::windows::fs::OpenOptionsExt,
    path::{Path, PathBuf},
    ptr::{null, null_mut},
    time::{Duration, Instant},
};

type Handle = *mut c_void;
#[cfg(test)]
use std::sync::atomic::{AtomicBool, Ordering};
const MAX_MESSAGE: usize = 4096;
#[cfg(test)]
const PIPE_PREFIX: &str = r"\\.\pipe\derate-catalog-validation-";
#[cfg(not(test))]
const PIPE_PREFIX: &str = r"\\.\pipe\derate-catalog-active-";
const WAIT_TIMEOUT: u32 = 258;
#[link(name = "kernel32")]
extern "system" {
    fn GetNamedPipeClientProcessId(pipe: Handle, id: *mut u32) -> i32;
    fn GetNamedPipeServerProcessId(pipe: Handle, id: *mut u32) -> i32;
    fn OpenProcess(access: u32, inherit: i32, pid: u32) -> Handle;
    fn WaitForSingleObject(handle: Handle, millis: u32) -> u32;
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
    win32::wide(OsStr::new(text))
}
fn errno() -> i32 {
    io::Error::last_os_error()
        .raw_os_error()
        .unwrap_or_default()
}
/// An expected executable chosen by the native owner, never by a permit frame.
pub(super) struct VerifiedImage {
    path: PathBuf,
    file_id: win32::FileIdentity,
    _parent_guards: Vec<File>,
    _pin: File,
}
impl VerifiedImage {
    pub(super) fn pin(path: &Path) -> Result<Self> {
        // Use the local ancestor guard and retain the opened executable.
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
        let file_id = win32::file_identity(&file).map_err(|_| denied())?;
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
            && win32::process_creation(self.process.0).is_ok_and(|value| value == self.created)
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
    if got == 0
        || pid == 0
        || win32::process_session(pid).map_err(|_| denied())?
            != win32::process_session(std::process::id()).map_err(|_| denied())?
    {
        return Err(denied());
    }
    // SAFETY: query limited process information + SYNCHRONIZE, no termination/write access.
    let process =
        OwnedHandle::new(unsafe { OpenProcess(0x0010_1000, 0, pid) }).map_err(|_| denied())?;
    let actual_image = win32::process_image(process.0).map_err(|_| denied())?;
    if win32::process_sid(process.0).map_err(|_| denied())?
        != win32::current_sid().map_err(|_| denied())?
        || actual_image != expect.path
    {
        return Err(denied());
    }
    let actual = OpenOptions::new()
        .read(true)
        .share_mode(1)
        .custom_flags(0x0020_0000)
        .open(&actual_image)
        .map_err(|_| denied())?;
    let meta = win32::file_info(&actual).map_err(|_| denied())?;
    if meta.directory
        || meta.reparse
        || win32::file_identity(&actual).map_err(|_| denied())? != expect.file_id
    {
        return Err(denied());
    }
    let created = win32::process_creation(process.0).map_err(|_| denied())?;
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
// One native operation owns its event and OVERLAPPED until terminal I/O.
// Idle waits include the stop and authenticated peer process events, not a poll.
fn operation(
    pipe: &OwnedHandle,
    deadline: Option<Instant>,
    stop: Option<Handle>,
    peer: Option<Handle>,
    cancelled: &impl Fn() -> bool,
    start: impl FnOnce(*mut Overlapped, *mut u32) -> i32,
) -> Result<u32> {
    if cancelled() || deadline.is_some_and(|d| Instant::now() >= d) {
        return Err(denied());
    }
    let event =
        OwnedHandle::new(unsafe { CreateEventW(null(), 1, 0, null()) }).map_err(|_| denied())?;
    let mut ov = Overlapped {
        internal: 0,
        internal_high: 0,
        offset: 0,
        offset_high: 0,
        event: event.0,
    };
    let mut count = 0;
    if start(&mut ov, &mut count) != 0 {
        // Even immediate overlapped completion obtains the transferred count
        // from the terminal receipt, not an asynchronous out-parameter.
        return if unsafe { GetOverlappedResult(pipe.0, &mut ov, &mut count, 1) } != 0 {
            Ok(count)
        } else {
            Err(denied())
        };
    }
    let code = errno();
    if code == 535 {
        return Ok(0);
    } // ConnectNamedPipe already connected
    if code != 997 {
        return Err(denied());
    } // ERROR_IO_PENDING
    let mut handles = vec![event.0];
    if let Some(stop) = stop {
        handles.push(stop);
    }
    if let Some(peer) = peer {
        handles.push(peer);
    }
    loop {
        let timeout = match deadline {
            None => u32::MAX,
            Some(end) => end
                .saturating_duration_since(Instant::now())
                .as_millis()
                .min(25) as u32,
        };
        let result =
            unsafe { WaitForMultipleObjects(handles.len() as u32, handles.as_ptr(), 0, timeout) };
        if result == 0 {
            if unsafe { GetOverlappedResult(pipe.0, &mut ov, &mut count, 1) } != 0 {
                return Ok(count);
            }
            return Err(denied());
        }
        if result == WAIT_TIMEOUT && !cancelled() && deadline.is_none_or(|d| Instant::now() < d) {
            continue;
        }
        // Cancel only our exact operation. Await its terminal status before
        // returning; the buffer/OVERLAPPED cannot outlive this stack frame.
        unsafe {
            CancelIoEx(pipe.0, &ov);
            GetOverlappedResult(pipe.0, &mut ov, &mut count, 1);
        }
        return Err(denied());
    }
}
fn connect_server(
    pipe: &OwnedHandle,
    deadline: Option<Instant>,
    stop: Option<Handle>,
    cancelled: impl Fn() -> bool,
) -> Result<()> {
    operation(pipe, deadline, stop, None, &cancelled, |ov, _| unsafe {
        ConnectNamedPipe(pipe.0, ov.cast())
    })
    .map(|_| ())
}
fn create_pipe_instance(name: &str, max_instances: u32, first: bool) -> Result<OwnedHandle> {
    let sid = win32::current_sid().map_err(|_| denied())?;
    let descriptor =
        win32::security_descriptor(OsStr::new(&format!("D:P(A;;GA;;;SY)(A;;GA;;;{sid})")))
            .map_err(|_| denied())?;
    let attrs = SecurityAttributes::new(descriptor.0, false);
    let open_mode = if first { 0x4008_0003 } else { 0x4000_0003 };
    // SAFETY: live descriptor and name. PIPE_ACCESS_DUPLEX (with FIRST_INSTANCE on first),
    // byte, WAIT, REJECT_REMOTE_CLIENTS; no inherited handle, overlapped I/O.
    let handle = unsafe {
        CreateNamedPipeW(
            wide(name).as_ptr(),
            open_mode,
            0x0000_0008,
            max_instances,
            8192,
            8192,
            0,
            &attrs,
        )
    };
    OwnedHandle::new(handle).map_err(|error| {
        if error.raw_os_error() == Some(231) {
            CatalogError::new("catalog-permit-busy", "local Catalog pipe instances busy")
        } else {
            denied()
        }
    })
}
#[cfg(test)]
pub(super) struct Server {
    name: String,
    pipe: Option<OwnedHandle>,
}
#[cfg(test)]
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
        connect_server(&pipe, Some(deadline), None, || stop.load(Ordering::Acquire))?;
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
    pub(super) fn accept(
        &mut self,
        expect: &VerifiedImage,
        stop: &win32::StopEvent,
    ) -> Result<Option<Channel>> {
        let pipe = match self.next.take() {
            Some(pipe) => pipe,
            None => match create_pipe_instance(&self.name, self.max_instances, false) {
                Ok(handle) => handle,
                Err(error) if error.code == "catalog-permit-busy" => return Ok(None),
                Err(error) => return Err(error),
            },
        };
        connect_server(&pipe, None, Some(stop.raw()), || false)?;
        // The expected local process is proved only after the connection.
        match peer(pipe.0, expect, true) {
            Ok(proof) => Ok(Some(Channel { pipe, proof })),
            Err(_) => Ok(None),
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
                    0x4011_0000,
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
        self.send_blob(&(payload.len() as u32).to_be_bytes(), 4, deadline, || false)?;
        self.send_blob(&payload, MAX_MESSAGE, deadline, || false)
    }
    pub(super) fn send_blob(
        &mut self,
        bytes: &[u8],
        max: usize,
        deadline: Instant,
        cancelled: impl Fn() -> bool,
    ) -> Result<()> {
        if bytes.len() > max {
            return Err(denied());
        }
        let mut offset = 0;
        while offset < bytes.len() {
            if cancelled() {
                return Err(denied());
            }
            self.check(deadline)?;
            let len = (bytes.len() - offset).min(8192);
            let written = operation(
                &self.pipe,
                Some(deadline),
                None,
                Some(self.proof.process.0),
                &cancelled,
                |overlapped, count| unsafe {
                    WriteFile(
                        self.pipe.0,
                        bytes[offset..].as_ptr().cast(),
                        len as u32,
                        count,
                        overlapped,
                    )
                },
            )?;
            if written == 0 || written as usize > len {
                return Err(denied());
            }
            offset += written as usize;
        }
        Ok(())
    }
    fn read_exact_wait(
        &mut self,
        bytes: &mut [u8],
        deadline: Option<Instant>,
        stop: Option<Handle>,
        cancelled: &impl Fn() -> bool,
    ) -> Result<()> {
        let mut offset = 0;
        while offset < bytes.len() {
            if cancelled() {
                return Err(denied());
            }
            let len = (bytes.len() - offset).min(8192);
            let n = operation(
                &self.pipe,
                deadline,
                stop,
                Some(self.proof.process.0),
                cancelled,
                |overlapped, count| unsafe {
                    ReadFile(
                        self.pipe.0,
                        bytes[offset..].as_mut_ptr().cast(),
                        len as u32,
                        count,
                        overlapped,
                    )
                },
            )?;
            if n == 0 || n as usize > len {
                return Err(denied());
            }
            offset += n as usize;
        }
        Ok(())
    }
    fn read_exact(
        &mut self,
        bytes: &mut [u8],
        deadline: Instant,
        cancelled: &impl Fn() -> bool,
    ) -> Result<()> {
        self.read_exact_wait(bytes, Some(deadline), None, cancelled)
    }
    #[cfg(not(feature = "workbench-validation"))]
    pub(super) fn receive_idle<T: DeserializeOwned>(
        &mut self,
        stop: &win32::StopEvent,
    ) -> Result<T> {
        // Only the first byte may wait indefinitely; incomplete control
        // headers/messages remain bounded and stop interrupts the wait.
        let mut size = [0u8; 4];
        self.read_exact_wait(&mut size[..1], None, Some(stop.raw()), &|| false)?;
        let deadline = Instant::now() + Duration::from_secs(2);
        self.read_exact_wait(&mut size[1..], Some(deadline), Some(stop.raw()), &|| false)?;
        let n = u32::from_be_bytes(size) as usize;
        if n == 0 || n > MAX_MESSAGE {
            return Err(denied());
        }
        let mut payload = vec![0; n];
        self.read_exact_wait(&mut payload, Some(deadline), Some(stop.raw()), &|| false)?;
        serde_json::from_slice(&payload).map_err(|_| denied())
    }
    pub(super) fn receive_blob(
        &mut self,
        size: usize,
        max: usize,
        deadline: Instant,
        cancelled: impl Fn() -> bool,
    ) -> Result<Vec<u8>> {
        if size > max {
            return Err(denied());
        }
        let mut payload = vec![0; size];
        self.read_exact(&mut payload, deadline, &cancelled)?;
        Ok(payload)
    }
    #[cfg(test)]
    pub(super) fn receive<T: DeserializeOwned>(&mut self, deadline: Instant) -> Result<T> {
        self.receive_if(deadline, || false)
    }
    pub(super) fn receive_if<T: DeserializeOwned>(
        &mut self,
        deadline: Instant,
        cancelled: impl Fn() -> bool,
    ) -> Result<T> {
        let mut size = [0u8; 4];
        self.read_exact(&mut size, deadline, &cancelled)?;
        let size = u32::from_be_bytes(size) as usize;
        if size == 0 || size > MAX_MESSAGE {
            return Err(denied());
        }
        let payload = self.receive_blob(size, MAX_MESSAGE, deadline, cancelled)?;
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
