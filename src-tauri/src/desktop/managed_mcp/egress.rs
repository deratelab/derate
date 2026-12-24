//! Sole managed Windows client stdout writer. No asynchronous write queue is
//! permitted across the authorization barrier. Unsupported handles fail closed.
use super::state::{Authorization, StateStore};
use crate::catalog_format::{CatalogError, Result};
use std::{
    ffi::c_void,
    ptr::{null, null_mut},
    sync::atomic::{AtomicBool, Ordering},
    time::{Duration, Instant},
};

type Handle = *mut c_void;
const STD_OUTPUT_HANDLE: u32 = (-11i32) as u32;
const FILE_TYPE_PIPE: u32 = 3;
const PIPE_NOWAIT: u32 = 1;
const PIPE_TYPE_MESSAGE: u32 = 4;
const FILE_SYNCHRONOUS_IO_ALERT: u32 = 0x10;
const FILE_SYNCHRONOUS_IO_NONALERT: u32 = 0x20;
const FILE_MODE_INFORMATION: u32 = 16;
const CHUNK_BYTES: usize = 4096;
const MAX_FRAME_BYTES: usize = 262_144;

#[repr(C)]
struct IoStatusBlock {
    status_or_pointer: usize,
    information: usize,
}
#[link(name = "kernel32")]
extern "system" {
    fn GetStdHandle(which: u32) -> Handle;
    fn SetStdHandle(which: u32, handle: Handle) -> i32;
    fn GetFileType(handle: Handle) -> u32;
    fn GetNamedPipeInfo(
        handle: Handle,
        flags: *mut u32,
        output: *mut u32,
        input: *mut u32,
        max_instances: *mut u32,
    ) -> i32;
    fn SetNamedPipeHandleState(
        handle: Handle,
        mode: *const u32,
        max_count: *const u32,
        timeout: *const u32,
    ) -> i32;
    fn GetNamedPipeHandleStateW(
        handle: Handle,
        state: *mut u32,
        instances: *mut u32,
        max_count: *mut u32,
        timeout: *mut u32,
        username: *mut u16,
        max_len: u32,
    ) -> i32;
    fn WriteFile(
        handle: Handle,
        buffer: *const c_void,
        len: u32,
        written: *mut u32,
        overlapped: *mut c_void,
    ) -> i32;
    fn CloseHandle(handle: Handle) -> i32;
}
#[link(name = "ntdll")]
extern "system" {
    fn NtQueryInformationFile(
        handle: Handle,
        io: *mut IoStatusBlock,
        info: *mut c_void,
        size: u32,
        class: u32,
    ) -> i32;
}
fn unavailable() -> CatalogError {
    CatalogError::new(
        "managed-pipe-unavailable",
        "Managed output cannot be safely delivered",
    )
}
fn qualification_failure(_stage: &str, _detail: u64) -> CatalogError {
    #[cfg(test)]
    return CatalogError::new(
        "managed-pipe-unavailable",
        format!(
            "{_stage}; last_os={:?}; details={_detail:#x}",
            std::io::Error::last_os_error().raw_os_error()
        ),
    );
    #[cfg(not(test))]
    unavailable()
}
fn cancelled() -> CatalogError {
    CatalogError::new("cancelled", "Managed output authorization ended")
}
fn timed_out() -> CatalogError {
    CatalogError::new("timeout", "Managed output timed out")
}

/// The launcher transfers exclusive ownership of its inherited stdout to this
/// object. On any delivery fault (including a partial frame) it closes stdout;
/// no caller may attempt to append an error or complete the truncated frame.
pub(super) struct Egress {
    handle: Handle,
    committed: usize,
}
impl Egress {
    pub(super) fn stdout() -> Result<Self> {
        // SAFETY: launcher is the sole client stdout owner. Transfer its valid
        // inherited handle; no other code may use stdout after this point.
        let handle = unsafe { GetStdHandle(STD_OUTPUT_HANDLE) };
        if handle.is_null() || handle as isize == -1 {
            return Err(unavailable());
        }
        let mut output = Self {
            handle,
            committed: 0,
        };
        if let Err(error) = output.qualify() {
            output.close();
            return Err(error);
        }
        // Do not expose this handle to subsequent generic stdout calls. Child
        // Node is spawned with its own redirected stdout, never inherited.
        // SAFETY: clear the process standard stdout slot; the native handle is retained here.
        if unsafe { SetStdHandle(STD_OUTPUT_HANDLE, null_mut()) } == 0 {
            output.close();
            return Err(unavailable());
        }
        Ok(output)
    }
    fn qualify(&self) -> Result<()> {
        // SAFETY: live inherited standard handle. No write occurs in qualification.
        if unsafe { GetFileType(self.handle) } != FILE_TYPE_PIPE {
            return Err(qualification_failure("GetFileType", 0));
        }
        let mut flags = 0u32;
        // SAFETY: only the flags out pointer requested; live pipe.
        if unsafe { GetNamedPipeInfo(self.handle, &mut flags, null_mut(), null_mut(), null_mut()) }
            == 0
            || flags & PIPE_TYPE_MESSAGE != 0
        {
            return Err(qualification_failure(
                "GetNamedPipeInfo/type",
                u64::from(flags),
            ));
        }
        // A synchronous WriteFile with null OVERLAPPED is safe only on a
        // synchronous handle. Refuse inherited overlapped/unknown handles.
        let mut io = IoStatusBlock {
            status_or_pointer: 0,
            information: 0,
        };
        let mut mode = 0u32;
        // SAFETY: documented FileModeInformation layout is one ULONG; live
        // IO_STATUS_BLOCK and returned mode buffer. STATUS_SUCCESS only.
        let status = unsafe {
            NtQueryInformationFile(
                self.handle,
                &mut io,
                (&mut mode as *mut u32).cast(),
                4,
                FILE_MODE_INFORMATION,
            )
        };
        if status != 0
            || io.information != 4
            || mode & (FILE_SYNCHRONOUS_IO_ALERT | FILE_SYNCHRONOUS_IO_NONALERT) == 0
        {
            return Err(qualification_failure(
                "NtQueryInformationFile",
                (u64::from(status as u32) << 32)
                    | ((io.information as u64) << 16)
                    | u64::from(mode),
            ));
        }
        let mode = PIPE_NOWAIT;
        // SAFETY: valid byte pipe and initialized wait mode buffer.
        if unsafe { SetNamedPipeHandleState(self.handle, &mode, null(), null()) } == 0 {
            return Err(qualification_failure("SetNamedPipeHandleState", 0));
        }
        let mut state = 0u32;
        // SAFETY: live byte pipe and state out pointer; other optional pointers null.
        if unsafe {
            GetNamedPipeHandleStateW(
                self.handle,
                &mut state,
                null_mut(),
                null_mut(),
                null_mut(),
                null_mut(),
                0,
            )
        } == 0
            || state & PIPE_NOWAIT == 0
        {
            return Err(qualification_failure(
                "GetNamedPipeHandleStateW/mode",
                u64::from(state),
            ));
        }
        Ok(())
    }
    fn close(&mut self) {
        if !self.handle.is_null() {
            // SAFETY: ownership of the inherited handle was transferred to this
            // object and it is closed exactly once. No queued writes exist.
            unsafe {
                CloseHandle(self.handle);
            }
            self.handle = null_mut();
        }
    }
    pub(super) fn write_frame(
        &mut self,
        frame: &[u8],
        store: &StateStore,
        expected: &Authorization,
        deadline: Instant,
        cancel: &AtomicBool,
    ) -> Result<()> {
        if self.handle.is_null() {
            return Err(unavailable());
        }
        let outcome = self.write_checked(frame, store, expected, deadline, cancel, || true);
        if outcome.is_err() {
            self.close();
        }
        outcome
    }
    /// A denial before the first byte can be reported as a bounded control
    /// error; a partial frame must always close the inherited output.
    pub(super) fn write_request_frame(
        &mut self,
        frame: &[u8],
        store: &StateStore,
        expected: &Authorization,
        deadline: Instant,
        cancel: &AtomicBool,
        live: impl Fn() -> bool,
    ) -> Result<Option<&'static str>> {
        if self.handle.is_null() {
            return Err(unavailable());
        }
        let before = self.committed;
        match self.write_checked(frame, store, expected, deadline, cancel, live) {
            Ok(()) => Ok(None),
            Err(e) if self.committed == before => match e.code.as_str() {
                "managed-stale" | "cancelled" => Ok(Some("cancelled")),
                "query-unavailable" => Ok(Some("query-unavailable")),
                "timeout" => Ok(Some("timeout")),
                _ => {
                    self.close();
                    Err(e)
                }
            },
            Err(e) => {
                self.close();
                Err(e)
            }
        }
    }
    fn write_checked(
        &mut self,
        frame: &[u8],
        store: &StateStore,
        expected: &Authorization,
        deadline: Instant,
        cancel: &AtomicBool,
        live: impl Fn() -> bool,
    ) -> Result<()> {
        // A complete JSON-RPC line only, with a single final transport LF.
        if frame.len() < 2
            || frame.len() > MAX_FRAME_BYTES + 1
            || frame.last() != Some(&b'\n')
            || frame[..frame.len() - 1].contains(&b'\n')
            || !serde_json::from_slice::<serde_json::Value>(&frame[..frame.len() - 1])
                .is_ok_and(|v| v.is_object())
        {
            return Err(unavailable());
        }
        let mut offset = 0;
        while offset < frame.len() {
            if cancel.load(Ordering::Acquire) {
                return Err(cancelled());
            }
            if Instant::now() >= deadline {
                return Err(timed_out());
            }
            let n = {
                // Acquire the exact authority/epoch guard used by revoke.
                // Under it perform at most one proven nonblocking *actual*
                // OS write, never a stream enqueue or detached asynchronous IO.
                let _guard = store.delivery_snapshot(expected, deadline)?;
                if !live() {
                    return Err(super::state::error("query-unavailable"));
                }
                if cancel.load(Ordering::Acquire) {
                    return Err(cancelled());
                }
                if Instant::now() >= deadline {
                    return Err(timed_out());
                }
                let end = (offset + CHUNK_BYTES).min(frame.len());
                let slice = &frame[offset..end];
                let mut written = 0u32;
                // SAFETY: qualified synchronous byte-mode PIPE_NOWAIT handle,
                // bounded borrowed slice, initialized count, no OVERLAPPED.
                let ok = unsafe {
                    WriteFile(
                        self.handle,
                        slice.as_ptr().cast(),
                        slice.len() as u32,
                        &mut written,
                        null_mut(),
                    )
                };
                if ok == 0 || written as usize > slice.len() {
                    return Err(unavailable());
                }
                written as usize
            }; // authorization lock released before waiting or retrying
            offset += n;
            self.committed = self.committed.checked_add(n).ok_or_else(unavailable)?;
            if n == 0 {
                let remaining = deadline.saturating_duration_since(Instant::now());
                if remaining.is_zero() {
                    return Err(timed_out());
                }
                std::thread::sleep(Duration::from_millis(5).min(remaining));
            }
        }
        Ok(())
    }
    #[cfg(test)]
    fn committed(&self) -> usize {
        self.committed
    }
}
impl Drop for Egress {
    fn drop(&mut self) {
        self.close();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::{
        fs,
        io::Read,
        os::windows::io::AsRawHandle,
        path::{Path, PathBuf},
        process::{Child, Command, Stdio},
    };

    const CHILD: &str = "DERATE_MANAGED_EGRESS_TEST_UUID";
    const MODE: &str = "DERATE_MANAGED_EGRESS_TEST_MODE";
    const EPOCH: &str = "DERATE_MANAGED_EGRESS_TEST_EPOCH";
    const TEST: &str = "desktop::managed_mcp::egress::tests::stdout_child";
    const INSTALL: &str = "isolated-managed-egress-test";

    #[link(name = "kernel32")]
    extern "system" {
        fn PeekNamedPipe(
            pipe: Handle,
            buffer: *mut c_void,
            len: u32,
            read: *mut u32,
            available: *mut u32,
            remaining: *mut u32,
        ) -> i32;
    }
    fn deadline() -> Instant {
        Instant::now() + Duration::from_secs(6)
    }
    fn root(id: uuid::Uuid) -> PathBuf {
        std::env::temp_dir().join(format!("derate-managed-egress-{id}"))
    }
    fn wait(path: &Path) {
        let end = deadline();
        while !path.exists() {
            assert!(
                Instant::now() < end,
                "isolated egress writer did not signal"
            );
            std::thread::sleep(Duration::from_millis(5));
        }
    }
    struct Fixture {
        id: uuid::Uuid,
        path: PathBuf,
    }
    impl Fixture {
        fn new() -> Self {
            let id = uuid::Uuid::new_v4();
            let path = root(id);
            fs::create_dir(&path).unwrap();
            fs::create_dir(path.join("state")).unwrap();
            Self { id, path }
        }
        fn state(&self) -> StateStore {
            StateStore::test_initialize(&self.path.join("state"), INSTALL).unwrap()
        }
        fn start(&self, mode: &str, auth: &Authorization) -> Owned {
            Owned(
                Command::new(std::env::current_exe().unwrap())
                    .args(["--exact", TEST, "--nocapture"])
                    .env(CHILD, self.id.to_string())
                    .env(MODE, mode)
                    .env(EPOCH, auth.service_epoch.to_string())
                    .stdin(Stdio::null())
                    .stdout(Stdio::piped())
                    .stderr(Stdio::null())
                    .spawn()
                    .unwrap(),
            )
        }
    }
    impl Drop for Fixture {
        fn drop(&mut self) {
            let Ok(temp) = std::env::temp_dir().canonicalize() else {
                return;
            };
            let Ok(actual) = self.path.canonicalize() else {
                return;
            };
            let Ok(meta) = fs::symlink_metadata(&self.path) else {
                return;
            };
            if self.path == root(self.id)
                && actual.parent() == Some(temp.as_path())
                && meta.is_dir()
            {
                use std::os::windows::fs::MetadataExt;
                if meta.file_attributes() & 0x400 == 0 {
                    let _ = fs::remove_dir_all(actual);
                }
            }
        }
    }
    struct Owned(Child);
    impl Owned {
        fn join(&mut self) {
            let end = deadline();
            loop {
                if let Some(status) = self.0.try_wait().unwrap() {
                    assert!(status.success(), "{status}");
                    break;
                }
                assert!(Instant::now() < end, "managed stdout child failed to exit");
                std::thread::sleep(Duration::from_millis(5));
            }
        }
    }
    impl Drop for Owned {
        fn drop(&mut self) {
            if self.0.try_wait().ok().flatten().is_none() {
                let _ = self.0.kill();
                let _ = self.0.wait();
            }
        }
    }
    fn buffered(pipe: &std::process::ChildStdout) -> usize {
        let mut available = 0u32;
        // SAFETY: live parent-owned read end, no data consumed, valid count out pointer.
        assert_ne!(
            unsafe {
                PeekNamedPipe(
                    pipe.as_raw_handle(),
                    null_mut(),
                    0,
                    null_mut(),
                    &mut available,
                    null_mut(),
                )
            },
            0,
            "pipe query: {}",
            std::io::Error::last_os_error()
        );
        available as usize
    }
    fn frame(mode: &str) -> Vec<u8> {
        let mut bytes=serde_json::to_vec(&json!({"jsonrpc":"2.0","id":7,"result":{"synthetic":"Z".repeat(if mode=="large"{260_000}else{8})}})).unwrap();
        bytes.push(b'\n');
        bytes
    }
    #[test]
    fn stdout_child() {
        let Ok(raw) = std::env::var(CHILD) else {
            return;
        };
        let id = uuid::Uuid::parse_str(&raw).unwrap();
        let root = root(id);
        let mode = std::env::var(MODE).unwrap();
        assert!(["small", "large"].contains(&mode.as_str()));
        let expected = Authorization {
            service_epoch: std::env::var(EPOCH).unwrap().parse().unwrap(),
            catalog_epoch: None,
        };
        let state = StateStore::test_open(&root.join("state"), INSTALL).unwrap();
        fs::write(root.join("before-qualify"), b"ready").unwrap();
        wait(&root.join("qualify-go"));
        let mut egress = match Egress::stdout() {
            Ok(value) => value,
            Err(error) => {
                fs::write(root.join("qualification-error"), error.to_string()).unwrap();
                std::process::exit(0);
            }
        };
        fs::write(root.join("ready"), b"ready").unwrap();
        wait(&root.join("go"));
        let result = egress.write_frame(
            &frame(&mode),
            &state,
            &expected,
            deadline(),
            &AtomicBool::new(false),
        );
        let committed = egress.committed();
        drop(egress);
        fs::write(
            root.join("receipt"),
            serde_json::to_vec(&json!({
                "committed":committed,"ok":result.is_ok(),"code":result.err().map(|e|e.code)
            }))
            .unwrap(),
        )
        .unwrap();
        // The child test runner otherwise emits its epilogue to stdout even
        // though the managed transport now owns/closed it.
        std::process::exit(0);
    }
    fn drain_harness_prefix(fixture: &Fixture, child: &mut Owned) {
        wait(&fixture.path.join("before-qualify"));
        let pipe = child.0.stdout.as_mut().unwrap();
        let n = buffered(pipe);
        if n > 0 {
            let mut harness = vec![0; n];
            pipe.read_exact(&mut harness).unwrap();
        }
        assert_eq!(buffered(pipe), 0);
        fs::write(fixture.path.join("qualify-go"), b"go").unwrap();
        let end = deadline();
        while !fixture.path.join("ready").exists() {
            if fixture.path.join("qualification-error").exists() {
                panic!(
                    "actual empty inherited stdio pipe unsupported: {}",
                    fs::read_to_string(fixture.path.join("qualification-error")).unwrap()
                );
            }
            assert!(Instant::now() < end, "egress child qualification timed out");
            std::thread::sleep(Duration::from_millis(5));
        }
        assert_eq!(buffered(child.0.stdout.as_ref().unwrap()), 0);
    }
    #[test]
    fn actual_synchronous_sta_stdout_delivers_complete_authorized_frame() {
        let fixture = Fixture::new();
        let state = fixture.state();
        let auth = state
            .test_enable(&std::env::current_exe().unwrap(), deadline())
            .unwrap();
        let mut child = fixture.start("small", &auth);
        drain_harness_prefix(&fixture, &mut child);
        fs::write(fixture.path.join("go"), b"go").unwrap();
        child.join();
        let mut actual = Vec::new();
        child
            .0
            .stdout
            .as_mut()
            .unwrap()
            .read_to_end(&mut actual)
            .unwrap();
        assert_eq!(actual, frame("small"));
        let receipt: serde_json::Value =
            serde_json::from_slice(&fs::read(fixture.path.join("receipt")).unwrap()).unwrap();
        assert_eq!(receipt["ok"], true);
        assert_eq!(receipt["committed"], actual.len());
    }
    #[test]
    fn real_client_backpressure_revoke_prevents_any_additional_byte_and_prevents_old_epoch_reopen()
    {
        let fixture = Fixture::new();
        let state = fixture.state();
        let auth = state
            .test_enable(&std::env::current_exe().unwrap(), deadline())
            .unwrap();
        let mut child = fixture.start("large", &auth);
        drain_harness_prefix(&fixture, &mut child);
        fs::write(fixture.path.join("go"), b"go").unwrap();
        // Actual client stops reading. Wait for a stable nonempty kernel pipe
        // buffer shorter than the complete frame: a partially delivered frame.
        let end = deadline();
        let mut previous = 0usize;
        let mut stable = 0;
        while stable < 5 {
            let n = buffered(child.0.stdout.as_ref().unwrap());
            if n > 0 && n == previous {
                stable += 1
            } else {
                stable = 0;
            }
            previous = n;
            assert!(
                n < frame("large").len(),
                "fixture did not create backpressure"
            );
            assert!(Instant::now() < end, "no pipe backpressure");
            std::thread::sleep(Duration::from_millis(10));
        }
        assert!(previous > 0);
        let before = Instant::now();
        let _drained = state.disable(deadline()).unwrap();
        assert!(
            before.elapsed() < Duration::from_secs(2),
            "revoke waited on blocked stdout"
        );
        assert!(!state.snapshot(deadline()).unwrap().enabled);
        let boundary = buffered(child.0.stdout.as_ref().unwrap());
        assert_eq!(
            boundary, previous,
            "new bytes while saturated during revoke"
        );
        // Immediately re-enable: old service epoch must remain invalid even
        // after authority is available to a newly admitted process.
        let new = state
            .test_enable(&std::env::current_exe().unwrap(), deadline())
            .unwrap();
        assert_ne!(auth.service_epoch, new.service_epoch);
        let pipe = child.0.stdout.as_mut().unwrap();
        let mut already = vec![0; boundary];
        pipe.read_exact(&mut already).unwrap();
        child.join();
        let mut late = Vec::new();
        child
            .0
            .stdout
            .as_mut()
            .unwrap()
            .read_to_end(&mut late)
            .unwrap();
        assert!(
            late.is_empty(),
            "stale bytes reached actual client after revoke"
        );
        assert_eq!(already, frame("large")[..boundary]);
        assert_ne!(already.last(), Some(&b'\n'));
        let receipt: serde_json::Value =
            serde_json::from_slice(&fs::read(fixture.path.join("receipt")).unwrap()).unwrap();
        assert_eq!(receipt["ok"], false);
        assert_eq!(receipt["committed"], boundary);
    }
}
