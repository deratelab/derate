//! Native broker owns stdout, bounded queues and the entire child lifetime.
//! Only the child spawned by this launcher can be terminated on failed drain.
use super::{
    egress::Egress,
    native_child::NativeChild,
    runtime::{self, VerifiedRuntime},
    runtime_error,
    state::{self, Authorization, StateStore},
};
use crate::catalog_format::Result;
use std::{
    io::{self, BufRead, BufReader, Read, Write},
    sync::{
        atomic::{AtomicBool, Ordering},
        mpsc::{self, Receiver, SyncSender, TryRecvError, TrySendError},
        Arc,
    },
    thread,
    time::{Duration, Instant},
};
const MAX_FRAME: usize = 262144;
const QUEUE: usize = 8;
const POLL: Duration = Duration::from_millis(5);
fn deadline() -> Instant {
    Instant::now() + Duration::from_secs(2)
}
/// Preserve the C4 wire limit (JSON bytes excluding LF and optional CR).
/// Inbound malformed UTF-8/oversize is left to the C4 parser; a huge line is
/// drained into a bounded oversize sentinel. Child output is always strict,
/// since no incomplete or invalid frame may reach the real stdout fence.
fn read_frames<R: Read + Send + 'static>(
    reader: R,
    inbound: bool,
) -> (Receiver<Result<Vec<u8>>>, thread::JoinHandle<()>) {
    let (send, recv) = mpsc::sync_channel(QUEUE);
    let task = thread::spawn(move || {
        let mut reader = BufReader::new(reader);
        loop {
            let mut bytes = Vec::new();
            match (&mut reader)
                .take(MAX_FRAME as u64 + 2)
                .read_until(b'\n', &mut bytes)
            {
                Ok(0) => break,
                Ok(_) if bytes.last() == Some(&b'\n') => {
                    let body = bytes.len() - 1;
                    let count =
                        body.saturating_sub(usize::from(body > 0 && bytes[body - 1] == b'\r'));
                    if !inbound
                        && (count > MAX_FRAME
                            || body != count
                            || std::str::from_utf8(&bytes).is_err())
                    {
                        let _ = send.send(Err(state::error("managed-frame-invalid")));
                        break;
                    }
                    if send.send(Ok(bytes)).is_err() {
                        break;
                    }
                }
                Ok(_) if inbound => {
                    // Overlong line: discard remaining bytes until actual LF
                    // using BufRead's small internal buffer only. EOF without
                    // delimiter follows the C4 shutdown rule (no response).
                    let mut complete = false;
                    loop {
                        match reader.fill_buf() {
                            Ok(chunk) if !chunk.is_empty() => {
                                let n = chunk.iter().position(|b| *b == b'\n').map(|i| i + 1);
                                let used = n.unwrap_or(chunk.len());
                                reader.consume(used);
                                if n.is_some() {
                                    complete = true;
                                    break;
                                }
                            }
                            _ => break,
                        }
                    }
                    if !complete {
                        break;
                    }
                    let mut oversize = vec![b' '; MAX_FRAME + 1];
                    oversize.push(b'\n');
                    if send.send(Ok(oversize)).is_err() {
                        break;
                    }
                }
                _ => {
                    let _ = send.send(Err(state::error("managed-frame-invalid")));
                    break;
                }
            }
        }
    });
    (recv, task)
}
struct OwnedChild {
    child: NativeChild,
    input: Option<SyncSender<Vec<u8>>>,
    output: Option<Receiver<Result<Vec<u8>>>>,
    writer: Option<thread::JoinHandle<()>>,
    reader: Option<thread::JoinHandle<()>>,
    stderr: Option<thread::JoinHandle<()>>,
    closed: bool,
    stop: Arc<AtomicBool>,
}
impl OwnedChild {
    fn new(mut child: NativeChild) -> Result<Self> {
        let (Some(mut stdin), Some(stdout), Some(mut stderr)) =
            (child.stdin.take(), child.stdout.take(), child.stderr.take())
        else {
            // No authority is released while an owned child has no verified
            // terminal status, including this construction-error branch.
            let _ = child.terminate_owned();
            loop {
                if child.try_wait().ok().flatten().is_some() {
                    break;
                }
                thread::sleep(POLL);
            }
            return Err(state::error("managed-unavailable"));
        };
        let (input, rx) = mpsc::sync_channel::<Vec<u8>>(QUEUE);
        let stop = Arc::new(AtomicBool::new(false));
        let writer_stop = stop.clone();
        let writer = thread::spawn(move || {
            while let Ok(frame) = rx.recv() {
                if writer_stop.load(Ordering::Acquire) {
                    break;
                }
                if stdin.write_all(&frame).and_then(|_| stdin.flush()).is_err() {
                    break;
                }
            }
        });
        let (output, reader) = read_frames(stdout, false);
        // Do not relay child diagnostic paths, credentials, raw data or text to
        // MCP stdout. Drain stderr continuously in bounded storage only.
        let err = thread::spawn(move || {
            let mut buffer = [0u8; 4096];
            while stderr.read(&mut buffer).is_ok_and(|n| n > 0) {}
        });
        Ok(Self {
            child,
            input: Some(input),
            output: Some(output),
            writer: Some(writer),
            reader: Some(reader),
            stderr: Some(err),
            closed: false,
            stop,
        })
    }
    fn send(&self, frame: Vec<u8>) -> Result<()> {
        match self
            .input
            .as_ref()
            .ok_or_else(|| state::error("managed-unavailable"))?
            .try_send(frame)
        {
            Ok(()) => Ok(()),
            Err(TrySendError::Full(_)) => Err(state::error("managed-queue-full")),
            Err(TrySendError::Disconnected(_)) => Err(state::error("managed-unavailable")),
        }
    }
    fn output(&self) -> std::result::Result<Result<Vec<u8>>, TryRecvError> {
        self.output
            .as_ref()
            .ok_or(TryRecvError::Disconnected)?
            .try_recv()
    }
    fn close(&mut self) -> Result<()> {
        if self.closed {
            return Ok(());
        }
        self.stop.store(true, Ordering::Release);
        self.input.take();
        self.output.take();
        let end = Instant::now() + Duration::from_secs(2);
        let hard_end = end + Duration::from_secs(1);
        let mut forced = false;
        let cooperative = loop {
            match self.child.try_wait() {
                Ok(Some(status)) => break !forced && status == 0,
                _ => {
                    if Instant::now() >= end && !forced {
                        forced = true;
                        let _ = self.child.terminate_owned();
                    }
                    if Instant::now() >= hard_end {
                        // Pipe tasks cannot grant authority. Detach on uncertain
                        // native stop; NativeChild closes only its owned job and
                        // retains the durable receipt. The controller reports
                        // pending until independently proven retired.
                        self.writer.take();
                        self.reader.take();
                        self.stderr.take();
                        self.closed = true;
                        return Err(state::error("managed-child-stop-incomplete"));
                    }
                    thread::sleep(POLL);
                }
            }
        };
        // A failed kill or status probe must not release session ownership.
        // In that exceptional case the desktop reports disabled/pending until
        // the actual owned process can be reaped; do not fake completion.
        // Direct child was reaped before joining own pipe threads. This phase
        // never supplies a profile to Node, hence no arbitrary grandchildren.
        for task in [&mut self.writer, &mut self.reader, &mut self.stderr] {
            if let Some(task) = task.take() {
                let _ = task.join();
            }
        }
        self.child.finish()?;
        self.closed = true;
        if cooperative {
            Ok(())
        } else {
            Err(state::error("managed-child-stop-incomplete"))
        }
    }
}
impl Drop for OwnedChild {
    fn drop(&mut self) {
        let _ = self.close();
    }
}
fn same(store: &StateStore, expected: &Authorization) -> Result<()> {
    let snapshot = store.snapshot(Instant::now() + Duration::from_millis(100))?;
    if snapshot.authorization()? != *expected {
        return Err(state::error("managed-stale"));
    }
    Ok(())
}
pub(super) fn run() -> Result<()> {
    let identity = runtime::install_identity().map_err(runtime_error)?;
    let store = StateStore::open_default(&identity)?;
    let snapshot = store.snapshot(deadline())?;
    let expected = snapshot.authorization()?;
    let selected = snapshot
        .node
        .as_ref()
        .ok_or_else(|| state::error("managed-unavailable"))?;
    let runtime = VerifiedRuntime::resolve(selected).map_err(runtime_error)?;
    if runtime.identity() != identity {
        return Err(state::error("managed-unavailable"));
    }
    serve(&store, &runtime, expected)
}
/// Same native session implementation used by the isolated synthetic process
/// harness. The production entry only supplies a compiled-install runtime and
/// the fixed OS-known per-user protected state store.
pub(super) fn serve(
    store: &StateStore,
    runtime: &VerifiedRuntime,
    expected: Authorization,
) -> Result<()> {
    let lease = store.admit(&expected, deadline())?;
    let mut egress = Egress::stdout()?;
    let child = {
        let _admission = store.delivery_snapshot(&expected, deadline())?;
        NativeChild::spawn(runtime, lease.prepare_job()?)?
    };
    let mut child = OwnedChild::new(child)?;
    // Input can be idle indefinitely. The independent owner loop does not
    // block on external stdin; closing this dedicated console process ends the
    // detached reader. No authority or egress handle is owned by that reader.
    let (incoming, _stdin_reader) = read_frames(io::stdin(), true);
    let cancel = AtomicBool::new(false);
    let result = thread::scope(|scope| {
        struct Stop<'a>(&'a AtomicBool);
        impl Drop for Stop<'_> {
            fn drop(&mut self) {
                self.0.store(true, Ordering::Release);
            }
        }
        let _stop = Stop(&cancel);
        // Independent of client input, Node Worker, and final pipe backpressure.
        scope.spawn(|| {
            let mut refreshed = Instant::now();
            while !cancel.load(Ordering::Acquire) {
                if same(store, &expected).is_err() {
                    cancel.store(true, Ordering::Release);
                    break;
                }
                if refreshed.elapsed() >= Duration::from_secs(1) {
                    let _ = lease.refresh();
                    refreshed = Instant::now();
                }
                thread::sleep(Duration::from_millis(25));
            }
        });
        loop {
            if cancel.load(Ordering::Acquire) {
                return Err(state::error("managed-stale"));
            }
            same(store, &expected)?;
            match incoming.try_recv() {
                Ok(frame) => {
                    same(store, &expected)?;
                    child.send(frame?)?;
                }
                Err(TryRecvError::Disconnected) => return Ok(()),
                Err(TryRecvError::Empty) => {}
            }
            match child.output() {
                Ok(frame) => {
                    let frame = frame?;
                    egress.write_frame(&frame, store, &expected, deadline(), &cancel)?;
                }
                Err(TryRecvError::Disconnected) => return Err(state::error("managed-child-exit")),
                Err(TryRecvError::Empty) => {}
            }
            thread::sleep(POLL);
        }
    });
    cancel.store(true, Ordering::Release);
    // Close the final egress before releasing any session lifecycle proof.
    drop(egress);
    let stopped = child.close();
    drop(child);
    drop(lease);
    result.and(stopped)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn inbound_exact_and_overlimit_frames_preserve_c4_boundary_and_discard_partial_eof() {
        let mut input = vec![b'a'; MAX_FRAME];
        input.extend_from_slice(b"\r\n");
        input.extend(vec![b'b'; MAX_FRAME + 1]);
        input.push(b'\n');
        input.extend(vec![b'c'; MAX_FRAME + 100]);
        input.push(b'\n');
        input.extend_from_slice(b"{}\npartial");
        let (rx, t) = read_frames(std::io::Cursor::new(input), true);
        let exact = rx.recv().unwrap().unwrap();
        assert_eq!(exact.len(), MAX_FRAME + 2);
        assert!(exact.ends_with(b"\r\n"));
        assert_eq!(rx.recv().unwrap().unwrap().len(), MAX_FRAME + 2);
        assert_eq!(rx.recv().unwrap().unwrap().len(), MAX_FRAME + 2);
        assert_eq!(rx.recv().unwrap().unwrap(), b"{}\n");
        assert!(rx.recv().is_err());
        t.join().unwrap();
    }
    #[test]
    fn child_partial_frame_is_fatal_never_forwarded() {
        let (rx, t) = read_frames(std::io::Cursor::new(b"partial".to_vec()), false);
        assert!(rx.recv().unwrap().is_err());
        assert!(rx.recv().is_err());
        t.join().unwrap();
    }
}
