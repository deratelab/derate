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
#[ignore = "requires Node and the locked frontend dependencies, run explicitly in public CI"]
fn standalone_mcp_reads_effective_catalog_without_mutation() {
    let s = Scratch::new();
    s.setup();
    let before = s.fingerprint();
    let status = Command::new("node")
        .current_dir(env!("CARGO_MANIFEST_DIR"))
        .arg("../tests/developer-cli/standalone-catalog.cjs")
        .arg(env!("CARGO_BIN_EXE_derate-catalog"))
        .arg(&s.0)
        .env_remove("DERATE_MCP_CATALOG_PROFILE")
        .status()
        .unwrap();
    assert_eq!(before, s.fingerprint());
    assert!(status.success());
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

fn batch(s: &Scratch, value: Value) -> Output {
    use std::{io::Write, process::Stdio};
    let mut child = Command::new(env!("CARGO_BIN_EXE_derate-catalog"))
        .arg("batch")
        .arg(&s.0)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    child
        .stdin
        .take()
        .unwrap()
        .write_all(&serde_json::to_vec(&value).unwrap())
        .unwrap();
    child.wait_with_output().unwrap()
}
fn frames(out: Output) -> Vec<Value> {
    assert!(
        out.status.success(),
        "{}",
        String::from_utf8_lossy(&out.stderr)
    );
    assert!(out.stdout.len() <= 40 * 1024 * 1024);
    String::from_utf8(out.stdout)
        .unwrap()
        .lines()
        .map(|line| {
            assert!(line.len() <= 4 * 1024 * 1024);
            serde_json::from_str(line).unwrap()
        })
        .collect()
}
fn bulk(s: &Scratch, count: usize, wide: bool) {
    let mut db = s.sql();
    let tx = db.transaction().unwrap();
    for i in 0..count {
        let mpn = format!("P{i:05}");
        let key = format!("test:{mpn}");
        let evidence = match i % 4 {
            0 => json!([{"needsRecheck":true}]),
            1 => json!([{"needsRecheck":false},{"needsRecheck":true}]),
            2 => json!([{"needsRecheck":"true"},{"needsRecheck":1}]),
            _ => json!([{}]),
        };
        let mut record = json!({"mfr":"test","mpn":mpn,"schemaKey":"resistor","status":"draft","evidence":evidence,"documents":[],"verification":{}});
        if wide {
            record["extensions"] = json!({"padding":"a".repeat(25000)});
        }
        tx.execute("INSERT INTO catalog_pack_part VALUES('winner','v1',?1,'test',?2,'resistor','draft',?3)",params![key,mpn,record.to_string()]).unwrap();
        tx.execute(
            "INSERT INTO catalog_effective_part VALUES(?1,'winner','v1','resistor','draft')",
            [key],
        )
        .unwrap();
    }
    tx.execute(
        "UPDATE catalog_pack SET part_count=?1 WHERE package_id='winner'",
        [i64::try_from(count + 1).unwrap()],
    )
    .unwrap();
    tx.commit().unwrap();
}
#[test]
fn batch_lookup_deduplicates_within_one_generation_and_derives_boolean_evidence() {
    let s = Scratch::new();
    s.setup();
    bulk(&s, 300, false);
    let before = s.fingerprint();
    let keys: Vec<_> = (0..300).map(|i| format!("test:P{i:05}")).collect();
    for n in [51, 300] {
        let result = frames(batch(
            &s,
            json!({"mode":"lookup","partKeys":&keys[..n],"includeSummary":true}),
        ));
        assert_eq!(result[0]["summary"]["generation"], 7);
        assert_eq!(result.last().unwrap()["checkedCount"], n);
        assert_eq!(result.last().unwrap()["returnedCount"], n);
        assert_eq!(result.len(), n.div_ceil(50) + 2);
        let rows: Vec<_> = result[1..result.len() - 1]
            .iter()
            .flat_map(|p| p["parts"].as_array().unwrap())
            .collect();
        for (i, row) in rows.iter().enumerate() {
            assert_eq!(row["partKey"], keys[i]);
            assert_eq!(row["evidenceNeedsRecheck"], i % 4 < 2);
            for field in ["documents", "evidence", "verification"] {
                assert!(row["record"].get(field).is_none());
            }
        }
    }
    let r = frames(batch(
        &s,
        json!({"mode":"lookup","partKeys":["test:P00000","test:P00000","test:missing"],"generation":7}),
    ));
    assert_eq!(r[0]["missingPartKeys"], json!(["test:missing"]));
    assert_eq!(r.last().unwrap()["checkedCount"], 2);
    assert_eq!(r.last().unwrap()["returnedCount"], 1);
    let stale = batch(
        &s,
        json!({"mode":"lookup","partKeys":["test:P00000"],"generation":8}),
    );
    assert!(!stale.status.success());
    assert!(stale.stdout.is_empty());
    assert!(String::from_utf8_lossy(&stale.stderr).starts_with("stale-generation"));
    let mut over = keys.clone();
    over.push("test:another".into());
    assert!(!batch(&s, json!({"mode":"lookup","partKeys":over}))
        .status
        .success());
    assert!(!batch(
        &s,
        json!({"mode":"lookup","partKeys":["test:P00000"],"path":"unexpected"})
    )
    .status
    .success());
    let summary = frames(batch(&s, json!({"mode":"summary"})));
    assert_eq!(summary.len(), 2);
    assert_eq!(summary[0]["summary"]["generation"], 7);
    let query: Value = serde_json::from_slice(&s.query(&["7", "0", "4"]).stdout).unwrap();
    assert_eq!(query["parts"][0]["evidenceNeedsRecheck"], true);
    assert_eq!(query["parts"][2]["evidenceNeedsRecheck"], false);
    let lookup = Command::new(env!("CARGO_BIN_EXE_derate-catalog"))
        .arg("lookup")
        .arg(&s.0)
        .args(["7", "test:R1"])
        .output()
        .unwrap();
    let lookup: Value = serde_json::from_slice(&lookup.stdout).unwrap();
    assert_eq!(lookup["parts"][0]["evidenceNeedsRecheck"], false);
    assert_eq!(before, s.fingerprint());
}
#[test]
fn batch_scan_respects_1999_2000_2001_records_and_actual_contiguous_offset() {
    for count in [1999usize, 2000, 2001] {
        let s = Scratch::new();
        s.setup();
        bulk(&s, count - 1, false);
        let before = s.fingerprint();
        let result = frames(batch(
            &s,
            json!({"mode":"scan","generation":7,"offset":0,"limit":2000}),
        ));
        let footer = result.last().unwrap();
        let expected = count.min(2000);
        assert_eq!(footer["checkedCount"], expected);
        assert_eq!(footer["nextOffset"], expected);
        assert_eq!(footer["total"], count);
        assert_eq!(result.len() - 1, expected.div_ceil(200));
        let rows: Vec<_> = result[..result.len() - 1]
            .iter()
            .flat_map(|p| p["parts"].as_array().unwrap())
            .map(|row| row["partKey"].as_str().unwrap())
            .collect();
        let keys: Vec<_> = (0..count - 1)
            .map(|i| format!("test:P{i:05}"))
            .chain(std::iter::once("test:R1".into()))
            .collect();
        assert_eq!(rows, keys[..expected]);
        if count > expected {
            let tail = frames(batch(
                &s,
                json!({"mode":"scan","generation":7,"offset":expected,"limit":2000}),
            ));
            assert_eq!(tail[0]["parts"][0]["partKey"], "test:R1");
            assert_eq!(tail.last().unwrap()["nextOffset"], count);
        }
        assert_eq!(before, s.fingerprint());
    }
}
#[test]
fn byte_limited_pages_resume_without_skipping_rows() {
    let s = Scratch::new();
    s.setup();
    bulk(&s, 1700, true);
    let before = s.fingerprint();
    let mut offset = 0usize;
    let mut runs = 0;
    while offset < 1701 {
        let first = frames(batch(
            &s,
            json!({"mode":"scan","generation":7,"offset":offset,"limit":2000}),
        ));
        if runs == 0 {
            assert!(first[0]["parts"].as_array().unwrap().len() < 200);
            assert_eq!(first.len() - 1, 10);
            assert!(first.last().unwrap()["nextOffset"].as_u64().unwrap() < 1701);
        }
        let prior = offset;
        for frame in &first[..first.len() - 1] {
            assert_eq!(frame["offset"], offset);
            for row in frame["parts"].as_array().unwrap() {
                let key = if offset < 1700 {
                    format!("test:P{offset:05}")
                } else {
                    "test:R1".into()
                };
                assert_eq!(row["partKey"], key);
                offset += 1;
            }
        }
        assert!(offset > prior);
        assert_eq!(first.last().unwrap()["nextOffset"], offset);
        runs += 1;
    }
    assert_eq!(offset, 1701);
    assert_eq!(runs, 2);
    assert_eq!(before, s.fingerprint());
}

#[test]
fn guarded_batch_stops_when_parent_pipe_is_closed() {
    use std::{io::Write, process::Stdio};
    let s = Scratch::new();
    s.setup();
    bulk(&s, 400, true);
    let before = s.fingerprint();
    let mut child = Command::new(env!("CARGO_BIN_EXE_derate-catalog"))
        .arg("batch")
        .arg(&s.0)
        .arg("--guarded")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    child
        .stdin
        .as_mut()
        .unwrap()
        .write_all(b"{\"mode\":\"scan\",\"generation\":7,\"offset\":0,\"limit\":2000}\n")
        .unwrap();
    drop(child.stdin.take());
    let out = child.wait_with_output().unwrap();
    assert!(!out.status.success());
    assert!(String::from_utf8_lossy(&out.stderr).contains("batch-parent-disconnected"));
    assert_eq!(before, s.fingerprint());
    let lock = fs::OpenOptions::new()
        .read(true)
        .write(true)
        .open(s.0.join("catalog/catalog-host.lock"))
        .unwrap();
    fs2::FileExt::try_lock_exclusive(&lock).unwrap();
}

#[test]
fn guarded_batch_positive_and_controlled_writer_cannot_mix_generations() {
    use std::{
        io::{BufRead, BufReader, Read, Write},
        process::Stdio,
    };
    let s = Scratch::new();
    s.setup();
    bulk(&s, 400, true);
    let before = s.fingerprint();
    // Keep the pipe writer alive until successful exit.
    let mut child = Command::new(env!("CARGO_BIN_EXE_derate-catalog"))
        .arg("batch")
        .arg(&s.0)
        .arg("--guarded")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    let mut input = child.stdin.take().unwrap();
    input.write_all(b"{\"mode\":\"summary\"}\n").unwrap();
    let result = frames(child.wait_with_output().unwrap());
    drop(input);
    assert_eq!(result.last().unwrap()["generation"], 7);
    assert_eq!(before, s.fingerprint());
    // A wide output page fills the pipe after the first frame. Start a controlled
    // write transaction while the child is producing the remaining stream.
    let mut child = Command::new(env!("CARGO_BIN_EXE_derate-catalog"))
        .arg("batch")
        .arg(&s.0)
        .arg("--guarded")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    let mut input = child.stdin.take().unwrap();
    input
        .write_all(b"{\"mode\":\"scan\",\"generation\":7,\"offset\":0,\"limit\":2000}\n")
        .unwrap();
    let mut reader = BufReader::new(child.stdout.take().unwrap());
    let mut first = String::new();
    reader.read_line(&mut first).unwrap();
    assert_eq!(
        serde_json::from_str::<Value>(&first).unwrap()["generation"],
        7
    );
    let mut writer = s.sql();
    let tx = writer.transaction().unwrap();
    tx.execute("UPDATE catalog_state SET generation=8", [])
        .unwrap();
    let mut rest = Vec::new();
    reader.read_to_end(&mut rest).unwrap();
    let status = child.wait().unwrap();
    drop(input);
    if status.success() {
        // If the read finished before the competing writer, every returned row is old-generation.
        assert!(String::from_utf8(rest)
            .unwrap()
            .lines()
            .all(|line| serde_json::from_str::<Value>(line).unwrap()["generation"] == 7));
    } else {
        // A changed sidecar fails the final original-group fence and no completion marker is published.
        assert!(String::from_utf8(rest)
            .unwrap()
            .lines()
            .all(|line| serde_json::from_str::<Value>(line).unwrap()["type"] != "complete"));
    }
    tx.commit().unwrap();
    drop(writer);
    let stale = batch(
        &s,
        json!({"mode":"scan","generation":7,"offset":0,"limit":1}),
    );
    assert!(!stale.status.success());
    assert!(stale.stdout.is_empty());
    assert!(String::from_utf8_lossy(&stale.stderr).starts_with("stale-generation"));
    let current = frames(batch(
        &s,
        json!({"mode":"scan","generation":8,"offset":0,"limit":1}),
    ));
    assert_eq!(current.last().unwrap()["generation"], 8);
    // Controlled writer alone changed the database; all later CLI reads preserve that committed group.
    let after = s.fingerprint();
    let _ = frames(batch(&s, json!({"mode":"summary"})));
    assert_eq!(after, s.fingerprint());
    assert_eq!(
        before.keys().collect::<Vec<_>>(),
        after.keys().collect::<Vec<_>>()
    );
}
