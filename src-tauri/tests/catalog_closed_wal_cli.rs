#![cfg(all(feature = "desktop", windows))]

// Independent Windows process checks for an inactive, checkpointed WAL database.
use rusqlite::{params, Connection, OpenFlags};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeMap,
    ffi::c_void,
    fs,
    os::windows::ffi::OsStrExt,
    path::{Path, PathBuf},
    process::{Command, Output},
    time::SystemTime,
};

struct Scratch(PathBuf);
impl Scratch {
    fn new(wal: bool) -> Self {
        let root = std::env::temp_dir().join(format!("derate-closed-wal-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&root).unwrap();
        fs::create_dir(root.join("catalog")).unwrap();
        fs::File::create(root.join("catalog/catalog-host.lock")).unwrap();
        let scratch = Self(root);
        let db = Connection::open(scratch.db()).unwrap();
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
            let record = json!({"mfr":"test","mpn":"R1","schemaKey":"resistor","status":status,
                "specs":{"resistanceOhm":ohm},"verification":{"verifiedBy":"synthetic"}});
            db.execute("INSERT INTO catalog_pack_part VALUES(?1,'v1','test:R1','test','R1','resistor',?2,?3)",
                params![id,status,record.to_string()]).unwrap();
        }
        db.execute_batch("INSERT INTO catalog_effective_part VALUES('test:R1','winner','v1','resistor','verified');").unwrap();
        if wal {
            let mode: String = db
                .query_row("PRAGMA journal_mode=WAL", [], |r| r.get(0))
                .unwrap();
            assert_eq!(mode, "wal");
            let checkpoint: (i64, i64, i64) = db
                .query_row("PRAGMA wal_checkpoint(TRUNCATE)", [], |r| {
                    Ok((r.get(0)?, r.get(1)?, r.get(2)?))
                })
                .unwrap();
            assert_eq!(checkpoint, (0, 0, 0));
        }
        db.close().unwrap();
        assert_eq!(scratch.header_mode(), if wal { [2, 2] } else { [1, 1] });
        assert_eq!(
            scratch.fingerprint().keys().cloned().collect::<Vec<_>>(),
            vec!["catalog-host.lock", "catalog.sqlite3"]
        );
        scratch
    }
    fn catalog(&self) -> PathBuf {
        self.0.join("catalog")
    }
    fn db(&self) -> PathBuf {
        self.catalog().join("catalog.sqlite3")
    }
    fn header_mode(&self) -> [u8; 2] {
        fs::read(self.db()).unwrap()[18..20].try_into().unwrap()
    }
    fn cli(&self, subcommand: &str, args: &[&str]) -> Output {
        Command::new(env!("CARGO_BIN_EXE_derate-catalog"))
            .arg(subcommand)
            .arg(&self.0)
            .args(args)
            .output()
            .unwrap()
    }
    fn fingerprint(&self) -> BTreeMap<String, (String, SystemTime)> {
        fs::read_dir(self.catalog())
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
    fn accepted(&self, subcommand: &str, args: &[&str]) -> Value {
        let before = self.fingerprint();
        let names = FileNameWatch::new(&self.catalog());
        let out = self.cli(subcommand, args);
        assert!(
            out.status.success(),
            "{}",
            String::from_utf8_lossy(&out.stderr)
        );
        assert!(out.stderr.is_empty());
        assert_eq!(before, self.fingerprint());
        names.assert_unchanged();
        serde_json::from_slice(&out.stdout).unwrap()
    }
    fn rejected(&self, allowed_errors: &[&str]) {
        let before = self.fingerprint();
        let names = FileNameWatch::new(&self.catalog());
        let out = self.cli("summary", &[]);
        assert!(!out.status.success());
        assert!(out.stdout.is_empty());
        let error = String::from_utf8_lossy(&out.stderr);
        assert!(
            allowed_errors.iter().any(|code| error.starts_with(code)),
            "{error}"
        );
        assert!(!error.contains(self.0.to_str().unwrap()), "{error}");
        assert_eq!(before, self.fingerprint());
        names.assert_unchanged();
    }
}
impl Drop for Scratch {
    fn drop(&mut self) {
        // Each test exclusively owns its unique temporary directory.
        if let Ok(entries) = fs::read_dir(self.catalog()) {
            for entry in entries.flatten() {
                let _ = fs::remove_file(entry.path());
            }
        }
        let _ = fs::remove_dir(self.catalog());
        let _ = fs::remove_dir(&self.0);
    }
}

// A change notification remains signalled after a transient filename create,
// rename or delete, even if the directory returns to its previous listing.
// This tests filename events; SHA/mtime compares the original bytes separately.
type Handle = *mut c_void;
#[link(name = "kernel32")]
extern "system" {
    fn FindFirstChangeNotificationW(path: *const u16, subtree: i32, filter: u32) -> Handle;
    fn FindCloseChangeNotification(handle: Handle) -> i32;
    fn WaitForSingleObject(handle: Handle, milliseconds: u32) -> u32;
}
struct FileNameWatch(Handle);
impl FileNameWatch {
    fn new(path: &Path) -> Self {
        let wide: Vec<u16> = path
            .as_os_str()
            .encode_wide()
            .chain(std::iter::once(0))
            .collect();
        // SAFETY: valid zero-terminated path, false subtree and FILE_NOTIFY_CHANGE_FILE_NAME.
        let handle = unsafe { FindFirstChangeNotificationW(wide.as_ptr(), 0, 1) };
        assert_ne!(handle as isize, -1, "{}", std::io::Error::last_os_error());
        assert!(!handle.is_null());
        Self(handle)
    }
    fn assert_unchanged(&self) {
        // SAFETY: owned handle remains valid. WAIT_TIMEOUT means no name event arrived.
        assert_eq!(unsafe { WaitForSingleObject(self.0, 25) }, 258);
    }
}
impl Drop for FileNameWatch {
    fn drop(&mut self) {
        // SAFETY: exactly one close of the handle returned by Win32.
        unsafe {
            FindCloseChangeNotification(self.0);
        }
    }
}

#[test]
fn old_rollback_and_clean_wal_return_same_effective_catalog_without_sidecars() {
    let old = Scratch::new(false);
    let wal = Scratch::new(true);
    let before_old = old.fingerprint();
    let before_wal = wal.fingerprint();
    for profile in [&old, &wal] {
        let summary = profile.accepted("summary", &[]);
        assert_eq!(summary["generation"], 7);
        assert_eq!(summary["counts"]["verified"], 1);
        let lookup = profile.accepted("lookup", &["7", "test:R1", "test:missing"]);
        assert_eq!(lookup["generation"], 7);
        assert_eq!(lookup["parts"][0]["packageId"], "winner");
        assert_eq!(lookup["parts"][0]["record"]["specs"]["resistanceOhm"], 10);
        assert_eq!(lookup["missingPartKeys"], json!(["test:missing"]));
        assert!(lookup["parts"][0]["record"].get("verification").is_none());
        let query = profile.accepted("query", &["7", "0", "1"]);
        assert_eq!(query["parts"][0]["partKey"], "test:R1");
        assert_eq!(query["total"], 1);
    }
    assert_eq!(before_old, old.fingerprint());
    assert_eq!(before_wal, wal.fingerprint());
    assert_eq!(wal.header_mode(), [2, 2]);
}

#[test]
fn every_existing_companion_or_recovery_marker_rejects_without_mutation() {
    for file in [
        "catalog.sqlite3-wal",
        "catalog.sqlite3-shm",
        "catalog.sqlite3-journal",
        "catalog.recovery-required",
    ] {
        let profile = Scratch::new(true);
        fs::write(profile.catalog().join(file), []).unwrap();
        profile.rejected(&["database-recovery-required"]);
    }
}

#[test]
fn malformed_header_and_wrong_version_are_rejected_without_mutation() {
    for (offset, bytes, code) in [
        (0, b"corrupt!".as_slice(), "database-recovery-required"),
        (60, &[0, 0, 0, 5], "database-version-unsupported"),
    ] {
        let profile = Scratch::new(true);
        let mut main = fs::read(profile.db()).unwrap();
        main[offset..offset + bytes.len()].copy_from_slice(bytes);
        fs::write(profile.db(), main).unwrap();
        profile.rejected(&[code]);
    }
}

#[test]
fn unknown_competing_writable_sqlite_handle_rejects_closed_wal_even_without_companions() {
    let profile = Scratch::new(true);
    // The parent test process represents a non-cooperating writer, not a
    // desktop Host. The query CLI must independently reject its writable handle.
    let writer =
        Connection::open_with_flags(profile.db(), OpenFlags::SQLITE_OPEN_READ_WRITE).unwrap();
    let before = profile.fingerprint();
    assert_eq!(
        before.keys().cloned().collect::<Vec<_>>(),
        vec!["catalog-host.lock", "catalog.sqlite3"]
    );
    profile.rejected(&[
        "catalog-profile-in-use",
        "database-unavailable",
        "database-recovery-required",
        "query-unavailable",
    ]);
    writer.close().unwrap();
    assert_eq!(profile.accepted("summary", &[])["generation"], 7);
}

#[test]
fn clean_wal_full_validation_rejects_missing_projection_even_if_header_and_version_remain_valid() {
    let profile = Scratch::new(true);
    let writer = Connection::open(profile.db()).unwrap();
    writer
        .execute("DELETE FROM catalog_effective_part", [])
        .unwrap();
    let checkpoint: (i64, i64, i64) = writer
        .query_row("PRAGMA wal_checkpoint(TRUNCATE)", [], |r| {
            Ok((r.get(0)?, r.get(1)?, r.get(2)?))
        })
        .unwrap();
    assert_eq!(checkpoint, (0, 0, 0));
    writer.close().unwrap();
    assert_eq!(profile.header_mode(), [2, 2]);
    profile.rejected(&["database-recovery-required"]);
}

#[test]
fn filename_watcher_detects_a_transient_companion_in_its_own_fixture() {
    let profile = Scratch::new(true);
    let before = profile.fingerprint();
    let watch = FileNameWatch::new(&profile.catalog());
    let companion = profile.catalog().join("catalog.sqlite3-wal");
    fs::write(&companion, []).unwrap();
    fs::remove_file(&companion).unwrap();
    assert_eq!(before, profile.fingerprint());
    // SAFETY: the watch remains valid; WAIT_OBJECT_0 demonstrates that an
    // otherwise invisible create/delete event cannot pass the static check.
    assert_eq!(unsafe { WaitForSingleObject(watch.0, 250) }, 0);
}
