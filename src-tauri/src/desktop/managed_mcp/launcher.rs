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
use base64::{engine::general_purpose::STANDARD, Engine};
use serde::Deserialize;
use serde_json::{json, Value};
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
type TimedFrame = Result<(Vec<u8>, Instant)>;
const MAX_FRAME: usize = 262144;
const QUEUE: usize = 8;
const MAX_CHILD_FRAME: usize = 512 * 1024 + 9216;
const MAX_SIDE_FRAME: usize = 4 * 1024 * 1024 + 9216;
const POLL: Duration = Duration::from_millis(5);
fn deadline() -> Instant {
    Instant::now() + Duration::from_secs(2)
}
/// Preserve the MCP stdio wire limit (JSON bytes excluding LF and optional CR).
/// Inbound malformed UTF-8/oversize is left to the MCP stdio parser; a huge line is
/// drained into a bounded oversize sentinel. Child output is always strict,
/// since no incomplete or invalid frame may reach the real stdout fence.
fn read_frames<R: Read + Send + 'static>(
    reader: R,
    inbound: bool,
) -> (Receiver<TimedFrame>, thread::JoinHandle<()>) {
    let (send, recv) = mpsc::sync_channel(QUEUE);
    let task = thread::spawn(move || {
        let mut reader = BufReader::new(reader);
        loop {
            let mut bytes = Vec::new();
            let max = if inbound { MAX_FRAME } else { MAX_CHILD_FRAME };
            match (&mut reader)
                .take(max as u64 + 2)
                .read_until(b'\n', &mut bytes)
            {
                Ok(0) => break,
                Ok(_) if bytes.last() == Some(&b'\n') => {
                    let body = bytes.len() - 1;
                    let count =
                        body.saturating_sub(usize::from(body > 0 && bytes[body - 1] == b'\r'));
                    if !inbound
                        && (count > max || body != count || std::str::from_utf8(&bytes).is_err())
                    {
                        let _ = send.send(Err(state::error("managed-frame-invalid")));
                        break;
                    }
                    if send.send(Ok((bytes, Instant::now()))).is_err() {
                        break;
                    }
                }
                Ok(_) if inbound => {
                    // Overlong line: discard remaining bytes until actual LF
                    // using BufRead's small internal buffer only. EOF without
                    // delimiter follows the MCP stdio shutdown rule (no response).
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
                    if send.send(Ok((oversize, Instant::now()))).is_err() {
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
#[derive(Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "kebab-case",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
enum ChildEnvelope {
    ClientRpc {
        frame: String,
        operation_token: u64,
    },
    CatalogRead {
        operation_token: u64,
        request_id: u64,
        rpc_id: Value,
        request: Value,
        remaining_ms: u64,
    },
    CatalogCancel {
        operation_token: u64,
        request_id: u64,
        rpc_id: Value,
    },
    RequestSettled {
        operation_token: u64,
        rpc_id: Value,
    },
}
fn canonical_id(id: &Value) -> Option<Value> {
    if let Some(value) = id.as_str().filter(|s| s.len() <= 1024) {
        return Some(json!(value));
    }
    id.as_f64()
        .filter(|n| n.is_finite() && n.fract() == 0.0 && n.abs() <= 9007199254740991.0)
        .map(|n| json!(n as i64))
}
fn rpc_id(id: &Value) -> bool {
    canonical_id(id).is_some()
}
fn wrapped(frame: &[u8], token: u64) -> Result<Vec<u8>> {
    if frame.len() > MAX_FRAME + 2 || frame.last() != Some(&b'\n') {
        return Err(state::error("managed-frame-invalid"));
    }
    encoded(json!({"kind":"client-rpc","frame":STANDARD.encode(frame),"operationToken":token}))
}
fn encoded(value: Value) -> Result<Vec<u8>> {
    let mut bytes = serde_json::to_vec(&value)?;
    if bytes.len() > MAX_SIDE_FRAME {
        return Err(state::error("managed-frame-invalid"));
    }
    bytes.push(b'\n');
    Ok(bytes)
}
fn unwrapped(frame: &str) -> Result<Vec<u8>> {
    if frame.len() > (MAX_FRAME + 2).div_ceil(3) * 4 {
        return Err(state::error("managed-frame-invalid"));
    }
    let bytes = STANDARD
        .decode(frame)
        .map_err(|_| state::error("managed-frame-invalid"))?;
    if bytes.len() > MAX_FRAME + 1
        || bytes.last() != Some(&b'\n')
        || bytes[..bytes.len() - 1].contains(&b'\n')
        || STANDARD.encode(&bytes) != frame
    {
        return Err(state::error("managed-frame-invalid"));
    }
    Ok(bytes)
}
struct Pending {
    token: u64,
    id: Option<Value>,
    end: Instant,
    tool: Option<String>,
    catalog_allowed: bool,
    // Native alone records which public request consumed Catalog data.
    // Pure requests retain service epoch only.
    #[cfg(test)]
    produced: Option<(
        Authorization,
        super::active::Host,
        Instant,
        std::path::PathBuf,
    )>,
    #[cfg(test)]
    active_started: bool,
    #[cfg(test)]
    post_done: bool,
    #[cfg(test)]
    revoke_sent: bool,
}
fn safe_error(record: &Pending, original: &Value, code: &str) -> Result<Vec<u8>> {
    let id = record.id.clone().unwrap_or(Value::Null);
    let value = if let Some(tool) = &record.tool {
        let description = match code {
            "timeout" => "The read-only request timed out. Retry with a smaller scope.",
            "query-unavailable" => "The local Catalog reader or profile is unavailable.",
            _ => "The read-only request was cancelled.",
        };
        let mut result = json!({"isError":true,"content":[{"type":"text","text":description}],"structuredContent":{"schemaVersion":"derate.mcp/1.0","authority":"read-only","grantsLocalTrust":false,"automaticRecommendationAllowed":false,"tool":tool,"error":{"code":code}}});
        if original["result"]["resultType"] == "complete" {
            result["resultType"] = json!("complete");
        }
        json!({"jsonrpc":"2.0","id":id,"result":result})
    } else {
        json!({"jsonrpc":"2.0","id":id,"error":{"code":-32000,"message":code}})
    };
    let mut bytes = serde_json::to_vec(&value)?;
    bytes.push(b'\n');
    Ok(bytes)
}
#[cfg(test)]
struct Job {
    id: u64,
    token: u64,
    rpc: Value,
    auth: Authorization,
    end: Instant,
    profile: std::path::PathBuf,
    cancel: Arc<AtomicBool>,
    rx: Receiver<Result<(super::active::Host, Vec<Value>)>>,
}
#[cfg(test)]
impl Drop for Job {
    fn drop(&mut self) {
        self.cancel.store(true, Ordering::Release);
    }
}
struct ChildInput {
    bytes: Vec<u8>,
    written: Option<SyncSender<()>>,
}
struct OwnedChild {
    child: NativeChild,
    input: Option<SyncSender<ChildInput>>,
    output: Option<Receiver<TimedFrame>>,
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
            let end = Instant::now() + Duration::from_secs(1);
            while Instant::now() < end {
                if child.try_wait().ok().flatten().is_some() {
                    break;
                }
                thread::sleep(POLL);
            }
            return Err(state::error("managed-unavailable"));
        };
        let (input, rx) = mpsc::sync_channel::<ChildInput>(QUEUE);
        let stop = Arc::new(AtomicBool::new(false));
        let writer_stop = stop.clone();
        let writer = thread::spawn(move || {
            while let Ok(frame) = rx.recv() {
                if writer_stop.load(Ordering::Acquire) {
                    break;
                }
                if stdin
                    .write_all(&frame.bytes)
                    .and_then(|_| stdin.flush())
                    .is_err()
                {
                    break;
                }
                if let Some(ack) = frame.written {
                    let _ = ack.send(());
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
            .try_send(ChildInput {
                bytes: frame,
                written: None,
            }) {
            Ok(()) => Ok(()),
            Err(TrySendError::Full(_)) => Err(state::error("managed-queue-full")),
            Err(TrySendError::Disconnected(_)) => Err(state::error("managed-unavailable")),
        }
    }
    #[cfg(test)]
    fn send_bounded(&self, frame: Vec<u8>, deadline: Instant, cancel: &AtomicBool) -> Result<()> {
        let tx = self
            .input
            .as_ref()
            .ok_or_else(|| state::error("managed-unavailable"))?;
        let mut frame = ChildInput {
            bytes: frame,
            written: None,
        };
        loop {
            if cancel.load(Ordering::Acquire) {
                return Err(state::error("cancelled"));
            }
            if Instant::now() >= deadline {
                return Err(state::error("timeout"));
            }
            match tx.try_send(frame) {
                Ok(()) => return Ok(()),
                Err(TrySendError::Full(bytes)) => {
                    frame = bytes;
                    thread::sleep(POLL);
                }
                Err(TrySendError::Disconnected(_)) => {
                    return Err(state::error("managed-unavailable"))
                }
            }
        }
    }
    #[cfg(test)]
    fn send_revoke(&self, token: u64, cancel: &AtomicBool) -> Result<()> {
        let (ack, receipt) = mpsc::sync_channel(1);
        let mut frame = ChildInput {
            bytes: encoded(json!({"kind":"catalog-revoke","operationToken":token}))?,
            written: Some(ack),
        };
        let tx = self
            .input
            .as_ref()
            .ok_or_else(|| state::error("managed-unavailable"))?;
        let end = Instant::now() + Duration::from_secs(1);
        loop {
            if cancel.load(Ordering::Acquire) || Instant::now() >= end {
                return Err(state::error("managed-unavailable"));
            }
            match tx.try_send(frame) {
                Ok(()) => break,
                Err(TrySendError::Full(value)) => {
                    frame = value;
                    thread::sleep(POLL);
                }
                Err(TrySendError::Disconnected(_)) => {
                    return Err(state::error("managed-unavailable"))
                }
            }
        }
        loop {
            if cancel.load(Ordering::Acquire) || Instant::now() >= end {
                return Err(state::error("managed-unavailable"));
            }
            match receipt.recv_timeout(POLL) {
                Ok(()) => return Ok(()),
                Err(mpsc::RecvTimeoutError::Timeout) => {}
                Err(mpsc::RecvTimeoutError::Disconnected) => {
                    return Err(state::error("managed-unavailable"))
                }
            }
        }
    }
    fn output(&self) -> std::result::Result<TimedFrame, TryRecvError> {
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
    snapshot.authorization()?;
    let selected = snapshot
        .node
        .as_ref()
        .ok_or_else(|| state::error("managed-unavailable"))?;
    let runtime = VerifiedRuntime::resolve(selected).map_err(runtime_error)?;
    if runtime.identity() != identity {
        return Err(state::error("managed-unavailable"));
    }
    serve_selected(&store, &runtime, &snapshot)
}
/// All externally launched production sessions require the exact saved
/// selection identity, even when the replacement has valid local bytes.
pub(super) fn check_selected_stamp(
    snapshot: &state::Snapshot,
    runtime: &VerifiedRuntime,
) -> Result<()> {
    let current = runtime.node_stamp().map_err(runtime_error)?;
    if !snapshot.node_verified || snapshot.node_stamp.as_ref() != Some(&current) {
        return Err(state::error("runtime-recheck-required"));
    }
    Ok(())
}
pub(super) fn serve_selected(
    store: &StateStore,
    runtime: &VerifiedRuntime,
    snapshot: &state::Snapshot,
) -> Result<()> {
    let expected = snapshot.authorization()?;
    check_selected_stamp(snapshot, runtime)?;
    serve(store, runtime, expected)
}
/// Same native session implementation used by the isolated synthetic process
/// harness. The production entry only supplies a compiled-install runtime and
/// the fixed OS-known per-user protected state store.
pub(in crate::desktop) fn serve(
    store: &StateStore,
    runtime: &VerifiedRuntime,
    expected: Authorization,
) -> Result<()> {
    serve_inner(store, runtime, expected, 0)
}
#[cfg(test)]
pub(in crate::desktop) fn serve_test_slot(
    store: &StateStore,
    runtime: &VerifiedRuntime,
    expected: Authorization,
    slot: usize,
) -> Result<()> {
    if slot >= 4 {
        return Err(state::error("query-unavailable"));
    }
    serve_inner(store, runtime, expected, slot)
}
fn serve_inner(
    store: &StateStore,
    runtime: &VerifiedRuntime,
    expected: Authorization,
    _slot: usize,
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
        let mut pending: Vec<Pending> = Vec::new();
        let mut last_read = 0u64;
        let mut next_token = 0u64;
        #[cfg(test)]
        let mut active_job: Option<Job> = None;
        #[cfg(test)]
        let mut host: Option<(Authorization, super::active::Host)> = None;
        loop {
            if cancel.load(Ordering::Acquire) {
                return Err(state::error("managed-stale"));
            }
            same(store, &expected)?;
            #[cfg(test)]
            if let Some(job) = active_job.as_ref() {
                match job.rx.try_recv() {
                    Ok(result) => {
                        let job = active_job.take().unwrap();
                        let id = job.id;
                        let rpc = job.rpc.clone();
                        let token = job.token;
                        let mut error = None;
                        match result {
                            Ok((authenticated, frames)) => {
                                host = Some((job.auth.clone(), authenticated.clone()));
                                let _ = crate::desktop::catalog::managed_active::pause(
                                    &job.profile,
                                    "broker-queued",
                                    job.end,
                                );
                                if frames.len() == 1 && frames[0]["type"] == "error" {
                                    error = Some(
                                        frames[0]["errorCode"]
                                            .as_str()
                                            .unwrap_or("query-unavailable")
                                            .to_owned(),
                                    );
                                } else if job.cancel.load(Ordering::Acquire)
                                    || store.delivery_snapshot(&job.auth, job.end).is_err()
                                    || !super::active::live(&authenticated)
                                {
                                    error = Some("managed-stale".into());
                                } else if let Some(record) =
                                    pending.iter_mut().find(|p| p.token == token)
                                {
                                    // Set provenance before the first byte can reach Node.
                                    record.produced = Some((
                                        job.auth.clone(),
                                        authenticated.clone(),
                                        job.end,
                                        job.profile.clone(),
                                    ));
                                    for frame in frames {
                                        if store.delivery_snapshot(&job.auth, job.end).is_err()
                                            || !super::active::live(&authenticated)
                                            || job.cancel.load(Ordering::Acquire)
                                        {
                                            error = Some("managed-stale".into());
                                            break;
                                        }
                                        child.send_bounded(encoded(json!({"kind":"catalog-frame","operationToken":token,"requestId":id,"rpcId":rpc,"frame":frame}))?,job.end,&cancel)?;
                                    }
                                    if error.is_none() {
                                        if store.delivery_snapshot(&job.auth, job.end).is_err()
                                            || !super::active::live(&authenticated)
                                        {
                                            error = Some("managed-stale".into());
                                        } else {
                                            child.send_bounded(encoded(json!({"kind":"catalog-done","operationToken":token,"requestId":id,"rpcId":rpc}))?,job.end,&cancel)?;
                                            record.post_done = true;
                                            let _ = crate::desktop::catalog::managed_active::pause(
                                                &job.profile,
                                                "post-read-done",
                                                job.end,
                                            );
                                        }
                                    }
                                } else {
                                    error = Some("cancelled".into());
                                }
                            }
                            Err(e) => error = Some(e.code),
                        }
                        if let Some(code) = error {
                            child.send(encoded(json!({"kind":"catalog-error","operationToken":token,"requestId":id,"rpcId":rpc,"code":code}))?)?;
                        }
                    }
                    Err(TryRecvError::Disconnected) => {
                        return Err(state::error("managed-unavailable"))
                    }
                    Err(TryRecvError::Empty) => {}
                }
            }
            // A completed native read does not end the operation's authority
            // lifetime. Proactively abort the exact still-pending Worker token
            // if its captured catalog grant becomes stale after catalog-done.
            // Already serialized output still meets the final write fence.
            #[cfg(test)]
            for record in &mut pending {
                if !record.post_done || record.revoke_sent {
                    continue;
                }
                if let Some((auth, live, end, profile)) = record.produced.as_ref() {
                    let check_end = (*end).min(Instant::now() + Duration::from_millis(100));
                    if store.delivery_snapshot(auth, check_end).is_err()
                        || !super::active::live(live)
                    {
                        child.send_revoke(record.token, &cancel)?;
                        record.revoke_sent = true;
                        let _ = crate::desktop::catalog::managed_active::revoke_sent(
                            profile,
                            record.token,
                        );
                    }
                }
            }
            match incoming.try_recv() {
                Ok(frame) => {
                    same(store, &expected)?;
                    let (frame, received) = frame?;
                    if pending.len() >= 64 || next_token >= 9007199254740991 {
                        return Err(state::error("managed-queue-full"));
                    }
                    next_token += 1;
                    let parsed = serde_json::from_slice::<Value>(&frame).ok();
                    let id = parsed
                        .as_ref()
                        .and_then(|value| value.get("id"))
                        .and_then(canonical_id);
                    let tool = parsed
                        .as_ref()
                        .filter(|v| v["jsonrpc"] == "2.0" && v["method"] == "tools/call")
                        .and_then(|v| v["params"]["name"].as_str())
                        .filter(|n| {
                            [
                                "catalog_overview",
                                "catalog_query",
                                "calculate_circuit",
                                "parse_part_number",
                                "bom_precheck",
                            ]
                            .contains(n)
                        })
                        .map(str::to_owned);
                    let catalog_allowed =
                        matches!(tool.as_deref(), Some("catalog_overview" | "catalog_query"))
                            || (tool.as_deref() == Some("bom_precheck")
                                && parsed.as_ref().is_some_and(|v| {
                                    v["params"]["arguments"]["includeLocalCatalogRisks"]
                                        == Value::Bool(true)
                                }));
                    pending.push(Pending {
                        token: next_token,
                        id,
                        end: received + Duration::from_secs(10),
                        tool,
                        catalog_allowed,
                        #[cfg(test)]
                        produced: None,
                        #[cfg(test)]
                        active_started: false,
                        #[cfg(test)]
                        post_done: false,
                        #[cfg(test)]
                        revoke_sent: false,
                    });
                    child.send(wrapped(&frame, next_token)?)?;
                }
                Err(TryRecvError::Disconnected) => return Ok(()),
                Err(TryRecvError::Empty) => {}
            }
            match child.output() {
                Ok(frame) => {
                    let (frame, _received) = frame?;
                    match serde_json::from_slice::<ChildEnvelope>(&frame)
                        .map_err(|_| state::error("managed-frame-invalid"))?
                    {
                        ChildEnvelope::ClientRpc {
                            frame,
                            operation_token: token,
                        } => {
                            let bytes = unwrapped(&frame)?;
                            let value: Value = serde_json::from_slice(&bytes)
                                .map_err(|_| state::error("managed-frame-invalid"))?;
                            if value["jsonrpc"] != "2.0"
                                || (value.get("result").is_some() == value.get("error").is_some())
                                || !value.is_object()
                            {
                                return Err(state::error("managed-frame-invalid"));
                            }
                            let pos = pending
                                .iter()
                                .position(|p| p.token == token)
                                .ok_or_else(|| state::error("managed-frame-invalid"))?;
                            let record = pending.swap_remove(pos);
                            let response_id = value
                                .get("id")
                                .ok_or_else(|| state::error("managed-frame-invalid"))?;
                            if !response_id.is_null() && canonical_id(response_id) != record.id {
                                return Err(state::error("managed-frame-invalid"));
                            }
                            if response_id.is_null() && value.get("error").is_none() {
                                return Err(state::error("managed-frame-invalid"));
                            }
                            #[cfg(test)]
                            if let Some((auth, origin, end, profile)) = record.produced.as_ref() {
                                let _ = crate::desktop::catalog::managed_active::pause(
                                    profile,
                                    "rpc-serialized",
                                    *end,
                                );
                                if let Some(code) = egress.write_request_frame(
                                    &bytes,
                                    store,
                                    auth,
                                    (*end).min(record.end),
                                    &cancel,
                                    || super::active::live(origin),
                                )? {
                                    egress.write_frame(
                                        &safe_error(&record, &value, code)?,
                                        store,
                                        &expected,
                                        deadline(),
                                        &cancel,
                                    )?;
                                }
                                continue;
                            }
                            if Instant::now() >= record.end {
                                egress.write_frame(
                                    &safe_error(&record, &value, "timeout")?,
                                    store,
                                    &expected,
                                    deadline(),
                                    &cancel,
                                )?;
                            } else if let Some(code) = egress.write_request_frame(
                                &bytes,
                                store,
                                &expected,
                                record.end,
                                &cancel,
                                || true,
                            )? {
                                egress.write_frame(
                                    &safe_error(&record, &value, code)?,
                                    store,
                                    &expected,
                                    deadline(),
                                    &cancel,
                                )?;
                            }
                        }
                        ChildEnvelope::RequestSettled {
                            operation_token: token,
                            rpc_id: rpc,
                        } => {
                            let pos = pending
                                .iter()
                                .position(|p| p.token == token)
                                .ok_or_else(|| state::error("managed-frame-invalid"))?;
                            if !rpc.is_null() && canonical_id(&rpc) != pending[pos].id {
                                return Err(state::error("managed-frame-invalid"));
                            }
                            pending.swap_remove(pos);
                            #[cfg(test)]
                            if let Some(job) = active_job.as_ref().filter(|job| job.token == token)
                            {
                                job.cancel.store(true, Ordering::Release);
                            }
                        }
                        ChildEnvelope::CatalogRead {
                            operation_token: token,
                            request_id,
                            rpc_id: rpc,
                            request,
                            remaining_ms,
                        } => {
                            if request_id <= last_read
                                || request_id > 9007199254740991
                                || !rpc_id(&rpc)
                                || !(1..=10000).contains(&remaining_ms)
                                || serde_json::to_vec(&request)?.len() > 512 * 1024
                                || !pending.iter().any(|p| {
                                    p.token == token
                                        && p.id == canonical_id(&rpc)
                                        && p.catalog_allowed
                                })
                            {
                                return Err(state::error("managed-frame-invalid"));
                            }
                            last_read = request_id;
                            if pending
                                .iter()
                                .any(|p| p.token == token && Instant::now() >= p.end)
                            {
                                child.send(encoded(json!({"kind":"catalog-error","operationToken":token,"requestId":request_id,"rpcId":rpc,"code":"timeout"}))?)?;
                                continue;
                            }
                            #[cfg(test)]
                            {
                                let record = pending.iter_mut().find(|p| p.token == token).unwrap();
                                if record.active_started || active_job.is_some() {
                                    child.send(encoded(json!({"kind":"catalog-error","operationToken":token,"requestId":request_id,"rpcId":rpc,"code":"query-unavailable"}))?)?;
                                    continue;
                                }
                                record.active_started = true;
                                let end = record
                                    .end
                                    .min(Instant::now() + Duration::from_millis(remaining_ms));
                                let read_end = end.min(Instant::now() + Duration::from_secs(2));
                                match store.capture_active(&expected, _slot, end) {
                                    Ok((auth, profile, pipe)) => {
                                        let signal = Arc::new(AtomicBool::new(false));
                                        let req = super::active::ActiveRequest {
                                            auth: auth.clone(),
                                            profile: profile.clone(),
                                            pipe,
                                            token: request_id,
                                            request,
                                            deadline: read_end,
                                            cancel: signal.clone(),
                                        };
                                        let (tx, rx) = mpsc::sync_channel(1);
                                        let cached = host
                                            .as_ref()
                                            .filter(|(previous, _)| previous == &auth)
                                            .map(|(_, h)| h.clone());
                                        let lease = &lease;
                                        scope.spawn(move || {
                                            let result = super::active::read(
                                                store, runtime, lease, &req, cached,
                                            );
                                            let _ = tx.send(result);
                                        });
                                        active_job = Some(Job {
                                            id: request_id,
                                            token,
                                            rpc,
                                            auth,
                                            end,
                                            profile,
                                            cancel: signal,
                                            rx,
                                        });
                                        continue;
                                    }
                                    Err(e) => {
                                        child.send(encoded(json!({"kind":"catalog-error","operationToken":token,"requestId":request_id,"rpcId":rpc,"code":e.code}))?)?;
                                        continue;
                                    }
                                }
                            }
                            #[cfg(not(test))]
                            child.send(encoded(json!({"kind":"catalog-error","operationToken":token,"requestId":request_id,"rpcId":rpc,"code":"catalog-not-configured"}))?)?;
                        }
                        ChildEnvelope::CatalogCancel {
                            operation_token: token,
                            request_id,
                            rpc_id: rpc,
                        } => {
                            if token == 0
                                || token > next_token
                                || request_id == 0
                                || request_id > last_read
                                || !rpc_id(&rpc)
                            {
                                return Err(state::error("managed-frame-invalid"));
                            }
                            #[cfg(test)]
                            if let Some(job) = active_job.as_ref().filter(|j| {
                                j.id == request_id
                                    && j.token == token
                                    && canonical_id(&j.rpc) == canonical_id(&rpc)
                            }) {
                                job.cancel.store(true, Ordering::Release);
                            }
                        }
                    }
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
        let exact = rx.recv().unwrap().unwrap().0;
        assert_eq!(exact.len(), MAX_FRAME + 2);
        assert!(exact.ends_with(b"\r\n"));
        assert_eq!(rx.recv().unwrap().unwrap().0.len(), MAX_FRAME + 2);
        assert_eq!(rx.recv().unwrap().unwrap().0.len(), MAX_FRAME + 2);
        assert_eq!(rx.recv().unwrap().unwrap().0, b"{}\n");
        assert!(rx.recv().is_err());
        t.join().unwrap();
    }
    #[test]
    fn canonical_operation_identity_and_byte_exact_private_framing() {
        let fractional = serde_json::from_str::<Value>("1.0").unwrap();
        let exponent = serde_json::from_str::<Value>("1e0").unwrap();
        let negative_zero = serde_json::from_str::<Value>("-0.0").unwrap();
        assert_eq!(canonical_id(&fractional), Some(json!(1)));
        assert_eq!(canonical_id(&exponent), Some(json!(1)));
        assert_eq!(canonical_id(&negative_zero), Some(json!(0)));
        assert_ne!(canonical_id(&json!("1")), canonical_id(&json!(1)));
        assert!(canonical_id(&json!(9007199254740992u64)).is_none());
        let bytes = vec![0xff, 0x00, b'\n'];
        let envelope: Value = serde_json::from_slice(&wrapped(&bytes, 7).unwrap()).unwrap();
        assert_eq!(envelope["operationToken"], 7);
        assert_eq!(
            STANDARD
                .decode(envelope["frame"].as_str().unwrap())
                .unwrap(),
            bytes
        );
        assert!(unwrapped("A===").is_err());
        let body = vec![b'x'; MAX_FRAME];
        let mut line = body;
        line.push(b'\n');
        assert_eq!(unwrapped(&STANDARD.encode(&line)).unwrap(), line);
        line.insert(0, b'x');
        assert!(unwrapped(&STANDARD.encode(&line)).is_err());
    }
    #[test]
    fn child_partial_frame_is_fatal_never_forwarded() {
        let (rx, t) = read_frames(std::io::Cursor::new(b"partial".to_vec()), false);
        assert!(rx.recv().unwrap().is_err());
        assert!(rx.recv().is_err());
        t.join().unwrap();
    }
}
