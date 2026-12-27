//! Sole managed client stdout writer. Authorization is checked on admission,
//! with one bounded whole-frame delivery fence, never a database lock. Both synchronous and
//! overlapped inherited byte pipes are supported; a cancelled ambiguous write
//! closes the stream instead of promising an unobservable zero-byte result.
use super::state::{Authorization, StateStore};
use super::{ManagedMcpError, Result};
use std::{
    ffi::c_void,
    os::windows::io::AsRawHandle,
    ptr::{null, null_mut},
    sync::{
        atomic::{AtomicBool, Ordering},
        mpsc, Arc,
    },
    thread,
    time::{Duration, Instant},
};

type Handle = *mut c_void;
const STD_OUTPUT_HANDLE: u32 = (-11i32) as u32;
const FILE_TYPE_PIPE: u32 = 3;
const PIPE_TYPE_MESSAGE: u32 = 4;
const ERROR_IO_PENDING: i32 = 997;
const MAX_FRAME_BYTES: usize = 262_144;
// Windows can expose an entire pending WriteFile to PeekNamedPipe even
// beyond the pipe quota. Bound each submission so a stalled client cannot
// queue the rest of a large frame before cancellation.
const WRITE_CHUNK_BYTES: usize = 4096;
// Only used while a frame is actually in flight. The launcher should wake
// this owner on its shared stop/epoch notification; no idle polling occurs.
const CANCEL_SAMPLE: Duration = Duration::from_millis(25);
const TERMINAL_GRACE: Duration = Duration::from_secs(1);

use crate::desktop::win32::pipe::{CancelIoEx, CreateEventW, GetOverlappedResult, WriteFile};
use crate::desktop::win32::{Overlapped, OwnedHandle as OwnedOutput};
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
    fn CancelSynchronousIo(thread: Handle) -> i32;
}

fn unavailable() -> ManagedMcpError {
    ManagedMcpError::new(
        "managed-pipe-unavailable",
        "Managed output cannot be safely delivered",
    )
}
fn cancelled() -> ManagedMcpError {
    ManagedMcpError::new("cancelled", "Managed output authorization ended")
}
fn timed_out() -> ManagedMcpError {
    ManagedMcpError::new("timeout", "Managed output timed out")
}

#[derive(Default)]
struct WriteReceipt {
    completed_bytes: usize,
    // Failed/cancelled WriteFile may have transferred an unreported prefix.
    uncertain: bool,
    complete: bool,
}

/// No shared stdout writer, no database transaction during delivery. An
/// OVERLAPPED is valid for the life of each call; synchronous inherited pipes
/// can block the dedicated worker, not the cancelling owner.
fn write_owned(output: Arc<OwnedOutput>, bytes: Vec<u8>, stop: Arc<AtomicBool>) -> WriteReceipt {
    let mut receipt = WriteReceipt::default();
    while receipt.completed_bytes < bytes.len() {
        if stop.load(Ordering::Acquire) {
            return receipt;
        }
        // SAFETY: unnamed event is private to this write and owns no authority.
        let raw_event = unsafe { CreateEventW(null(), 1, 0, null()) };
        if raw_event.is_null() {
            return receipt;
        }
        let event = OwnedOutput(raw_event);
        let mut overlapped = Overlapped {
            internal: 0,
            internal_high: 0,
            offset: 0,
            offset_high: 0,
            event: event.0,
        };
        let mut written = 0u32;
        let remaining = &bytes[receipt.completed_bytes..];
        let chunk = &remaining[..remaining.len().min(WRITE_CHUNK_BYTES)];
        // SAFETY: bounded frame memory and its OVERLAPPED remain alive until
        // the synchronous call or GetOverlappedResult reports terminal status.
        let mut ok = unsafe {
            WriteFile(
                output.0,
                chunk.as_ptr().cast(),
                chunk.len() as u32,
                &mut written,
                &mut overlapped,
            )
        };
        if ok == 0 && std::io::Error::last_os_error().raw_os_error() == Some(ERROR_IO_PENDING) {
            // Standard asynchronous pipe completion, cancellable by CancelIoEx.
            ok = unsafe { GetOverlappedResult(output.0, &mut overlapped, &mut written, 1) };
        }
        if ok == 0 || written == 0 || written as usize > chunk.len() {
            receipt.uncertain = true;
            return receipt;
        }
        receipt.completed_bytes += written as usize;
    }
    receipt.complete = true;
    receipt
}

pub(super) struct Egress {
    handle: Option<Arc<OwnedOutput>>,
    committed: usize,
    faulted: bool,
}
impl Egress {
    pub(super) fn stdout() -> Result<Self> {
        // SAFETY: the launcher is the exclusive inherited stdout owner.
        let handle = unsafe { GetStdHandle(STD_OUTPUT_HANDLE) };
        if handle.is_null() || handle as isize == -1 {
            return Err(unavailable());
        }
        let output = Self {
            handle: Some(Arc::new(OwnedOutput(handle))),
            committed: 0,
            faulted: false,
        };
        let mut flags = 0u32;
        // SAFETY: valid pipe and flags out pointer. No undocumented file-mode
        // query and no changes to the owner's inherited wait mode.
        if unsafe { GetFileType(handle) } != FILE_TYPE_PIPE
            || unsafe { GetNamedPipeInfo(handle, &mut flags, null_mut(), null_mut(), null_mut()) }
                == 0
            || flags & PIPE_TYPE_MESSAGE != 0
            || unsafe { SetStdHandle(STD_OUTPUT_HANDLE, null_mut()) } == 0
        {
            return Err(unavailable());
        }
        Ok(output)
    }
    fn close(&mut self) {
        self.handle.take();
    }
    pub(super) fn write_frame(
        &mut self,
        frame: &[u8],
        store: &StateStore,
        expected: &Authorization,
        deadline: Instant,
        cancel: &AtomicBool,
    ) -> Result<()> {
        let outcome = self.write_checked(frame, store, expected, deadline, cancel, || true);
        if outcome.is_err() {
            self.close();
        }
        outcome
    }
    /// An observable denial before any OS write was started can send a bounded
    /// control error. An uncertain or partial write always closes stdout.
    pub(super) fn write_request_frame(
        &mut self,
        frame: &[u8],
        store: &StateStore,
        expected: &Authorization,
        deadline: Instant,
        cancel: &AtomicBool,
        live: impl Fn() -> bool,
    ) -> Result<Option<&'static str>> {
        let before = self.committed;
        match self.write_checked(frame, store, expected, deadline, cancel, live) {
            Ok(()) => Ok(None),
            Err(e) if self.committed == before && !self.faulted => match e.code.as_str() {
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
        if frame.len() < 2
            || frame.len() > MAX_FRAME_BYTES + 1
            || frame.last() != Some(&b'\n')
            || frame[..frame.len() - 1].contains(&b'\n')
            || !serde_json::from_slice::<serde_json::Value>(&frame[..frame.len() - 1])
                .is_ok_and(|v| v.is_object())
        {
            return Err(unavailable());
        }
        let output = self.handle.as_ref().ok_or_else(unavailable)?.clone();
        // A whole-frame guard linearizes delivery against a grant change.
        // The maximum wait is bounded even if a caller supplied a long RPC
        // deadline; a revoke cannot be reported complete with an in-flight
        // old frame. Never hold a read slot or writer connection here.
        let deadline = deadline.min(Instant::now() + Duration::from_millis(1500));
        let _authority = store.delivery_snapshot(expected, deadline)?;
        let check = || -> Result<()> {
            if cancel.load(Ordering::Acquire) {
                return Err(cancelled());
            }
            if Instant::now() >= deadline {
                return Err(timed_out());
            }
            if !live() {
                return Err(super::state::error("query-unavailable"));
            }
            Ok(())
        };
        // Only one authority check per frame. A bounded local cancellation
        // check never reopens ACL/state or revalidates individual chunks.
        check()?;
        let stop = Arc::new(AtomicBool::new(false));
        let worker_stop = stop.clone();
        let worker_output = output.clone();
        let bytes = frame.to_vec();
        let (send, receive) = mpsc::sync_channel(1);
        let worker = thread::Builder::new()
            .name("managed-output".to_owned())
            .spawn(move || {
                let receipt = write_owned(worker_output, bytes, worker_stop);
                let _ = send.send(receipt);
            })
            .map_err(|_| unavailable())?;
        let mut denial = None;
        let mut terminal = None;
        let receipt = loop {
            let wait = match terminal {
                Some(end) => end,
                None => deadline,
            };
            let remaining = wait.saturating_duration_since(Instant::now());
            let delay = CANCEL_SAMPLE.min(remaining);
            match receive.recv_timeout(delay) {
                Ok(receipt) => break receipt,
                Err(mpsc::RecvTimeoutError::Disconnected) => {
                    self.faulted = true;
                    let _ = worker.join();
                    return Err(unavailable());
                }
                Err(mpsc::RecvTimeoutError::Timeout) => {}
            }
            if denial.is_none() {
                if let Err(error) = check() {
                    denial = Some(error);
                    stop.store(true, Ordering::Release);
                    terminal = Some(Instant::now() + TERMINAL_GRACE);
                }
            }
            if denial.is_some() {
                // SAFETY: this exact worker and pipe are still owned. Cancel
                // both synchronous and overlapped I/O (one may be absent).
                // A retry covers cancellation racing with WriteFile entry.
                unsafe {
                    CancelSynchronousIo(worker.as_raw_handle());
                    CancelIoEx(output.0, null());
                }
                if terminal.is_some_and(|end| Instant::now() >= end) {
                    // This is a dedicated console launcher. It cannot safely
                    // report the operation retired while the OS still owns
                    // an uncertain write. Its actual process exit is the
                    // emergency terminal proof; durable Job receipts remain.
                    #[cfg(not(test))]
                    std::process::exit(1);
                    #[cfg(test)]
                    panic!("native output cancellation failed to reach terminal status");
                }
            }
        };
        // Receipt follows native completion, so these handles and frame
        // storage can now be released. A completed prefix is never reclaimed.
        if worker.join().is_err() {
            self.faulted = true;
            return Err(unavailable());
        }
        self.committed = self
            .committed
            .checked_add(receipt.completed_bytes)
            .ok_or_else(unavailable)?;
        self.faulted |= receipt.uncertain;
        if let Some(error) = denial {
            return Err(error);
        }
        if !receipt.complete {
            return Err(unavailable());
        }
        Ok(())
    }
    #[cfg(test)]
    fn committed(&self) -> usize {
        self.committed
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::{
        fs,
        io::Read,
        os::windows::io::{AsRawHandle, FromRawHandle},
        path::{Path, PathBuf},
        process::{Child, Command, Stdio},
    };

    use crate::desktop::win32::pipe::{
        ConnectNamedPipe, CreateFileW, CreateNamedPipeW, PeekNamedPipe,
    };
    const CHILD: &str = "DERATE_MANAGED_EGRESS_TEST_UUID";
    const MODE: &str = "DERATE_MANAGED_EGRESS_TEST_MODE";
    const EPOCH: &str = "DERATE_MANAGED_EGRESS_TEST_EPOCH";
    const TEST: &str = "desktop::managed_mcp::egress::tests::stdout_child";
    const INSTALL: &str = "isolated-managed-egress-test";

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
            self.start_with_stdout(mode, auth, Stdio::piped())
        }
        fn start_with_stdout(&self, mode: &str, auth: &Authorization, stdout: Stdio) -> Owned {
            Owned(
                Command::new(std::env::current_exe().unwrap())
                    .args(["--exact", TEST, "--nocapture"])
                    .env(CHILD, self.id.to_string())
                    .env(MODE, mode)
                    .env(EPOCH, auth.service_epoch.to_string())
                    .stdin(Stdio::null())
                    .stdout(stdout)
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
    fn buffered(pipe: &impl AsRawHandle) -> usize {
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
        let uncertain = egress.faulted;
        drop(egress);
        fs::write(
            root.join("receipt"),
            serde_json::to_vec(&json!({
                "committed":committed,"uncertain":uncertain,"ok":result.is_ok(),"code":result.err().map(|e|e.code)
            }))
            .unwrap(),
        )
        .unwrap();
        // The child test runner otherwise emits its epilogue to stdout even
        // though the managed transport now owns/closed it.
        std::process::exit(0);
    }
    fn drain_harness_prefix(fixture: &Fixture, child: &mut Owned) {
        qualify_pipe(fixture, child.0.stdout.as_mut().unwrap());
    }
    fn qualify_pipe(fixture: &Fixture, pipe: &mut (impl Read + AsRawHandle)) {
        wait(&fixture.path.join("before-qualify"));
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
        assert_eq!(buffered(pipe), 0);
    }

    fn overlapped_pipe() -> (fs::File, fs::File) {
        let name = crate::desktop::win32::wide(std::ffi::OsStr::new(&format!(
            r"\\.\pipe\derate-overlapped-egress-test-{}",
            uuid::Uuid::new_v4().simple()
        )));
        // SAFETY: private random local test pipe; synchronous server reads,
        // asynchronous client writes. The returned handles are uniquely owned.
        let server =
            unsafe { CreateNamedPipeW(name.as_ptr(), 0x0008_0001, 8, 1, 8192, 8192, 0, null()) };
        assert!(!server.is_null() && server as isize != -1);
        let reader = unsafe { fs::File::from_raw_handle(server) };
        let client = unsafe {
            CreateFileW(
                name.as_ptr(),
                0x4000_0000,
                0,
                null(),
                3,
                0x4000_0000,
                null_mut(),
            )
        };
        assert!(!client.is_null() && client as isize != -1);
        let writer = unsafe { fs::File::from_raw_handle(client) };
        let connected = unsafe { ConnectNamedPipe(server, null_mut()) };
        assert!(connected != 0 || std::io::Error::last_os_error().raw_os_error() == Some(535));
        (reader, writer)
    }

    #[test]
    fn explicit_overlapped_inherited_stdout_delivers_and_cancels() {
        for mode in ["small", "large"] {
            let fixture = Fixture::new();
            let state = fixture.state();
            let auth = state
                .test_enable(&std::env::current_exe().unwrap(), deadline())
                .unwrap();
            let (mut reader, writer) = overlapped_pipe();
            let mut child = fixture.start_with_stdout(mode, &auth, Stdio::from(writer));
            qualify_pipe(&fixture, &mut reader);
            fs::write(fixture.path.join("go"), b"go").unwrap();
            if mode == "large" {
                let end = deadline();
                while buffered(&reader) == 0 {
                    assert!(Instant::now() < end, "overlapped write never started");
                    std::thread::sleep(Duration::from_millis(5));
                }
                // No reader progress until the cancelled operation reaches
                // terminal status. The already admitted prefix is observable.
                let _ = state.disable(deadline()).unwrap();
            }
            child.join();
            let mut actual = Vec::new();
            reader.read_to_end(&mut actual).unwrap();
            let receipt: serde_json::Value =
                serde_json::from_slice(&fs::read(fixture.path.join("receipt")).unwrap()).unwrap();
            if mode == "small" {
                assert_eq!(actual, frame(mode));
                assert_eq!(receipt["ok"], true);
            } else {
                assert_eq!(receipt["ok"], false);
                assert!(actual.len() < frame(mode).len());
                assert_eq!(actual, frame(mode)[..actual.len()]);
                assert_ne!(actual.last(), Some(&b'\n'));
            }
        }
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
        let expected = frame("large");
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
            assert!(n < expected.len(), "fixture did not create backpressure");
            assert!(Instant::now() < end, "no pipe backpressure");
            std::thread::sleep(Duration::from_millis(10));
        }
        assert!(previous > WRITE_CHUNK_BYTES);
        assert!(!fixture.path.join("receipt").exists());
        let before = Instant::now();
        let _drained = state.disable(deadline()).unwrap();
        assert!(
            before.elapsed() < Duration::from_secs(2),
            "revoke waited on blocked stdout"
        );
        assert!(!state.snapshot(deadline()).unwrap().enabled);
        // Peek includes the one pending write. Cancellation removes that
        // submission; every earlier completed chunk must remain intact.
        let boundary = previous - WRITE_CHUNK_BYTES;
        assert_eq!(
            buffered(child.0.stdout.as_ref().unwrap()),
            boundary,
            "unexpected pipe contents after revoke"
        );
        // Immediately re-enable: old service epoch must remain invalid even
        // after authority is available to a newly admitted process.
        let new = state
            .test_enable(&std::env::current_exe().unwrap(), deadline())
            .unwrap();
        assert_ne!(auth.service_epoch, new.service_epoch);
        assert!(state.delivery_snapshot(&auth, deadline()).is_err());
        assert!(state.delivery_snapshot(&new, deadline()).is_ok());
        // Do not drain the saturated pipe before the native writer reports
        // terminal cancellation; already submitted bytes cannot be recalled.
        child.join();
        let pipe = child.0.stdout.as_mut().unwrap();
        let mut already = vec![0; boundary];
        pipe.read_exact(&mut already).unwrap();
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
        assert_eq!(already, expected[..boundary]);
        assert_ne!(already.last(), Some(&b'\n'));
        let receipt: serde_json::Value =
            serde_json::from_slice(&fs::read(fixture.path.join("receipt")).unwrap()).unwrap();
        assert_eq!(receipt["ok"], false);
        assert_eq!(receipt["committed"], boundary);
        assert_eq!(receipt["uncertain"], true);
    }
}
