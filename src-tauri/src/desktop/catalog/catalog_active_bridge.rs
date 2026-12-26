//! Bounded Windows host permit bridge for managed active Catalog sharing.
//! Owns the published Lifecycle while active and hands it back on stop so the
//! desktop host can deterministically drain every reader lease.
use super::{
    catalog_lifecycle::Lifecycle,
    catalog_permit_transport::{Channel, ControlListener, Server, VerifiedImage},
    managed_active::{ControlOffer, ControlRequest},
};
use std::{
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
    thread::{self, JoinHandle},
    time::{Duration, Instant},
};

const MAX_CLIENTS: u32 = 8;
const POLL: Duration = Duration::from_millis(10);
const HANDSHAKE_TIMEOUT: Duration = Duration::from_secs(2);

struct Worker {
    done: Arc<AtomicBool>,
    handle: JoinHandle<()>,
}

fn serve_control(
    mut control: Channel,
    lifecycle: Arc<Mutex<Lifecycle>>,
    peer_image: Arc<VerifiedImage>,
    stop: Arc<AtomicBool>,
    done: Arc<AtomicBool>,
) {
    struct MarkDone(Arc<AtomicBool>);
    impl Drop for MarkDone {
        fn drop(&mut self) {
            self.0.store(true, Ordering::Release);
        }
    }
    let _mark = MarkDone(done);
    while !stop.load(Ordering::Acquire) {
        match control.has_bytes() {
            Ok(false) => {
                thread::sleep(POLL);
                continue;
            }
            Ok(true) => {}
            Err(_) => break,
        }
        let deadline = Instant::now() + HANDSHAKE_TIMEOUT;
        let Ok(req) = control.receive::<ControlRequest>(deadline) else {
            break;
        };
        if req.request_id == 0 || stop.load(Ordering::Acquire) {
            break;
        }
        let Ok(mut reader_server) = Server::bind() else {
            continue;
        };
        let offer = ControlOffer {
            request_id: req.request_id,
            pipe: reader_server.name().to_owned(),
        };
        if control.send(&offer, deadline).is_err() {
            break;
        }
        let Ok(reader_channel) = reader_server.accept_until(&peer_image, deadline, &stop) else {
            continue;
        };
        if stop.load(Ordering::Acquire) {
            drop(reader_channel);
            break;
        }
        if let Ok(mut life) = lifecycle.lock() {
            let _ = life.authorize(reader_channel, deadline);
        }
    }
}

pub(super) struct ActiveBridge {
    pipe: String,
    stop: Arc<AtomicBool>,
    lifecycle: Option<Arc<Mutex<Lifecycle>>>,
    coordinator: Option<JoinHandle<()>>,
}

impl ActiveBridge {
    pub(super) fn start(
        lifecycle: Lifecycle,
        peer_image: VerifiedImage,
    ) -> std::result::Result<Self, Box<(super::error::CatalogError, Lifecycle)>> {
        let mut listener = match ControlListener::bind(MAX_CLIENTS) {
            Ok(listener) => listener,
            Err(error) => return Err(Box::new((error, lifecycle))),
        };
        let pipe = listener.name().to_owned();
        let stop = Arc::new(AtomicBool::new(false));
        let shared_life = Arc::new(Mutex::new(lifecycle));
        let peer_image = Arc::new(peer_image);
        let loop_stop = stop.clone();
        let loop_life = shared_life.clone();
        let coordinator = thread::spawn(move || {
            let mut workers: Vec<Worker> = Vec::new();
            while !loop_stop.load(Ordering::Acquire) {
                let mut i = 0;
                while i < workers.len() {
                    if workers[i].done.load(Ordering::Acquire) {
                        let finished = workers.swap_remove(i);
                        let _ = finished.handle.join();
                    } else {
                        i += 1;
                    }
                }
                if workers.len() < MAX_CLIENTS as usize {
                    if let Ok(Some(channel)) = listener.try_accept(&peer_image) {
                        let done = Arc::new(AtomicBool::new(false));
                        let worker_done = done.clone();
                        let worker_stop = loop_stop.clone();
                        let worker_life = loop_life.clone();
                        let worker_peer = peer_image.clone();
                        let handle = thread::spawn(move || {
                            serve_control(
                                channel,
                                worker_life,
                                worker_peer,
                                worker_stop,
                                worker_done,
                            );
                        });
                        workers.push(Worker { done, handle });
                        continue;
                    }
                }
                thread::sleep(POLL);
            }
            drop(listener);
            for worker in workers {
                let _ = worker.handle.join();
            }
        });
        Ok(Self {
            pipe,
            stop,
            lifecycle: Some(shared_life),
            coordinator: Some(coordinator),
        })
    }

    pub(super) fn pipe(&self) -> &str {
        &self.pipe
    }

    pub(super) fn stop(mut self) -> Option<Lifecycle> {
        self.stop.store(true, Ordering::Release);
        if let Some(handle) = self.coordinator.take() {
            let _ = handle.join();
        }
        self.lifecycle
            .take()
            .and_then(|shared| Arc::try_unwrap(shared).ok())
            .and_then(|mutex| mutex.into_inner().ok())
    }
}

impl Drop for ActiveBridge {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Release);
        if let Some(handle) = self.coordinator.take() {
            let _ = handle.join();
        }
    }
}
