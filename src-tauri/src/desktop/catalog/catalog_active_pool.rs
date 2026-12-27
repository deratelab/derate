//! Host-owned read admission for the normal SQLite WAL pager. Each admitted
//! request owns exactly one read-only connection and a short transaction.
use super::{
    catalog_batch,
    catalog_store::{generation, CatalogDatabase},
    error::{CatalogError, Result},
};
use rusqlite::{Connection, InterruptHandle, OpenFlags};
use std::{
    path::PathBuf,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Condvar, Mutex,
    },
    time::{Duration, Instant},
};

const SLOT_COUNT: usize = 4;
fn error(code: &str) -> CatalogError {
    CatalogError::new(code, "active Catalog query unavailable; discard result")
}

/// Each RPC owns its own cancellation and SQLite interrupt handle. A revoked
/// request can never cancel a subsequent occupant of the same slot.
#[derive(Default)]
pub(super) struct Cancellation {
    cancelled: AtomicBool,
    interrupt: Mutex<Option<InterruptHandle>>,
}
impl Cancellation {
    pub(super) fn cancel(&self) {
        self.cancelled.store(true, Ordering::Release);
        if let Ok(handle) = self.interrupt.lock() {
            if let Some(handle) = handle.as_ref() {
                handle.interrupt();
            }
        }
    }
    fn check(&self, deadline: Instant) -> Result<()> {
        if self.cancelled.load(Ordering::Acquire) {
            return Err(error("cancelled"));
        }
        if Instant::now() >= deadline {
            return Err(error("timeout"));
        }
        Ok(())
    }
    fn attach(&self, conn: &Connection) -> Result<()> {
        let mut handle = self
            .interrupt
            .lock()
            .map_err(|_| error("query-unavailable"))?;
        *handle = Some(conn.get_interrupt_handle());
        if self.cancelled.load(Ordering::Acquire) {
            return Err(error("cancelled"));
        }
        Ok(())
    }
}
struct State {
    open: bool,
    slots: [Option<Arc<Cancellation>>; SLOT_COUNT],
}
pub(super) struct ActiveReadPool {
    path: PathBuf,
    legacy_detected: bool,
    state: Mutex<State>,
    changed: Condvar,
}
struct Slot<'a> {
    pool: &'a ActiveReadPool,
    index: usize,
}
impl Drop for Slot<'_> {
    fn drop(&mut self) {
        if let Ok(mut state) = self.pool.state.lock() {
            state.slots[self.index] = None;
            self.pool.changed.notify_all();
        }
    }
}
impl ActiveReadPool {
    /// Only the owning desktop Host (or the synthetic cross-platform test)
    /// can construct a pool after qualifying its existing writer connection.
    pub(super) fn open(database: &CatalogDatabase) -> Result<Self> {
        database.enable_wal()?;
        Ok(Self {
            path: database.active_target().to_owned(),
            legacy_detected: database.legacy_detected(),
            state: Mutex::new(State {
                open: true,
                slots: Default::default(),
            }),
            changed: Condvar::new(),
        })
    }
    pub(super) fn is_open(&self) -> bool {
        self.state.lock().is_ok_and(|state| state.open)
    }
    fn admit(&self, cancel: Arc<Cancellation>) -> Result<Slot<'_>> {
        if cancel.cancelled.load(Ordering::Acquire) {
            return Err(error("cancelled"));
        }
        let mut state = self.state.lock().map_err(|_| error("query-unavailable"))?;
        if !state.open {
            return Err(error("query-unavailable"));
        }
        // Immediate bounded busy is intentional: never queue caller-controlled
        // unbounded outstanding reads behind the four slots.
        let index = state
            .slots
            .iter()
            .position(Option::is_none)
            .ok_or_else(|| error("database-unavailable"))?;
        state.slots[index] = Some(cancel);
        Ok(Slot { pool: self, index })
    }
    pub(super) fn read(
        &self,
        input: &[u8],
        deadline: Instant,
        cancel: Arc<Cancellation>,
    ) -> Result<Vec<u8>> {
        let result = self.read_with_snapshot(input, deadline, cancel, |_, _| {
            #[cfg(all(windows, test, not(feature = "workbench-validation")))]
            let _ = super::managed_active::pause(self.path.parent().unwrap(), "snapshot", deadline);
        });
        #[cfg(all(windows, test, not(feature = "workbench-validation")))]
        if result.is_ok() {
            let _ =
                super::managed_active::pause(self.path.parent().unwrap(), "read-closed", deadline);
        }
        result
    }
    fn read_with_snapshot(
        &self,
        input: &[u8],
        deadline: Instant,
        cancel: Arc<Cancellation>,
        snapshot: impl FnOnce(u64, &Connection),
    ) -> Result<Vec<u8>> {
        let request = catalog_batch::parse_request(input)?;
        cancel.check(deadline)?;
        let slot = self.admit(cancel.clone())?;
        let result = (|| {
            let mut conn = Connection::open_with_flags(
                &self.path,
                OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
            )?;
            conn.busy_timeout(
                deadline
                    .saturating_duration_since(Instant::now())
                    .min(Duration::from_millis(150)),
            )?;
            conn.pragma_update(None, "query_only", "ON")?;
            conn.pragma_update(None, "trusted_schema", "OFF")?;
            let query_only: i64 = conn.pragma_query_value(None, "query_only", |row| row.get(0))?;
            if query_only != 1 {
                return Err(error("query-unavailable"));
            }
            cancel.attach(&conn)?;
            let signal = cancel.clone();
            conn.progress_handler(1000, Some(move || signal.check(deadline).is_err()))?;
            cancel.check(deadline)?;
            let tx = conn.transaction()?;
            // First data read fixes the WAL snapshot. No integrity scan or
            // external file access is necessary inside an admitted transaction.
            let current = generation(&tx)?;
            let pages: i64 = tx.pragma_query_value(None, "page_count", |r| r.get(0))?;
            let page_size: i64 = tx.pragma_query_value(None, "page_size", |r| r.get(0))?;
            if pages <= 0
                || page_size <= 0
                || pages
                    .checked_mul(page_size)
                    .is_none_or(|bytes| bytes > 128 * 1024 * 1024)
            {
                return Err(error("query-budget"));
            }
            snapshot(current, &tx);
            cancel.check(deadline)?;
            let output = catalog_batch::collect_request(&tx, self.legacy_detected, request)?;
            cancel.check(deadline)?;
            tx.commit()?;
            conn.close().map_err(|(_, err)| CatalogError::from(err))?;
            Ok(output)
        })();
        // Drop the read permit before any response can wait on transport.
        drop(slot);
        cancel.check(deadline)?;
        if !self.is_open() {
            return Err(error("query-unavailable"));
        }
        result
    }
    /// Terminal admission fence and per-slot cancellation. A timed-out drain
    /// retains the closed pool for retry, rather than releasing the host lock.
    pub(super) fn stop(&self, deadline: Instant) -> Result<()> {
        let mut state = self.state.lock().map_err(|_| error("query-unavailable"))?;
        state.open = false;
        for cancellation in state.slots.iter().flatten() {
            cancellation.cancel();
        }
        while state.slots.iter().any(Option::is_some) {
            let remaining = deadline.saturating_duration_since(Instant::now());
            if remaining.is_zero() {
                return Err(error("database-unavailable"));
            }
            let (next, _) = self
                .changed
                .wait_timeout(state, remaining)
                .map_err(|_| error("query-unavailable"))?;
            state = next;
        }
        Ok(())
    }
}
#[cfg(test)]
#[path = "catalog_active_pool_tests.rs"]
mod tests;
