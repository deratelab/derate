//! Isolated native-process active reader tests. No public active CLI, no genuine profile.
use super::{
    catalog_active_read::{
        active_batch, active_batch_close_fault, active_batch_with_hook, ActiveReadGuard,
    },
    catalog_lifecycle::{Lifecycle, ReadLease},
    catalog_permit_transport::{Channel, Server, VerifiedImage},
    catalog_schema,
};
use fs2::FileExt;
use rusqlite::{params, Connection};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeMap,
    ffi::c_void,
    fs::{self, File, OpenOptions},
    os::windows::ffi::OsStrExt,
    path::{Path, PathBuf},
    process::{Child, Command},
    sync::atomic::AtomicBool,
    time::{Duration, Instant, SystemTime},
};

const CHILD: &str = "DERATE_C6_ACTIVE_TEST_UUID";
const PIPE: &str = "DERATE_C6_ACTIVE_TEST_PIPE";
const MODE: &str = "DERATE_C6_ACTIVE_TEST_MODE";
const TEST_NAME: &str = "desktop::catalog::catalog_active_tests::active_reader_child";
const MAIN_LIMIT: u64 = 128 * 1024 * 1024;
const WAL_LIMIT: u64 = 64 * 1024 * 1024;
const SHM_LIMIT: u64 = 4 * 1024 * 1024;

fn fixture_path(id: uuid::Uuid) -> PathBuf {
    std::env::temp_dir().join(format!("derate-active-read-test-{id}"))
}
fn deadline() -> Instant {
    Instant::now() + Duration::from_secs(10)
}
struct Fixture {
    id: uuid::Uuid,
    root: PathBuf,
    _host_lock: File,
    lifecycle: Lifecycle,
}
impl Fixture {
    fn new() -> Self {
        Self::create(uuid::Uuid::new_v4())
    }
    fn create(id: uuid::Uuid) -> Self {
        let root = fixture_path(id);
        fs::create_dir(&root).unwrap();
        fs::create_dir(root.join("catalog")).unwrap();
        let host_lock = OpenOptions::new()
            .create_new(true)
            .read(true)
            .write(true)
            .open(root.join("catalog/catalog-host.lock"))
            .unwrap();
        host_lock.try_lock_exclusive().unwrap();
        let lifecycle = Lifecycle::initialize(&root.join("catalog")).unwrap();
        Self {
            id,
            root,
            _host_lock: host_lock,
            lifecycle,
        }
    }
    fn catalog(&self) -> PathBuf {
        self.root.join("catalog")
    }
    fn db(&self) -> PathBuf {
        self.catalog().join("catalog.sqlite3")
    }
    fn wal(&self) -> PathBuf {
        self.catalog().join("catalog.sqlite3-wal")
    }
    fn shm(&self) -> PathBuf {
        self.catalog().join("catalog.sqlite3-shm")
    }
    fn writer(&mut self) -> Connection {
        self.writer_with_pages(None)
    }
    fn writer_with_pages(&mut self, requested_pages: Option<u64>) -> Connection {
        self.writer_with_live_padding(requested_pages, false)
    }
    fn writer_with_live_padding(
        &mut self,
        requested_pages: Option<u64>,
        fill_live: bool,
    ) -> Connection {
        let db = Connection::open(self.db()).unwrap();
        db.execute_batch(catalog_schema::PURE_V6_SCHEMA).unwrap();
        db.execute_batch("INSERT INTO catalog_state VALUES(1,7); PRAGMA user_version=6;")
            .unwrap();
        for (id, priority, hash, status, ohm) in [
            ("winner", 0, "a", "verified", 10),
            ("shadow", 1, "b", "draft", 20),
        ] {
            let stamp = "2025-01-01T00:00:00Z";
            let source = format!("external:{id}");
            let manifest = json!({"protocolVersion":"derate.catalog/1.0","packageId":id,"version":"v1","generatedAt":stamp});
            db.execute("INSERT INTO catalog_pack VALUES(?1,'v1',?2,?3,'2025-01-01T00:00:00.000000000Z',?4,'external',?5,1)",
                params![id,hash.repeat(64),stamp,source,manifest.to_string()]).unwrap();
            db.execute(
                "INSERT INTO catalog_mount VALUES(?1,'v1',?2,'reference',1,?3)",
                params![id, source, priority],
            )
            .unwrap();
            db.execute(
                "INSERT INTO catalog_source_binding VALUES(?1,?2)",
                params![id, source],
            )
            .unwrap();
            let record = json!({"mfr":"test","mpn":"R1","schemaKey":"resistor","status":status,"specs":{"resistanceOhm":ohm}});
            db.execute("INSERT INTO catalog_pack_part VALUES(?1,'v1','test:R1','test','R1','resistor',?2,?3)",
                params![id,status,record.to_string()]).unwrap();
        }
        db.execute_batch("INSERT INTO catalog_effective_part VALUES('test:R1','winner','v1','resistor','verified');").unwrap();
        if fill_live {
            // Retain valid v6 rows rather than a giant freelist: this leaves
            // a small free-page allowance, so logical overflow can be isolated
            // without making the WAL exceed its own independent physical cap.
            let rows = 18000i64;
            let pad = "x".repeat(5900);
            db.execute("WITH RECURSIVE t(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM t WHERE i<?1) INSERT INTO catalog_pack_part SELECT 'winner','v1','test:W'||i,'test','W'||i,'resistor','verified',json_object('mfr','test','mpn','W'||i,'schemaKey','resistor','status','verified','note',?2) FROM t",params![rows,pad]).unwrap();
            db.execute("INSERT INTO catalog_effective_part SELECT part_key,package_id,version,schema_key,status FROM catalog_pack_part WHERE package_id='winner' AND part_key!='test:R1'",[]).unwrap();
            db.execute(
                "UPDATE catalog_pack SET part_count=?1 WHERE package_id='winner'",
                [rows + 1],
            )
            .unwrap();
        }
        if let Some(target) = requested_pages {
            assert_eq!(
                db.pragma_query_value(None, "page_size", |r| r
                    .get::<_, i64>(0)
                    .map(|n| u64::try_from(n).unwrap()))
                    .unwrap(),
                4096
            );
            db.execute_batch("CREATE TABLE padding(x BLOB);").unwrap();
            let pages = || {
                db.pragma_query_value(None, "page_count", |r| {
                    r.get::<_, i64>(0).map(|n| u64::try_from(n).unwrap())
                })
                .unwrap()
            };
            db.execute(
                "INSERT INTO padding VALUES(zeroblob(?1))",
                [i64::try_from((target - pages() - 32) * 4092).unwrap()],
            )
            .unwrap();
            while pages() < target {
                db.execute("INSERT INTO padding VALUES(zeroblob(3968))", [])
                    .unwrap();
            }
            assert_eq!(pages(), target);
            db.execute_batch("DROP TABLE padding;").unwrap();
            assert_eq!(pages(), target);
            assert_eq!(fs::metadata(self.db()).unwrap().len(), target * 4096);
        }
        catalog_schema::verify_full(&db).unwrap();
        let mode: String = db
            .query_row("PRAGMA journal_mode=WAL", [], |r| r.get(0))
            .unwrap();
        assert_eq!(mode, "wal");
        db.execute_batch("PRAGMA wal_autocheckpoint=0; PRAGMA synchronous=FULL; UPDATE catalog_state SET generation=7;").unwrap();
        assert!(self.wal().is_file() && self.shm().is_file());
        catalog_schema::verify_full(&db).unwrap();
        self.lifecycle.publish().unwrap();
        db
    }
    fn start(&mut self, mode: &str) -> Owned {
        let exe = std::env::current_exe().unwrap();
        let image = VerifiedImage::pin(&exe).unwrap();
        let mut server = Server::bind().unwrap();
        let child = Owned(
            Command::new(&exe)
                .args(["--exact", TEST_NAME, "--nocapture"])
                .env(CHILD, self.id.to_string())
                .env(PIPE, server.name())
                .env(MODE, mode)
                .spawn()
                .unwrap(),
        );
        let end = deadline();
        let channel = server.accept(&image, end).unwrap();
        self.lifecycle.authorize(channel, end).unwrap();
        child
    }
    fn report(&self, mode: &str) -> Value {
        let path = self.root.join(format!("receipt-{mode}"));
        let end = deadline();
        while !path.exists() {
            assert!(Instant::now() < end, "reader process did not report");
            std::thread::sleep(Duration::from_millis(5));
        }
        // Reader atomically renames the completed result file.
        serde_json::from_slice(&fs::read(path).unwrap()).unwrap()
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
            assert!(Instant::now() < end, "reader process did not finish");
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
struct Cleanup(PathBuf, uuid::Uuid);
impl Drop for Cleanup {
    fn drop(&mut self) {
        let Ok(tmp) = std::env::temp_dir().canonicalize() else {
            return;
        };
        let Ok(actual) = self.0.canonicalize() else {
            return;
        };
        let Ok(meta) = fs::symlink_metadata(&self.0) else {
            return;
        };
        if self.0 == fixture_path(self.1)
            && actual.parent() == Some(tmp.as_path())
            && meta.is_dir()
            && !catalog_schema::reparse(&meta)
        {
            let _ = fs::remove_dir_all(actual);
        }
    }
}
fn read_bytes(path: &Path) -> Vec<u8> {
    let len = fs::metadata(path).unwrap().len();
    if len == 0 {
        return Vec::new();
    } // empty locked coordination file; no byte read needed
    if path
        .file_name()
        .unwrap()
        .to_string_lossy()
        .ends_with("-shm")
    {
        use std::os::windows::io::AsRawHandle;
        #[link(name = "kernel32")]
        extern "system" {
            fn CreateFileMappingW(
                file: *mut c_void,
                security: *const c_void,
                protect: u32,
                high: u32,
                low: u32,
                name: *const u16,
            ) -> *mut c_void;
            fn MapViewOfFile(
                mapping: *mut c_void,
                access: u32,
                high: u32,
                low: u32,
                size: usize,
            ) -> *mut c_void;
            fn UnmapViewOfFile(view: *const c_void) -> i32;
            fn CloseHandle(handle: *mut c_void) -> i32;
        }
        // A read-only mapping can observe SHM bytes even where native byte-range
        // locks deliberately deny ReadFile (Win32 ERROR_LOCK_VIOLATION).
        let file = File::open(path).unwrap();
        let mapping = unsafe {
            CreateFileMappingW(
                file.as_raw_handle(),
                std::ptr::null(),
                2,
                0,
                0,
                std::ptr::null(),
            )
        };
        assert!(!mapping.is_null());
        let view = unsafe { MapViewOfFile(mapping, 4, 0, 0, len as usize) };
        if view.is_null() {
            unsafe { CloseHandle(mapping) };
            panic!("synthetic SHM read-only mapping failed");
        }
        let bytes = unsafe { std::slice::from_raw_parts(view.cast::<u8>(), len as usize).to_vec() };
        assert_ne!(unsafe { UnmapViewOfFile(view) }, 0);
        assert_ne!(unsafe { CloseHandle(mapping) }, 0);
        bytes
    } else {
        fs::read(path).unwrap()
    }
}
fn bytes_of(path: &Path) -> (String, SystemTime, u64) {
    let data = read_bytes(path);
    let m = fs::metadata(path).unwrap();
    (
        format!("{:x}", Sha256::digest(data)),
        m.modified().unwrap(),
        m.len(),
    )
}
fn file_group(root: &Path) -> BTreeMap<String, (String, SystemTime, u64)> {
    fs::read_dir(root)
        .unwrap()
        .map(|entry| {
            let e = entry.unwrap();
            (e.file_name().into_string().unwrap(), bytes_of(&e.path()))
        })
        .collect()
}
#[repr(C)]
#[derive(Default)]
struct IoCounts {
    read_ops: u64,
    write_ops: u64,
    other_ops: u64,
    read_bytes: u64,
    write_bytes: u64,
    other_bytes: u64,
}
#[link(name = "kernel32")]
extern "system" {
    fn GetCurrentProcess() -> *mut c_void;
    fn GetProcessIoCounters(handle: *mut c_void, counters: *mut IoCounts) -> i32;
    fn FindFirstChangeNotificationW(path: *const u16, subtree: i32, filter: u32) -> *mut c_void;
    fn FindCloseChangeNotification(handle: *mut c_void) -> i32;
    fn WaitForSingleObject(handle: *mut c_void, millis: u32) -> u32;
}
fn io_counts() -> IoCounts {
    let mut value = IoCounts::default();
    // SAFETY: documented IO_COUNTERS layout, current process pseudo handle, live storage.
    assert_ne!(
        unsafe { GetProcessIoCounters(GetCurrentProcess(), &mut value) },
        0
    );
    value
}
struct NameWatch(*mut c_void);
impl NameWatch {
    fn new(path: &Path) -> Self {
        let wide: Vec<u16> = path
            .as_os_str()
            .encode_wide()
            .chain(std::iter::once(0))
            .collect();
        // SAFETY: NUL-terminated directory path; FILE_NOTIFY_CHANGE_FILE_NAME only.
        let handle = unsafe { FindFirstChangeNotificationW(wide.as_ptr(), 0, 1) };
        assert!(!handle.is_null() && handle as isize != -1);
        Self(handle)
    }
    fn unchanged(&self) {
        // SAFETY: retained valid notification handle; WAIT_TIMEOUT means no filename event.
        assert_eq!(unsafe { WaitForSingleObject(self.0, 25) }, 258);
    }
}
impl Drop for NameWatch {
    fn drop(&mut self) {
        unsafe {
            FindCloseChangeNotification(self.0);
        }
    }
}
fn write_receipt(root: &Path, mode: &str, value: &Value) {
    let tmp = root.join(format!("receipt-{mode}.tmp"));
    fs::write(&tmp, serde_json::to_vec(value).unwrap()).unwrap();
    fs::rename(tmp, root.join(format!("receipt-{mode}"))).unwrap();
}
#[test]
fn active_reader_child() {
    let Ok(raw) = std::env::var(CHILD) else {
        return;
    };
    let id = uuid::Uuid::parse_str(&raw).unwrap();
    let root = fixture_path(id);
    let mode = std::env::var(MODE).unwrap();
    assert!([
        "read",
        "stale",
        "read-again",
        "pause-1",
        "pause-2",
        "new-generation",
        "pause-revoke",
        "pause-host-loss",
        "preflight",
        "cancelled",
        "cancel-snapshot",
        "pause-timeout",
        "preflight-host-loss",
        "close-fault",
        "short-budget"
    ]
    .contains(&mode.as_str()));
    let image = VerifiedImage::pin(&std::env::current_exe().unwrap()).unwrap();
    let end = deadline();
    let channel = Channel::connect(&std::env::var(PIPE).unwrap(), &image, end).unwrap();
    let lease = ReadLease::acquire(&root.join("catalog"), channel, end).unwrap();
    let before = io_counts();
    let started = Instant::now();
    let end = if mode == "short-budget" {
        started + Duration::from_millis(100)
    } else {
        end
    };
    super::catalog_readonly::VERIFY_READS.with(|count| count.set(0));
    let cancel = AtomicBool::new(mode == "cancelled");
    let result = if mode == "preflight" {
        ActiveReadGuard::prepare(lease, &root, end, &cancel).map(|_| Vec::new())
    } else if mode == "preflight-host-loss" {
        (|| {
            let guard = ActiveReadGuard::prepare(lease, &root, end, &cancel)?;
            fs::write(root.join("ready-preflight-host-loss"), b"pinned").unwrap();
            while !root.join("resume-readers").exists() {
                assert!(Instant::now() < end);
                std::thread::sleep(Duration::from_millis(5));
            }
            guard.validate(&cancel)?;
            Ok(Vec::new())
        })()
    } else {
        let generation = if mode == "stale" {
            6
        } else if mode == "new-generation" {
            8
        } else {
            7
        };
        let request = json!({"mode":"lookup","generation":generation,"partKeys":["test:R1","test:missing"],"includeSummary":true});
        if mode == "close-fault" {
            active_batch_close_fault(
                lease,
                &root,
                &serde_json::to_vec(&request).unwrap(),
                end,
                &cancel,
            )
        } else if mode == "cancel-snapshot" {
            active_batch_with_hook(
                lease,
                &root,
                &serde_json::to_vec(&request).unwrap(),
                end,
                &cancel,
                || cancel.store(true, std::sync::atomic::Ordering::Release),
            )
        } else if mode.starts_with("pause-") {
            active_batch_with_hook(
                lease,
                &root,
                &serde_json::to_vec(&request).unwrap(),
                end,
                &cancel,
                || {
                    fs::write(root.join(format!("ready-{mode}")), b"snapshot").unwrap();
                    while !root.join("resume-readers").exists() {
                        assert!(Instant::now() < end, "snapshot hook timeout");
                        std::thread::sleep(Duration::from_millis(5));
                    }
                },
            )
        } else {
            active_batch(
                lease,
                &root,
                &serde_json::to_vec(&request).unwrap(),
                end,
                &cancel,
            )
        }
    };
    let after = io_counts();
    let report = match result {
        Ok(bytes) => {
            let frames: Vec<Value> = bytes
                .split(|&b| b == b'\n')
                .filter(|line| !line.is_empty())
                .map(|line| serde_json::from_slice(line).unwrap())
                .collect();
            json!({"ok":true,"frames":frames})
        }
        Err(error) => json!({"ok":false,"code":error.code}),
    };
    let mut report = report;
    report["elapsedUs"] = json!(u64::try_from(started.elapsed().as_micros()).unwrap());
    report["fullChecks"] = json!(super::catalog_readonly::VERIFY_READS.with(|count| count.get()));
    report["writeOps"] = json!(after.write_ops - before.write_ops);
    report["writeBytes"] = json!(after.write_bytes - before.write_bytes);
    write_receipt(&root, &mode, &report);
}

#[test]
fn paused_writer_native_reader_preserves_file_group_and_returns_exact_synthetic_identity() {
    let fixture = Fixture::new();
    let _cleanup = Cleanup(fixture.root.clone(), fixture.id);
    let mut fixture = fixture;
    let writer = fixture.writer();
    let before = file_group(&fixture.catalog());
    let shm_before = read_bytes(&fixture.shm());
    let names = NameWatch::new(&fixture.catalog());
    let mut reader = fixture.start("read");
    reader.join();
    let receipt = fixture.report("read");
    assert_eq!(receipt["ok"], true, "{receipt}");
    assert_eq!(receipt["fullChecks"], 1);
    let frames = receipt["frames"].as_array().unwrap();
    assert_eq!(frames[0]["summary"]["generation"], 7);
    assert_eq!(frames[1]["parts"][0]["partKey"], "test:R1");
    assert_eq!(frames[1]["parts"][0]["packageId"], "winner");
    assert_eq!(
        frames[1]["parts"][0]["record"]["specs"]["resistanceOhm"],
        10
    );
    assert_eq!(frames[1]["missingPartKeys"], json!(["test:missing"]));
    assert_eq!(frames[2]["type"], "complete");
    assert_eq!(receipt["writeOps"], 0);
    assert_eq!(receipt["writeBytes"], 0);
    println!(
        "native-paused-reader: fullChecks={} writeOps={} writeBytes={} elapsedUs={}",
        receipt["fullChecks"], receipt["writeOps"], receipt["writeBytes"], receipt["elapsedUs"]
    );
    let after = file_group(&fixture.catalog());
    assert_eq!(
        before.keys().collect::<Vec<_>>(),
        after.keys().collect::<Vec<_>>()
    );
    for key in before.keys().filter(|key| !key.ends_with("-shm")) {
        assert_eq!(before[key], after[key], "{key}");
    }
    let shm_after = read_bytes(&fixture.shm());
    assert_eq!(shm_before.len(), shm_after.len());
    // SQLite wal-index header copies occupy bytes 0..96; nBackfill 96..100;
    // the five aReadMark values occupy 100..120 in wal-index page 0.
    assert!(shm_before
        .iter()
        .zip(&shm_after)
        .enumerate()
        .all(|(i, (a, b))| a == b || (100..120).contains(&i)));
    names.unchanged();
    let mut stale = fixture.start("stale");
    stale.join();
    assert_eq!(fixture.report("stale")["code"], "stale-generation");
    let mut cancelled = fixture.start("cancelled");
    cancelled.join();
    assert_eq!(fixture.report("cancelled")["code"], "cancelled");
    fixture.lifecycle.drain(deadline()).unwrap();
    writer.close().unwrap();
}

#[test]
fn two_authenticated_readers_retain_generation_across_legitimate_writer_commit() {
    let fixture = Fixture::new();
    let _cleanup = Cleanup(fixture.root.clone(), fixture.id);
    let mut fixture = fixture;
    let writer = fixture.writer();
    let mut first = fixture.start("pause-1");
    let mut second = fixture.start("pause-2");
    let end = deadline();
    while !fixture.root.join("ready-pause-1").exists()
        || !fixture.root.join("ready-pause-2").exists()
    {
        assert!(Instant::now() < end, "two snapshots not pinned");
        std::thread::sleep(Duration::from_millis(5));
    }
    writer
        .execute("UPDATE catalog_state SET generation=8", [])
        .unwrap();
    assert_eq!(
        writer
            .query_row("SELECT generation FROM catalog_state", [], |r| r
                .get::<_, i64>(0))
            .unwrap(),
        8
    );
    fs::write(fixture.root.join("resume-readers"), b"resume").unwrap();
    first.join();
    second.join();
    for mode in ["pause-1", "pause-2"] {
        let receipt = fixture.report(mode);
        assert_eq!(receipt["ok"], true, "{receipt}");
        assert_eq!(receipt["frames"][0]["summary"]["generation"], 7);
        assert_eq!(receipt["frames"][1]["generation"], 7);
        assert_eq!(receipt["frames"][2]["generation"], 7);
        assert_eq!(
            receipt["frames"][1]["parts"][0]["record"]["specs"]["resistanceOhm"],
            10
        );
    }
    catalog_schema::verify_full(&writer).unwrap();
    let mut new_reader = fixture.start("new-generation");
    new_reader.join();
    assert_eq!(
        fixture.report("new-generation")["frames"][0]["summary"]["generation"],
        8
    );
    fixture.lifecycle.drain(deadline()).unwrap();
    writer.close().unwrap();
}

#[test]
fn real_valid_freelist_main_and_logical_exact_limit_is_readable_and_one_page_over_refused() {
    for pages in [32768, 32769] {
        let fixture = Fixture::new();
        let _cleanup = Cleanup(fixture.root.clone(), fixture.id);
        let mut fixture = fixture;
        let writer = fixture.writer_with_pages(Some(pages));
        assert_eq!(fs::metadata(fixture.db()).unwrap().len(), pages * 4096);
        let before = bytes_of(&fixture.db());
        let mut reader = fixture.start("read");
        reader.join();
        let receipt = fixture.report("read");
        println!(
            "valid-capacity fixture: bytes={} ok={} fullChecks={} elapsedUs={} code={}",
            pages * 4096,
            receipt["ok"],
            receipt["fullChecks"],
            receipt["elapsedUs"],
            receipt["code"]
        );
        if pages == 32768 {
            assert_eq!(receipt["ok"], true, "{receipt}");
            assert_eq!(receipt["frames"][0]["summary"]["generation"], 7);
        } else {
            assert_eq!(receipt["code"], "query-budget", "{receipt}");
        }
        assert_eq!(before, bytes_of(&fixture.db()));
        fixture.lifecycle.drain(deadline()).unwrap();
        writer.close().unwrap();
    }
}

#[test]
fn authenticated_preflight_rejects_absent_companions_and_physical_budget_overflow_without_writes() {
    for mode in [
        "missing-wal",
        "missing-shm",
        "main-over",
        "wal-over",
        "shm-over",
        "exact",
    ] {
        let fixture = Fixture::new();
        let _cleanup = Cleanup(fixture.root.clone(), fixture.id);
        let mut fixture = fixture;
        // A legitimate isolated writer creates a valid main, then closes.
        // Companions below deliberately model invalid/missing physical groups;
        // these are admission budget probes, NOT valid SQLite WAL fixtures.
        let writer = fixture.writer();
        writer.close().unwrap();
        if mode != "missing-wal" {
            File::create(fixture.wal())
                .unwrap()
                .set_len(if mode == "wal-over" {
                    WAL_LIMIT + 1
                } else if mode == "exact" {
                    WAL_LIMIT
                } else {
                    4096
                })
                .unwrap();
        }
        if mode != "missing-shm" {
            File::create(fixture.shm())
                .unwrap()
                .set_len(if mode == "shm-over" {
                    SHM_LIMIT + 1
                } else if mode == "exact" {
                    SHM_LIMIT
                } else {
                    32768
                })
                .unwrap();
        }
        if mode == "main-over" {
            OpenOptions::new()
                .write(true)
                .open(fixture.db())
                .unwrap()
                .set_len(MAIN_LIMIT + 1)
                .unwrap();
        } else if mode == "exact" {
            OpenOptions::new()
                .write(true)
                .open(fixture.db())
                .unwrap()
                .set_len(MAIN_LIMIT)
                .unwrap();
        }
        let before = file_group(&fixture.catalog());
        let names = NameWatch::new(&fixture.catalog());
        let mut reader = fixture.start("preflight");
        reader.join();
        let receipt = fixture.report("preflight");
        println!(
            "physical boundary {mode}: main={} WAL={:?} SHM={:?} code={} elapsedUs={}",
            fs::metadata(fixture.db()).unwrap().len(),
            fs::metadata(fixture.wal()).ok().map(|m| m.len()),
            fs::metadata(fixture.shm()).ok().map(|m| m.len()),
            receipt["code"],
            receipt["elapsedUs"]
        );
        match mode {
            "main-over" | "wal-over" | "shm-over" => {
                assert_eq!(receipt["code"], "query-budget", "{mode}: {receipt}")
            }
            "missing-wal" | "missing-shm" => assert_eq!(
                receipt["code"], "database-recovery-required",
                "{mode}: {receipt}"
            ),
            // A malformed exactly sized companion may fail structural admission;
            // it must not be rejected merely because size equals its ceiling.
            _ => assert_ne!(receipt["code"], "query-budget", "{receipt}"),
        }
        assert_eq!(receipt["writeOps"], 0);
        assert_eq!(receipt["writeBytes"], 0);
        assert_eq!(before, file_group(&fixture.catalog()));
        names.unchanged();
        fixture.lifecycle.drain(deadline()).unwrap();
    }
}

#[test]
fn revocation_after_snapshot_blocks_result_and_releases_reader_before_drain() {
    let fixture = Fixture::new();
    let _cleanup = Cleanup(fixture.root.clone(), fixture.id);
    let mut fixture = fixture;
    let writer = fixture.writer();
    let mut reader = fixture.start("pause-revoke");
    let end = deadline();
    while !fixture.root.join("ready-pause-revoke").exists() {
        assert!(Instant::now() < end, "reader did not bind snapshot");
        std::thread::sleep(Duration::from_millis(5));
    }
    // Drain first invalidates the authoritative live channel; the actual
    // reader still owns its lifecycle lock so this short drain must not pass.
    assert!(fixture
        .lifecycle
        .drain(Instant::now() + Duration::from_millis(100))
        .is_err());
    let main = bytes_of(&fixture.db());
    let wal = bytes_of(&fixture.wal());
    fs::write(fixture.root.join("resume-readers"), b"resume").unwrap();
    reader.join();
    let receipt = fixture.report("pause-revoke");
    assert_eq!(receipt["ok"], false, "{receipt}");
    assert!(receipt.get("frames").is_none());
    assert_eq!(main, bytes_of(&fixture.db()));
    assert_eq!(wal, bytes_of(&fixture.wal()));
    fixture.lifecycle.drain(deadline()).unwrap();
    writer.close().unwrap();
}

const HOST_TEST: &str = "desktop::catalog::catalog_active_tests::active_host_child";
#[test]
fn active_host_child() {
    let Ok(raw) = std::env::var("DERATE_C6_ACTIVE_HOST_TEST_UUID") else {
        return;
    };
    let id = uuid::Uuid::parse_str(&raw).unwrap();
    let mut fixture = Fixture::create(id);
    let _writer = fixture.writer();
    let exe = std::env::current_exe().unwrap();
    let image = VerifiedImage::pin(&exe).unwrap();
    let mut server = Server::bind().unwrap();
    fs::write(fixture.root.join("host-pipe.tmp"), server.name()).unwrap();
    fs::rename(
        fixture.root.join("host-pipe.tmp"),
        fixture.root.join("host-pipe"),
    )
    .unwrap();
    let channel = server.accept(&image, deadline()).unwrap();
    fixture.lifecycle.authorize(channel, deadline()).unwrap();
    // Only the parent test kills this owned process in the crash case.
    let end = deadline();
    while Instant::now() < end {
        std::thread::sleep(Duration::from_millis(5));
    }
    panic!("host child did not receive synthetic crash");
}
#[test]
fn loss_of_authenticated_host_during_snapshot_blocks_all_provisional_frames() {
    for mode in ["pause-host-loss", "preflight-host-loss"] {
        let id = uuid::Uuid::new_v4();
        let root = fixture_path(id);
        let _cleanup = Cleanup(root.clone(), id);
        let exe = std::env::current_exe().unwrap();
        let mut host = Owned(
            Command::new(&exe)
                .args(["--exact", HOST_TEST, "--nocapture"])
                .env("DERATE_C6_ACTIVE_HOST_TEST_UUID", id.to_string())
                .spawn()
                .unwrap(),
        );
        let end = deadline();
        while !root.join("host-pipe").exists() {
            assert!(Instant::now() < end);
            std::thread::sleep(Duration::from_millis(5));
        }
        let name = fs::read_to_string(root.join("host-pipe")).unwrap();
        let mut reader = Owned(
            Command::new(&exe)
                .args(["--exact", TEST_NAME, "--nocapture"])
                .env(CHILD, id.to_string())
                .env(PIPE, name)
                .env(MODE, mode)
                .spawn()
                .unwrap(),
        );
        let end = deadline();
        while !root.join(format!("ready-{mode}")).exists() {
            assert!(Instant::now() < end);
            std::thread::sleep(Duration::from_millis(5));
        }
        // Terminate only our owned synthetic host process, never PID-based.
        host.0.kill().unwrap();
        host.0.wait().unwrap();
        // The killed writer no longer holds handles. Even before SQLite open,
        // the reader's retained main/WAL/SHM handles prevent path substitution.
        for name in [
            "catalog.sqlite3",
            "catalog.sqlite3-wal",
            "catalog.sqlite3-shm",
        ] {
            let path = root.join("catalog").join(name);
            assert!(fs::rename(&path, path.with_extension("probe-rename-denied")).is_err());
        }
        let main = bytes_of(&root.join("catalog/catalog.sqlite3"));
        let wal = bytes_of(&root.join("catalog/catalog.sqlite3-wal"));
        fs::write(root.join("resume-readers"), b"resume").unwrap();
        reader.join();
        let receipt: Value =
            serde_json::from_slice(&fs::read(root.join(format!("receipt-{mode}"))).unwrap())
                .unwrap();
        assert_eq!(receipt["ok"], false, "{receipt}");
        assert!(receipt.get("frames").is_none());
        assert_eq!(main, bytes_of(&root.join("catalog/catalog.sqlite3")));
        assert_eq!(wal, bytes_of(&root.join("catalog/catalog.sqlite3-wal")));
    }
}

#[test]
fn logical_snapshot_over_limit_refused_with_physical_main_at_exact_ceiling() {
    let fixture = Fixture::new();
    let _cleanup = Cleanup(fixture.root.clone(), fixture.id);
    let mut fixture = fixture;
    let writer = fixture.writer_with_live_padding(Some(32768), true);
    assert_eq!(fs::metadata(fixture.db()).unwrap().len(), MAIN_LIMIT);
    // A healthy wide v6 snapshot, no hook or artificial sleep: the short
    // deadline expires inside real full verification, not at admission.
    let mut timed = fixture.start("short-budget");
    timed.join();
    let timing = fixture.report("short-budget");
    assert_eq!(timing["fullChecks"], 1, "{timing}");
    assert_eq!(timing["code"], "timeout", "{timing}");
    assert!(timing.get("frames").is_none());
    assert_eq!(timing["writeBytes"], 0);
    println!(
        "healthy-wide full-check timeout: elapsedUs={} fullChecks={} code={}",
        timing["elapsedUs"], timing["fullChecks"], timing["code"]
    );
    // The allocated temporary pages are released in this SAME transaction,
    // leaving only the final, exact v6 DDL. The base-file size stays unchanged
    // because auto-checkpoint is disabled. Verify actual WAL size separately.
    writer
        .execute_batch("PRAGMA cache_size=-200000; PRAGMA cache_spill=OFF; BEGIN IMMEDIATE; CREATE TABLE work(x BLOB);")
        .unwrap();
    let free: i64 = writer
        .pragma_query_value(None, "freelist_count", |r| r.get(0))
        .unwrap();
    writer
        .execute("INSERT INTO work VALUES(zeroblob(?1))", [(free + 4) * 4092])
        .unwrap();
    writer.execute_batch("DROP TABLE work; COMMIT;").unwrap();
    catalog_schema::verify_full(&writer).unwrap();
    let pages: i64 = writer
        .pragma_query_value(None, "page_count", |r| r.get(0))
        .unwrap();
    assert!(pages > 32768);
    assert_eq!(fs::metadata(fixture.db()).unwrap().len(), MAIN_LIMIT);
    let wal = fs::metadata(fixture.wal()).unwrap().len();
    let shm = fs::metadata(fixture.shm()).unwrap().len();
    assert!(
        wal <= WAL_LIMIT && shm <= SHM_LIMIT,
        "logical-only fixture did not isolate physical cap (WAL={wal},SHM={shm})"
    );
    println!(
        "logical-only boundary: physicalMain={} logical={} WAL={} SHM={}",
        MAIN_LIMIT,
        pages * 4096,
        wal,
        shm
    );
    let before = bytes_of(&fixture.db());
    let mut reader = fixture.start("read");
    reader.join();
    let receipt = fixture.report("read");
    println!(
        "logical-only rejection elapsedUs={} fullChecks={} code={}",
        receipt["elapsedUs"], receipt["fullChecks"], receipt["code"]
    );
    assert_eq!(receipt["code"], "query-budget", "{receipt}");
    assert_eq!(before, bytes_of(&fixture.db()));
    fixture.lifecycle.drain(deadline()).unwrap();
    writer.close().unwrap();
}

#[test]
fn same_generation_projection_damage_and_inflight_abort_return_no_frames() {
    let fixture = Fixture::new();
    let _cleanup = Cleanup(fixture.root.clone(), fixture.id);
    let mut fixture = fixture;
    let writer = fixture.writer();
    let mut canceled = fixture.start("cancel-snapshot");
    canceled.join();
    let receipt = fixture.report("cancel-snapshot");
    assert_eq!(receipt["code"], "cancelled");
    assert!(receipt.get("frames").is_none());
    let mut timed = fixture.start("pause-timeout");
    let end = deadline();
    while !fixture.root.join("ready-pause-timeout").exists() {
        assert!(Instant::now() < end);
        std::thread::sleep(Duration::from_millis(5));
    }
    std::thread::sleep(Duration::from_millis(2100));
    fs::write(fixture.root.join("resume-readers"), b"resume").unwrap();
    timed.join();
    let receipt = fixture.report("pause-timeout");
    assert_eq!(receipt["code"], "timeout");
    assert!(receipt.get("frames").is_none());
    // Independently verify unchanged generation and corrupt only the disposable
    // effective projection; full verification must not reuse a prior conclusion.
    writer
        .execute(
            "UPDATE catalog_effective_part SET package_id='shadow',status='draft' WHERE part_key='test:R1'",
            [],
        )
        .unwrap();
    assert_eq!(
        writer
            .query_row("SELECT generation FROM catalog_state", [], |r| r
                .get::<_, i64>(0))
            .unwrap(),
        7
    );
    assert!(catalog_schema::verify_lightweight(&writer).is_ok());
    assert!(catalog_schema::verify_full(&writer).is_err());
    let baseline = bytes_of(&fixture.db());
    let wal = bytes_of(&fixture.wal());
    let mut reader = fixture.start("read");
    reader.join();
    let receipt = fixture.report("read");
    assert_eq!(receipt["fullChecks"], 1);
    assert_eq!(receipt["ok"], false);
    assert!(receipt.get("frames").is_none());
    assert_eq!(receipt["writeBytes"], 0);
    assert_eq!(baseline, bytes_of(&fixture.db()));
    assert_eq!(wal, bytes_of(&fixture.wal()));
    fixture.lifecycle.drain(deadline()).unwrap();
    writer.close().unwrap();
}

#[test]
fn actual_sqlite_busy_close_fail_stops_reader_and_os_releases_lease() {
    let fixture = Fixture::new();
    let _cleanup = Cleanup(fixture.root.clone(), fixture.id);
    let mut fixture = fixture;
    let writer = fixture.writer();
    let main = bytes_of(&fixture.db());
    let wal = bytes_of(&fixture.wal());
    let mut reader = fixture.start("close-fault");
    let end = deadline();
    loop {
        if let Some(status) = reader.0.try_wait().unwrap() {
            assert_eq!(status.code(), Some(70));
            break;
        }
        assert!(Instant::now() < end);
        std::thread::sleep(Duration::from_millis(5));
    }
    assert!(!fixture.root.join("receipt-close-fault").exists());
    assert_eq!(main, bytes_of(&fixture.db()));
    assert_eq!(wal, bytes_of(&fixture.wal()));
    fixture.lifecycle.drain(deadline()).unwrap();
    writer.close().unwrap();
}
