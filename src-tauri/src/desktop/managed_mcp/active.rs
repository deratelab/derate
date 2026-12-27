//! The managed launcher requests a bounded native batch from the authenticated
//! desktop Host, never opening a Catalog database or launching a reader child.
use super::state::{self, Authorization, StateStore};
use super::Result;
use crate::desktop::catalog::managed_active::HostControl;
use serde_json::Value;
use std::{
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
    time::Instant,
};
pub(super) type Host = Arc<Mutex<HostControl>>;
pub(super) fn live(host: &Host) -> bool {
    host.try_lock().is_ok_and(|h| h.is_live())
}
pub(super) struct ActiveRequest {
    pub(super) auth: Authorization,
    pub(super) pipe: String,
    pub(super) token: u64,
    pub(super) request: Value,
    pub(super) deadline: Instant,
    pub(super) cancel: Arc<AtomicBool>,
}
pub(super) fn read(
    store: &StateStore,
    req: &ActiveRequest,
    cached: Option<Host>,
) -> Result<(Host, Vec<Value>)> {
    let check = || -> Result<()> {
        if req.cancel.load(Ordering::Acquire) {
            return Err(state::error("cancelled"));
        }
        store.delivery_snapshot(&req.auth, req.deadline).map(|_| ())
    };
    check()?;
    let host = match cached {
        Some(h) if h.try_lock().is_ok_and(|h| h.matches(&req.pipe)) => h,
        _ => Arc::new(Mutex::new(HostControl::connect(&req.pipe, req.deadline)?)),
    };
    let frames = host
        .lock()
        .map_err(|_| state::error("query-unavailable"))?
        .read(req.token, &req.request, req.deadline, || {
            req.cancel.load(Ordering::Acquire)
        })?;
    check()?;
    if !live(&host) {
        return Err(state::error("query-unavailable"));
    }
    Ok((host, frames))
}
