#![cfg(feature = "desktop")]
use rusqlite::{params, Connection};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeMap,
    fs,
    path::PathBuf,
    process::{Command, Output},
};

struct Scratch(PathBuf);
impl Scratch {
    fn new() -> Self {
        let path = std::env::temp_dir().join(format!("derate-query-test-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&path).unwrap();
        fs::create_dir(path.join("catalog")).unwrap();
        fs::File::create(path.join("catalog/catalog-host.lock")).unwrap();
        Self(path)
    }
    fn db(&self) -> PathBuf {
        self.0.join("catalog/catalog.sqlite3")
    }
    fn sql(&self) -> Connection {
        Connection::open(self.db()).unwrap()
    }
    fn setup(&self) {
        let db = self.sql();
        db.execute_batch(include_str!("../src/desktop/catalog/catalog_schema.sql"))
            .unwrap();
        db.execute_batch("INSERT INTO catalog_state VALUES(1,7); PRAGMA user_version=6;")
            .unwrap();
        for (id, priority, hash, status, ohm) in [
            ("winner", 0, "a", "verified", 10),
            ("shadow", 1, "b", "draft", 20),
        ] {
            let stamp = "2025-01-01T00:00:00Z";
            let source = format!("external:{id}");
            let manifest = json!({"protocolVersion":"derate.catalog/1.0","packageId":id,"version":"v1","generatedAt":stamp});
            db.execute("INSERT INTO catalog_pack VALUES(?1,'v1',?2,?3,'2025-01-01T00:00:00.000000000Z',?4,'external',?5,1)",params![id,hash.repeat(64),stamp,source,manifest.to_string()]).unwrap();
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
            let record = json!({"mfr":"test","mpn":"R1","schemaKey":"resistor","status":status,"specs":{"resistanceOhm":ohm},"verification":{"verifiedBy":"synthetic"}});
            db.execute("INSERT INTO catalog_pack_part VALUES(?1,'v1','test:R1','test','R1','resistor',?2,?3)",params![id,status,record.to_string()]).unwrap();
        }
        db.execute_batch("INSERT INTO catalog_effective_part VALUES('test:R1','winner','v1','resistor','verified');").unwrap();
    }
    fn query(&self, args: &[&str]) -> Output {
        Command::new(env!("CARGO_BIN_EXE_derate-catalog"))
            .arg("query")
            .arg(&self.0)
            .args(args)
            .output()
            .unwrap()
    }
    fn fingerprint(&self) -> BTreeMap<String, (String, std::time::SystemTime)> {
        fs::read_dir(self.0.join("catalog"))
            .unwrap()
            .map(|entry| {
                let entry = entry.unwrap();
                (
                    entry.file_name().into_string().unwrap(),
                    (
                        format!("{:x}", Sha256::digest(fs::read(entry.path()).unwrap())),
                        entry.metadata().unwrap().modified().unwrap(),
                    ),
                )
            })
            .collect()
    }
    fn rejected(&self, args: &[&str], code: &str) {
        let before = self.fingerprint();
        let out = self.query(args);
        assert!(!out.status.success());
        let e = String::from_utf8_lossy(&out.stderr);
        assert!(e.starts_with(code), "{e}");
        assert!(!e.contains(self.0.to_str().unwrap()));
        assert!(out.stdout.is_empty());
        let after = self.fingerprint();
        if before.contains_key("catalog.sqlite3-journal") {
            // Windows reports write timestamps asynchronously for the still-open writer.
            // Compare bytes and names while its transaction is pending.
            assert_eq!(
                before.iter().map(|(k, v)| (k, &v.0)).collect::<Vec<_>>(),
                after.iter().map(|(k, v)| (k, &v.0)).collect::<Vec<_>>()
            );
        } else {
            assert_eq!(before, after);
        }
    }
}
impl Drop for Scratch {
    fn drop(&mut self) {
        for entry in fs::read_dir(self.0.join("catalog")).unwrap() {
            fs::remove_file(entry.unwrap().path()).unwrap();
        }
        fs::remove_dir(self.0.join("catalog")).unwrap();
        fs::remove_dir(&self.0).unwrap();
    }
}

#[test]
fn real_cli_only_returns_effective_winner_and_preserves_original() {
    let s = Scratch::new();
    s.setup();
    let before = s.fingerprint();
    let out = s.query(&["7", "0", "200"]);
    assert!(
        out.status.success(),
        "{}",
        String::from_utf8_lossy(&out.stderr)
    );
    let r: Value = serde_json::from_slice(&out.stdout).unwrap();
    assert_eq!(r["total"], 1);
    assert_eq!(r["generation"], 7);
    assert_eq!(r["parts"][0]["packageId"], "winner");
    assert_eq!(r["parts"][0]["record"]["specs"]["resistanceOhm"], 10);
    assert!(r["parts"][0]["record"].get("verification").is_none());
    assert_eq!(before, s.fingerprint());
    s.rejected(&["7", "0", "201"], "query-invalid");
    s.rejected(&["7", "2", "1"], "query-invalid");
}
#[test]
fn rejects_active_profile_pending_journal_and_changed_generation() {
    let s = Scratch::new();
    s.setup();
    let baseline = s.fingerprint();
    let lock = fs::OpenOptions::new()
        .read(true)
        .write(true)
        .open(s.0.join("catalog/catalog-host.lock"))
        .unwrap();
    fs2::FileExt::try_lock_exclusive(&lock).unwrap();
    let denied = s.query(&["7", "0", "1"]);
    assert!(!denied.status.success());
    assert!(String::from_utf8_lossy(&denied.stderr).starts_with("catalog-profile-in-use"));
    drop(lock);
    assert_eq!(baseline, s.fingerprint());
    let mut writer = s.sql();
    let tx = writer.transaction().unwrap();
    tx.execute("UPDATE catalog_state SET generation=8", [])
        .unwrap();
    s.rejected(&["7", "0", "1"], "database-recovery-required");
    tx.commit().unwrap();
    s.rejected(&["7", "0", "1"], "stale-generation");
    assert!(s.query(&["8", "0", "1"]).status.success());
}
#[test]
fn rejects_missing_old_and_corrupt_database_without_creating_files() {
    let s = Scratch::new();
    s.rejected(&["0", "0", "1"], "query-unavailable");
    fs::write(s.db(), vec![0u8; 32]).unwrap();
    s.rejected(&["0", "0", "1"], "database-recovery-required");
    fs::remove_file(s.db()).unwrap();
    s.setup();
    s.sql().pragma_update(None, "user_version", 5).unwrap();
    s.rejected(&["7", "0", "1"], "database-version-unsupported");
    {
        let mut legacy = fs::read(s.db()).unwrap();
        // Corrupt bytes after the 100-byte header; header version check must reject before opening SQLite.
        legacy[100..200].fill(0xFF);
        fs::write(s.db(), legacy).unwrap();
    }
    s.rejected(&["7", "0", "1"], "database-version-unsupported");
    fs::write(s.db(), vec![0u8; 128]).unwrap();
    s.rejected(&["7", "0", "1"], "database-recovery-required");
    fs::remove_file(s.0.join("catalog/catalog-host.lock")).unwrap();
    s.rejected(&["7", "0", "1"], "query-unavailable");
}
#[test]
fn rejects_wal_with_and_without_shm_without_opening_database() {
    let s = Scratch::new();
    s.setup();
    let conn = s.sql();
    conn.pragma_update(None, "journal_mode", "WAL").unwrap();
    conn.execute("UPDATE catalog_state SET generation=8", [])
        .unwrap();
    assert!(s.0.join("catalog/catalog.sqlite3-wal").exists());
    assert!(s.0.join("catalog/catalog.sqlite3-shm").exists());
    s.rejected(&["8", "0", "1"], "database-recovery-required");
    drop(conn);
    // Simulate a copied WAL group with missing SHM using only owned synthetic files.
    fs::File::create(s.0.join("catalog/catalog.sqlite3-wal")).unwrap();
    assert!(!s.0.join("catalog/catalog.sqlite3-shm").exists());
    s.rejected(&["8", "0", "1"], "database-recovery-required");
}

#[test]
fn summary_and_lookup_share_the_inactive_profile_snapshot() {
    let s = Scratch::new();
    s.setup();
    let db = s.sql();
    let colon = json!({"mfr":"test","mpn":"R:1","schemaKey":"resistor","status":"draft"});
    db.execute("INSERT INTO catalog_pack_part VALUES('winner','v1','test:R:1','test','R:1','resistor','draft',?1)", [colon.to_string()]).unwrap();
    db.execute_batch("INSERT INTO catalog_effective_part VALUES('test:R:1','winner','v1','resistor','draft');UPDATE catalog_pack SET part_count=2 WHERE package_id='winner';").unwrap();
    drop(db);
    let before = s.fingerprint();
    let call = |command: &str, args: &[&str]| {
        Command::new(env!("CARGO_BIN_EXE_derate-catalog"))
            .arg(command)
            .arg(&s.0)
            .args(args)
            .output()
            .unwrap()
    };
    let data = |out: Output| {
        assert!(
            out.status.success(),
            "{}",
            String::from_utf8_lossy(&out.stderr)
        );
        serde_json::from_slice::<Value>(&out.stdout).unwrap()
    };
    let reject = |out: Output, code: &str| {
        assert!(!out.status.success());
        assert!(String::from_utf8_lossy(&out.stderr).starts_with(code));
        assert!(out.stdout.is_empty());
    };
    let overview = data(call("summary", &[]));
    assert_eq!(overview["generation"], 7);
    assert_eq!(
        overview["counts"],
        json!({"draft":1,"verified":1,"tombstone":0})
    );
    assert_eq!(overview["mounts"][0]["desktopMountUsage"], "reference");
    assert_eq!(overview["mounts"][1]["shadowedCount"], 1);
    assert!(!overview.to_string().contains("sourceId"));
    assert!(!overview.to_string().contains("external:winner"));
    assert!(!overview.to_string().contains("history"));
    let identity = json!([
        7,
        [
            [
                "winner",
                "v1",
                "a".repeat(64),
                "external",
                "reference",
                true,
                0
            ],
            [
                "shadow",
                "v1",
                "b".repeat(64),
                "external",
                "reference",
                true,
                1
            ]
        ]
    ]);
    assert_eq!(
        overview["snapshotKey"],
        format!(
            "{:x}",
            Sha256::digest(serde_json::to_vec(&identity).unwrap())
        )
    );
    assert_eq!(overview["legacyDetected"], false);
    let single = data(call("lookup", &["7", "test:R1"]));
    assert_eq!(single["parts"][0]["packageId"], "winner");
    assert!(single["parts"][0]["record"].get("verification").is_none());
    let ordered = data(call(
        "lookup",
        &["7", "test:R:1", "test:missing", "test:R1", "test:R:1"],
    ));
    assert_eq!(
        ordered["parts"]
            .as_array()
            .unwrap()
            .iter()
            .map(|x| x["partKey"].as_str().unwrap())
            .collect::<Vec<_>>(),
        ["test:R:1", "test:R1", "test:R:1"]
    );
    assert_eq!(ordered["missingPartKeys"], json!(["test:missing"]));
    let mut args = vec!["7"];
    args.extend(std::iter::repeat_n("test:R1", 50));
    assert_eq!(
        data(call("lookup", &args))["parts"]
            .as_array()
            .unwrap()
            .len(),
        50
    );
    args.push("test:R1");
    reject(call("lookup", &args), "query-invalid");
    reject(call("lookup", &["7"]), "query-invalid");
    reject(call("lookup", &["7", "no-colon"]), "query-invalid");
    for key in ["TEST:R1", "bad/mfr:R1", "test: R1", "test:R1 "] {
        reject(call("lookup", &["7", key]), "query-invalid");
    }
    reject(
        call("lookup", &["7", &format!("test:{}", "R".repeat(256))]),
        "query-invalid",
    );
    reject(call("lookup", &["8", "test:R1"]), "stale-generation");
    assert_eq!(before, s.fingerprint());
}
#[test]
fn capacity_exact_limit_is_valid_and_one_page_over_is_rejected() {
    let s = Scratch::new();
    s.setup();
    // Inflate only a disposable fixture's SQLite freelist. Drop the temporary table
    // before the query, so that verify_full sees the original v6 schema.
    let db = s.sql();
    db.execute_batch("CREATE TABLE scratch_padding(payload BLOB); INSERT INTO scratch_padding VALUES(zeroblob(133800000)); DROP TABLE scratch_padding;").unwrap();
    drop(db);
    let near = fs::metadata(s.db()).unwrap().len();
    assert!((127 * 1024 * 1024..128 * 1024 * 1024).contains(&near));
    let near_baseline = s.fingerprint();
    let start = std::time::Instant::now();
    let out = timed_query(&s);
    assert!(
        out.status.success(),
        "{}",
        String::from_utf8_lossy(&out.stderr)
    );
    eprintln!(
        "near-limit {near} bytes valid query elapsed {:?}",
        start.elapsed()
    );
    assert_eq!(near_baseline, s.fingerprint());
    let db = s.sql();
    let page_size: i64 = db
        .pragma_query_value(None, "page_size", |r| r.get(0))
        .unwrap();
    let mut pages: i64 = db
        .pragma_query_value(None, "page_count", |r| r.get(0))
        .unwrap();
    let target = 128 * 1024 * 1024 / page_size;
    while pages < target {
        // New pages are allocated by inserting a blob larger than the previous freelist.
        let free: i64 = db
            .pragma_query_value(None, "freelist_count", |r| r.get(0))
            .unwrap();
        let size = free * page_size - ((free * page_size) / 256) + ((target - pages) * page_size);
        db.execute_batch("CREATE TABLE scratch_padding(payload BLOB)")
            .unwrap();
        db.execute("INSERT INTO scratch_padding VALUES(zeroblob(?1))", [size])
            .unwrap();
        // Small incremental inserts to land exact size; preserve final DDL by dropping.
        pages = db
            .pragma_query_value(None, "page_count", |r| r.get(0))
            .unwrap();
        if pages > target {
            panic!("scratch fixture over target {pages} > {target}");
        }
        while pages < target {
            db.execute(
                "INSERT INTO scratch_padding VALUES(zeroblob(?1))",
                [page_size - 128],
            )
            .unwrap();
            let next: i64 = db
                .pragma_query_value(None, "page_count", |r| r.get(0))
                .unwrap();
            if next > target {
                panic!("scratch fixture over target");
            }
            pages = next;
        }
        db.execute_batch("DROP TABLE scratch_padding").unwrap();
    }
    drop(db);
    assert_eq!(fs::metadata(s.db()).unwrap().len(), 128 * 1024 * 1024);
    let baseline = s.fingerprint();
    let start = std::time::Instant::now();
    let out = timed_query(&s);
    assert!(
        out.status.success(),
        "{}",
        String::from_utf8_lossy(&out.stderr)
    );
    eprintln!("exact 128 MiB valid query elapsed {:?}", start.elapsed());
    assert_eq!(baseline, s.fingerprint());
    fs::OpenOptions::new()
        .write(true)
        .open(s.db())
        .unwrap()
        .set_len(128 * 1024 * 1024 + 4096)
        .unwrap();
    s.rejected(&["7", "0", "1"], "query-budget");
}

#[cfg(windows)]
fn timed_query(s: &Scratch) -> Output {
    use std::os::windows::io::AsRawHandle;
    use std::process::Stdio;
    #[repr(C)]
    struct Memory {
        cb: u32,
        faults: u32,
        peak_working_set: usize,
        working_set: usize,
        quota_peak_paged: usize,
        quota_paged: usize,
        quota_peak_nonpaged: usize,
        quota_nonpaged: usize,
        pagefile: usize,
        peak_pagefile: usize,
    }
    #[link(name = "psapi")]
    extern "system" {
        fn GetProcessMemoryInfo(
            handle: *mut std::ffi::c_void,
            counters: *mut Memory,
            size: u32,
        ) -> i32;
    }
    let mut child = Command::new(env!("CARGO_BIN_EXE_derate-catalog"))
        .arg("query")
        .arg(&s.0)
        .args(["7", "0", "1"])
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    let mut peak = 0;
    loop {
        // SAFETY: process handle remains owned by Child; the correctly sized C struct
        // lives until the API returns and is fully initialized to zero.
        let mut info: Memory = unsafe { std::mem::zeroed() };
        info.cb = std::mem::size_of::<Memory>() as u32;
        if unsafe { GetProcessMemoryInfo(child.as_raw_handle(), &mut info, info.cb) } != 0 {
            peak = peak.max(info.peak_working_set);
        }
        if child.try_wait().unwrap().is_some() {
            break;
        }
        std::thread::sleep(std::time::Duration::from_millis(1));
    }
    eprintln!("sampled process peak working set {peak} bytes");
    assert!(peak > 0);
    child.wait_with_output().unwrap()
}
#[cfg(not(windows))]
fn timed_query(s: &Scratch) -> Output {
    s.query(&["7", "0", "1"])
}

#[test]
fn summary_and_lookup_refuse_ambiguous_schema_or_sidecars_without_writes() {
    let s = Scratch::new();
    s.setup();
    let call = |cmd: &str, args: &[&str]| {
        let before = s.fingerprint();
        let out = Command::new(env!("CARGO_BIN_EXE_derate-catalog"))
            .arg(cmd)
            .arg(&s.0)
            .args(args)
            .output()
            .unwrap();
        assert!(!out.status.success());
        assert!(out.stdout.is_empty());
        assert!(!String::from_utf8_lossy(&out.stderr).contains(s.0.to_str().unwrap()));
        assert_eq!(before, s.fingerprint());
    };
    s.sql().pragma_update(None, "user_version", 7).unwrap();
    call("summary", &[]);
    call("lookup", &["7", "test:R1"]);
    s.sql().pragma_update(None, "user_version", 6).unwrap();
    let marker = s.db().with_extension("recovery-required");
    for file in [marker, s.0.join("catalog/catalog.sqlite3-shm")] {
        fs::File::create(&file).unwrap();
        call("summary", &[]);
        call("lookup", &["7", "test:R1"]);
        fs::remove_file(file).unwrap();
    }
    s.sql()
        .execute_batch("CREATE TABLE unrelated(value INTEGER);")
        .unwrap();
    call("summary", &[]);
    call("lookup", &["7", "test:R1"]);
    s.sql().execute_batch("DROP TABLE unrelated").unwrap();
    let mut damaged = fs::read(s.db()).unwrap();
    damaged[100] = 0;
    fs::write(s.db(), damaged).unwrap();
    call("summary", &[]);
    call("lookup", &["7", "test:R1"]);
}
