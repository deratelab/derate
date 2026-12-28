use super::catalog_store::{CatalogDatabase, Mutation, Source, StagedArchive, Usage};
use rusqlite::Connection;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    io::{Cursor, Write},
    path::PathBuf,
    sync::{Arc, Barrier},
    time::Duration,
};
use zip::{write::SimpleFileOptions, CompressionMethod, ZipWriter};

const KEY: &str = "sample:CATALOG-01";
const OLD: &str = "2025-12-01T00:00:00Z";
const NEW: &str = "2025-12-02T00:00:00Z";
const LATER: &str = "2025-12-03T00:00:00Z";
const NOW: Duration = Duration::from_secs(1_767_225_600);

struct Scratch(PathBuf);

impl Scratch {
    fn new() -> Self {
        let path =
            std::env::temp_dir().join(format!("derate-catalog-store-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir(&path).unwrap();
        Self(path)
    }

    fn path(&self) -> PathBuf {
        self.0.join("isolated.sqlite3")
    }

    fn open(&self) -> CatalogDatabase {
        CatalogDatabase::open(&self.path()).unwrap()
    }
}

impl Drop for Scratch {
    fn drop(&mut self) {
        // This directory is allocated exclusively for a single test case.
        let result = std::fs::remove_dir_all(&self.0);
        if !std::thread::panicking() {
            result.unwrap();
        }
    }
}

#[test]
fn seed_is_loaded_only_before_fresh_profile_creation() {
    fn failed_seed(_: Duration) -> super::error::Result<StagedArchive> {
        Err(super::error::CatalogError::new(
            "seed-test",
            "synthetic seed failure",
        ))
    }
    let s = Scratch::new();
    std::fs::create_dir(s.0.join("catalog")).unwrap();
    let target = s.0.join("catalog").join("catalog.sqlite3");
    assert_eq!(
        CatalogDatabase::open_profile(&s.0, failed_seed, NOW)
            .err()
            .unwrap()
            .code,
        "seed-test"
    );
    assert!(!target.exists());

    let original = CatalogDatabase::open(&target).unwrap();
    let generation = original.generation().unwrap();
    drop(original);
    let reopened = CatalogDatabase::open_profile(&s.0, failed_seed, NOW).unwrap();
    assert_eq!(reopened.generation().unwrap(), generation);
}

fn jsonl(records: &[Value]) -> Vec<u8> {
    let mut bytes = Vec::new();
    for row in records {
        serde_json::to_writer(&mut bytes, row).unwrap();
        bytes.push(b'\n');
    }
    bytes
}

pub(super) fn archive(
    id: &str,
    version: &str,
    time: &str,
    documents: &[Value],
    parts: &[Value],
) -> Vec<u8> {
    let documents = jsonl(documents);
    let parts = jsonl(parts);
    let manifest = serde_json::to_vec(&json!({
        "protocolVersion": "derate.catalog/1.0",
        "packageId": id,
        "version": version,
        "generatedAt": time,
        "files": {
            "documents.jsonl": {
                "byteLength": documents.len(),
                "sha256": format!("{:x}", Sha256::digest(&documents)),
            },
            "parts.jsonl": {
                "byteLength": parts.len(),
                "sha256": format!("{:x}", Sha256::digest(&parts)),
            },
        },
    }))
    .unwrap();
    let options = SimpleFileOptions::default().compression_method(CompressionMethod::Stored);
    let mut writer = ZipWriter::new(Cursor::new(Vec::new()));
    for (name, data) in [
        ("manifest.json", manifest),
        ("documents.jsonl", documents),
        ("parts.jsonl", parts),
    ] {
        writer.start_file(name, options).unwrap();
        writer.write_all(&data).unwrap();
    }
    writer.finish().unwrap().into_inner()
}

fn stage(
    id: &str,
    version: &str,
    time: &str,
    documents: &[Value],
    parts: &[Value],
) -> StagedArchive {
    StagedArchive::read(
        &mut Cursor::new(archive(id, version, time, documents, parts)),
        NOW,
    )
    .unwrap()
}

fn external(id: &str) -> Source {
    Source::External(id.into())
}

fn row(status: &str) -> Value {
    json!({"mfr":"sample","mpn":"CATALOG-01","schemaKey":"resistor","status":status})
}

fn document(label: &str) -> Value {
    json!({
        "id":"document-1",
        "mfr":"sample",
        "fileSha256":format!("{:x}", Sha256::digest(label.as_bytes())),
        "title":label
    })
}

fn verified(value: u32, field: &str) -> Value {
    let mut part = row("verified");
    part["specs"] = json!({"resistanceOhm":value});
    part["verification"] = json!({"verifiedAt":OLD,"verifiedBy":"fixture"});
    part["evidence"] = json!([{
        "docId":"document-1","pageNo":1,"locatorText":field,
        "coveredFields":["specs.resistanceOhm"],"needsRecheck":false
    }]);
    part
}

fn apply(db: &CatalogDatabase, data: &StagedArchive, source: &str, generation: u64) -> u64 {
    db.apply(data, &external(source), generation, NOW, false)
        .unwrap()
}

fn enabled(package_id: &str, enabled: bool) -> Mutation {
    Mutation::Enabled {
        package_id: package_id.into(),
        enabled,
    }
}

fn usage(package_id: &str, usage: Usage) -> Mutation {
    Mutation::Usage {
        package_id: package_id.into(),
        usage,
    }
}

fn reorder(packages: &[&str]) -> Mutation {
    Mutation::Reorder(packages.iter().map(|id| (*id).into()).collect())
}

#[test]
fn verified_winner_owns_all_its_details_and_evidence_by_exact_package_version() {
    let scratch = Scratch::new();
    let db = scratch.open();
    let high_doc = document("Higher reference");
    let low_doc = document("Lower reference");

    let high = verified(0, "high proof");
    let mut low = verified(500, "low proof");
    low["series"] = json!("not part of the winning record");
    let generation = apply(
        &db,
        &stage(
            "high",
            "version-z",
            OLD,
            std::slice::from_ref(&high_doc),
            std::slice::from_ref(&high),
        ),
        "high-local",
        0,
    );
    let generation = apply(
        &db,
        &stage(
            "low",
            "lower",
            LATER,
            std::slice::from_ref(&low_doc),
            &[low.clone()],
        ),
        "low-local",
        generation,
    );
    let winner = db.effective(KEY, generation).unwrap().unwrap();
    assert_eq!(winner.package_id, "high");
    assert_eq!(winner.version, "version-z");
    assert_eq!(winner.status, "verified");
    assert_eq!(winner.raw, high);
    assert!(matches!(winner.usage, Usage::Reference));
    assert_eq!(
        db.list_verified("resistor", generation, 0, 20)
            .unwrap()
            .len(),
        1
    );
    assert_eq!(
        db.document("high", "version-z", "document-1").unwrap(),
        Some(high_doc)
    );
    assert_eq!(
        db.document("low", "lower", "document-1").unwrap(),
        Some(low_doc)
    );
    assert!(db
        .document("high", "lower", "document-1")
        .unwrap()
        .is_none());

    let high_next_doc = document("Higher next edition");
    let high_next = verified(12, "next proof");
    let generation = apply(
        &db,
        &stage(
            "high",
            "version-a",
            NEW,
            std::slice::from_ref(&high_next_doc),
            std::slice::from_ref(&high_next),
        ),
        "high-local",
        generation,
    );
    let winner = db.effective(KEY, generation).unwrap().unwrap();
    assert_eq!(
        winner.version, "version-a",
        "ordering is by timestamp, not name"
    );
    assert_eq!(winner.raw, high_next);
    assert_eq!(
        db.document("high", "version-a", "document-1").unwrap(),
        Some(high_next_doc)
    );
    assert_eq!(
        db.document("high", "version-z", "document-1").unwrap(),
        Some(document("Higher reference"))
    );
}

#[test]
fn draft_and_tombstone_shadow_verified_until_reordered_or_disabled() {
    let scratch = Scratch::new();
    let db = scratch.open();
    let initial = row("draft");
    let lower_doc = document("lower");
    let lower = verified(220, "lower proof");
    let generation = apply(
        &db,
        &stage("high", "draft", OLD, &[], std::slice::from_ref(&initial)),
        "high-local",
        0,
    );
    let generation = apply(
        &db,
        &stage(
            "low",
            "verified",
            OLD,
            &[lower_doc],
            std::slice::from_ref(&lower),
        ),
        "low-local",
        generation,
    );
    assert_eq!(db.effective(KEY, generation).unwrap().unwrap().raw, initial);
    assert!(db
        .list_verified("resistor", generation, 0, 20)
        .unwrap()
        .is_empty());
    let mask = row("tombstone");
    let generation = apply(
        &db,
        &stage("high", "mask", NEW, &[], std::slice::from_ref(&mask)),
        "high-local",
        generation,
    );
    let effective = db.effective(KEY, generation).unwrap().unwrap();
    assert_eq!(effective.status, "tombstone");
    assert_eq!(effective.raw, mask);
    assert!(db
        .list_verified("resistor", generation, 0, 20)
        .unwrap()
        .is_empty());

    let next = db.mutate(generation, reorder(&["low", "high"])).unwrap();
    assert_eq!(next, generation + 1);
    assert_eq!(db.effective(KEY, next).unwrap().unwrap().raw, lower);
    assert!(
        db.effective(KEY, generation).is_err(),
        "old readers must not see the new winner"
    );
    let generation = db.mutate(next, reorder(&["high", "low"])).unwrap();
    let generation = db.mutate(generation, enabled("high", false)).unwrap();
    assert_eq!(db.effective(KEY, generation).unwrap().unwrap().raw, lower);
    assert_eq!(
        db.mutate(generation, enabled("high", false)).unwrap(),
        generation
    );
    drop(db);

    let reopened = scratch.open();
    assert_eq!(reopened.generation().unwrap(), generation);
    assert_eq!(
        reopened.effective(KEY, generation).unwrap().unwrap().raw,
        lower
    );
}

#[test]
fn identical_versions_are_idempotent_and_immutable_across_unmount() {
    let scratch = Scratch::new();
    let db = scratch.open();
    let one = stage("library", "v-main", NEW, &[], &[row("draft")]);
    let changed = stage("library", "v-main", NEW, &[], &[row("tombstone")]);
    let rollback = stage("library", "unused-version", OLD, &[], &[row("tombstone")]);
    let same_time = stage("library", "also-unused", NEW, &[], &[row("tombstone")]);

    let generation = apply(&db, &one, "local", 0);
    assert_eq!(apply(&db, &one, "local", generation), generation);
    assert!(db
        .apply(&changed, &external("local"), generation, NOW, false)
        .is_err());
    assert!(db
        .apply(&rollback, &external("local"), generation, NOW, false)
        .is_err());
    assert!(db
        .apply(&same_time, &external("local"), generation, NOW, false)
        .is_err());
    assert_eq!(db.generation().unwrap(), generation);

    let generation = db
        .mutate(generation, Mutation::Unmount("library".into()))
        .unwrap();
    assert!(db.effective(KEY, generation).unwrap().is_none());
    assert!(db
        .apply(&changed, &external("local"), generation, NOW, false)
        .is_err());
    assert!(db
        .apply(&rollback, &external("local"), generation, NOW, false)
        .is_err());
    let generation = apply(&db, &one, "local", generation);
    assert_eq!(
        db.effective(KEY, generation).unwrap().unwrap().status,
        "draft"
    );

    let newer = stage("library", "next", LATER, &[], &[row("tombstone")]);
    let generation = apply(&db, &newer, "local", generation);
    assert!(db
        .apply(&one, &external("local"), generation, NOW, false)
        .is_err());
    assert_eq!(
        db.effective(KEY, generation).unwrap().unwrap().status,
        "tombstone"
    );
}

#[test]
fn source_replacement_requires_explicit_consent_and_revokes_selection() {
    let scratch = Scratch::new();
    let db = scratch.open();
    let one = stage(
        "library",
        "one",
        OLD,
        &[document("first")],
        &[verified(2, "first")],
    );
    let two = stage(
        "library",
        "two",
        NEW,
        &[document("second")],
        &[verified(3, "second")],
    );
    let three = stage(
        "library",
        "three",
        LATER,
        &[document("third")],
        &[verified(4, "third")],
    );

    let generation = apply(&db, &one, "first-source", 0);
    assert!(matches!(
        db.effective(KEY, generation).unwrap().unwrap().usage,
        Usage::Reference
    ));
    let generation = db
        .mutate(generation, usage("library", Usage::Selection))
        .unwrap();
    assert!(matches!(
        db.effective(KEY, generation).unwrap().unwrap().usage,
        Usage::Selection
    ));
    let generation = apply(&db, &two, "first-source", generation);
    assert!(matches!(
        db.effective(KEY, generation).unwrap().unwrap().usage,
        Usage::Selection
    ));
    assert!(db
        .apply(&three, &external("second-source"), generation, NOW, false)
        .is_err());
    assert_eq!(db.generation().unwrap(), generation);
    assert_eq!(
        db.effective(KEY, generation).unwrap().unwrap().version,
        "two"
    );

    let next = db
        .apply(&three, &external("second-source"), generation, NOW, true)
        .unwrap();
    assert_eq!(next, generation + 1);
    assert!(db.effective(KEY, generation).is_err());
    let winner = db.effective(KEY, next).unwrap().unwrap();
    assert_eq!(winner.version, "three");
    assert!(matches!(winner.usage, Usage::Reference));
}

#[test]
fn malformed_or_legacy_input_does_not_mutate_active_library_and_external_cannot_use_seed_id() {
    use crate::desktop::catalog::archive_test_fixtures::{
        all_rejection_counterexamples, valid_minimal_v1,
    };
    let scratch = Scratch::new();
    let db = scratch.open();
    let initial = stage("good", "one", OLD, &[], &[row("draft")]);
    let generation = apply(&db, &initial, "local", 0);

    // Isomorphic valid Catalog 1.0 control stages cleanly.
    let control = valid_minimal_v1("control", "one", OLD);
    assert_eq!(
        StagedArchive::read(&mut Cursor::new(control), NOW)
            .unwrap()
            .receipt
            .part_count,
        1
    );

    let mut invalid_cases: Vec<(&str, Vec<u8>)> = vec![
        ("not-an-archive", b"not an archive".to_vec()),
        (
            "missing-local-doc",
            archive(
                "broken",
                "one",
                OLD,
                &[],
                &[verified(5, "missing local doc")],
            ),
        ),
    ];
    invalid_cases.extend(all_rejection_counterexamples());
    for (label, bytes) in invalid_cases {
        assert!(
            StagedArchive::read(&mut Cursor::new(bytes), NOW).is_err(),
            "expected StagedArchive rejection for {label}"
        );
        assert_eq!(db.generation().unwrap(), generation);
    }
    for package_id in ["deratereference-seed", "deratereference-seed-pretender"] {
        let claim = stage(package_id, "one", OLD, &[], &[row("tombstone")]);
        assert!(db
            .apply(&claim, &external("local"), generation, NOW, false)
            .is_err());
    }
    assert!(db
        .effective("missing:catalog", generation)
        .unwrap()
        .is_none());
    assert_eq!(
        db.effective(KEY, generation).unwrap().unwrap().package_id,
        "good"
    );
}

#[test]
fn stale_generation_allows_exactly_one_of_two_concurrent_connections() {
    let scratch = Scratch::new();
    let db = scratch.open();
    let generation = db.generation().unwrap();
    let barrier = Arc::new(Barrier::new(2));
    let connections: Vec<_> = ["library-one", "library-two"]
        .into_iter()
        .map(|name| (name, CatalogDatabase::open(&scratch.path()).unwrap()))
        .collect();
    let pending: Vec<_> = connections
        .into_iter()
        .map(|(name, other)| {
            let barrier = Arc::clone(&barrier);
            std::thread::spawn(move || {
                let next = stage(name, "one", OLD, &[], &[row("draft")]);
                barrier.wait();
                (
                    name,
                    other.apply(&next, &external(name), generation, NOW, false),
                )
            })
        })
        .collect();
    let outcomes: Vec<_> = pending.into_iter().map(|p| p.join().unwrap()).collect();
    let (winner, receipt) = outcomes.iter().find(|(_, r)| r.is_ok()).unwrap();
    assert_eq!(receipt.as_ref().unwrap(), &(generation + 1));
    let (_, error) = outcomes.iter().find(|(_, r)| r.is_err()).unwrap();
    assert_eq!(error.as_ref().unwrap_err().code, "stale-generation");
    assert_eq!(db.generation().unwrap(), generation + 1);
    assert_eq!(
        db.effective(KEY, generation + 1)
            .unwrap()
            .unwrap()
            .package_id,
        *winner
    );
    let raw = Connection::open(scratch.path()).unwrap();
    assert_eq!(
        raw.query_row("SELECT count(*) FROM catalog_pack", [], |r| r
            .get::<_, i64>(0))
            .unwrap(),
        1
    );
}

#[test]
fn late_projection_write_failure_rolls_back_everything_and_restart_recovers() {
    let scratch = Scratch::new();
    let db = scratch.open();
    let good_doc = document("old");
    let good = stage(
        "good",
        "one",
        OLD,
        std::slice::from_ref(&good_doc),
        &[verified(5, "old")],
    );
    let bad_doc = document("uncommitted");
    let bad = stage(
        "good",
        "two",
        NEW,
        &[bad_doc],
        &[verified(7, "uncommitted")],
    );
    let generation = apply(&db, &good, "local", 0);
    let raw = Connection::open(scratch.path()).unwrap();
    raw.execute_batch(
        "CREATE TRIGGER test_projection_failure BEFORE INSERT ON catalog_effective_part
         BEGIN SELECT RAISE(ABORT,'test fault: projection write'); END;",
    )
    .unwrap();
    assert!(db
        .apply(&bad, &external("local"), generation, NOW, false)
        .is_err());
    assert_eq!(db.generation().unwrap(), generation);
    assert_eq!(
        db.effective(KEY, generation).unwrap().unwrap().version,
        "one"
    );
    assert!(db.document("good", "two", "document-1").unwrap().is_none());
    assert_eq!(
        db.document("good", "one", "document-1").unwrap(),
        Some(good_doc)
    );
    for table in ["catalog_pack", "catalog_document", "catalog_pack_part"] {
        assert_eq!(
            raw.query_row(&format!("SELECT count(*) FROM {table}"), [], |r| r
                .get::<_, i64>(0))
                .unwrap(),
            1
        );
    }

    raw.execute_batch("DROP TRIGGER test_projection_failure;")
        .unwrap();
    drop(raw);
    drop(db);

    let reopened = scratch.open();
    assert_eq!(reopened.generation().unwrap(), generation);
    assert_eq!(
        reopened
            .effective(KEY, generation)
            .unwrap()
            .unwrap()
            .version,
        "one"
    );
    let next = apply(&reopened, &bad, "local", generation);
    assert_eq!(
        reopened.effective(KEY, next).unwrap().unwrap().version,
        "two"
    );
}

#[test]
fn timestamp_is_rechecked_at_confirm_after_clock_moves_back() {
    let scratch = Scratch::new();
    let db = scratch.open();
    let ready = stage(
        "future",
        "one",
        "2026-01-02T00:00:00Z",
        &[],
        &[row("draft")],
    );
    let too_early = NOW - Duration::from_nanos(1);
    assert!(db
        .apply(&ready, &external("local"), 0, too_early, false)
        .is_err());
    assert_eq!(db.generation().unwrap(), 0);
    assert!(db.effective(KEY, 0).unwrap().is_none());
    assert_eq!(apply(&db, &ready, "local", 0), 1);
}

#[test]
fn conflicting_categories_and_incomplete_reorders_leave_generation_and_records_intact() {
    let scratch = Scratch::new();
    let db = scratch.open();
    let good = stage("one", "one", OLD, &[], &[row("draft")]);
    let generation = apply(&db, &good, "one-source", 0);
    let incompatible =
        json!({"mfr":"sample","mpn":"CATALOG-01","schemaKey":"mlcc","status":"draft"});
    let bad = stage("two", "one", OLD, &[], &[incompatible]);
    assert!(db
        .apply(&bad, &external("two-source"), generation, NOW, false)
        .is_err());
    for invalid in [&[][..], &["unknown"][..], &["one", "one"][..]] {
        assert!(db.mutate(generation, reorder(invalid)).is_err());
    }
    assert!(db.mutate(generation, enabled("unknown", false)).is_err());
    assert_eq!(db.generation().unwrap(), generation);
    assert_eq!(
        db.effective(KEY, generation).unwrap().unwrap().raw,
        row("draft")
    );
}

#[test]
fn embedded_reference_cannot_be_promoted_and_is_lower_priority_than_external() {
    let scratch = Scratch::new();
    let db = scratch.open();
    let seed = stage(
        "deratereference-seed",
        "one",
        OLD,
        &[document("built in")],
        &[verified(10, "seed")],
    );
    let external_pack = stage("additional", "one", OLD, &[], &[row("draft")]);
    let wrong_id = stage("ordinary", "one", OLD, &[], &[row("draft")]);

    assert!(db
        .apply(&wrong_id, &Source::Embedded, 0, NOW, false)
        .is_err());
    let generation = db.apply(&seed, &Source::Embedded, 0, NOW, false).unwrap();
    let winner = db.effective(KEY, generation).unwrap().unwrap();
    assert_eq!(winner.package_id, "deratereference-seed");
    assert!(matches!(winner.usage, Usage::Reference));
    assert!(db
        .mutate(generation, usage("deratereference-seed", Usage::Selection))
        .is_err());
    assert_eq!(db.generation().unwrap(), generation);

    let generation = apply(&db, &external_pack, "additional-local", generation);
    assert_eq!(
        db.effective(KEY, generation).unwrap().unwrap().package_id,
        "additional"
    );
    let generation = db
        .mutate(generation, enabled("deratereference-seed", false))
        .unwrap();
    let generation = db
        .mutate(generation, Mutation::Unmount("additional".into()))
        .unwrap();
    assert!(db.effective(KEY, generation).unwrap().is_none());
    drop(db);

    let reopened = scratch.open();
    assert_eq!(reopened.generation().unwrap(), generation);
    assert!(reopened.effective(KEY, generation).unwrap().is_none());
}

#[test]
fn identical_archive_retains_origin_but_rebinds_local_source_across_restart_and_unmount() {
    let scratch = Scratch::new();
    let db = scratch.open();
    let package = stage(
        "library",
        "one",
        OLD,
        &[document("original")],
        &[verified(3, "original")],
    );
    let generation = apply(&db, &package, "first-source", 0);
    let generation = db
        .mutate(generation, usage("library", Usage::Selection))
        .unwrap();
    let raw = Connection::open(scratch.path()).unwrap();
    let original_pack: (String, String) = raw
        .query_row("SELECT source_id,archive_sha256 FROM catalog_pack WHERE package_id='library' AND version='one'", [],
            |r| Ok((r.get(0)?, r.get(1)?)))
        .unwrap();
    assert_eq!(
        db.apply(&package, &external("second-source"), generation, NOW, false)
            .unwrap_err()
            .code,
        "catalog-source-conflict"
    );

    let next = db
        .apply(&package, &external("second-source"), generation, NOW, true)
        .unwrap();
    assert_eq!(next, generation + 1);
    assert!(matches!(
        db.effective(KEY, next).unwrap().unwrap().usage,
        Usage::Reference
    ));
    let final_pack: (String, String) = raw
        .query_row("SELECT source_id,archive_sha256 FROM catalog_pack WHERE package_id='library' AND version='one'", [],
            |r| Ok((r.get(0)?, r.get(1)?)))
        .unwrap();
    assert_eq!(final_pack, original_pack);
    drop(raw);
    drop(db);

    let db = scratch.open();
    assert_eq!(db.generation().unwrap(), next);
    assert!(matches!(
        db.effective(KEY, next).unwrap().unwrap().usage,
        Usage::Reference
    ));
    let generation = db
        .mutate(next, Mutation::Unmount("library".into()))
        .unwrap();
    assert!(db.effective(KEY, generation).unwrap().is_none());
    drop(db);

    let db = scratch.open();
    assert_eq!(
        db.apply(&package, &external("first-source"), generation, NOW, false)
            .unwrap_err()
            .code,
        "catalog-source-conflict"
    );
    assert_eq!(db.generation().unwrap(), generation);
    let generation = apply(&db, &package, "second-source", generation);
    assert!(matches!(
        db.effective(KEY, generation).unwrap().unwrap().usage,
        Usage::Reference
    ));
}

#[test]
fn reserved_legacy_conversion_id_is_rejected_while_user_lite_names_work() {
    let scratch = Scratch::new();
    let db = scratch.open();
    let legacy_named = stage(
        crate::desktop::catalog::catalog_store::LEGACY_CONVERSION_ID,
        "v1",
        OLD,
        &[],
        &[
            json!({"mfr":"legacy-file-5","mpn":"CATALOG-01","schemaKey":"resistor","status":"draft"}),
        ],
    );
    let denied = db
        .apply(&legacy_named, &external("archive-converted"), 0, NOW, false)
        .unwrap_err();
    assert_eq!(denied.code, "catalog-source-conflict");
    assert_eq!(db.generation().unwrap(), 0);

    // Ordinary user package names containing the letters "lite" remain allowed and selectable.
    let user_lite = stage(
        "satellite-parts",
        "v1",
        OLD,
        &[],
        &[json!({"mfr":"acme","mpn":"SAT-01","schemaKey":"resistor","status":"draft"})],
    );
    assert_eq!(apply(&db, &user_lite, "archive-user", 0), 1);
    assert_eq!(
        db.mutate(
            1,
            Mutation::Usage {
                package_id: "satellite-parts".into(),
                usage: Usage::Selection,
            },
        )
        .unwrap(),
        2
    );
}
