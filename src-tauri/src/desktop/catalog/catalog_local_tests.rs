use super::*;
use crate::desktop::catalog::catalog_store::Usage;
use serde_json::json;
use std::{fs, io::Cursor, path::PathBuf};

const NOW: Duration = Duration::from_secs(1_736_000_000);
const SEED_REFERENCE_NOW: Duration = Duration::from_secs(1_800_000_000);
const KEY: &str = "sample:TEST-R";
const SHA: &str = "1234567890123456789012345678901234567890123456789012345678901234";
struct Scratch(PathBuf);
impl Scratch {
    fn new() -> Self {
        let directory =
            std::env::temp_dir().join(format!("derate-local-pipeline-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&directory).unwrap();
        Self(directory)
    }
    fn path(&self) -> PathBuf {
        self.0.join("catalog.db")
    }
    fn open(&self) -> LocalPipeline {
        LocalPipeline::open(&self.path()).unwrap()
    }
}
impl Drop for Scratch {
    fn drop(&mut self) {
        if let Ok(entries) = fs::read_dir(&self.0) {
            for e in entries.flatten() {
                let _ = fs::remove_file(e.path());
            }
        }
        let _ = fs::remove_dir(&self.0);
    }
}
fn input(id: &str, ver: &str, utc: &str, status: &str) -> Cursor<Vec<u8>> {
    input_at(id, ver, utc, status, NOW)
}
fn input_at(id: &str, ver: &str, utc: &str, status: &str, clock: Duration) -> Cursor<Vec<u8>> {
    let mut row = json!({"mfr":"sample","mpn":"TEST-R","schemaKey":"resistor","status":status});
    let mut documents = vec![];
    if status == "verified" {
        row["specs"] = json!({"resistanceOhm":10,"tolerancePercent":1});
        row["verification"] = json!({"verifiedAt":utc,"verifiedBy":"tester"});
        row["evidence"] = json!([{"docId":"d","pageNo":1,"locatorText":"synthetic",
          "coveredFields":["specs.resistanceOhm","specs.tolerancePercent"],"needsRecheck":false}]);
        documents.push(json!({"id":"d","mfr":"sample","fileSha256":SHA}));
    }
    let source = json!({"protocolVersion":"derate.catalog/1.0","packageId":id,"version":ver,
         "generatedAt":utc,"parts":[row],"documents":documents})
    .to_string();
    let mut result = Cursor::new(Vec::new());
    crate::desktop::catalog::exchange::pack(source.as_bytes(), &mut result, clock).unwrap();
    result
}

#[test]
fn isolated_import_replays_and_expires_once_and_matches_preview() {
    let scratch = Scratch::new();
    let pipeline = scratch.open();
    let time = Instant::now();
    let mut pack = input("test", "v1", "2024-12-01T00:00:00Z", "draft");
    let p = pipeline.preview(&mut pack, 0, NOW, time).unwrap();
    assert_eq!(p.impact.added, 1);
    assert_eq!(p.impact.draft, 1);
    assert!(!p.source_changed);
    assert!(pipeline.lookup(0, KEY).unwrap().is_none());
    assert_eq!(pipeline.confirm(&p.token, false, NOW, time).unwrap(), 1);
    assert_eq!(
        pipeline.lookup(1, KEY).unwrap().unwrap().record["status"],
        "draft"
    );
    assert_eq!(
        pipeline
            .confirm(&p.token, false, NOW, time)
            .unwrap_err()
            .code,
        "preview-invalid"
    );
    let p = pipeline.preview(&mut pack, 1, NOW, time).unwrap();
    assert_eq!(p.impact.added + p.impact.overridden, 0);
    assert_eq!(
        pipeline
            .confirm(&p.token, false, NOW, time + IMPORT_TTL)
            .unwrap_err()
            .code,
        "preview-expired"
    );
    let p = pipeline.preview(&mut pack, 1, NOW, time).unwrap();
    pipeline.discard(&p.token).unwrap();
    assert_eq!(
        pipeline
            .confirm(&p.token, false, NOW, time)
            .unwrap_err()
            .code,
        "preview-invalid"
    );
    drop(pipeline);
    assert_eq!(scratch.open().database.generation().unwrap(), 1);
}

#[test]
fn four_pending_preview_slots_release_immediately_and_consume_stale_tokens() {
    let scratch = Scratch::new();
    let p = scratch.open();
    let time = Instant::now();
    let mut archive = input("test", "v1", "2024-12-01T00:00:00Z", "draft");
    let previews: Vec<_> = (0..4)
        .map(|_| p.preview(&mut archive, 0, NOW, time).unwrap())
        .collect();
    assert_eq!(
        p.preview(&mut archive, 0, NOW, time).unwrap_err().code,
        "preview-unavailable"
    );
    p.discard(&previews[0].token).unwrap();
    let replacement = p.preview(&mut archive, 0, NOW, time).unwrap();
    assert_eq!(p.confirm(&replacement.token, false, NOW, time).unwrap(), 1);
    assert_eq!(
        p.confirm(&previews[1].token, false, NOW, time)
            .unwrap_err()
            .code,
        "stale-generation"
    );
    for token in [&previews[0].token, &previews[1].token, &replacement.token] {
        assert_eq!(
            p.confirm(token, false, NOW, time).unwrap_err().code,
            "preview-invalid"
        );
    }
    p.discard(&previews[2].token).unwrap();
    p.discard(&previews[3].token).unwrap();
    assert!(p.preview(&mut archive, 1, NOW, time).is_ok());
    assert_eq!(p.database.generation().unwrap(), 1);
}

#[test]
fn preview_confirmation_rechecks_generation_and_uses_fresh_clock() {
    let scratch = Scratch::new();
    let p = scratch.open();
    let time = Instant::now();
    let mut a = input("test", "v1", "2024-12-01T00:00:00Z", "draft");
    let first = p.preview(&mut a, 0, NOW, time).unwrap();
    let stale = p.preview(&mut a, 0, NOW, time).unwrap();
    assert_eq!(p.confirm(&first.token, false, NOW, time).unwrap(), 1);
    assert_eq!(
        p.confirm(&stale.token, false, NOW, time).unwrap_err().code,
        "stale-generation"
    );
    let mut b = input("test", "v2", "2024-12-02T00:00:00Z", "tombstone");
    let next = p.preview(&mut b, 1, NOW, time).unwrap();
    assert!(next.source_changed);
    assert_eq!(next.impact.overridden, 1);
    assert!(p
        .confirm(
            &next.token,
            true,
            NOW - Duration::from_secs(5_000_000),
            time
        )
        .is_err());
    assert_eq!(p.lookup(1, KEY).unwrap().unwrap().record["status"], "draft");
    let next = p.preview(&mut b, 1, NOW, time).unwrap();
    assert_eq!(
        p.confirm(&next.token, false, NOW, time).unwrap_err().code,
        "catalog-source-conflict"
    );
    let next = p.preview(&mut b, 1, NOW, time).unwrap();
    assert_eq!(p.confirm(&next.token, true, NOW, time).unwrap(), 2);
    assert_eq!(
        p.lookup(2, KEY).unwrap().unwrap().record["status"],
        "tombstone"
    );
}

#[test]
fn retained_detail_stays_exact_across_unmount_and_blocks_history_clear() {
    let scratch = Scratch::new();
    let p = scratch.open();
    let time = Instant::now();
    let mut a = input("test", "v1", "2024-12-01T00:00:00Z", "verified");
    let one = p.preview(&mut a, 0, NOW, time).unwrap();
    assert_eq!(p.confirm(&one.token, false, NOW, time).unwrap(), 1);
    let lease = p.hold(1, time).unwrap();
    let mut id = DetailIdentity {
        expected_generation: 1,
        part_key: KEY.into(),
        package_id: "test".into(),
        version: "v1".into(),
        archive_sha256: one.archive_sha256,
    };
    assert_eq!(p.change(1, Mutation::Unmount("test".into())).unwrap(), 2);
    let old = p.detail(&id, Some(&lease), time).unwrap().unwrap();
    assert_eq!(old.documents[0]["fileSha256"], SHA);
    assert_eq!(
        p.detail(&id, None, time).unwrap_err().code,
        "stale-generation"
    );
    id.archive_sha256 = "a".repeat(64);
    assert!(p.detail(&id, Some(&lease), time).is_err());
    assert_eq!(
        p.history_preview(2, "test", time).unwrap_err().code,
        "catalog-history-in-use"
    );
    p.release(&lease).unwrap();
    let history = p.history_preview(2, "test", time).unwrap();
    assert_eq!(history.versions, ["v1"]);
    assert_eq!(p.history_confirm(&history.token, time).unwrap(), 3);
    assert_eq!(
        p.history_confirm(&history.token, time).unwrap_err().code,
        "preview-invalid"
    );
    let again = p.preview(&mut a, 3, NOW, time).unwrap();
    assert_eq!(p.confirm(&again.token, false, NOW, time).unwrap(), 4);
    assert_eq!(p.lookup(4, KEY).unwrap().unwrap().usage, "reference");
}

#[test]
fn validation_seed_is_reproducible_reference_only_and_explicitly_restored() {
    let scratch = Scratch::new();
    let p = scratch.open();
    let utc = SEED_REFERENCE_NOW;
    let source = include_bytes!(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/resources/catalog/seed-source.json"
    ));
    let mut expected = Cursor::new(Vec::new());
    crate::desktop::catalog::exchange::pack(&source[..], &mut expected, utc).unwrap();
    assert_eq!(
        expected.into_inner(),
        include_bytes!(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/resources/catalog/seed.zip"
        ))
    );
    p.install_seed_if_empty(utc).unwrap();
    assert_eq!(p.database.generation().unwrap(), 1);
    let summary = serde_json::to_value(p.database.native_summary().unwrap()).unwrap();
    assert_eq!(summary["counts"]["verified"], 15);
    assert_eq!(
        summary["mounts"][0]["version"],
        "derate-reference-catalog-2"
    );
    let reference = p
        .lookup(1, "derate:DERATE-DEMO-R0603-10K")
        .unwrap()
        .unwrap();
    assert_eq!(reference.usage, "reference");
    assert_eq!(reference.record["specs"]["resistanceOhm"], 10000);
    assert_eq!(
        p.change(
            1,
            Mutation::Enabled {
                package_id: "deratereference-seed".into(),
                enabled: false,
            }
        )
        .unwrap(),
        2
    );
    drop(p);
    let restarted = scratch.open();
    restarted.install_seed_if_empty(utc).unwrap();
    assert_eq!(
        restarted.database.native_summary().unwrap().counts.verified,
        0
    );
    assert_eq!(restarted.restore_seed(2, utc).unwrap(), 3);
    assert_eq!(
        restarted.database.native_summary().unwrap().counts.verified,
        15
    );
    assert_eq!(restarted.restore_seed(3, utc).unwrap(), 3);
}

#[test]
fn restore_seed_upgrades_older_embedded_rejects_mismatch_and_preserves_external_grants() {
    let scratch = Scratch::new();
    let p = scratch.open();
    let utc = SEED_REFERENCE_NOW;
    let time = Instant::now();

    let mut older_zip = input_at(
        "deratereference-seed",
        "derate-reference-catalog-1",
        "2026-12-18T00:00:00Z",
        "verified",
        utc,
    );
    let older_seed = StagedArchive::read(&mut older_zip, utc).unwrap();
    assert_eq!(p.restore_seed_from(&older_seed, 0, utc).unwrap(), 1);

    let mut external_zip = input_at("acme-avl", "v1", "2026-12-18T01:00:00Z", "verified", utc);
    let preview = p.preview(&mut external_zip, 1, utc, time).unwrap();
    assert_eq!(p.confirm(&preview.token, false, utc, time).unwrap(), 2);
    assert_eq!(
        p.change(
            2,
            Mutation::Usage {
                package_id: "acme-avl".into(),
                usage: Usage::Selection,
            }
        )
        .unwrap(),
        3
    );

    // Disable the older embedded Seed, restart, verify it does not auto-revive.
    assert_eq!(
        p.change(
            3,
            Mutation::Enabled {
                package_id: "deratereference-seed".into(),
                enabled: false,
            }
        )
        .unwrap(),
        4
    );
    drop(p);
    let restarted = scratch.open();
    restarted.install_seed_if_empty(utc).unwrap();
    let before = serde_json::to_value(restarted.database.native_summary().unwrap()).unwrap();
    let before_seed = before["mounts"]
        .as_array()
        .unwrap()
        .iter()
        .find(|m| m["packageId"] == "deratereference-seed")
        .unwrap();
    assert_eq!(before_seed["enabled"], false);
    assert_eq!(before_seed["version"], "derate-reference-catalog-1");

    // Explicit restore_seed upgrades older embedded Seed to bundled revision 2 and re-enables it
    // without touching the external mount or its selection grant.
    assert_eq!(restarted.restore_seed(4, utc).unwrap(), 5);
    let after = serde_json::to_value(restarted.database.native_summary().unwrap()).unwrap();
    let after_mounts = after["mounts"].as_array().unwrap();
    let after_seed = after_mounts
        .iter()
        .find(|m| m["packageId"] == "deratereference-seed")
        .unwrap();
    let after_ext = after_mounts
        .iter()
        .find(|m| m["packageId"] == "acme-avl")
        .unwrap();
    assert_eq!(after_seed["enabled"], true);
    assert_eq!(after_seed["version"], "derate-reference-catalog-2");
    assert_eq!(after_seed["usage"], "reference");
    assert_eq!(after_ext["usage"], "selection");
    assert!(after_ext["priority"].as_i64().unwrap() < after_seed["priority"].as_i64().unwrap());

    // Repeating restore_seed with the same version and digest is an idempotent no-op.
    assert_eq!(restarted.restore_seed(5, utc).unwrap(), 5);

    // Same version with different archive bytes is rejected without mutating generation.
    let mut forged_same_ver = input_at(
        "deratereference-seed",
        "derate-reference-catalog-2",
        "2026-12-19T00:00:00Z",
        "draft",
        utc,
    );
    let forged = StagedArchive::read(&mut forged_same_ver, utc).unwrap();
    assert_eq!(
        restarted
            .restore_seed_from(&forged, 5, utc)
            .unwrap_err()
            .code,
        "catalog-version-immutable"
    );
    assert_eq!(restarted.database.generation().unwrap(), 5);

    // Older version rollback via restore_seed is also rejected without mutating generation.
    assert_eq!(
        restarted
            .restore_seed_from(&older_seed, 5, utc)
            .unwrap_err()
            .code,
        "catalog-version-rollback"
    );
    assert_eq!(restarted.database.generation().unwrap(), 5);
}

#[test]
fn preview_locates_cross_package_schema_conflict_before_any_mutation() {
    let scratch = Scratch::new();
    let pipeline = scratch.open();
    let time = Instant::now();
    let mut first = input("first", "v1", "2024-12-01T00:00:00Z", "draft");
    let p = pipeline.preview(&mut first, 0, NOW, time).unwrap();
    pipeline.confirm(&p.token, false, NOW, time).unwrap();
    let before = serde_json::to_value(pipeline.database.native_summary().unwrap()).unwrap();

    let source = json!({
        "protocolVersion": "derate.catalog/1.0", "packageId": "second",
        "version": "v1", "generatedAt": "2024-12-01T00:00:00Z", "documents": [],
        "parts": [{"mfr": "sample", "mpn": "TEST-R", "schemaKey": "mlcc", "status": "draft"}]
    })
    .to_string();
    let mut second = Cursor::new(Vec::new());
    crate::desktop::catalog::exchange::pack(source.as_bytes(), &mut second, NOW).unwrap();
    let error = pipeline.preview(&mut second, 1, NOW, time).unwrap_err();
    assert_eq!(error.code, "catalog-conflict");
    assert_eq!(error.package_id.as_deref(), Some("second"));
    assert_eq!(error.part_key.as_deref(), Some(KEY));
    assert_eq!(pipeline.database.generation().unwrap(), 1);
    assert_eq!(
        serde_json::to_value(pipeline.database.native_summary().unwrap()).unwrap(),
        before
    );
}

#[test]
fn catalog_conflict_rejects_invalid_order_without_mutation() {
    let scratch = Scratch::new();
    let pipeline = scratch.open();
    pipeline.install_seed_if_empty(SEED_REFERENCE_NOW).unwrap();
    let before = serde_json::to_value(pipeline.database.native_summary().unwrap()).unwrap();
    let rejected = pipeline
        .database
        .mutate(
            1,
            Mutation::Reorder(vec!["deratereference-seed".into(), "other".into()]),
        )
        .unwrap_err();
    assert_eq!(rejected.code, "catalog-conflict");
    assert_eq!(pipeline.database.generation().unwrap(), 1);
    let after = serde_json::to_value(pipeline.database.native_summary().unwrap()).unwrap();
    assert_eq!(after, before);
}

#[test]
fn bundled_seed_enforces_exact_utc_nanosecond_future_clock_boundaries() {
    // Bundled seed generatedAt is 2026-12-19T00:00:00Z (Unix 1_797_638_400).
    // 24h earlier is 2026-12-18T00:00:00Z (Unix 1_797_552_000).
    let too_early = Duration::new(1_797_551_999, 999_999_999); // 2026-12-17T23:59:59.999999999Z
    let exact_24h_early = Duration::new(1_797_552_000, 0); // 2026-12-18T00:00:00Z
    let exact_same = Duration::new(1_797_638_400, 0); // 2026-12-19T00:00:00Z
    let one_day_later = Duration::new(1_797_724_800, 0); // 2026-12-20T00:00:00Z

    let rejected = StagedArchive::read(&mut Cursor::new(BUNDLED_SEED), too_early)
        .err()
        .expect("1ns past 24h future boundary must be rejected");
    assert_eq!(rejected.code, "catalog-generated-in-future");
    assert_eq!(rejected.member, Some("manifest.json"));
    assert_eq!(rejected.row, None);

    for (label, clock) in [
        ("2026-12-18T00:00:00Z", exact_24h_early),
        ("2026-12-19T00:00:00Z", exact_same),
        ("2026-12-20T00:00:00Z", one_day_later),
    ] {
        let staged = StagedArchive::read(&mut Cursor::new(BUNDLED_SEED), clock)
            .unwrap_or_else(|e| panic!("bundled seed should accept clock {label}: {e}"));
        assert_eq!(staged.receipt.package_id, "deratereference-seed");
        assert_eq!(staged.receipt.version, "derate-reference-catalog-2");
        assert_eq!(staged.receipt.generated_at, "2026-12-19T00:00:00Z");
        assert_eq!(staged.receipt.part_count, 15);
    }
}

#[test]
#[ignore = "opt-in isolated Catalog capacity baseline; run with --ignored --nocapture"]
fn isolated_catalog_capacity_baseline() {
    use sha2::{Digest, Sha256};
    let utc = "2024-12-01T00:00:00Z";

    let archive = |id: &str, rows: usize, start: usize, shadow: bool, wide: bool| {
        let extension = "capacity-baseline-".repeat(60);
        let specs = (start..start+rows).map(|i| {
            let mpn = format!("CAPACITY-{i:06}");
            let mut record = match (shadow, i % 5) {
                (true, _) => json!({"mfr":"sample","mpn":mpn,"schemaKey":"resistor","status":"tombstone"}),
                (_, 0) => json!({"mfr":"sample","mpn":mpn,"schemaKey":"resistor","status":"verified",
                    "specs":{"resistanceOhm":100+i,"tolerancePercent":1},
                    "verification":{"verifiedAt":utc,"verifiedBy":"synthetic-capacity"},
                    "evidence":[{"docId":"d","pageNo":1,"locatorText":"synthetic",
                        "coveredFields":["specs.resistanceOhm","specs.tolerancePercent"],"needsRecheck":false}]}),
                _ => json!({"mfr":"sample","mpn":mpn,"schemaKey":"resistor","status":"draft"}),
            };
            if wide { record["specsSummary"] = json!(extension); }
            record
        }).collect::<Vec<_>>();
        let source = json!({"protocolVersion":"derate.catalog/1.0","packageId":id,"version":"v1",
            "generatedAt":utc,"parts":specs,"documents":[{"id":"d","mfr":"sample","fileSha256":SHA}]})
            .to_string();
        let start = Instant::now();
        let mut bytes = Cursor::new(Vec::new());
        let packed = if wide {
            // The CLI itself caps source JSON at 16 MiB. Build an independent wire fixture
            // to exercise the desktop payload guard on a valid package from another producer.
            let input: serde_json::Value = serde_json::from_str(&source).unwrap();
            bytes = Cursor::new(crate::desktop::catalog::catalog_store_tests::archive(
                id,
                "v1",
                utc,
                input["documents"].as_array().unwrap(),
                input["parts"].as_array().unwrap(),
            ));
            Ok(())
        } else {
            crate::desktop::catalog::exchange::pack(source.as_bytes(), &mut bytes, NOW).map(|_| ())
        };
        let elapsed = start.elapsed().as_secs_f64() * 1000.0;
        (packed.map(|_| bytes), elapsed, source.len())
    };

    for (size, wide) in [
        (1_001, false),
        (10_000, false),
        (20_000, false),
        (20_001, false),
        (100_000, false),
        (19_000, true),
    ] {
        let over_budget = size > 20_000 || wide;
        let scratch = Scratch::new();
        let p = scratch.open();
        let expected = if over_budget {
            let mut sentinel = input("sentinel", "v1", utc, "verified");
            let preview = p.preview(&mut sentinel, 0, NOW, Instant::now()).unwrap();
            p.confirm(&preview.token, false, NOW, Instant::now())
                .unwrap()
        } else {
            0
        };
        let (packed, pack_ms, source_bytes) = archive("capacity", size, 0, false, wide);
        let mut bytes = match packed {
            Ok(bytes) => bytes,
            Err(error) if size == 100_000 => {
                assert_eq!(error.code, "package-limit");
                assert!(error
                    .message
                    .contains("part identity index memory budget exceeded"));
                assert_eq!(p.database.generation().unwrap(), expected);
                assert_eq!(
                    p.lookup(expected, KEY).unwrap().unwrap().record["status"],
                    "verified"
                );
                println!(
                    "catalog-capacity {}",
                    json!({"rows":size,"sourceBytes":source_bytes,"packMs":pack_ms,"result":error.code,"reason":error.message})
                );
                continue;
            }
            Err(error) => panic!("unexpected capacity producer failure: {error:?}"),
        };
        let hash = format!("{:x}", Sha256::digest(bytes.get_ref()));
        let parts_bytes = zip::ZipArchive::new(Cursor::new(bytes.get_ref()))
            .unwrap()
            .by_name("parts.jsonl")
            .unwrap()
            .size();
        if wide {
            assert!(parts_bytes > (16 << 20));
        }
        let began = Instant::now();
        let preview = p.preview(&mut bytes, expected, NOW, Instant::now());
        let preview_ms = began.elapsed().as_secs_f64() * 1000.0;
        let mut metrics = json!({"rows":size,"wide":wide,"sourceBytes":source_bytes,"zipBytes":bytes.get_ref().len(),"partsBytes":parts_bytes,
            "sha256":hash,"packMs":pack_ms,"previewMs":preview_ms});
        assert_eq!(p.database.generation().unwrap(), expected);
        if over_budget {
            assert_eq!(preview.unwrap_err().code, "catalog-local-budget");
            let active = p.lookup(expected, KEY).unwrap().unwrap();
            assert_eq!(active.package_id, "sentinel");
            assert_eq!(active.record["status"], "verified");
            metrics["result"] = json!("catalog-local-budget");
        } else {
            let preview = preview.unwrap();
            assert_eq!(preview.archive_sha256, hash);
            assert_eq!(preview.part_count, size);
            assert_eq!(preview.impact.added, size as u64);
            let start = Instant::now();
            assert_eq!(
                p.confirm(&preview.token, false, NOW, Instant::now())
                    .unwrap(),
                1
            );
            metrics["commitMs"] = json!(start.elapsed().as_secs_f64() * 1000.0);
            let start = Instant::now();
            let page = p.database.native_page(1, 0, 100).unwrap();
            metrics["firstPageMs"] = json!(start.elapsed().as_secs_f64() * 1000.0);
            metrics["firstPageJsonBytes"] = json!(serde_json::to_vec(&page).unwrap().len());
            let summary = p.database.native_summary().unwrap();
            assert_eq!(summary.counts.verified, size.div_ceil(5) as u64);
            assert_eq!(summary.counts.draft, (size - size.div_ceil(5)) as u64);
            let found = p.lookup(1, "sample:CAPACITY-000000").unwrap().unwrap();
            assert_eq!(found.archive_sha256.as_str(), hash.as_str());
            assert_eq!(found.usage, "reference");
            if size == 1_001 {
                let (shadow, _, _) = archive("shadow", 10, 0, true, false);
                let mut shadow = shadow.unwrap();
                let preview = p.preview(&mut shadow, 1, NOW, Instant::now()).unwrap();
                assert_eq!(preview.impact.added, 0);
                assert_eq!(preview.impact.tombstone, 10);
                let generation = p
                    .confirm(&preview.token, false, NOW, Instant::now())
                    .unwrap();
                assert_eq!(generation, 2);
                assert_eq!(p.database.native_summary().unwrap().counts.tombstone, 0);
                assert_eq!(
                    p.change(
                        2,
                        Mutation::Reorder(vec!["shadow".into(), "capacity".into()])
                    )
                    .unwrap(),
                    3
                );
                let summary = p.database.native_summary().unwrap();
                assert_eq!(summary.counts.tombstone, 10);
                assert_eq!(
                    summary.counts.verified + summary.counts.draft + summary.counts.tombstone,
                    1_001
                );
                println!(
                    "catalog-capacity {}",
                    json!({"overlap":10,"effectiveRows":1_001,"tombstone":10})
                );
            }
            metrics["result"] = json!("accepted");
        }
        println!("catalog-capacity {metrics}");
    }
}

#[test]
fn switches_to_an_older_original_with_separate_consent_and_retains_evidence() {
    use super::super::catalog_store::Usage;
    let scratch = Scratch::new();
    let p = scratch.open();
    let time = Instant::now();
    let mut high = input("test", "v3", "2024-12-03T00:00:00Z", "verified");
    let mut low = input("test", "v1", "2024-12-01T00:00:00Z", "draft");
    let mut mid = input("test", "v2", "2024-12-02T00:00:00Z", "verified");
    let latest = p.preview(&mut high, 0, NOW, time).unwrap();
    assert_eq!(p.confirm(&latest.token, false, NOW, time).unwrap(), 1);
    assert_eq!(
        p.change(
            1,
            Mutation::Usage {
                package_id: "test".into(),
                usage: Usage::Selection
            }
        )
        .unwrap(),
        2
    );
    let lease = p.hold(2, time).unwrap();
    let preview = p.preview(&mut low, 2, NOW, time).unwrap();
    assert_eq!(preview.older_direction, Some("backward"));
    assert!(preview.source_changed);
    assert_eq!(preview.current.as_ref().unwrap().version, "v3");
    assert_eq!(preview.highest.as_ref().unwrap().version, "v3");
    assert_eq!(
        p.confirm(&preview.token, true, NOW, time).unwrap_err().code,
        "catalog-version-rollback"
    );
    assert_eq!(p.database.generation().unwrap(), 2);
    assert_eq!(
        p.confirm_import(&preview.token, true, true, NOW, time)
            .unwrap_err()
            .code,
        "preview-invalid"
    );
    let preview = p.preview(&mut low, 2, NOW, time).unwrap();
    assert_eq!(
        p.confirm_import(&preview.token, false, true, NOW, time)
            .unwrap_err()
            .code,
        "catalog-source-conflict"
    );
    let preview = p.preview(&mut low, 2, NOW, time).unwrap();
    let low_sha = preview.archive_sha256.clone();
    assert_eq!(
        p.confirm_import(&preview.token, true, true, NOW, time)
            .unwrap(),
        3
    );
    assert_eq!(p.lookup(3, KEY).unwrap().unwrap().usage, "reference");
    let previous = p
        .detail(
            &DetailIdentity {
                expected_generation: 2,
                part_key: KEY.into(),
                package_id: "test".into(),
                version: "v3".into(),
                archive_sha256: latest.archive_sha256.clone(),
            },
            Some(&lease),
            time,
        )
        .unwrap()
        .unwrap();
    assert_eq!(previous.documents[0]["fileSha256"], SHA);
    p.release(&lease).unwrap();
    let no_op = p.preview(&mut low, 3, NOW, time).unwrap();
    assert_eq!(no_op.older_direction, None);
    assert_eq!(p.confirm(&no_op.token, false, NOW, time).unwrap(), 3);

    let audit: (String, String, String, String, bool) = p.database.lock().unwrap().query_row(
        "SELECT from_version,from_archive_sha256,to_version,to_archive_sha256,used_older_version
         FROM catalog_version_switch WHERE generation=3", [], |r| Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?,r.get(4)?))
    ).unwrap();
    assert_eq!(
        audit,
        (
            "v3".into(),
            latest.archive_sha256.clone(),
            "v1".into(),
            low_sha,
            true
        )
    );
    drop(p);
    let p = scratch.open();
    assert_eq!(p.lookup(3, KEY).unwrap().unwrap().version, "v1");
    let mid = p.preview(&mut mid, 3, NOW, time).unwrap();
    assert_eq!(mid.older_direction, Some("forward"));
    assert_eq!(mid.highest.unwrap().version, "v3");
    assert_eq!(
        p.confirm_import(&mid.token, true, true, NOW, time).unwrap(),
        4
    );
    let latest_again = p.preview(&mut high, 4, NOW, time).unwrap();
    assert_eq!(latest_again.older_direction, None);
    assert_eq!(p.confirm(&latest_again.token, true, NOW, time).unwrap(), 5);
    assert_eq!(p.lookup(5, KEY).unwrap().unwrap().usage, "reference");
    let summary = serde_json::to_value(p.database.native_summary().unwrap()).unwrap();
    assert_eq!(summary["mounts"][0]["priority"], 0);
    assert_eq!(summary["mounts"][0]["archiveSha256"], latest.archive_sha256);
    let pack_count: u32 = p
        .database
        .lock()
        .unwrap()
        .query_row("SELECT count(*) FROM catalog_pack", [], |r| r.get(0))
        .unwrap();
    assert_eq!(pack_count, 3);
}

#[test]
fn version_confirmation_cannot_override_ties_bytes_cancellation_clock_or_generation() {
    let scratch = Scratch::new();
    let p = scratch.open();
    let time = Instant::now();
    let mut high = input("test", "high", "2024-12-03T00:00:00Z", "verified");
    let initial = p.preview(&mut high, 0, NOW, time).unwrap();
    assert_eq!(
        p.confirm_import(&initial.token, false, true, NOW, time)
            .unwrap_err()
            .code,
        "preview-invalid"
    );
    let initial = p.preview(&mut high, 0, NOW, time).unwrap();
    assert_eq!(p.confirm(&initial.token, false, NOW, time).unwrap(), 1);
    let mut same_time = input("test", "unknown", "2024-12-03T00:00:00Z", "verified");
    assert_eq!(
        p.preview(&mut same_time, 1, NOW, time).unwrap_err().code,
        "catalog-version-rollback"
    );
    let mut changed = input("test", "high", "2024-12-03T00:00:00Z", "draft");
    assert_eq!(
        p.preview(&mut changed, 1, NOW, time).unwrap_err().code,
        "catalog-version-conflict"
    );
    let mut low = input("test", "low", "2024-12-01T00:00:00Z", "draft");
    let cancelled = p.preview(&mut low, 1, NOW, time).unwrap();
    p.discard(&cancelled.token).unwrap();
    assert_eq!(
        p.confirm_import(&cancelled.token, true, true, NOW, time)
            .unwrap_err()
            .code,
        "preview-invalid"
    );
    let expired = p.preview(&mut low, 1, NOW, time).unwrap();
    assert_eq!(
        p.confirm_import(&expired.token, true, true, NOW, time + IMPORT_TTL)
            .unwrap_err()
            .code,
        "preview-expired"
    );
    let clock = p.preview(&mut low, 1, NOW, time).unwrap();
    assert!(p
        .confirm_import(
            &clock.token,
            true,
            true,
            NOW - Duration::from_secs(5_000_000),
            time
        )
        .is_err());
    let stale = p.preview(&mut low, 1, NOW, time).unwrap();
    assert_eq!(
        p.change(
            1,
            Mutation::Enabled {
                package_id: "test".into(),
                enabled: false
            }
        )
        .unwrap(),
        2
    );
    assert_eq!(
        p.confirm_import(&stale.token, true, true, NOW, time)
            .unwrap_err()
            .code,
        "stale-generation"
    );
    assert_eq!(p.database.generation().unwrap(), 2);
    let n: u32 = p
        .database
        .lock()
        .unwrap()
        .query_row("SELECT count(*) FROM catalog_version_switch", [], |r| {
            r.get(0)
        })
        .unwrap();
    assert_eq!(n, 0);
}

#[test]
fn opening_v6_missing_version_switch_table_rejects_without_modifying_bytes() {
    let scratch = Scratch::new();
    let p = scratch.open();
    let time = Instant::now();
    let mut bytes = input("test", "v1", "2024-12-01T00:00:00Z", "verified");
    let preview = p.preview(&mut bytes, 0, NOW, time).unwrap();
    assert_eq!(p.confirm(&preview.token, false, NOW, time).unwrap(), 1);
    p.database
        .lock()
        .unwrap()
        .execute("DROP TABLE catalog_version_switch", [])
        .unwrap();
    drop(p);
    let before = fs::read(scratch.path()).unwrap();
    let err = LocalPipeline::open(&scratch.path()).err().unwrap();
    assert_eq!(err.code, "database-version-unsupported");
    assert_eq!(fs::read(scratch.path()).unwrap(), before);
}

#[test]
fn catalog_transition_keeps_precedence_and_history_through_cold_restart() {
    let scratch = Scratch::new();
    let p = scratch.open();
    let time = Instant::now();
    let mut base = input("qualify", "current", "2024-12-03T00:00:00Z", "verified");
    let mut old = input("qualify", "old", "2024-12-01T00:00:00Z", "draft");
    let mut mask = input("mask", "screen", "2024-12-04T00:00:00Z", "tombstone");

    // Mount the older package first, then exercise a real upgrade of the same package.
    let preview = p.preview(&mut old, 0, NOW, time).unwrap();
    let old_sha = preview.archive_sha256;
    assert_eq!(p.confirm(&preview.token, false, NOW, time).unwrap(), 1);
    let preview = p.preview(&mut base, 1, NOW, time).unwrap();
    let current_sha = preview.archive_sha256;
    assert_eq!(p.confirm(&preview.token, true, NOW, time).unwrap(), 2);
    let lease = p.hold(2, time).unwrap();
    let preview = p.preview(&mut mask, 2, NOW, time).unwrap();
    assert_eq!(preview.impact.shadowed, 1);
    assert_eq!(p.confirm(&preview.token, false, NOW, time).unwrap(), 3);
    assert_eq!(p.lookup(3, KEY).unwrap().unwrap().package_id, "qualify");
    assert_eq!(
        p.change(3, Mutation::Reorder(vec!["mask".into(), "qualify".into()]))
            .unwrap(),
        4
    );
    assert_eq!(
        p.lookup(4, KEY).unwrap().unwrap().record["status"],
        "tombstone"
    );
    assert_eq!(
        p.change(
            4,
            Mutation::Enabled {
                package_id: "mask".into(),
                enabled: false
            }
        )
        .unwrap(),
        5
    );
    let preview = p.preview(&mut old, 5, NOW, time).unwrap();
    assert_eq!(preview.older_direction, Some("backward"));
    assert_eq!(preview.archive_sha256, old_sha);
    assert_eq!(
        p.confirm_import(&preview.token, true, true, NOW, time)
            .unwrap(),
        6
    );
    assert_eq!(p.lookup(6, KEY).unwrap().unwrap().record["status"], "draft");
    assert_eq!(
        p.detail(
            &DetailIdentity {
                expected_generation: 2,
                part_key: KEY.into(),
                package_id: "qualify".into(),
                version: "current".into(),
                archive_sha256: current_sha.clone(),
            },
            Some(&lease),
            time
        )
        .unwrap()
        .unwrap()
        .documents[0]["fileSha256"],
        SHA
    );
    p.release(&lease).unwrap();
    drop(p);

    let p = scratch.open();
    assert_eq!(p.database.generation().unwrap(), 6);
    let summary = serde_json::to_value(p.database.native_summary().unwrap()).unwrap();
    assert_eq!(summary["mounts"][0]["packageId"], "mask");
    assert_eq!(summary["mounts"][0]["enabled"], false);
    assert_eq!(summary["mounts"][1]["packageId"], "qualify");
    assert_eq!(summary["mounts"][1]["archiveSha256"], old_sha);
    let preview = p.preview(&mut base, 6, NOW, time).unwrap();
    assert_eq!(preview.older_direction, None);
    assert_eq!(p.confirm(&preview.token, true, NOW, time).unwrap(), 7);
    assert_eq!(
        p.lookup(7, KEY).unwrap().unwrap().archive_sha256,
        current_sha
    );
    assert_eq!(p.change(7, Mutation::Unmount("mask".into())).unwrap(), 8);
    assert!(p
        .database
        .native_summary()
        .unwrap()
        .history
        .iter()
        .any(|h| h.package_id == "mask"));
    assert_eq!(p.lookup(8, KEY).unwrap().unwrap().usage, "reference");
    let connection = p.database.lock().unwrap();
    assert_eq!(
        connection
            .query_row(
                "SELECT count(*) FROM catalog_pack WHERE package_id='qualify'",
                [],
                |r| r.get::<_, u32>(0)
            )
            .unwrap(),
        2
    );
    assert_eq!(
        connection
            .query_row("SELECT count(*) FROM catalog_recovery", [], |r| r
                .get::<_, u32>(0))
            .unwrap(),
        0
    );
}

#[test]
fn retired_unknown_and_mixed_archives_leave_mounts_and_generation_unchanged() {
    use crate::desktop::catalog::archive_test_fixtures::{
        all_rejection_counterexamples, valid_minimal_v1,
    };
    let scratch = Scratch::new();
    let p = scratch.open();
    let time = Instant::now();
    let mut current = input("test", "v1", "2024-12-01T00:00:00Z", "verified");
    let accepted = p.preview(&mut current, 0, NOW, time).unwrap();
    assert_eq!(p.confirm(&accepted.token, false, NOW, time).unwrap(), 1);
    let before = serde_json::to_value(p.database.native_summary().unwrap()).unwrap();

    // Isomorphic valid Catalog 1.0 control passes preview cleanly without mutating committed state.
    let control = valid_minimal_v1("control", "v1", "2024-12-01T00:00:00Z");
    let control_preview = p.preview(&mut Cursor::new(control), 1, NOW, time).unwrap();
    p.discard(&control_preview.token).unwrap();
    assert_eq!(
        serde_json::to_value(p.database.native_summary().unwrap()).unwrap(),
        before
    );

    for id in [
        LEGACY_CONVERSION_ID,
        "deratereference-seed",
        "deratereference-seed-extra",
    ] {
        let bytes = valid_minimal_v1(id, "v1", "2024-12-01T00:00:00Z");
        let err = p
            .preview(&mut Cursor::new(bytes), 1, NOW, time)
            .err()
            .unwrap();
        assert_eq!(err.code, "catalog-source-conflict");
    }
    for (label, bytes) in all_rejection_counterexamples() {
        assert!(
            p.preview(&mut Cursor::new(bytes), 1, NOW, time).is_err(),
            "expected desktop preview rejection for {label}"
        );
        assert_eq!(
            serde_json::to_value(p.database.native_summary().unwrap()).unwrap(),
            before,
            "summary changed after rejecting {label}"
        );
    }
    drop(p);
    let p = scratch.open();
    assert_eq!(
        serde_json::to_value(p.database.native_summary().unwrap()).unwrap(),
        before
    );
    assert_eq!(
        p.lookup(1, KEY).unwrap().unwrap().record["status"],
        "verified"
    );
}

#[test]
fn strict_upgrade_can_atomically_grant_only_the_new_verified_source() {
    let scratch = Scratch::new();
    let p = scratch.open();
    let now = Instant::now();
    let mut first = input("acme", "v1", "2024-12-01T00:00:00Z", "verified");
    let mut second = input("acme", "v2", "2024-12-02T00:00:00Z", "verified");
    let preview = p.preview(&mut first, 0, NOW, now).unwrap();
    assert!(!preview.can_reauthorize_selection);
    let error = p
        .confirm_import_with_selection(&preview.token, false, false, true, NOW, now)
        .unwrap_err();
    assert_eq!(error.code, "catalog-selection-ineligible");
    assert_eq!(p.database.generation().unwrap(), 0);
    let preview = p.preview(&mut first, 0, NOW, now).unwrap();
    assert_eq!(p.confirm(&preview.token, false, NOW, now).unwrap(), 1);
    assert!(
        !p.preview(&mut second, 1, NOW, now)
            .unwrap()
            .can_reauthorize_selection
    );
    assert_eq!(
        p.change(
            1,
            Mutation::Usage {
                package_id: "acme".into(),
                usage: Usage::Selection
            }
        )
        .unwrap(),
        2
    );
    let preview = p.preview(&mut second, 2, NOW, now).unwrap();
    assert!(preview.source_changed && preview.can_reauthorize_selection);
    let expected = preview.archive_sha256.clone();
    assert_eq!(
        p.confirm_import_with_selection(&preview.token, false, false, true, NOW, now)
            .unwrap_err()
            .code,
        "catalog-source-conflict"
    );
    let before = serde_json::to_value(p.database.native_summary().unwrap()).unwrap();
    assert_eq!(before["mounts"][0]["version"], "v1");
    assert_eq!(before["mounts"][0]["usage"], "selection");
    let preview = p.preview(&mut second, 2, NOW, now).unwrap();
    assert_eq!(
        p.confirm_import_with_selection(&preview.token, true, false, true, NOW, now)
            .unwrap(),
        3
    );
    assert_eq!(
        p.confirm_import_with_selection(&preview.token, true, false, true, NOW, now)
            .unwrap_err()
            .code,
        "preview-invalid"
    );
    let old = p.preview(&mut first, 3, NOW, now).unwrap();
    assert!(!old.can_reauthorize_selection);
    assert_eq!(
        p.confirm_import_with_selection(&old.token, true, true, true, NOW, now)
            .unwrap_err()
            .code,
        "catalog-selection-ineligible"
    );
    let same = p.preview(&mut second, 3, NOW, now).unwrap();
    assert!(!same.can_reauthorize_selection);
    assert_eq!(p.confirm(&same.token, false, NOW, now).unwrap(), 3);
    drop(p);
    let restarted = scratch.open();
    let after = serde_json::to_value(restarted.database.native_summary().unwrap()).unwrap();
    assert_eq!(after["generation"], 3);
    assert_eq!(after["mounts"][0]["version"], "v2");
    assert_eq!(after["mounts"][0]["archiveSha256"], expected);
    assert_eq!(after["mounts"][0]["usage"], "selection");
}

#[test]
fn authorized_upgrade_rolls_back_on_storage_failure_and_stale_or_expired_tokens() {
    let scratch = Scratch::new();
    let p = scratch.open();
    let now = Instant::now();
    let mut first = input("acme", "v1", "2024-12-01T00:00:00Z", "verified");
    let mut second = input("acme", "v2", "2024-12-02T00:00:00Z", "verified");
    let preview = p.preview(&mut first, 0, NOW, now).unwrap();
    p.confirm(&preview.token, false, NOW, now).unwrap();
    p.change(
        1,
        Mutation::Usage {
            package_id: "acme".into(),
            usage: Usage::Selection,
        },
    )
    .unwrap();
    let preview = p.preview(&mut second, 2, NOW, now).unwrap();
    assert_eq!(
        p.confirm_import_with_selection(&preview.token, true, false, true, NOW, now + IMPORT_TTL)
            .unwrap_err()
            .code,
        "preview-expired"
    );
    let before = serde_json::to_value(p.database.native_summary().unwrap()).unwrap();
    let preview = p.preview(&mut second, 2, NOW, now).unwrap();
    {
        p.database
            .lock()
            .unwrap()
            .execute_batch(
                "CREATE TEMP TRIGGER simulate_mount_failure BEFORE UPDATE ON catalog_mount
             BEGIN SELECT RAISE(ABORT,'synthetic mount write failure'); END;",
            )
            .unwrap();
    }
    assert!(p
        .confirm_import_with_selection(&preview.token, true, false, true, NOW, now)
        .is_err());
    {
        let conn = p.database.lock().unwrap();
        let new: i64 = conn
            .query_row(
                "SELECT count(*) FROM catalog_pack WHERE version='v2'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(new, 0);
        conn.execute_batch("DROP TRIGGER simulate_mount_failure")
            .unwrap();
    }
    assert_eq!(
        serde_json::to_value(p.database.native_summary().unwrap()).unwrap(),
        before
    );
    let stale = p.preview(&mut second, 2, NOW, now).unwrap();
    p.change(
        2,
        Mutation::Usage {
            package_id: "acme".into(),
            usage: Usage::Reference,
        },
    )
    .unwrap();
    assert_eq!(
        p.confirm_import_with_selection(&stale.token, true, false, true, NOW, now)
            .unwrap_err()
            .code,
        "stale-generation"
    );
    let untrusted = p.preview(&mut second, 3, NOW, now).unwrap();
    assert!(!untrusted.can_reauthorize_selection);
    assert_eq!(p.confirm(&untrusted.token, true, NOW, now).unwrap(), 4);
    let after = serde_json::to_value(p.database.native_summary().unwrap()).unwrap();
    assert_eq!(after["mounts"][0]["version"], "v2");
    assert_eq!(after["mounts"][0]["usage"], "reference");
}

fn budget_archive(
    id: &str,
    version: &str,
    start: usize,
    count: usize,
    width: usize,
) -> Cursor<Vec<u8>> {
    let parts: Vec<_> = (start..start+count).map(|index| {
        let mut row = json!({"mfr":"sample","mpn":format!("LIMIT-{index:06}"),"schemaKey":"resistor","status":"draft"});
        if width > 0 { row["specsSummary"] = json!("x".repeat(width)); }
        row
    }).collect();
    let utc = if version == "v1" {
        "2024-12-01T00:00:00Z"
    } else {
        "2024-12-02T00:00:00Z"
    };
    Cursor::new(crate::desktop::catalog::catalog_store_tests::archive(
        id,
        version,
        utc,
        &[],
        &parts,
    ))
}

fn mount_budget_archive(
    p: &LocalPipeline,
    id: &str,
    version: &str,
    start: usize,
    count: usize,
    width: usize,
    expected: u64,
) -> u64 {
    let mut archive = budget_archive(id, version, start, count, width);
    let preview = p
        .preview(&mut archive, expected, NOW, Instant::now())
        .unwrap();
    p.confirm(&preview.token, preview.source_changed, NOW, Instant::now())
        .unwrap()
}

#[test]
fn projection_replacement_counts_actual_winners_not_added_plus_old() {
    let scratch = Scratch::new();
    let p = scratch.open();
    let g = mount_budget_archive(&p, "swap", "v1", 0, 20_000, 0, 0);
    let mut incoming = budget_archive("swap", "v2", 100, 20_000, 0);
    let preview = p.preview(&mut incoming, g, NOW, Instant::now()).unwrap();
    assert_eq!(preview.impact.added, 100);
    assert_eq!(preview.impact.retired_winners, 100);
    assert_eq!(p.database.generation().unwrap(), g);
    let next = p
        .confirm(&preview.token, true, NOW, Instant::now())
        .unwrap();
    let summary = p.database.native_summary().unwrap();
    assert_eq!(summary.counts.draft, 20_000);
    assert!(p.lookup(next, "sample:LIMIT-000000").unwrap().is_none());
    assert!(p.lookup(next, "sample:LIMIT-020099").unwrap().is_some());
}

#[test]
fn projection_replacement_rejects_lower_priority_backfill_above_row_limit() {
    let scratch = Scratch::new();
    let p = scratch.open();
    let g = mount_budget_archive(&p, "swap", "v1", 0, 20_000, 0, 0);
    let g = mount_budget_archive(&p, "fallback", "v1", 0, 100, 0, g);
    let mut incoming = budget_archive("swap", "v2", 100, 20_000, 0);
    let error = p
        .preview(&mut incoming, g, NOW, Instant::now())
        .unwrap_err();
    assert_eq!(error.code, "catalog-local-budget");
    assert_eq!(p.database.generation().unwrap(), g);
    assert_eq!(p.database.native_summary().unwrap().counts.draft, 20_000);
    assert_eq!(
        p.lookup(g, "sample:LIMIT-000000")
            .unwrap()
            .unwrap()
            .package_id,
        "swap"
    );
}

#[test]
fn projection_cross_package_bytes_rejected_before_new_mount() {
    let scratch = Scratch::new();
    let p = scratch.open();
    let g = mount_budget_archive(&p, "west", "v1", 0, 9000, 700, 0);
    let mut incoming = budget_archive("east", "v1", 9000, 9000, 700);
    let error = p
        .preview(&mut incoming, g, NOW, Instant::now())
        .unwrap_err();
    assert_eq!(error.code, "catalog-local-budget");
    assert_eq!(p.database.generation().unwrap(), g);
    assert_eq!(p.database.native_summary().unwrap().counts.draft, 9000);
}

const MIB: usize = 1024 * 1024;

// Calculate the expected complete native wire row independently of production's
// SQL winner projection/NativeRecord serializer. Padding then makes the sum exact.
fn sized_archive(
    id: &str,
    version: &str,
    start: usize,
    count: usize,
    bytes: usize,
) -> Cursor<Vec<u8>> {
    let mut parts: Vec<_> = (start..start+count).map(|index| json!({
        "schemaKey":"resistor", "status":"draft", "mpn":format!("LIMIT-{index:06}"), "mfr":"sample",
        "specsSummary":"中文 \"引号\" \\ path", "specs":{"resistanceOhm":1.0,"tolerancePercent":0.000001}
    })).collect();
    let current: usize = parts
        .iter()
        .map(|part| {
            serde_json::to_vec(&json!({
                "partKey":format!("sample:{}",part["mpn"].as_str().unwrap()),
                "packageId":id,"version":version,"archiveSha256":"f".repeat(64),
                "usage":"reference","origin":"external","record":part
            }))
            .unwrap()
            .len()
        })
        .sum();
    let padding = bytes.checked_sub(current).unwrap();
    for (i, part) in parts.iter_mut().enumerate() {
        part["specsSummary"] = json!(format!(
            "{}{}",
            part["specsSummary"].as_str().unwrap(),
            "x".repeat(padding / count + usize::from(i < padding % count))
        ));
    }
    let utc = if version == "v1" {
        "2024-12-01T00:00:00Z"
    } else {
        "2024-12-02T00:00:00Z"
    };
    Cursor::new(crate::desktop::catalog::catalog_store_tests::archive(
        id,
        version,
        utc,
        &[],
        &parts,
    ))
}

fn summary_json(p: &LocalPipeline) -> serde_json::Value {
    serde_json::to_value(p.database.native_summary().unwrap()).unwrap()
}

#[test]
fn projection_exact_native_wire_boundary_and_one_byte_over_are_atomic() {
    let scratch = Scratch::new();
    let p = scratch.open();
    let count = 12000;
    let mut exact = sized_archive("boundary", "v1", 0, count, 16 * MIB);
    let preview = p.preview(&mut exact, 0, NOW, Instant::now()).unwrap();
    let g = p
        .confirm(&preview.token, false, NOW, Instant::now())
        .unwrap();
    let before = summary_json(&p);
    assert_eq!(before["projectionBytes"], 16 * MIB);
    assert_eq!(before["counts"]["draft"], count);
    let mut total = 0;
    for offset in (0..count).step_by(200) {
        let page = p.database.native_page(g, offset as u32, 200).unwrap();
        let encoded = serde_json::to_string(&page).unwrap();
        assert!(encoded.len() < 4 * MIB);
        let payload: serde_json::Value = serde_json::from_str(&encoded).unwrap();
        let rows = payload["parts"].as_array().unwrap();
        assert_eq!(rows.len(), 200);
        let bytes: usize = rows
            .iter()
            .map(|row| serde_json::to_vec(row).unwrap().len())
            .sum();
        assert_eq!(payload["projectionBytes"], bytes);
        total += bytes;
    }
    assert_eq!(total, 16 * MIB);
    let original = p.lookup(g, "sample:LIMIT-000000").unwrap().unwrap();
    let mut plus = sized_archive("boundary", "v2", 0, count, 16 * MIB + 1);
    assert_eq!(
        p.preview(&mut plus, g, NOW, Instant::now())
            .unwrap_err()
            .code,
        "catalog-local-budget"
    );
    let staged = StagedArchive::read(&mut plus, NOW).unwrap();
    assert_eq!(
        p.database
            .apply(&staged, &Source::External("test".into()), g, NOW, true)
            .unwrap_err()
            .code,
        "catalog-local-budget"
    );
    assert_eq!(summary_json(&p), before);
    let identity = DetailIdentity {
        expected_generation: g,
        part_key: original.part_key,
        package_id: original.package_id,
        version: original.version,
        archive_sha256: original.archive_sha256,
    };
    assert_eq!(
        p.detail(&identity, None, Instant::now())
            .unwrap()
            .unwrap()
            .part
            .record,
        original.record
    );
    assert_eq!(
        p.database
            .lock()
            .unwrap()
            .query_row(
                "SELECT count(*) FROM catalog_pack WHERE version='v2'",
                [],
                |r| r.get::<_, i64>(0)
            )
            .unwrap(),
        0
    );
    drop(p);
    assert_eq!(summary_json(&scratch.open()), before);
}

// Recreate a valid pre-budget v6 catalog using validated archive receipts,
// raw parts, and independent priority ordering. No production bypass exists.
fn legacy_fixture(scratch: &Scratch, archives: &mut [Cursor<Vec<u8>>]) {
    let p = scratch.open();
    let mut connection = p.database.lock().unwrap();
    let tx = connection.transaction().unwrap();
    for (priority, archive) in archives.iter_mut().enumerate() {
        let stage = StagedArchive::read(archive, NOW).unwrap();
        let r = &stage.receipt;
        let (source, origin) = if r.package_id == "deratereference-seed" {
            ("embedded".to_owned(), "embedded")
        } else {
            (format!("external:archive:{}", r.archive_sha256), "external")
        };
        tx.execute("INSERT INTO catalog_pack(package_id,version,archive_sha256,generated_at,generated_order,source_id,origin,manifest_json,part_count) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9)",
            params![r.package_id,r.version,r.archive_sha256,r.generated_at,crate::desktop::catalog::package::timestamp_order(&r.generated_at).unwrap(),source,origin,r.manifest.to_string(),r.part_count as i64]).unwrap();
        tx.execute(
            "INSERT INTO catalog_source_binding VALUES (?1,?2)",
            params![r.package_id, source],
        )
        .unwrap();
        tx.execute("INSERT INTO catalog_mount(package_id,version,source_id,usage,enabled,priority) VALUES (?1,?2,?3,'reference',1,?4)",params![r.package_id,r.version,source,priority as i64]).unwrap();
        let mut statement = stage
            .connection
            .prepare("SELECT key,mfr,mpn,schema_key,status,raw FROM part")
            .unwrap();
        let mut rows = statement.query([]).unwrap();
        while let Some(row) = rows.next().unwrap() {
            let fields: Vec<String> = (0..6).map(|i| row.get(i).unwrap()).collect();
            tx.execute("INSERT INTO catalog_pack_part(package_id,version,part_key,mfr,mpn,schema_key,status,raw_json) VALUES (?1,?2,?3,?4,?5,?6,?7,?8)",params![r.package_id,r.version,fields[0],fields[1],fields[2],fields[3],fields[4],fields[5]]).unwrap();
            tx.execute("INSERT INTO catalog_effective_part(part_key,package_id,version,schema_key,status) VALUES (?1,?2,?3,?4,?5) ON CONFLICT(part_key) DO NOTHING",params![fields[0],r.package_id,r.version,fields[3],fields[4]]).unwrap();
        }
    }
    tx.execute(
        "UPDATE catalog_state SET generation=1 WHERE singleton=1",
        [],
    )
    .unwrap();
    tx.commit().unwrap();
    drop(connection);
    p.database.verify_integrity().unwrap();
}

#[test]
fn projection_legacy_recovery_steps_and_reopen_preserve_mounts() {
    let scratch = Scratch::new();
    let mut seed_archive = sized_archive("deratereference-seed", "v1", 13200, 300, MIB / 2);
    let seed = StagedArchive::read(&mut seed_archive, NOW).unwrap();
    legacy_fixture(
        &scratch,
        &mut [
            sized_archive("main", "v1", 0, 12000, 15 * MIB + MIB / 2),
            sized_archive("half", "v1", 12000, 300, MIB / 2),
            sized_archive("extra", "v1", 12300, 900, 3 * MIB / 2),
            seed_archive,
        ],
    );
    let p = scratch.open();
    let before = summary_json(&p);
    assert_eq!(before["projectionBytes"], 18 * MIB);
    assert_eq!(
        p.restore_seed_from(&seed, 1, NOW).unwrap_err().code,
        "catalog-local-budget"
    );
    assert_eq!(summary_json(&p), before);
    // No-op, non-recovery changes and new imports remain rejected while over limit.
    for change in [
        Mutation::Enabled {
            package_id: "main".into(),
            enabled: true,
        },
        Mutation::Usage {
            package_id: "main".into(),
            usage: Usage::Selection,
        },
        Mutation::Reorder(vec![
            "extra".into(),
            "main".into(),
            "half".into(),
            "deratereference-seed".into(),
        ]),
    ] {
        assert_eq!(
            p.change(1, change).unwrap_err().code,
            "catalog-local-budget"
        );
        assert_eq!(summary_json(&p), before);
    }
    let mut new = budget_archive("new", "v1", 0, 1, 0);
    assert_eq!(
        p.preview(&mut new, 1, NOW, Instant::now())
            .unwrap_err()
            .code,
        "catalog-local-budget"
    );
    assert_eq!(
        p.change(
            1,
            Mutation::Enabled {
                package_id: "extra".into(),
                enabled: false
            }
        )
        .unwrap(),
        2
    );
    assert_eq!(summary_json(&p)["projectionBytes"], 16 * MIB + MIB / 2);
    assert_eq!(
        p.change(
            2,
            Mutation::Enabled {
                package_id: "extra".into(),
                enabled: false
            }
        )
        .unwrap_err()
        .code,
        "catalog-local-budget"
    );
    assert_eq!(p.change(2, Mutation::Unmount("half".into())).unwrap(), 3);
    let after = summary_json(&p);
    assert_eq!(after["projectionBytes"], 16 * MIB);
    assert_eq!(after["mounts"].as_array().unwrap().len(), 3);
    assert_eq!(after["mounts"][1]["enabled"], false);
    assert_eq!(p.restore_seed_from(&seed, 3, NOW).unwrap(), 3);
    assert_eq!(summary_json(&p), after);
    drop(p);
    let p = scratch.open();
    assert_eq!(summary_json(&p), after);
    assert_eq!(p.database.native_page(3, 0, 200).unwrap().generation, 3);
}

#[test]
fn projection_legacy_rejects_worse_backfill_and_allows_atomic_batch() {
    let scratch = Scratch::new();
    legacy_fixture(
        &scratch,
        &mut [
            sized_archive("primary", "v1", 0, 18000, 18 * MIB),
            sized_archive("fallback-a", "v1", 0, 8500, 25 * MIB / 2),
            sized_archive("fallback-b", "v1", 8500, 8500, 25 * MIB / 2),
        ],
    );
    let p = scratch.open();
    let before = summary_json(&p);
    assert_eq!(before["counts"]["draft"], 18000);
    assert_eq!(before["projectionBytes"], 18 * MIB);
    for change in [
        Mutation::Enabled {
            package_id: "primary".into(),
            enabled: false,
        },
        Mutation::Unmount("primary".into()),
        Mutation::Enabled {
            package_id: "fallback-a".into(),
            enabled: false,
        },
        Mutation::Enabled {
            package_id: "fallback-b".into(),
            enabled: false,
        },
    ] {
        assert_eq!(
            p.change(1, change).unwrap_err().code,
            "catalog-local-budget"
        );
        assert_eq!(summary_json(&p), before);
    }
    assert_eq!(
        p.change(
            1,
            Mutation::DisableBatch(vec!["primary".into(), "unknown".into()])
        )
        .unwrap_err()
        .code,
        "catalog-conflict"
    );
    assert_eq!(summary_json(&p), before);
    p.database.lock().unwrap().execute_batch("CREATE TEMP TRIGGER interrupt_batch BEFORE UPDATE OF enabled ON catalog_mount WHEN old.package_id='fallback-b' BEGIN SELECT RAISE(ABORT,'synthetic storage error'); END;").unwrap();
    let ids = vec!["primary".into(), "fallback-a".into(), "fallback-b".into()];
    assert!(p.change(1, Mutation::DisableBatch(ids.clone())).is_err());
    assert_eq!(summary_json(&p), before);
    p.database
        .lock()
        .unwrap()
        .execute_batch("DROP TRIGGER interrupt_batch")
        .unwrap();
    assert_eq!(
        p.change(0, Mutation::DisableBatch(ids.clone()))
            .unwrap_err()
            .code,
        "stale-generation"
    );
    assert_eq!(p.change(1, Mutation::DisableBatch(ids)).unwrap(), 2);
    let after = summary_json(&p);
    assert_eq!(after["counts"]["draft"], 0);
    assert_eq!(after["projectionBytes"], 0);
    assert!(after["mounts"]
        .as_array()
        .unwrap()
        .iter()
        .all(|m| m["enabled"] == false));
    drop(p);
    assert_eq!(summary_json(&scratch.open()), after);
}

#[test]
fn projection_legacy_one_excess_unchanged_other_reduced() {
    let scratch = Scratch::new();
    legacy_fixture(
        &scratch,
        &mut [
            sized_archive("high", "v1", 0, 12000, 12 * MIB),
            sized_archive("low", "v1", 0, 12000, 8 * MIB),
            sized_archive("extra", "v1", 12000, 9000, 9 * MIB),
        ],
    );
    let p = scratch.open();
    let before = summary_json(&p);
    assert_eq!(before["counts"]["draft"], 21000);
    assert_eq!(before["projectionBytes"], 21 * MIB);
    assert_eq!(
        p.change(
            1,
            Mutation::Enabled {
                package_id: "high".into(),
                enabled: false
            }
        )
        .unwrap(),
        2
    );
    let middle = summary_json(&p);
    assert_eq!(middle["counts"]["draft"], 21000);
    assert_eq!(middle["projectionBytes"], 17 * MIB);
    assert_eq!(
        p.change(
            2,
            Mutation::Enabled {
                package_id: "extra".into(),
                enabled: false
            }
        )
        .unwrap(),
        3
    );
    assert_eq!(summary_json(&p)["counts"]["draft"], 12000);
    assert_eq!(summary_json(&p)["projectionBytes"], 8 * MIB);
}

#[test]
fn projection_normal_priority_and_enable_failures_leave_previous_snapshot() {
    let scratch = Scratch::new();
    let p = scratch.open();
    let mut primary = sized_archive("primary", "v1", 0, 9000, 9 * MIB);
    let preview = p.preview(&mut primary, 0, NOW, Instant::now()).unwrap();
    let g = p
        .confirm(&preview.token, false, NOW, Instant::now())
        .unwrap();
    let mut fallback = sized_archive("fallback", "v1", 0, 9000, 16 * MIB + 1);
    let preview = p.preview(&mut fallback, g, NOW, Instant::now()).unwrap();
    let g = p
        .confirm(&preview.token, false, NOW, Instant::now())
        .unwrap();
    let before = summary_json(&p);
    assert_eq!(before["counts"]["draft"], 9000);
    assert_eq!(before["projectionBytes"], 9 * MIB);
    let order = vec!["fallback".into(), "primary".into()];
    for change in [
        Mutation::Reorder(order.clone()),
        Mutation::Enabled {
            package_id: "primary".into(),
            enabled: false,
        },
        Mutation::DisableBatch(vec!["primary".into()]),
        Mutation::Unmount("primary".into()),
    ] {
        assert_eq!(
            p.change(g, change).unwrap_err().code,
            "catalog-local-budget"
        );
        assert_eq!(summary_json(&p), before);
    }
    let g = p
        .change(
            g,
            Mutation::Enabled {
                package_id: "fallback".into(),
                enabled: false,
            },
        )
        .unwrap();
    let g = p.change(g, Mutation::Reorder(order)).unwrap();
    let before = summary_json(&p);
    assert_eq!(
        p.change(
            g,
            Mutation::Enabled {
                package_id: "fallback".into(),
                enabled: true
            }
        )
        .unwrap_err()
        .code,
        "catalog-local-budget"
    );
    assert_eq!(summary_json(&p), before);
    // Authorization changes preserve exact bytes (both wire usages have equal length).
    let g = p
        .change(
            g,
            Mutation::Usage {
                package_id: "primary".into(),
                usage: Usage::Selection,
            },
        )
        .unwrap();
    let after = summary_json(&p);
    assert_eq!(after["projectionBytes"], 9 * MIB);
    assert_eq!(
        p.lookup(g, "sample:LIMIT-000000").unwrap().unwrap().usage,
        "selection"
    );
    drop(p);
    assert_eq!(summary_json(&scratch.open()), after);
}
