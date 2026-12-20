use super::*;
use crate::desktop::catalog::{
    catalog_local::LocalPipeline,
    catalog_store::{CatalogDatabase, Mutation, Source, StagedArchive},
    exchange,
};
use serde_json::json;
use std::{
    collections::BTreeMap,
    fs,
    io::Cursor,
    path::{Path, PathBuf},
    time::{Duration, Instant},
};

const NOW: Duration = Duration::from_secs(1_800_000_000);
const STAMP_A: &str = "2026-12-18T00:00:00Z";
const STAMP_B: &str = "2026-12-19T00:00:00Z";

struct Scratch(PathBuf);
impl Scratch {
    fn new() -> Self {
        let dir = std::env::temp_dir().join(format!("derate-schema-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&dir).unwrap();
        Self(dir)
    }
    fn path(&self, name: &str) -> PathBuf {
        self.0.join(name)
    }
}
impl Drop for Scratch {
    fn drop(&mut self) {
        // Restore writable attribute on any readonly test files before removing temp dir.
        fn make_writable(dir: &Path) {
            if let Ok(entries) = fs::read_dir(dir) {
                for entry in entries.flatten() {
                    let path = entry.path();
                    if let Ok(meta) = fs::symlink_metadata(&path) {
                        if meta.is_dir() && !reparse(&meta) {
                            make_writable(&path);
                        } else if meta.is_file() {
                            let mut perms = meta.permissions();
                            if perms.readonly() {
                                #[allow(clippy::permissions_set_readonly_false)]
                                perms.set_readonly(false);
                                let _ = fs::set_permissions(&path, perms);
                            }
                        }
                    }
                }
            }
        }
        make_writable(&self.0);
        let _ = fs::remove_dir_all(&self.0);
    }
}

#[derive(Debug, PartialEq, Eq)]
struct FileSnapshot {
    identity: FileIdentity,
    sha256: [u8; 32],
}

fn snapshot_tree(root: &Path) -> BTreeMap<PathBuf, FileSnapshot> {
    fn walk(base: &Path, dir: &Path, out: &mut BTreeMap<PathBuf, FileSnapshot>) {
        if !dir.exists() {
            return;
        }
        for entry in fs::read_dir(dir).unwrap() {
            let entry = entry.unwrap();
            let path = entry.path();
            let rel = path.strip_prefix(base).unwrap().to_path_buf();
            let meta = fs::symlink_metadata(&path).unwrap();
            if meta.is_dir() && !reparse(&meta) {
                walk(base, &path, out);
            } else if meta.is_file() {
                let bytes = fs::read(&path).unwrap();
                let digest: [u8; 32] = Sha256::digest(&bytes).into();
                out.insert(
                    rel,
                    FileSnapshot {
                        identity: FileIdentity::from_meta(&path, &meta).unwrap(),
                        sha256: digest,
                    },
                );
            }
        }
    }
    let mut map = BTreeMap::new();
    walk(root, root, &mut map);
    map
}

fn set_readonly(path: &Path, readonly: bool) {
    let mut perms = fs::metadata(path).unwrap().permissions();
    perms.set_readonly(readonly);
    fs::set_permissions(path, perms).unwrap();
}

fn create_minimal_legacy_db(path: &Path, user_version: i64, ddl: &str) {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).unwrap();
    }
    let conn = Connection::open(path).unwrap();
    if !ddl.is_empty() {
        conn.execute_batch(ddl).unwrap();
    }
    conn.pragma_update(None, "user_version", user_version)
        .unwrap();
}

fn stage_pack(id: &str, version: &str, stamp: &str, count: usize, mfr: &str) -> StagedArchive {
    let doc_sha =
        crate::desktop::catalog::package::sha256_hex(format!("{id}-{version}").as_bytes());
    let doc = json!({
        "id": "doc-1",
        "mfr": mfr,
        "fileSha256": doc_sha,
        "title": format!("{id} datasheet"),
        "docType": "datasheet"
    });
    let parts: Vec<serde_json::Value> = (0..count)
        .map(|i| {
            json!({
                "mfr": mfr,
                "mpn": format!("P-{id}-{i:05}"),
                "schemaKey": "resistor",
                "status": "verified",
                "specs": { "resistanceOhm": 100 + i },
                "verification": { "verifiedAt": stamp, "verifiedBy": "test" },
                "evidence": [{
                    "docId": "doc-1",
                    "pageNo": 1,
                    "locatorText": "Table 1",
                    "coveredFields": ["specs.resistanceOhm"],
                    "needsRecheck": false
                }]
            })
        })
        .collect();
    let src = serde_json::to_vec(&json!({
        "protocolVersion": "derate.catalog/1.0",
        "packageId": id,
        "version": version,
        "generatedAt": stamp,
        "documents": [doc],
        "parts": parts
    }))
    .unwrap();
    let mut zip = Cursor::new(Vec::new());
    exchange::pack(&src[..], &mut zip, NOW).unwrap();
    StagedArchive::read(&mut zip, NOW).unwrap()
}

#[test]
fn legacy_zero_write_rejection_and_coexistence_matrix() {
    // 1. Only legacy v5 catalog-v2/catalog.sqlite3
    {
        let root = Scratch::new();
        let catalog_dir = root.path("catalog");
        fs::create_dir(&catalog_dir).unwrap();
        let legacy_v5 = root.path("catalog-v2").join("catalog.sqlite3");
        create_minimal_legacy_db(&legacy_v5, 5, "CREATE TABLE lite_state(singleton INTEGER);");
        set_readonly(&legacy_v5, true);
        let before = snapshot_tree(&root.0);

        let err = LocalPipeline::open_profile(&root.0, NOW).err().unwrap();
        assert_eq!(err.code, "database-version-unsupported");
        assert!(!catalog_dir.join("catalog.sqlite3").exists());
        assert_eq!(snapshot_tree(&root.0), before);
    }

    // 2. Only pre-release v6 catalog-exchange.sqlite3 (with retired columns)
    {
        let root = Scratch::new();
        let catalog_dir = root.path("catalog");
        fs::create_dir(&catalog_dir).unwrap();
        let prerelease = root.path("catalog-exchange.sqlite3");
        create_minimal_legacy_db(
            &prerelease,
            6,
            "CREATE TABLE catalog_pack(package_id TEXT, legacy_sha256 TEXT, content_present INTEGER);",
        );
        set_readonly(&prerelease, true);
        let before = snapshot_tree(&root.0);

        let err = LocalPipeline::open_profile(&root.0, NOW).err().unwrap();
        assert_eq!(err.code, "database-version-unsupported");
        assert!(!catalog_dir.join("catalog.sqlite3").exists());
        assert_eq!(snapshot_tree(&root.0), before);
    }

    // 3. Both legacy databases coexisting
    {
        let root = Scratch::new();
        fs::create_dir(root.path("catalog")).unwrap();
        let legacy_v5 = root.path("catalog-v2").join("catalog.sqlite3");
        let prerelease = root.path("catalog-exchange.sqlite3");
        create_minimal_legacy_db(&legacy_v5, 5, "CREATE TABLE lite_state(singleton INTEGER);");
        create_minimal_legacy_db(
            &prerelease,
            6,
            "CREATE TABLE catalog_pack(package_id TEXT);",
        );
        set_readonly(&legacy_v5, true);
        set_readonly(&prerelease, true);
        let before = snapshot_tree(&root.0);

        let err = LocalPipeline::open_profile(&root.0, NOW).err().unwrap();
        assert_eq!(err.code, "database-version-unsupported");
        assert_eq!(snapshot_tree(&root.0), before);
    }

    // 4. Orphan legacy sidecar (-wal / -journal) without main file
    for sidecar_path in [
        PathBuf::from("catalog-v2/catalog.sqlite3-wal"),
        PathBuf::from("catalog-exchange.sqlite3-journal"),
    ] {
        let root = Scratch::new();
        fs::create_dir(root.path("catalog")).unwrap();
        let full = root.0.join(&sidecar_path);
        fs::create_dir_all(full.parent().unwrap()).unwrap();
        fs::write(&full, b"orphan-sidecar-bytes").unwrap();
        set_readonly(&full, true);
        let before = snapshot_tree(&root.0);

        let err = LocalPipeline::open_profile(&root.0, NOW).err().unwrap();
        assert_eq!(err.code, "database-version-unsupported");
        assert_eq!(snapshot_tree(&root.0), before);
    }

    // 5. Empty catalog-v2/ directory + empty catalog-host.lock alone is NOT a legacy DB
    {
        let root = Scratch::new();
        fs::create_dir(root.path("catalog")).unwrap();
        fs::create_dir(root.path("catalog-v2")).unwrap();
        fs::write(root.path("catalog-v2").join("catalog-host.lock"), b"").unwrap();

        let pipeline = LocalPipeline::open_profile(&root.0, NOW).unwrap();
        assert_eq!(
            pipeline.database.preflight_path(),
            PreflightPath::FreshCreate
        );
        assert!(!pipeline.database.legacy_detected());
        assert_eq!(pipeline.database.generation().unwrap(), 1);
        assert!(root.path("catalog").join("catalog.sqlite3").exists());
    }

    // 6. Valid pure v6 new DB coexisting with untouched legacy DB backup
    {
        let root = Scratch::new();
        fs::create_dir(root.path("catalog")).unwrap();
        let first = LocalPipeline::open_profile(&root.0, NOW).unwrap();
        assert_eq!(first.database.generation().unwrap(), 1);
        drop(first);

        let legacy_v5 = root.path("catalog-v2").join("catalog.sqlite3");
        create_minimal_legacy_db(&legacy_v5, 5, "CREATE TABLE lite_state(singleton INTEGER);");
        set_readonly(&legacy_v5, true);
        let legacy_before = snapshot_tree(&root.path("catalog-v2"));

        let reopened = LocalPipeline::open_profile(&root.0, NOW).unwrap();
        assert_eq!(
            reopened.database.preflight_path(),
            PreflightPath::LightweightReadOnly
        );
        assert!(reopened.database.legacy_detected());
        let summary = reopened.database.native_summary().unwrap();
        assert!(summary.legacy_detected);
        assert_eq!(summary.generation, 1);
        assert_eq!(snapshot_tree(&root.path("catalog-v2")), legacy_before);
    }
}

#[test]
fn rejects_zero_byte_corrupt_wrong_version_and_stale_v6_ddl_without_writing() {
    // Zero-byte DB
    {
        let scratch = Scratch::new();
        let path = scratch.path("zero.sqlite3");
        fs::write(&path, b"").unwrap();
        set_readonly(&path, true);
        let before = snapshot_tree(&scratch.0);
        assert_eq!(
            CatalogDatabase::open(&path).err().unwrap().code,
            "database-recovery-required"
        );
        assert_eq!(snapshot_tree(&scratch.0), before);
    }

    // Non-SQLite bytes
    {
        let scratch = Scratch::new();
        let path = scratch.path("corrupt.sqlite3");
        fs::write(&path, b"not SQLite; preserve original bytes completely").unwrap();
        set_readonly(&path, true);
        let before = snapshot_tree(&scratch.0);
        assert_eq!(
            CatalogDatabase::open(&path).err().unwrap().code,
            "database-recovery-required"
        );
        assert_eq!(snapshot_tree(&scratch.0), before);
    }

    // Versions 0, 3, 4, 5, 7 + same-number v6 with retired DDL / extra table / missing index
    for (label, version, ddl) in [
        ("v0", 0, "CREATE TABLE dummy(id INTEGER);"),
        ("v3", 3, "CREATE TABLE catalog_namespace(id INTEGER);"),
        ("v4", 4, "CREATE TABLE lite_state(singleton INTEGER);"),
        ("v5", 5, "CREATE TABLE lite_state(singleton INTEGER);"),
        ("v7", 7, PURE_V6_SCHEMA),
        (
            "prerelease-v6",
            6,
            "CREATE TABLE catalog_pack(package_id TEXT, legacy_sha256 TEXT, content_present INTEGER);",
        ),
        (
            "v6-extra-table",
            6,
            &format!("{PURE_V6_SCHEMA}\nCREATE TABLE unexpected(id INTEGER);"),
        ),
        (
            "v6-extra-trigger",
            6,
            &format!("{PURE_V6_SCHEMA}\nCREATE TRIGGER rogue AFTER INSERT ON catalog_state BEGIN SELECT 1; END;"),
        ),
    ] {
        let scratch = Scratch::new();
        let path = scratch.path(&format!("{label}.sqlite3"));
        create_minimal_legacy_db(&path, version, ddl);
        set_readonly(&path, true);
        let before = snapshot_tree(&scratch.0);
        let err = CatalogDatabase::open(&path).err().unwrap();
        assert_eq!(err.code, "database-version-unsupported", "{label}: {err}");
        assert_eq!(snapshot_tree(&scratch.0), before, "{label} modified disk");
    }

    // Recovery marker and orphaned target sidecars
    for marker_name in [
        "target.recovery-required",
        "target.sqlite3-wal",
        "target.sqlite3-shm",
        "target.sqlite3-journal",
    ] {
        let scratch = Scratch::new();
        let target = scratch.path("target.sqlite3");
        let marker = scratch.path(marker_name);
        fs::write(&marker, b"guard").unwrap();
        let before = snapshot_tree(&scratch.0);
        assert_eq!(
            CatalogDatabase::open(&target).err().unwrap().code,
            "database-recovery-required"
        );
        assert!(!target.exists());
        assert_eq!(snapshot_tree(&scratch.0), before);
    }
}

#[test]
fn v6_verification_detects_missing_or_forged_projection_and_allows_local_rebinding() {
    let scratch = Scratch::new();
    let path = scratch.path("catalog.sqlite3");
    let db = CatalogDatabase::open(&path).unwrap();
    let pack = stage_pack("acme", "v1", STAMP_A, 3, "giantohm");
    assert_eq!(
        db.apply(&pack, &Source::External("src-1".into()), 0, NOW, false)
            .unwrap(),
        1
    );

    // Mismatched source binding fails both lightweight reopen and full verify.
    db.lock()
        .unwrap()
        .execute("UPDATE catalog_mount SET source_id='replacement'", [])
        .unwrap();
    assert_eq!(
        db.verify_integrity().unwrap_err().code,
        "database-recovery-required"
    );
    drop(db);
    assert_eq!(
        CatalogDatabase::open(&path).err().unwrap().code,
        "database-recovery-required"
    );

    // Updating catalog_source_binding to match restores valid rebinding.
    {
        let conn = Connection::open(&path).unwrap();
        conn.execute(
            "UPDATE catalog_source_binding SET source_id='replacement'",
            [],
        )
        .unwrap();
    }
    let db = CatalogDatabase::open(&path).unwrap();
    db.verify_integrity().unwrap();

    // The ordinary summary must catch a forged projection before serving a Worker snapshot.
    db.lock()
        .unwrap()
        .execute("UPDATE catalog_effective_part SET status='draft'", [])
        .unwrap();
    assert_eq!(
        db.native_summary().unwrap_err().code,
        "database-recovery-required"
    );
    assert_eq!(
        db.verify_integrity().unwrap_err().code,
        "database-recovery-required"
    );

    db.lock()
        .unwrap()
        .execute("UPDATE catalog_effective_part SET status='verified'", [])
        .unwrap();
    db.lock().unwrap().execute(
        "DELETE FROM catalog_effective_part WHERE part_key=(SELECT min(part_key) FROM catalog_effective_part)", [],
    ).unwrap();
    assert_eq!(
        db.native_summary().unwrap_err().code,
        "database-recovery-required"
    );

    // Deleting catalog_effective_part while an enabled mount exists is caught immediately on lightweight reopen.
    db.lock()
        .unwrap()
        .execute("DELETE FROM catalog_effective_part", [])
        .unwrap();
    drop(db);
    assert_eq!(
        CatalogDatabase::open(&path).err().unwrap().code,
        "database-recovery-required"
    );
}

#[test]
fn publication_never_replaces_an_existing_target() {
    let scratch = Scratch::new();
    let from = scratch.path("candidate.sqlite3");
    let to = scratch.path("current.sqlite3");
    fs::write(&from, b"candidate").unwrap();
    fs::write(&to, b"unrelated").unwrap();
    assert!(publish_no_overwrite(&from, &to).is_err());
    assert_eq!(fs::read(&to).unwrap(), b"unrelated");
    assert_eq!(fs::read(&from).unwrap(), b"candidate");
    fs::remove_file(&to).unwrap();
    publish_no_overwrite(&from, &to).unwrap();
    assert_eq!(fs::read(&to).unwrap(), b"candidate");
}

#[test]
fn abnormal_wal_uses_isolated_copy_diagnostic_and_enforces_budget_without_touching_original() {
    // 1. Valid pure v6 DB with uncheckpointed WAL and missing -shm:
    //    verified via IsolatedCopyDiagnostic without modifying original on failure.
    let scratch = Scratch::new();
    let path = scratch.path("wal.sqlite3");
    {
        let db = CatalogDatabase::open(&path).unwrap();
        let pack = stage_pack("walpack", "v1", STAMP_A, 2, "giantohm");
        assert_eq!(
            db.apply(&pack, &Source::External("src".into()), 0, NOW, false)
                .unwrap(),
            1
        );
        let conn = db.lock().unwrap();
        conn.pragma_update(None, "journal_mode", "WAL").unwrap();
        conn.pragma_update(None, "wal_autocheckpoint", 0).unwrap();
        conn.execute(
            "UPDATE catalog_state SET generation=2 WHERE singleton=1",
            [],
        )
        .unwrap();
    }
    // Remove -shm (if SQLite left it) or force an unrecovered WAL file alongside main DB.
    let wal_path = sidecar(&path, "-wal");
    let shm_path = sidecar(&path, "-shm");
    if shm_path.exists() {
        fs::remove_file(&shm_path).unwrap();
    }
    if !wal_path.exists() || fs::metadata(&wal_path).unwrap().len() == 0 {
        // Keep WAL uncheckpointed by reopening with a second connection before dropping.
        let c1 = Connection::open(&path).unwrap();
        let c2 = Connection::open(&path).unwrap();
        c1.pragma_update(None, "journal_mode", "WAL").unwrap();
        c1.pragma_update(None, "wal_autocheckpoint", 0).unwrap();
        c2.execute_batch("BEGIN READONLY; SELECT 1 FROM catalog_state;")
            .ok();
        c1.execute(
            "UPDATE catalog_state SET generation=3 WHERE singleton=1",
            [],
        )
        .unwrap();
        // Copy main + wal to a fresh scratch dir without -shm to simulate crash residue.
        let crash = Scratch::new();
        let crash_db = crash.path("crash.sqlite3");
        fs::copy(&path, &crash_db).unwrap();
        fs::copy(&wal_path, sidecar(&crash_db, "-wal")).unwrap();
        drop(c2);
        drop(c1);

        // Budget exceeded rejects cleanly without touching original files or creating -shm.
        let before = snapshot_tree(&crash.0);
        assert_eq!(
            CatalogDatabase::open_with_budget(&crash_db, 16)
                .err()
                .unwrap()
                .code,
            "database-recovery-required"
        );
        assert!(!sidecar(&crash_db, "-shm").exists());
        assert_eq!(snapshot_tree(&crash.0), before);

        // Within budget succeeds via IsolatedCopyDiagnostic.
        let recovered = CatalogDatabase::open(&crash_db).unwrap();
        assert_eq!(
            recovered.preflight_path(),
            PreflightPath::IsolatedCopyDiagnostic
        );
        assert_eq!(recovered.generation().unwrap(), 3);
    } else {
        let before = snapshot_tree(&scratch.0);
        assert_eq!(
            CatalogDatabase::open_with_budget(&path, 16)
                .err()
                .unwrap()
                .code,
            "database-recovery-required"
        );
        assert!(!shm_path.exists());
        assert_eq!(snapshot_tree(&scratch.0), before);

        let recovered = CatalogDatabase::open(&path).unwrap();
        assert_eq!(
            recovered.preflight_path(),
            PreflightPath::IsolatedCopyDiagnostic
        );
        assert_eq!(recovered.generation().unwrap(), 2);
    }

    // 2. Corrupt hot rollback journal is rejected on copy with zero bytes changed on original.
    let scratch = Scratch::new();
    let path = scratch.path("hot.sqlite3");
    drop(CatalogDatabase::open(&path).unwrap());
    let journal = sidecar(&path, "-journal");
    fs::write(&journal, b"corrupt-hot-journal-payload").unwrap();
    // Corrupt page 1's B-tree header (bytes 100..116, right after the 100-byte SQLite file header)
    // alongside a hot rollback journal so IsolatedCopyDiagnostic runs and fails verification without
    // modifying any byte of the original DB or journal.
    let mut bytes = fs::read(&path).unwrap();
    for b in &mut bytes[100..116] {
        *b ^= 0xFF;
    }
    fs::write(&path, &bytes).unwrap();
    set_readonly(&path, true);
    set_readonly(&journal, true);
    let before_corrupt = snapshot_tree(&scratch.0);
    assert_eq!(
        CatalogDatabase::open(&path).err().unwrap().code,
        "database-recovery-required"
    );
    assert_eq!(snapshot_tree(&scratch.0), before_corrupt);
}

#[test]
fn redirected_catalog_directory_cannot_initialize_another_profile() {
    let root = Scratch::new();
    let destination = root.path("storage");
    fs::create_dir(&destination).unwrap();
    #[cfg(unix)]
    std::os::unix::fs::symlink(&destination, root.path("catalog")).unwrap();
    // Directory junctions exercise the reparse guard without requiring Developer Mode.
    #[cfg(windows)]
    assert!(std::process::Command::new("cmd.exe")
        .current_dir(&root.0)
        .args(["/d", "/c", "mklink", "/J", "catalog", "storage"])
        .output()
        .unwrap()
        .status
        .success());
    let error = LocalPipeline::open_profile(&root.0, NOW).err().unwrap();
    assert_eq!(error.code, "database-recovery-required");
    assert_eq!(fs::read_dir(destination).unwrap().count(), 0);
}

#[test]
fn hard_link_to_a_legacy_location_cannot_become_writable() {
    let root = Scratch::new();
    fs::create_dir(root.path("catalog")).unwrap();
    let legacy = root.path("catalog-exchange.sqlite3");
    drop(CatalogDatabase::open(&legacy).unwrap());
    let before = fs::read(&legacy).unwrap();
    fs::hard_link(&legacy, root.path("catalog/catalog.sqlite3")).unwrap();
    let error = LocalPipeline::open_profile(&root.0, NOW).err().unwrap();
    assert_eq!(error.code, "database-recovery-required");
    assert_eq!(fs::read(&legacy).unwrap(), before);
}

#[test]
fn pending_journal_and_inconsistent_pack_metadata_never_enter_write_mode() {
    for sql in [
        "",
        "UPDATE catalog_pack SET archive_sha256=replace(hex(zeroblob(32)),'0','z')",
        "UPDATE catalog_pack SET origin='external'",
        "UPDATE catalog_pack SET generated_order='invalid'",
    ] {
        let root = Scratch::new();
        fs::create_dir(root.path("catalog")).unwrap();
        let db = LocalPipeline::open_profile(&root.0, NOW).unwrap();
        if sql.is_empty() {
            drop(db);
            fs::write(root.path("catalog/catalog.sqlite3-journal"), vec![1; 1024]).unwrap();
        } else {
            db.database.lock().unwrap().execute(sql, []).unwrap();
            drop(db);
        }
        let before = snapshot_tree(&root.0);
        let error = LocalPipeline::open_profile(&root.0, NOW)
            .err()
            .expect("unsafe reopen");
        assert_eq!(error.code, "database-recovery-required", "{sql}");
        assert_eq!(snapshot_tree(&root.0), before);
    }
}

#[test]
fn wal_preflight_reads_committed_version_without_writing_shared_memory() {
    let root = Scratch::new();
    let path = root.path("source.sqlite3");
    let db = CatalogDatabase::open(&path).unwrap();
    let conn = db.lock().unwrap();
    conn.pragma_update(None, "journal_mode", "WAL").unwrap();
    conn.pragma_update(None, "wal_autocheckpoint", 0).unwrap();
    for version in [6, 7] {
        conn.pragma_update(None, "user_version", version).unwrap();
        let crash = Scratch::new();
        let target = crash.path("snapshot.sqlite3");
        for suffix in ["", "-wal", "-shm"] {
            fs::copy(sidecar(&path, suffix), sidecar(&target, suffix)).unwrap();
        }
        let before = snapshot_tree(&crash.0);
        let result = preflight_existing(&target, 0);
        assert_eq!(snapshot_tree(&crash.0), before);
        if version == 6 {
            assert_eq!(result.unwrap().0, PreflightPath::LightweightReadOnly);
        } else {
            assert_eq!(result.unwrap_err().code, "database-version-unsupported");
        }
        fs::write(sidecar(&target, "-wal"), [0; 32]).unwrap();
        let damaged = snapshot_tree(&crash.0);
        assert_eq!(
            CatalogDatabase::open(&target).err().unwrap().code,
            "database-recovery-required"
        );
        assert_eq!(snapshot_tree(&crash.0), damaged);
    }
}

thread_local! {
    pub(super) static DIAGNOSTICS: std::cell::Cell<usize> = const { std::cell::Cell::new(0) };
    static PAGE_IO: std::cell::Cell<(u64, u64)> = const { std::cell::Cell::new((0, 0)) };
}

pub(super) fn record_page_io(db: &Connection) {
    use rusqlite::ffi;
    let bytes = db
        .pragma_query_value(None, "page_size", |row| row.get::<_, u32>(0))
        .unwrap();
    let counter = |op| {
        let (mut value, mut high) = (0, 0);
        // SAFETY: the connection is live on this thread and both outputs are valid integers.
        let rc = unsafe { ffi::sqlite3_db_status(db.handle(), op, &mut value, &mut high, 0) };
        assert_eq!(rc, ffi::SQLITE_OK);
        u64::try_from(value).unwrap() * u64::from(bytes)
    };
    PAGE_IO.set((
        counter(ffi::SQLITE_DBSTATUS_CACHE_MISS),
        counter(ffi::SQLITE_DBSTATUS_CACHE_WRITE),
    ));
}

fn checked_reads(size: u64) -> u64 {
    let (reads, writes) = PAGE_IO.replace((0, 0));
    assert!(reads > 0 && reads < size);
    assert_eq!(writes, 0);
    assert_eq!(DIAGNOSTICS.get(), 0);
    reads
}

#[test]
fn cold_start_lightweight_preflight_io_acceptance() {
    // Small DB: fresh profile with the bundled reference Seed.
    let small_root = Scratch::new();
    fs::create_dir(small_root.path("catalog")).unwrap();
    let small_init = LocalPipeline::open_profile(&small_root.0, NOW).unwrap();
    assert_eq!(
        small_init.database.preflight_path(),
        PreflightPath::FreshCreate
    );
    drop(small_init);

    let small_db_path = small_root.path("catalog").join("catalog.sqlite3");
    let small_size = fs::metadata(&small_db_path).unwrap().len();
    let small_before = snapshot_tree(&small_root.0);
    let t0 = Instant::now();
    let small_reopen = LocalPipeline::open_profile(&small_root.0, NOW).unwrap();
    let small_ms = t0.elapsed().as_secs_f64() * 1000.0;
    let small_reads = checked_reads(small_size);
    assert_eq!(snapshot_tree(&small_root.0), small_before);
    assert_eq!(
        small_reopen.database.preflight_path(),
        PreflightPath::LightweightReadOnly
    );
    assert!(!sidecar(&small_db_path, "-shm").exists());
    assert_eq!(
        fs::read_dir(small_root.path("catalog"))
            .unwrap()
            .filter_map(|e| e.ok())
            .filter(|e| e.file_name().to_string_lossy().starts_with(".catalog-"))
            .count(),
        0
    );
    drop(small_reopen);

    // Large DB: two mounted packages, one unmounted and one superseded version.
    let large_root = Scratch::new();
    let large_db_path = large_root.path("catalog.sqlite3");
    {
        let db = CatalogDatabase::open(&large_db_path).unwrap();
        let p1 = stage_pack("pack-a", "v1", STAMP_A, 1_000, "giantohm");
        let p2 = stage_pack("pack-b", "v1", STAMP_A, 1_000, "cctc");
        let p3_old = stage_pack("pack-c", "v1", STAMP_A, 250, "scientic");
        let p3_new = stage_pack("pack-c", "v2", STAMP_B, 250, "scientic");
        let g = db
            .apply(&p1, &Source::External("a".into()), 0, NOW, false)
            .unwrap();
        let g = db
            .apply(&p2, &Source::External("b".into()), g, NOW, false)
            .unwrap();
        let g = db
            .apply(&p3_old, &Source::External("c".into()), g, NOW, false)
            .unwrap();
        let g = db
            .apply(&p3_new, &Source::External("c".into()), g, NOW, false)
            .unwrap();
        // Unmount pack-b to retain unmounted history versions alongside active mounts
        let _ = db.mutate(g, Mutation::Unmount("pack-b".into())).unwrap();
    }
    let large_size = fs::metadata(&large_db_path).unwrap().len();
    assert!(
        large_size > 1_000_000,
        "expected multi-MB DB, got {large_size}"
    );

    // Reopen large DB on clean path: must use LightweightReadOnly with zero temp files or SHM.
    let large_before = snapshot_tree(&large_root.0);
    let t1 = Instant::now();
    let large_reopen = CatalogDatabase::open(&large_db_path).unwrap();
    let large_ms = t1.elapsed().as_secs_f64() * 1000.0;
    let large_reads = checked_reads(large_size);
    assert_eq!(snapshot_tree(&large_root.0), large_before);
    assert_eq!(
        large_reopen.preflight_path(),
        PreflightPath::LightweightReadOnly
    );
    assert!(!sidecar(&large_db_path, "-shm").exists());
    assert_eq!(
        fs::read_dir(&large_root.0)
            .unwrap()
            .filter_map(|e| e.ok())
            .filter(|e| e.file_name().to_string_lossy().starts_with(".catalog-"))
            .count(),
        0
    );
    // Explicit full integrity check also passes cleanly on the multi-pack DB.
    large_reopen.verify_integrity().unwrap();
    eprintln!(
        "[cold-start-io] small={{bytes:{small_size},ms:{small_ms:.2},pageReadBytes:{small_reads}}} large={{bytes:{large_size},ms:{large_ms:.2},pageReadBytes:{large_reads}}} diagnostics={} (SQLite page counters exclude header probes)",
        DIAGNOSTICS.get()
    );
}
