//! Managed active reader supervision; the actual read happens in a
//! dedicated owned Job child and uses the same native active lease/transaction.
use super::{
    native_child::NativeChild,
    runtime::VerifiedRuntime,
    state::{self, Authorization, SessionLease, StateStore},
};
use crate::{
    catalog_format::Result,
    desktop::catalog::managed_active::{HostControl, ReaderInput},
};
use serde_json::Value;
use std::{
    io::{Read, Write},
    path::PathBuf,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
    thread,
    time::{Duration, Instant},
};
const MAX_OUTPUT: usize = 40 * 1024 * 1024;
pub(super) type Host = Arc<Mutex<HostControl>>;
pub(super) fn live(host: &Host) -> bool {
    host.try_lock().is_ok_and(|host| host.is_live())
}

pub(super) struct ActiveRequest {
    pub(super) auth: Authorization,
    pub(super) profile: PathBuf,
    pub(super) pipe: String,
    pub(super) token: u64,
    pub(super) request: Value,
    pub(super) deadline: Instant,
    pub(super) cancel: Arc<AtomicBool>,
}
fn check(
    store: &StateStore,
    auth: &Authorization,
    deadline: Instant,
    cancelled: &AtomicBool,
) -> Result<()> {
    if cancelled.load(Ordering::Acquire) {
        return Err(state::error("cancelled"));
    }
    store.delivery_snapshot(auth, deadline).map(|_| ())
}
pub(super) fn read(
    store: &StateStore,
    runtime: &VerifiedRuntime,
    session: &SessionLease,
    req: &ActiveRequest,
    cached: Option<Host>,
) -> Result<(Host, Vec<Value>)> {
    check(store, &req.auth, req.deadline, &req.cancel)?;
    let host = match cached {
        Some(host)
            if host
                .try_lock()
                .is_ok_and(|h| h.matches(&req.profile, &req.pipe)) =>
        {
            host
        }
        Some(_) => return Err(state::error("query-unavailable")),
        None => Arc::new(Mutex::new(HostControl::connect(
            &req.profile,
            &req.pipe,
            req.deadline,
        )?)),
    };
    let pipe = host
        .lock()
        .map_err(|_| state::error("query-unavailable"))?
        .offer(req.token, req.deadline)?;
    check(store, &req.auth, req.deadline, &req.cancel)?;
    let mut child = {
        let _authority = store.delivery_snapshot(&req.auth, req.deadline)?;
        NativeChild::spawn_reader(runtime, session.prepare_job()?)?
    };
    let mut input = child
        .stdin
        .take()
        .ok_or_else(|| state::error("query-unavailable"))?;
    let stdout = child
        .stdout
        .take()
        .ok_or_else(|| state::error("query-unavailable"))?;
    let stderr = child
        .stderr
        .take()
        .ok_or_else(|| state::error("query-unavailable"))?;
    // Both readers have hard bounded storage; write is limited to a small
    // canonical request. All pipe threads own only the isolated child pipe.
    let output = thread::spawn(move || {
        let mut data = Vec::new();
        stdout
            .take(MAX_OUTPUT as u64 + 1024)
            .read_to_end(&mut data)
            .map(|_| data)
    });
    let errors = thread::spawn(move || {
        let mut data = [0u8; 1024];
        let mut stderr = stderr;
        while stderr.read(&mut data).is_ok_and(|n| n > 0) {}
    });
    let remaining = req
        .deadline
        .saturating_duration_since(Instant::now())
        .as_millis()
        .min(2000) as u64;
    let message = ReaderInput {
        profile: req.profile.clone(),
        pipe,
        request: req.request.clone(),
        remaining_ms: remaining,
    };
    let mut bytes = serde_json::to_vec(&message)?;
    bytes.push(b'\n');
    let writer = thread::spawn(move || input.write_all(&bytes));
    let result = loop {
        if let Err(error) = check(store, &req.auth, req.deadline, &req.cancel) {
            let _ = child.terminate_owned();
            break Err(error);
        }
        if !live(&host) {
            let _ = child.terminate_owned();
            break Err(state::error("query-unavailable"));
        }
        match child.try_wait() {
            Ok(Some(code)) => break Ok(code),
            Ok(None) => thread::sleep(Duration::from_millis(5)),
            Err(e) => {
                let _ = child.terminate_owned();
                break Err(e);
            }
        }
    };
    // Do not wait indefinitely for pipe tasks on unverified terminal status.
    // NativeChild's owned Job closes with durable receipt retained on failure.
    #[cfg(test)]
    eprintln!(
        "active reader terminal {}",
        result
            .as_ref()
            .map(|c| format!("exit-{c}"))
            .unwrap_or_else(|e| e.code.clone())
    );
    let code = match result {
        Ok(code) => code,
        Err(cause) => {
            let end = Instant::now() + Duration::from_secs(1);
            while Instant::now() < end {
                if child.try_wait().ok().flatten().is_some() {
                    child.finish()?;
                    let _ = writer.join();
                    let _ = errors.join();
                    let _ = output.join();
                    return Err(cause);
                }
                thread::sleep(Duration::from_millis(5));
            }
            return Err(state::error("managed-child-stop-incomplete"));
        }
    };
    child.finish()?;
    writer
        .join()
        .map_err(|_| state::error("query-unavailable"))??;
    errors
        .join()
        .map_err(|_| state::error("query-unavailable"))?;
    let output = output
        .join()
        .map_err(|_| state::error("query-unavailable"))??;
    check(store, &req.auth, req.deadline, &req.cancel)?;
    if !live(&host) {
        return Err(state::error("query-unavailable"));
    }
    #[cfg(test)]
    let data = {
        // Strip only the exact libtest prelude in test builds.
        eprintln!(
            "active reader bytes={} lf-prefix={} crlf-prefix={}",
            output.len(),
            output.starts_with(b"\nrunning 1 test\n"),
            output.starts_with(b"\r\nrunning 1 test\r\n")
        );
        output
            .strip_prefix(b"\nrunning 1 test\n")
            .or_else(|| output.strip_prefix(b"\r\nrunning 1 test\r\n"))
            .ok_or_else(|| state::error("query-unavailable"))?
    };
    #[cfg(not(test))]
    let data = output.as_slice();
    if data.len() > MAX_OUTPUT || data.last() != Some(&b'\n') {
        return Err(state::error("query-unavailable"));
    }
    let mut frames = Vec::new();
    for frame in data[..data.len() - 1].split(|b| *b == b'\n') {
        if frame.is_empty() || frame.len() > 4 * 1024 * 1024 {
            return Err(state::error("query-unavailable"));
        }
        let value: Value =
            serde_json::from_slice(frame).map_err(|_| state::error("query-unavailable"))?;
        if value.get("type").and_then(Value::as_str) == Some("error") && code != 0 {
            let error = match value.get("errorCode").and_then(Value::as_str) {
                Some("stale-generation") => "stale-generation",
                Some("query-budget") => "query-budget",
                Some("timeout") => "timeout",
                Some("cancelled") => "cancelled",
                Some("query-invalid") => "query-invalid",
                Some("database-recovery-required") => "database-recovery-required",
                Some("catalog-profile-in-use") => "catalog-profile-in-use",
                _ => "query-unavailable",
            };
            // The retained authenticated control is needed for a same-session
            // retry even when the database rejected a requested generation.
            return Ok((
                host,
                vec![serde_json::json!({"type":"error","errorCode":error})],
            ));
        }
        frames.push(value);
    }
    #[cfg(test)]
    eprintln!(
        "active reader frames={} last-type={:?}",
        frames.len(),
        frames
            .last()
            .and_then(|v| v.get("type"))
            .and_then(Value::as_str)
    );
    if code != 0
        || frames
            .last()
            .and_then(|v| v.get("type"))
            .and_then(Value::as_str)
            != Some("complete")
        || frames[..frames.len().saturating_sub(1)]
            .iter()
            .any(|v| v["type"] == "complete")
    {
        return Err(state::error("query-unavailable"));
    }
    Ok((host, frames))
}
