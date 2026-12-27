//! Windows transport adapter. The pool owns all SQLite access in the desktop
//! host; the authenticated console peer exchanges only typed bounded requests.
use super::{
    catalog_active_pool::{ActiveReadPool, Cancellation},
    catalog_permit_transport::{Channel, ControlListener, VerifiedImage},
    error::{CatalogError, Result},
    managed_active::{ControlRequest, ControlResponse, MAX_OUTPUT, MAX_REQUEST},
};
use crate::desktop::win32::StopEvent;
use std::{
    sync::{
        atomic::{AtomicBool, Ordering},
        mpsc, Arc,
    },
    thread::{self, JoinHandle},
    time::{Duration, Instant},
};
const MAX_CLIENTS: u32 = 8;
const POLL: Duration = Duration::from_millis(10);
fn unavailable() -> CatalogError {
    CatalogError::new("query-unavailable", "active Catalog channel unavailable")
}

/// The read job and channel have independent ownership. Cancellation or a dead
/// connection interrupts just this read, and response I/O happens after it joins.
fn serve_request(
    control: &mut Channel,
    pool: &Arc<ActiveReadPool>,
    stop: &AtomicBool,
    event: &StopEvent,
) -> Result<()> {
    let req: ControlRequest = control.receive_idle(event)?;
    if req.request_id == 0
        || !(1..=2000).contains(&req.remaining_ms)
        || !(1..=MAX_REQUEST).contains(&req.body_len)
    {
        return Err(unavailable());
    }
    let deadline = Instant::now() + Duration::from_millis(req.remaining_ms);
    let input = control.receive_blob(req.body_len, MAX_REQUEST, deadline, || {
        stop.load(Ordering::Acquire)
    })?;
    let cancel = Arc::new(Cancellation::default());
    let result = thread::scope(|scope| {
        let (tx, rx) = mpsc::sync_channel(1);
        let signal = cancel.clone();
        scope.spawn(move || {
            let _ = tx.send(pool.read(&input, deadline, signal));
        });
        loop {
            match rx.recv_timeout(POLL) {
                Ok(result) => break result,
                Err(mpsc::RecvTimeoutError::Disconnected) => break Err(unavailable()),
                Err(mpsc::RecvTimeoutError::Timeout) => {}
            }
            if Instant::now() >= deadline || stop.load(Ordering::Acquire) || !control.is_live() {
                cancel.cancel();
            }
        }
    });
    if stop.load(Ordering::Acquire)
        || !pool.is_open()
        || !control.is_live()
        || Instant::now() >= deadline
    {
        return Err(unavailable());
    }
    match result {
        Ok(bytes) if bytes.len() <= MAX_OUTPUT => {
            control.send(
                &ControlResponse {
                    request_id: req.request_id,
                    body_len: bytes.len(),
                    error_code: None,
                },
                deadline,
            )?;
            control.send_blob(&bytes, MAX_OUTPUT, deadline, || {
                stop.load(Ordering::Acquire) || !pool.is_open()
            })?;
        }
        Ok(_) => return Err(unavailable()),
        Err(err) => control.send(
            &ControlResponse {
                request_id: req.request_id,
                body_len: 0,
                error_code: Some(err.code),
            },
            deadline,
        )?,
    }
    Ok(())
}
fn serve_control(
    mut control: Channel,
    pool: Arc<ActiveReadPool>,
    stop: Arc<AtomicBool>,
    event: Arc<StopEvent>,
) {
    while !stop.load(Ordering::Acquire) {
        if serve_request(&mut control, &pool, &stop, &event).is_err() {
            break;
        }
    }
}
struct Worker {
    completed: Arc<AtomicBool>,
    handle: JoinHandle<()>,
}
struct Completion {
    completed: Arc<AtomicBool>,
    owner: thread::Thread,
}
impl Drop for Completion {
    fn drop(&mut self) {
        self.completed.store(true, Ordering::Release);
        self.owner.unpark();
    }
}
pub(super) struct ActiveBridge {
    pipe: String,
    stop: Arc<AtomicBool>,
    event: Arc<StopEvent>,
    pool: Arc<ActiveReadPool>,
    coordinator: Option<JoinHandle<()>>,
}
impl ActiveBridge {
    pub(super) fn start(pool: Arc<ActiveReadPool>, peer_image: VerifiedImage) -> Result<Self> {
        let mut listener = ControlListener::bind(MAX_CLIENTS)?;
        let pipe = listener.name().to_owned();
        let stop = Arc::new(AtomicBool::new(false));
        let event = Arc::new(StopEvent::new()?);
        let loop_event = event.clone();
        let loop_stop = stop.clone();
        let loop_pool = pool.clone();
        let coordinator = thread::spawn(move || {
            let mut workers: Vec<Worker> = Vec::new();
            while !loop_stop.load(Ordering::Acquire) {
                let mut i = 0;
                while i < workers.len() {
                    if workers[i].completed.load(Ordering::Acquire) {
                        let _ = workers.swap_remove(i).handle.join();
                    } else {
                        i += 1;
                    }
                }
                if workers.len() >= MAX_CLIENTS as usize {
                    thread::park();
                    continue;
                }
                match listener.accept(&peer_image, &loop_event) {
                    Ok(Some(channel)) => {
                        let pool = loop_pool.clone();
                        let stop = loop_stop.clone();
                        let event = loop_event.clone();
                        let completed = Arc::new(AtomicBool::new(false));
                        let receipt = Completion {
                            completed: completed.clone(),
                            owner: thread::current(),
                        };
                        match thread::Builder::new().name("catalog-control".into()).spawn(
                            move || {
                                let _receipt = receipt;
                                serve_control(channel, pool, stop, event);
                            },
                        ) {
                            Ok(handle) => workers.push(Worker { completed, handle }),
                            Err(_) => break,
                        }
                    }
                    // Only a failed authentication or temporarily busy instance
                    // reaches this bounded backoff, never an idle healthy pipe.
                    Ok(None) => thread::park_timeout(Duration::from_millis(100)),
                    Err(_) => break,
                }
            }
            loop_stop.store(true, Ordering::Release);
            loop_event.set();
            drop(listener);
            for worker in workers {
                worker.handle.thread().unpark();
                let _ = worker.handle.join();
            }
        });
        Ok(Self {
            pipe,
            stop,
            event,
            pool,
            coordinator: Some(coordinator),
        })
    }
    pub(super) fn pipe(&self) -> &str {
        &self.pipe
    }
    pub(super) fn is_open(&self) -> bool {
        !self.stop.load(Ordering::Acquire)
            && self.pool.is_open()
            && self
                .coordinator
                .as_ref()
                .is_some_and(|worker| !worker.is_finished())
    }
    pub(super) fn stop(&mut self, deadline: Instant) -> Result<()> {
        self.stop.store(true, Ordering::Release);
        self.event.set();
        if let Some(handle) = self.coordinator.as_ref() {
            handle.thread().unpark();
        }
        self.pool.stop(deadline)?;
        // Do not drop the coordinator on timeout. The caller retains the
        // bridge and host lock for a later explicit drain attempt.
        while self.coordinator.as_ref().is_some_and(|h| !h.is_finished()) {
            if Instant::now() >= deadline {
                return Err(unavailable());
            }
            thread::park_timeout(Duration::from_millis(10));
        }
        if let Some(handle) = self.coordinator.take() {
            handle.join().map_err(|_| unavailable())?;
        }
        Ok(())
    }
}
impl Drop for ActiveBridge {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Release);
        self.event.set();
        if let Some(handle) = self.coordinator.take() {
            handle.thread().unpark();
            let _ = handle.join();
        }
    }
}

#[cfg(test)]
#[test]
fn completion_publishes_before_waking_coordinator_even_on_unwind() {
    let completed = Arc::new(AtomicBool::new(false));
    let receipt = Completion {
        completed: completed.clone(),
        owner: thread::current(),
    };
    let worker = thread::spawn(move || {
        let _receipt = receipt;
        panic!("synthetic coordinator worker failure");
    });
    let deadline = Instant::now() + Duration::from_secs(2);
    while !completed.load(Ordering::Acquire) {
        let remaining = deadline.saturating_duration_since(Instant::now());
        assert!(
            !remaining.is_zero(),
            "worker completion notification was lost"
        );
        thread::park_timeout(remaining);
    }
    assert!(worker.join().is_err());
}
