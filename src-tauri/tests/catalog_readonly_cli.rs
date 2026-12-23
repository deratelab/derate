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
