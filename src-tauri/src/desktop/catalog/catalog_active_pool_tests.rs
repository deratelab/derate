//! Cross-platform tests exercise exactly the pool used by the Windows Host.
use super::*;
use crate::desktop::catalog::{
    catalog_store::{Mutation, Source, StagedArchive},
    catalog_store_tests::archive,
};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::Cursor,
    sync::{mpsc, Barrier},
    thread,
};

const NOW: Duration = Duration::from_secs(1_800_000_000);
const KEY: &str = "sample:CATALOG-01";
fn deadline() -> Instant {
    Instant::now() + Duration::from_secs(10)
}
struct Fixture {
    root: PathBuf,
    db: Arc<CatalogDatabase>,
    pool: Arc<ActiveReadPool>,
}
impl Fixture {
    fn new() -> Self {
        let root =
            std::env::temp_dir().join(format!("derate-host-read-pool-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&root).unwrap();
        fs::create_dir(root.join("catalog")).unwrap();
        fs::File::create(root.join("catalog/catalog-host.lock")).unwrap();
        let db = Arc::new(CatalogDatabase::open(&root.join("catalog/catalog.sqlite3")).unwrap());
        assert_eq!(apply(&db, "one", 0, 5, false).unwrap(), 1);
        let pool = Arc::new(ActiveReadPool::open(&db).unwrap());
        assert_eq!(db.generation().unwrap(), 1);
        Self { root, db, pool }
    }
}
impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = self.pool.stop(deadline());
        let _ = self.db.close_until(deadline());
        let _ = fs::remove_dir_all(&self.root);
    }
}
fn apply(db: &CatalogDatabase, version: &str, g: u64, ohms: u32, recheck: bool) -> Result<u64> {
    let date = if version == "one" {
        "2025-12-01T00:00:00Z"
    } else {
        "2025-12-02T00:00:00Z"
    };
    let doc =
        json!({"id":"document-1","mfr":"sample","fileSha256":"a".repeat(64),"title":"synthetic"});
    let mut part = json!({"mfr":"sample","mpn":"CATALOG-01","schemaKey":"resistor","status":"verified","specs":{"resistanceOhm":ohms},"verification":{"verifiedAt":date,"verifiedBy":"fixture"},"evidence":[{"docId":"document-1","pageNo":1,"locatorText":"synthetic","coveredFields":["specs.resistanceOhm"],"needsRecheck":false}]});
    if recheck {
        part["evidence"].as_array_mut().unwrap().push(json!({"docId":"document-1","pageNo":2,"locatorText":"secondary synthetic evidence","coveredFields":["specs.resistanceOhm"],"needsRecheck":true}));
    }
    let data = archive("fixture", version, date, &[doc], &[part]);
    let staged = StagedArchive::read(&mut Cursor::new(data), NOW)?;
    db.apply(
        &staged,
        &Source::External("fixture-local".into()),
        g,
        NOW,
        false,
    )
}
fn request(g: Option<u64>) -> Vec<u8> {
    serde_json::to_vec(&json!({"mode":"lookup","generation":g,"partKeys":[KEY,"sample:missing"],"includeSummary":true})).unwrap()
}
fn frames(bytes: &[u8]) -> Vec<Value> {
    std::str::from_utf8(bytes)
        .unwrap()
        .lines()
        .map(|l| serde_json::from_str(l).unwrap())
        .collect()
}
fn check(bytes: &[u8], g: u64, value: u32, recheck: bool) {
    let v = frames(bytes);
    assert_eq!(v[0]["summary"]["generation"], g);
    assert_eq!(v[1]["parts"][0]["record"]["specs"]["resistanceOhm"], value);
    assert_eq!(v[1]["parts"][0]["evidenceNeedsRecheck"], recheck);
    assert_eq!(v[1]["missingPartKeys"], json!(["sample:missing"]));
    assert_eq!(v.last().unwrap()["generation"], g);
}
struct Pending {
    cancel: Arc<Cancellation>,
    resume: mpsc::Sender<()>,
    join: thread::JoinHandle<Result<Vec<u8>>>,
}
fn held(pool: Arc<ActiveReadPool>, g: u64) -> Pending {
    let cancel = Arc::new(Cancellation::default());
    let signal = cancel.clone();
    let (reached, ready) = mpsc::sync_channel(0);
    let (resume, release) = mpsc::channel();
    let join = thread::spawn(move || {
        pool.read_with_snapshot(&request(Some(g)), deadline(), signal, |actual, conn| {
            let query_only: i64 = conn
                .pragma_query_value(None, "query_only", |r| r.get(0))
                .unwrap();
            assert_eq!(query_only, 1);
            assert!(conn.is_readonly(rusqlite::MAIN_DB).unwrap());
            let denied = conn
                .execute("CREATE TABLE forbidden_write (id INTEGER)", [])
                .unwrap_err();
            assert_eq!(
                denied.sqlite_error_code(),
                Some(rusqlite::ErrorCode::ReadOnly)
            );
            assert_eq!(conn.total_changes(), 0);
            reached.send(actual).unwrap();
            release.recv_timeout(Duration::from_secs(8)).unwrap();
        })
    });
    assert_eq!(ready.recv_timeout(Duration::from_secs(8)).unwrap(), g);
    Pending {
        cancel,
        resume,
        join,
    }
}
impl Pending {
    fn finish(self) -> Result<Vec<u8>> {
        self.resume.send(()).unwrap();
        self.join.join().unwrap()
    }
}
fn read(pool: &ActiveReadPool, g: Option<u64>) -> Result<Vec<u8>> {
    pool.read(&request(g), deadline(), Arc::new(Cancellation::default()))
}

#[test]
fn two_pinned_wal_snapshots_keep_generation_while_writer_and_third_reader_advance() {
    let f = Fixture::new();
    let a = held(f.pool.clone(), 1);
    let b = held(f.pool.clone(), 1);
    assert_eq!(apply(&f.db, "two", 1, 7, true).unwrap(), 2);
    check(&read(&f.pool, Some(2)).unwrap(), 2, 7, true);
    check(&a.finish().unwrap(), 1, 5, false);
    check(&b.finish().unwrap(), 1, 5, false);
    assert_eq!(read(&f.pool, Some(1)).unwrap_err().code, "stale-generation");
}
#[test]
fn host_serializes_competing_writes_and_failed_projection_never_becomes_visible() {
    let f = Fixture::new();
    let gate = Arc::new(Barrier::new(3));
    let mut joins = Vec::new();
    for version in ["two", "three"] {
        let db = f.db.clone();
        let gate = gate.clone();
        joins.push(thread::spawn(move || {
            gate.wait();
            apply(&db, version, 1, 7, true)
        }));
    }
    gate.wait();
    let outcomes: Vec<_> = joins.into_iter().map(|j| j.join().unwrap()).collect();
    assert_eq!(outcomes.iter().filter(|r| r.is_ok()).count(), 1);
    assert_eq!(
        outcomes.iter().find_map(|r| r.as_ref().err()).unwrap().code,
        "stale-generation"
    );
    check(&read(&f.pool, Some(2)).unwrap(), 2, 7, true);
    {
        let writer = f.db.lock().unwrap();
        writer.execute_batch("CREATE TRIGGER test_reject BEFORE INSERT ON catalog_effective_part BEGIN SELECT RAISE(ABORT,'synthetic rollback'); END;").unwrap();
    }
    assert!(f
        .db
        .mutate(
            2,
            Mutation::Enabled {
                package_id: "fixture".into(),
                enabled: false
            }
        )
        .is_ok());
    // A re-enable must rebuild the projection and fail atomically.
    let g = f.db.generation().unwrap();
    assert!(f
        .db
        .mutate(
            g,
            Mutation::Enabled {
                package_id: "fixture".into(),
                enabled: true
            }
        )
        .is_err());
    assert_eq!(f.db.generation().unwrap(), g);
    let v = frames(&read(&f.pool, Some(g)).unwrap());
    assert!(v[1]["parts"].as_array().unwrap().is_empty());
    f.db.lock()
        .unwrap()
        .execute_batch("DROP TRIGGER test_reject")
        .unwrap();
}
#[test]
fn four_slots_bound_admission_cancel_independently_and_free_before_slow_delivery() {
    let f = Fixture::new();
    let mut readers = Vec::new();
    for _ in 0..4 {
        readers.push(held(f.pool.clone(), 1));
    }
    assert_eq!(
        read(&f.pool, None).unwrap_err().code,
        "database-unavailable"
    );
    let a = readers.remove(0);
    a.cancel.cancel();
    assert_eq!(a.finish().unwrap_err().code, "cancelled");
    let queued = read(&f.pool, Some(1)).unwrap(); // deliberately retained, no SQLite transaction
    assert_eq!(apply(&f.db, "two", 1, 7, true).unwrap(), 2);
    for pending in readers {
        check(&pending.finish().unwrap(), 1, 5, false);
    }
    check(&queued, 1, 5, false);
    check(&read(&f.pool, Some(2)).unwrap(), 2, 7, true);
    f.pool.stop(deadline()).unwrap();
    f.db.close_until(deadline()).unwrap();
}
#[test]
fn revoke_stops_admission_cancels_reads_and_old_pool_cannot_reopen_after_drain_timeout() {
    let f = Fixture::new();
    let old = read(&f.pool, Some(1)).unwrap();
    let pending = held(f.pool.clone(), 1);
    assert_eq!(
        f.pool.stop(Instant::now()).unwrap_err().code,
        "database-unavailable"
    );
    assert!(!f.pool.is_open());
    assert!(read(&f.pool, None).is_err());
    assert_eq!(pending.finish().unwrap_err().code, "cancelled");
    f.pool.stop(deadline()).unwrap();
    let new = ActiveReadPool::open(&f.db).unwrap();
    assert!(new.is_open());
    assert!(!f.pool.is_open());
    check(&old, 1, 5, false);
    check(&read(&new, Some(1)).unwrap(), 1, 5, false);
    new.stop(deadline()).unwrap();
}
#[test]
fn active_reads_do_not_advance_generation_and_closed_cli_path_stays_fail_closed() {
    let f = Fixture::new();
    let db = f.root.join("catalog/catalog.sqlite3");
    let hash = |p: &PathBuf| Sha256::digest(fs::read(p).unwrap()).to_vec();
    let before = hash(&db);
    check(&read(&f.pool, Some(1)).unwrap(), 1, 5, false);
    assert_eq!(hash(&db), before);
    assert_eq!(f.db.generation().unwrap(), 1);
    assert!(crate::desktop::catalog::catalog_readonly::summary_profile(&f.root).is_err());
    f.pool.stop(deadline()).unwrap();
    f.db.close_until(deadline()).unwrap();
    #[cfg(windows)]
    assert_eq!(
        crate::desktop::catalog::catalog_readonly::summary_profile(&f.root).unwrap()["generation"],
        1
    );
    #[cfg(not(windows))]
    assert_eq!(
        crate::desktop::catalog::catalog_readonly::summary_profile(&f.root)
            .unwrap_err()
            .code,
        "database-recovery-required"
    );
}

#[test]
fn sqlite_interrupt_terminates_one_transaction_vm_without_cancelling_peer() {
    let f = Fixture::new();
    let peer = held(f.pool.clone(), 1);
    let cancellation = Arc::new(Cancellation::default());
    let signal = cancellation.clone();
    let pool = f.pool.clone();
    let (ready, arrival) = mpsc::sync_channel(0);
    let task = thread::spawn(move || {
        pool.read_with_snapshot(&request(Some(1)),deadline(),signal,|actual,tx| {
        assert_eq!(actual,1);ready.send(()).unwrap();
        let query=tx.query_row("WITH RECURSIVE seq(x) AS (SELECT 0 UNION ALL SELECT x+1 FROM seq WHERE x<100000000) SELECT sum(x) FROM seq",[],|r|r.get::<_,i64>(0));
        assert_eq!(query.unwrap_err().sqlite_error_code(),Some(rusqlite::ErrorCode::OperationInterrupted));
    })
    });
    arrival.recv_timeout(Duration::from_secs(5)).unwrap();
    cancellation.cancel();
    assert_eq!(task.join().unwrap().unwrap_err().code, "cancelled");
    check(&peer.finish().unwrap(), 1, 5, false);
    check(&read(&f.pool, Some(1)).unwrap(), 1, 5, false);
}
#[test]
fn active_snapshot_rejects_logical_byte_overflow_without_advancing_generation() {
    let f = Fixture::new();
    {
        let writer = f.db.lock().unwrap();
        writer.execute_batch("CREATE TABLE synthetic_padding(bytes BLOB); INSERT INTO synthetic_padding VALUES(zeroblob(134217728));").unwrap();
    }
    assert_eq!(read(&f.pool, Some(1)).unwrap_err().code, "query-budget");
    assert_eq!(f.db.generation().unwrap(), 1);
}
