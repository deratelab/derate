use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::{Read, Write},
    path::{Path, PathBuf},
    process::{Command, Output},
};
use zip::{write::SimpleFileOptions, CompressionMethod, ZipArchive, ZipWriter};

#[path = "support/catalog_archives.rs"]
mod archive_test_fixtures;

const PROTOCOL: &str = "derate.catalog/1.0";
const STAMP: &str = "2026-01-02T03:04:05Z";
const EMPTY_SHA: &str = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";
const MINIMAL_PART: &str =
    r#"{"mfr":"samsung","mpn":"EXAMPLE-A","schemaKey":"mlcc","status":"draft"}"#;

struct Scratch(PathBuf);

impl Scratch {
    fn new() -> Self {
        let base = fs::canonicalize(std::env::temp_dir()).unwrap();
        let path = base.join(format!("derate-exchange-test-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&path).unwrap();
        Self(path)
    }

    fn file(&self, name: &str) -> PathBuf {
        self.0.join(name)
    }

    fn source(&self, source: &Value) -> PathBuf {
        let path = self.file("source.json");
        fs::write(&path, serde_json::to_vec(source).unwrap()).unwrap();
        path
    }
}

impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn cli(action: &str, input: &Path, output: Option<&Path>) -> Output {
    Command::new(env!("CARGO_BIN_EXE_derate-catalog"))
        .arg(action)
        .arg(input)
        .args(output)
        .output()
        .unwrap()
}

fn success(output: Output) -> Value {
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    assert!(output.stderr.is_empty());
    serde_json::from_slice(&output.stdout).unwrap()
}

fn failure(label: &str, output: Output) -> String {
    assert_eq!(
        output.status.code(),
        Some(1),
        "{label}: stdout={}, stderr={}",
        String::from_utf8_lossy(&output.stdout),
        String::from_utf8_lossy(&output.stderr)
    );
    assert!(output.stdout.is_empty(), "{label}");
    assert!(!output.stderr.is_empty(), "{label}");
    String::from_utf8(output.stderr).unwrap()
}

fn sha(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}

fn record(mpn: &str) -> Value {
    json!({"mfr":"samsung","mpn":mpn,"schemaKey":"mlcc","status":"draft"})
}

fn document() -> Value {
    json!({"id":"doc-1","mfr":"samsung","fileSha256":EMPTY_SHA})
}

fn source(documents: Vec<Value>, parts: Vec<Value>) -> Value {
    json!({
        "protocolVersion": PROTOCOL,
        "packageId": "fixture",
        "version": "release-1",
        "generatedAt": STAMP,
        "documents": documents,
        "parts": parts
    })
}

fn manifest(documents: &[u8], parts: &[u8]) -> Value {
    json!({
        "protocolVersion": PROTOCOL,
        "packageId": "fixture",
        "version": "release-1",
        "generatedAt": STAMP,
        "files": {
            "documents.jsonl": {"byteLength": documents.len(), "sha256": sha(documents)},
            "parts.jsonl": {"byteLength": parts.len(), "sha256": sha(parts)}
        }
    })
}

fn jsonl(values: &[Value]) -> Vec<u8> {
    let mut out = Vec::new();
    for row in values {
        serde_json::to_writer(&mut out, row).unwrap();
        out.push(b'\n');
    }
    out
}

// These independent archives never invoke the production packer.
fn write_zip(path: &Path, entries: &[(&str, &[u8])]) {
    write_zip_with_method(path, entries, CompressionMethod::Stored);
}

fn write_zip_with_method(path: &Path, entries: &[(&str, &[u8])], method: CompressionMethod) {
    let mut zip = ZipWriter::new(fs::File::create(path).unwrap());
    for (name, bytes) in entries {
        zip.start_file(
            *name,
            SimpleFileOptions::default().compression_method(method),
        )
        .unwrap();
        zip.write_all(bytes).unwrap();
    }
    zip.finish().unwrap();
}

fn write_archive(path: &Path, manifest: &Value, documents: &[u8], parts: &[u8]) {
    write_zip(
        path,
        &[
            ("manifest.json", &serde_json::to_vec(manifest).unwrap()),
            ("documents.jsonl", documents),
            ("parts.jsonl", parts),
        ],
    );
}

fn member(archive_path: &Path, name: &str) -> Vec<u8> {
    let mut zip = ZipArchive::new(fs::File::open(archive_path).unwrap()).unwrap();
    let mut contents = Vec::new();
    zip.by_name(name)
        .unwrap()
        .read_to_end(&mut contents)
        .unwrap();
    contents
}

#[test]
fn validates_independent_archive_with_crlf_and_unterminated_last_record() {
    const SECOND: &str =
        r#"{"mfr":"samsung","mpn":"EXAMPLE-B","schemaKey":"mlcc","status":"tombstone"}"#;
    let scratch = Scratch::new();
    let path = scratch.file("external.zip");
    let rows = format!("{MINIMAL_PART}\r\n{SECOND}");
    let docs = b"";
    assert_eq!(sha(docs), EMPTY_SHA);
    write_archive(
        &path,
        &manifest(docs, rows.as_bytes()),
        docs,
        rows.as_bytes(),
    );
    let receipt = success(cli("validate", &path, None));
    assert_eq!(receipt["packageId"], "fixture");
    assert_eq!(receipt["version"], "release-1");
    assert_eq!(receipt["documentCount"], 0);
    assert_eq!(receipt["partCount"], 2);
    assert_eq!(receipt["archiveSha256"], sha(&fs::read(&path).unwrap()));
}

#[test]
fn pack_is_deterministic_has_exact_members_and_never_clobbers_an_archive() {
    let scratch = Scratch::new();
    let input = scratch.source(&source(vec![], vec![record("EXAMPLE-A")]));
    let first = scratch.file("first.zip");
    let second = scratch.file("second.zip");
    let receipt = success(cli("pack", &input, Some(&first)));
    assert_eq!(receipt, success(cli("pack", &input, Some(&second))));
    assert_eq!(receipt, success(cli("validate", &first, None)));
    let bytes = fs::read(&first).unwrap();
    assert_eq!(bytes, fs::read(&second).unwrap());
    // Pin this stable source archive across the Windows, macOS and Linux matrix.
    assert_eq!(
        sha(&bytes),
        "41c50db871298dce8804a3d007010041c44b47c59992e0182de78884039a89ce"
    );
    assert_eq!(receipt["archiveSha256"], sha(&bytes));
    let names: Vec<_> = ZipArchive::new(fs::File::open(&first).unwrap())
        .unwrap()
        .file_names()
        .map(str::to_owned)
        .collect();
    assert_eq!(names, ["manifest.json", "documents.jsonl", "parts.jsonl"]);
    let manifest: Value = serde_json::from_slice(&member(&first, "manifest.json")).unwrap();
    let parts = member(&first, "parts.jsonl");
    assert_eq!(
        manifest,
        crate::manifest(b"", &parts),
        "archive manifest must have only the declared protocol and member integrity fields"
    );
    assert!(
        failure("existing output", cli("pack", &input, Some(&first))).contains("output-exists")
    );
    assert_eq!(fs::read(&first).unwrap(), bytes);
    assert_eq!(fs::read_dir(&scratch.0).unwrap().count(), 3);
}

#[test]
fn packs_and_validates_more_than_one_thousand_records() {
    let scratch = Scratch::new();
    let records: Vec<_> = (0..1001)
        .map(|i| record(&format!("EXAMPLE-{i:04}")))
        .collect();
    let input = scratch.source(&source(vec![], records.clone()));
    let output = scratch.file("large.zip");
    let receipt = success(cli("pack", &input, Some(&output)));
    assert_eq!(receipt["partCount"], 1001);
    assert_eq!(receipt, success(cli("validate", &output, None)));
    let contents = member(&output, "parts.jsonl");
    let parsed: Vec<Value> = contents
        .split(|byte| *byte == b'\n')
        .filter(|line| !line.is_empty())
        .map(|line| serde_json::from_slice(line).unwrap())
        .collect();
    assert_eq!(parsed, records);
}

#[test]
fn accepts_optional_metadata_null_but_canonical_pack_omits_it() {
    let scratch = Scratch::new();
    let mut plain = source(vec![], vec![record("EXAMPLE-A")]);
    plain["parts"][0]["physical"] = json!({});
    plain["parts"][0]["displayFields"] = json!([]);
    let mut nullable = plain.clone();
    for field in ["note", "license", "homepage"] {
        nullable[field] = Value::Null;
    }
    for field in ["series", "seriesName", "lifecycleStatus", "packageCode"] {
        nullable["parts"][0][field] = Value::Null;
    }
    let original = scratch.file("original.zip");
    let rows = jsonl(nullable["parts"].as_array().unwrap());
    let mut raw_manifest = manifest(b"", &rows);
    raw_manifest["note"] = Value::Null;
    write_archive(&original, &raw_manifest, b"", &rows);
    assert_eq!(success(cli("validate", &original, None))["partCount"], 1);

    let output = scratch.file("normalized.zip");
    let nonull = scratch.file("no-null.zip");
    success(cli("pack", &scratch.source(&nullable), Some(&output)));
    success(cli("pack", &scratch.source(&plain), Some(&nonull)));
    assert_eq!(fs::read(&output).unwrap(), fs::read(&nonull).unwrap());
    assert_eq!(
        serde_json::from_slice::<Value>(&member(&output, "parts.jsonl")).unwrap(),
        plain["parts"][0],
        "explicit empty list/object must survive normalization"
    );
}

#[test]
fn rejects_duplicate_json_keys_and_forbidden_nulls_without_publishing() {
    let scratch = Scratch::new();
    let output = scratch.file("out.zip");
    let input = scratch.file("source.json");
    let valid = source(vec![], vec![record("EXAMPLE-A")]).to_string();
    for (label, text) in [
        (
            "duplicate nested JSON key",
            valid.replace(
                r#""mpn":"EXAMPLE-A""#,
                r#""mpn":"EXAMPLE-A","mpn":"EXAMPLE-B""#,
            ),
        ),
        (
            "null manufacturer",
            valid.replace(r#""mfr":"samsung""#, r#""mfr":null"#),
        ),
        (
            "null physical subfield",
            valid.replace(
                r#""status":"draft""#,
                r#""status":"draft","physical":{"lengthMm":null}"#,
            ),
        ),
        (
            "null specs",
            valid.replace(r#""status":"draft""#, r#""status":"draft","specs":null"#),
        ),
        (
            "unknown key with null value",
            valid.replace(r#""status":"draft""#, r#""status":"draft","unknown":null"#),
        ),
        (
            "additional package protocol version",
            valid.replace(
                r#""version":"release-1""#,
                r#""version":"release-1","formatVersion":1"#,
            ),
        ),
    ] {
        assert_ne!(text, valid, "{label}: malformed test did not change input");
        fs::write(&input, text).unwrap();
        failure(label, cli("pack", &input, Some(&output)));
        assert!(!output.exists(), "{label}");
        assert_eq!(fs::read_dir(&scratch.0).unwrap().count(), 1, "{label}");
    }
}

#[test]
fn rejects_invalid_jsonl_independently_of_matching_integrity() {
    let scratch = Scratch::new();
    let path = scratch.file("invalid.zip");
    let cases = [
        ("blank line", format!("{MINIMAL_PART}\n\n")),
        ("UTF-8 BOM", format!("\u{feff}{MINIMAL_PART}")),
        (
            "duplicate key",
            MINIMAL_PART.replace(r#""mfr":"samsung""#, r#""mfr":"samsung","mfr":"samsung""#),
        ),
        (
            "duplicate identity",
            format!("{MINIMAL_PART}\n{MINIMAL_PART}"),
        ),
        (
            "record truncated",
            MINIMAL_PART.trim_end_matches('}').to_owned(),
        ),
        ("empty parts member", String::new()),
        (
            "null required key",
            MINIMAL_PART.replace(r#""mpn":"EXAMPLE-A""#, r#""mpn":null"#),
        ),
    ];
    for (label, rows) in cases {
        write_archive(&path, &manifest(b"", rows.as_bytes()), b"", rows.as_bytes());
        failure(label, cli("validate", &path, None));
    }
}

#[test]
fn binds_evidence_to_the_same_manufacturer_and_package() {
    let scratch = Scratch::new();
    let path = scratch.file("evidence.zip");
    let mut part = record("EXAMPLE-EVIDENCE");
    part["specs"] = json!({"capacitanceF":0.0000001});
    part["evidence"] = json!([{
        "docId":"doc-1",
        "pageNo":1,
        "locatorText":"P1",
        "coveredFields":["specs.capacitanceF"],
        "needsRecheck":false
    }]);
    let rows = jsonl(&[part]);
    let doc = document();
    let mut cross_manufacturer = doc.clone();
    cross_manufacturer["mfr"] = json!("murata");
    let mut wrong_id = doc.clone();
    wrong_id["id"] = json!("doc-2");
    for (label, docs) in [
        ("valid document", vec![doc.clone()]),
        ("cross-manufacturer reference", vec![cross_manufacturer]),
        ("dangling document", vec![wrong_id]),
        ("no document in this package", vec![]),
        ("duplicate document identity", vec![doc.clone(), doc]),
    ] {
        let docs = jsonl(&docs);
        write_archive(&path, &manifest(&docs, &rows), &docs, &rows);
        if label == "valid document" {
            let receipt = success(cli("validate", &path, None));
            assert_eq!(receipt["documentCount"], 1);
            assert_eq!(receipt["partCount"], 1);
        } else {
            failure(label, cli("validate", &path, None));
        }
    }
}

#[test]
fn verifies_each_member_length_and_digest_against_original_zip_bytes() {
    let scratch = Scratch::new();
    let path = scratch.file("integrity.zip");
    let parts = format!("{MINIMAL_PART}\r\n").into_bytes();
    let docs = jsonl(&[document()]);
    for member in ["documents.jsonl", "parts.jsonl"] {
        for field in ["byteLength", "sha256"] {
            let mut manifest = manifest(&docs, &parts);
            match field {
                "byteLength" => manifest["files"][member][field] = json!(0),
                "sha256" => manifest["files"][member][field] = json!(EMPTY_SHA),
                _ => unreachable!(),
            }
            write_archive(&path, &manifest, &docs, &parts);
            failure(&format!("{member} {field}"), cli("validate", &path, None));
        }
    }
    write_archive(&path, &manifest(&docs, &parts), &docs, &parts);
    success(cli("validate", &path, None));
}

#[test]
fn bounds_each_line_with_line_endings_excluded() {
    let scratch = Scratch::new();
    let path = scratch.file("size.zip");
    let base_length = MINIMAL_PART.len();
    for (padding, accepted) in [(65536 - base_length, true), (65537 - base_length, false)] {
        let line = format!("{MINIMAL_PART}{}\r\n", " ".repeat(padding));
        write_archive(&path, &manifest(b"", line.as_bytes()), b"", line.as_bytes());
        if accepted {
            assert_eq!(success(cli("validate", &path, None))["partCount"], 1);
        } else {
            failure("oversized part line", cli("validate", &path, None));
        }
    }
}

#[test]
fn rejects_legacy_unknown_and_disallowed_command_names() {
    let scratch = Scratch::new();

    // Isomorphic valid Catalog 1.0 positive control passes CLI validation.
    let control = scratch.file("control.zip");
    let control_bytes = archive_test_fixtures::valid_minimal_v1("control", "v1", STAMP);
    fs::write(&control, &control_bytes).unwrap();
    let control_receipt = success(cli("validate", &control, None));
    assert_eq!(control_receipt["partCount"], 1);
    assert_eq!(fs::read(&control).unwrap(), control_bytes);

    // Every shared in-memory rejection counterexample fails CLI validate without modifying input.
    for (label, bytes) in archive_test_fixtures::all_rejection_counterexamples() {
        let path = scratch.file(&format!("{label}.zip"));
        fs::write(&path, &bytes).unwrap();
        failure(label, cli("validate", &path, None));
        assert_eq!(fs::read(&path).unwrap(), bytes, "{label} input mutated");
    }

    let legacy = scratch.file("legacy-lite-v2.zip");
    let original = archive_test_fixtures::legacy_lite_v2_archive();
    fs::write(&legacy, &original).unwrap();
    let output = scratch.file("must-not-exist.zip");
    for command in ["validate-legacy", "pack-legacy", "convert-legacy"] {
        let target = (command != "validate-legacy").then_some(output.as_path());
        let result = cli(command, &legacy, target);
        assert_eq!(result.status.code(), Some(2));
        assert!(!output.exists());
    }
    let help = Command::new(env!("CARGO_BIN_EXE_derate-catalog"))
        .arg("--help")
        .output()
        .unwrap();
    assert!(help.status.success());
    assert!(!String::from_utf8(help.stdout).unwrap().contains("legacy"));
    assert_eq!(fs::read(&legacy).unwrap(), original);
}

#[test]
fn preserves_four_series_combinations_without_merging_or_inventing_metadata() {
    let scratch = Scratch::new();
    let mut rows = vec![
        record("EXAMPLE-A"),
        record("EXAMPLE-B"),
        record("EXAMPLE-C"),
        record("EXAMPLE-D"),
    ];
    rows[0]["series"] = json!("vendor-key");
    rows[0]["seriesName"] = json!("Readable series");
    rows[1]["series"] = json!("vendor-key");
    rows[2]["seriesName"] = json!("Readable series");
    let input = scratch.source(&source(vec![], rows.clone()));
    let packed = scratch.file("series.zip");
    assert_eq!(success(cli("pack", &input, Some(&packed)))["partCount"], 4);
    assert_eq!(success(cli("validate", &packed, None))["partCount"], 4);
    let raw = member(&packed, "parts.jsonl");
    let actual: Vec<Value> = raw
        .split(|byte| *byte == b'\n')
        .filter(|line| !line.is_empty())
        .map(|line| serde_json::from_slice(line).unwrap())
        .collect();
    assert_eq!(actual, rows);
    let mut retyped = rows[0].clone();
    retyped["series"] = json!("replacement-series");
    retyped["schemaKey"] = json!("inductor");
    rows.push(retyped);
    let raw = jsonl(&rows);
    write_archive(&packed, &manifest(b"", &raw), b"", &raw);
    failure(
        "same key with different series and category",
        cli("validate", &packed, None),
    );
}

#[test]
fn refuses_nonmember_and_nonroot_zip_paths() {
    let scratch = Scratch::new();
    let path = scratch.file("member.zip");
    let rows = MINIMAL_PART.as_bytes();
    let header = serde_json::to_vec(&manifest(b"", rows)).unwrap();
    // Independently formed archives ensure both ZIP enumeration and per-entry
    // names are checked even when the manifest and member contents are valid.
    for name in ["nested/parts.jsonl", "parts.json", "../parts.jsonl"] {
        write_zip(
            &path,
            &[
                ("manifest.json", &header),
                ("documents.jsonl", b""),
                (name, rows),
            ],
        );
        failure(name, cli("validate", &path, None));
    }
    write_zip(
        &path,
        &[
            ("manifest.json", &header),
            ("documents.jsonl", b""),
            ("parts.jsonl", rows),
            ("evidence.jsonl", b""),
        ],
    );
    failure("fourth unexpected member", cli("validate", &path, None));
}

#[test]
fn validates_frozen_independent_public_examples_and_their_mask_target() {
    let fixtures = Path::new(env!("CARGO_MANIFEST_DIR")).join("catalog/fixtures/catalog-exchange");
    for (filename, package_id, status, archive_sha256) in [
        (
            "minimal.zip",
            "fixture",
            "draft",
            "865db955e60f501685b996093fcd490d868c02da167b0cb2c5cf9b8e8144f86b",
        ),
        (
            "masking.zip",
            "fixture-mask",
            "tombstone",
            "2f5cf163e3fcc8a594ad3375535f1dd1ef99b52cfc44d68896cb271c3b93e1a5",
        ),
    ] {
        let path = fixtures.join(filename);
        assert_eq!(sha(&fs::read(&path).unwrap()), archive_sha256);
        let receipt = success(cli("validate", &path, None));
        assert_eq!(receipt["archiveSha256"], archive_sha256);
        assert_eq!(receipt["packageId"], package_id);
        assert_eq!(receipt["documentCount"], 0);
        assert_eq!(receipt["partCount"], 1);
        assert_eq!(
            serde_json::from_slice::<Value>(&member(&path, "parts.jsonl")).unwrap(),
            json!({"mfr":"samsung","mpn":"EXAMPLE-A","schemaKey":"mlcc","status":status}),
            "the masking example must address exactly the same normalized key"
        );
    }
}

#[test]
fn verified_requires_same_source_coverage_for_every_populated_parameter() {
    let scratch = Scratch::new();
    let output = scratch.file("verified.zip");
    let valid = json!({
        "mfr": "samsung",
        "mpn": "R-EXAMPLE",
        "schemaKey": "resistor",
        "status": "verified",
        "specs": {"resistanceOhm":0,"tolerancePercent":1},
        "verification": {"verifiedAt": STAMP,"verifiedBy": "Independent fixture"},
        "evidence": [{
            "docId": "doc-1","pageNo": 1,"locatorText": "P1",
            "coveredFields": ["specs.resistanceOhm","specs.tolerancePercent"],
            "needsRecheck": false
        }]
    });
    let input = scratch.source(&source(vec![document()], vec![valid.clone()]));
    let docs = jsonl(&[document()]);
    assert_eq!(success(cli("pack", &input, Some(&output)))["partCount"], 1);
    assert_eq!(
        serde_json::from_slice::<Value>(&member(&output, "parts.jsonl")).unwrap(),
        valid,
        "numeric zero and false are part of the verified evidence-bearing row"
    );
    let mut no_verified_required = valid.clone();
    no_verified_required
        .as_object_mut()
        .unwrap()
        .remove("verification");
    let mut recheck = valid.clone();
    recheck["evidence"][0]["needsRecheck"] = json!(true);
    let mut insufficient = valid.clone();
    insufficient["evidence"][0]["coveredFields"] = json!(["specs.resistanceOhm"]);
    let mut mask_with_specs = record("MASK");
    mask_with_specs["status"] = json!("tombstone");
    mask_with_specs["specs"] = json!({"capacitanceF":1e-9});
    for (label, value) in [
        ("missing verification", no_verified_required),
        ("all evidence marked for recheck", recheck),
        ("uncovered populated parameter", insufficient),
        ("tombstone contains specs", mask_with_specs),
    ] {
        let raw = jsonl(&[value]);
        write_archive(&output, &manifest(&docs, &raw), &docs, &raw);
        failure(label, cli("validate", &output, None));
    }
}

#[test]
fn normalized_identity_preserves_case_and_internal_punctuation() {
    let scratch = Scratch::new();
    let output = scratch.file("identity.zip");
    let base = [
        record("EXAMPLE:ABC  01-T"),
        record("example:ABC  01-T"),
        record("example:ABC  01-R"),
    ];
    let rows = jsonl(&base);
    write_archive(&output, &manifest(b"", &rows), b"", &rows);
    assert_eq!(success(cli("validate", &output, None))["partCount"], 3);
    let duplicate = [base[0].clone(), record("  EXAMPLE:ABC  01-T  ")];
    let rows = jsonl(&duplicate);
    write_archive(&output, &manifest(b"", &rows), b"", &rows);
    failure("duplicate after outer trim", cli("validate", &output, None));
}
#[test]
fn reads_independently_deflated_entries() {
    let scratch = Scratch::new();
    let path = scratch.file("deflated.zip");
    let rows = MINIMAL_PART.as_bytes();
    let header = serde_json::to_vec(&manifest(b"", rows)).unwrap();
    write_zip_with_method(
        &path,
        &[
            ("manifest.json", &header),
            ("documents.jsonl", b""),
            ("parts.jsonl", rows),
        ],
        CompressionMethod::Deflated,
    );
    assert_eq!(success(cli("validate", &path, None))["partCount"], 1);
}

#[test]
fn document_record_count_is_independent_of_byte_and_index_budgets() {
    let scratch = Scratch::new();
    let path = scratch.file("doc-count.zip");
    let mut docs = (0..10_000)
        .map(|i| json!({"id":format!("doc-{i:05}"), "mfr":"samsung", "fileSha256":EMPTY_SHA}))
        .collect::<Vec<_>>();
    let exact = jsonl(&docs);
    let part = MINIMAL_PART.as_bytes();
    write_archive(&path, &manifest(&exact, part), &exact, part);
    assert_eq!(
        success(cli("validate", &path, None))["documentCount"],
        10_000
    );
    docs.push(json!({"id":"overflow","mfr":"samsung","fileSha256":EMPTY_SHA}));
    let excess = jsonl(&docs);
    write_archive(&path, &manifest(&excess, part), &excess, part);
    let error = failure("document count overflow", cli("validate", &path, None));
    assert!(error.contains("10000"), "{error}");
}

#[test]
fn document_member_limit_applies_to_raw_bytes_including_whitespace() {
    let scratch = Scratch::new();
    let path = scratch.file("doc-bytes.zip");
    let mut docs = Vec::with_capacity(32 * 1024 * 1024 + 1);
    for i in 0..1024 {
        let mut row = serde_json::to_vec(&json!({
            "id":format!("doc-{i:04}"), "mfr":"samsung", "fileSha256":EMPTY_SHA
        }))
        .unwrap();
        row.resize(32 * 1024 - 1, b' ');
        row.push(b'\n');
        docs.extend(row);
    }
    let part = MINIMAL_PART.as_bytes();
    assert_eq!(docs.len(), 32 * 1024 * 1024);
    write_archive(&path, &manifest(&docs, part), &docs, part);
    assert_eq!(success(cli("validate", &path, None))["documentCount"], 1024);
    // An extra JSON whitespace byte is valid and leaves the row count and
    // index charge unchanged; rejecting it proves the byte budget.
    let final_newline = docs.len() - 1;
    docs[final_newline] = b' ';
    docs.push(b'\n');
    write_archive(&path, &manifest(&docs, part), &docs, part);
    let error = failure("document byte overflow", cli("validate", &path, None));
    assert!(
        error.contains("documents.jsonl") && error.contains("size"),
        "{error}"
    );

    // Lie about the uncompressed size in both ZIP headers while retaining
    // the actual oversized Deflate stream, its compressed length and CRC.
    // Insert independent JSON whitespace entropy so ratio limits cannot
    // mask the actual-decompressed-byte check we are trying to exercise.
    let mut entropy = 0x5ac3a17du32;
    for row in docs.chunks_mut(32 * 1024) {
        if row.len() < 1024 {
            continue;
        }
        let tail = row.len() - 2;
        for b in &mut row[tail - 1024..tail] {
            entropy ^= entropy << 13;
            entropy ^= entropy >> 17;
            entropy ^= entropy << 5;
            *b = if entropy & 1 == 0 { b'\t' } else { b' ' };
        }
    }
    let mut forged_manifest = manifest(&docs, part);
    forged_manifest["files"]["documents.jsonl"]["byteLength"] = json!(32 * 1024 * 1024);
    let header = serde_json::to_vec(&forged_manifest).unwrap();
    write_zip_with_method(
        &path,
        &[
            ("manifest.json", &header),
            ("documents.jsonl", &docs),
            ("parts.jsonl", part),
        ],
        CompressionMethod::Deflated,
    );
    let mut forged = fs::read(&path).unwrap();
    let local = local_header(&forged, b"documents.jsonl");
    let central = central_header(&forged, b"documents.jsonl");
    let declared = (32u32 * 1024 * 1024).to_le_bytes();
    assert_eq!(
        &forged[local + 22..local + 26],
        &(32u32 * 1024 * 1024 + 1).to_le_bytes()
    );
    assert_eq!(
        &forged[central + 24..central + 28],
        &(32u32 * 1024 * 1024 + 1).to_le_bytes()
    );
    forged[local + 22..local + 26].copy_from_slice(&declared);
    forged[central + 24..central + 28].copy_from_slice(&declared);
    fs::write(&path, forged).unwrap();
    let error = failure(
        "forged ZIP actual document byte overflow",
        cli("validate", &path, None),
    );
    assert!(error.contains("actual decompressed byte"), "{error}");
}

#[test]
fn document_index_has_its_own_conservative_budget() {
    let scratch = Scratch::new();
    let path = scratch.file("doc-index.zip");
    let large = "m".repeat(64);
    let mut docs = (0..7419)
        .map(|i| json!({"id":format!("doc-{i:04}{}", "x".repeat(120)), "mfr":large, "fileSha256":EMPTY_SHA}))
        .collect::<Vec<_>>();
    // 4 MiB of parser reserve plus 7,419 rows charged at 1,696 B and
    // the final 288 B row exactly exhausts the documented 16 MiB
    // accounting bound. The rows themselves are far below 32 MiB.
    docs.push(json!({"id":"short-row","mfr":"samsung","fileSha256":EMPTY_SHA}));
    let exact = jsonl(&docs);
    let part = MINIMAL_PART.as_bytes();
    assert!(exact.len() < 32 * 1024 * 1024);
    write_archive(&path, &manifest(&exact, part), &exact, part);
    assert_eq!(success(cli("validate", &path, None))["documentCount"], 7420);
    docs.last_mut().unwrap()["id"] = json!("short-row!");
    let excess = jsonl(&docs);
    assert_eq!(excess.len(), exact.len() + 1);
    write_archive(&path, &manifest(&excess, part), &excess, part);
    let error = failure("document accounting overflow", cli("validate", &path, None));
    assert!(
        error.contains("document index and parser memory"),
        "{error}"
    );
}

fn local_header(bytes: &[u8], name: &[u8]) -> usize {
    bytes
        .windows(30 + name.len())
        .position(|hdr| hdr.starts_with(b"PK\x03\x04") && &hdr[30..] == name)
        .unwrap()
}

fn central_header(bytes: &[u8], name: &[u8]) -> usize {
    bytes
        .windows(46 + name.len())
        .position(|hdr| hdr.starts_with(b"PK\x01\x02") && &hdr[46..] == name)
        .unwrap()
}

#[test]
fn default_public_seed_is_reproducible_and_matches_reference_document() {
    let scratch = Scratch::new();
    let repo_root = Path::new(env!("CARGO_MANIFEST_DIR")).parent().unwrap();
    let resource = Path::new(env!("CARGO_MANIFEST_DIR")).join("resources/catalog");
    let doc_path = repo_root.join("docs/catalog-reference-seed.md");
    let input = resource.join("seed-source.json");
    let bundled = resource.join("seed.zip");
    let output_a = scratch.file("rebuilt-seed-a.zip");
    let output_b = scratch.file("rebuilt-seed-b.zip");

    let receipt_a = success(cli("pack", &input, Some(&output_a)));
    let receipt_b = success(cli("pack", &input, Some(&output_b)));
    let bundled_receipt = success(cli("validate", &bundled, None));
    assert_eq!(receipt_a, receipt_b);
    assert_eq!(receipt_a, bundled_receipt);
    assert_eq!(fs::read(&output_a).unwrap(), fs::read(&output_b).unwrap());
    assert_eq!(fs::read(&output_a).unwrap(), fs::read(&bundled).unwrap());
    assert_eq!(receipt_a["packageId"], "deratereference-seed");
    assert_eq!(receipt_a["version"], "derate-reference-catalog-2");
    assert_eq!(receipt_a["generatedAt"], "2026-12-19T00:00:00Z");
    assert_eq!(receipt_a["documentCount"], 1);
    assert_eq!(receipt_a["partCount"], 15);
    assert_eq!(receipt_a["verifiedCount"], 15);

    let doc_bytes = fs::read(&doc_path).unwrap();
    assert!(!doc_bytes.contains(&b'\r'), "seed doc must use LF endings");
    let doc_sha = sha(&doc_bytes);
    let doc_text = std::str::from_utf8(&doc_bytes).unwrap();
    let source: Value = serde_json::from_slice(&fs::read(&input).unwrap()).unwrap();
    assert_eq!(source["documents"][0]["id"], "reference-1000");
    assert_eq!(source["documents"][0]["docNo"], "DERATE-REFERENCE-1");
    assert_eq!(source["documents"][0]["revision"], "2");
    assert_eq!(source["documents"][0]["fileSha256"], doc_sha);

    let r0603 = json!({"lengthMm": 1.6, "widthMm": 0.8});
    let r0805 = json!({"lengthMm": 2, "widthMm": 1.25});
    let l5030 = json!({"lengthMm": 5, "widthMm": 5, "heightMm": 3});
    let r_cov = [
        "physical.lengthMm",
        "physical.widthMm",
        "specs.ratedPowerW",
        "specs.resistanceOhm",
        "specs.tolerancePercent",
    ];
    let c_cov = [
        "physical.lengthMm",
        "physical.widthMm",
        "specs.capacitanceF",
        "specs.dielectric",
        "specs.ratedVoltageV",
        "specs.tolerancePercent",
    ];
    let l_cov = [
        "physical.heightMm",
        "physical.lengthMm",
        "physical.widthMm",
        "specs.dcrOhm",
        "specs.inductanceH",
        "specs.ratedCurrentA",
        "specs.saturationCurrentA",
    ];
    type ExpectedPart<'a> = (&'a str, &'a str, &'a str, Value, Value, &'a [&'a str]);
    let expected_parts: Vec<ExpectedPart<'_>> = vec![
        (
            "DERATE-DEMO-R0603-22R",
            "resistor",
            "0603",
            r0603.clone(),
            json!({"resistanceOhm": 22, "tolerancePercent": 1, "ratedPowerW": 0.1}),
            &r_cov,
        ),
        (
            "DERATE-DEMO-R0603-100R",
            "resistor",
            "0603",
            r0603.clone(),
            json!({"resistanceOhm": 100, "tolerancePercent": 1, "ratedPowerW": 0.1}),
            &r_cov,
        ),
        (
            "DERATE-DEMO-R0603-300R",
            "resistor",
            "0603",
            r0603.clone(),
            json!({"resistanceOhm": 300, "tolerancePercent": 1, "ratedPowerW": 0.1}),
            &r_cov,
        ),
        (
            "DERATE-DEMO-R0603-1K",
            "resistor",
            "0603",
            r0603.clone(),
            json!({"resistanceOhm": 1000, "tolerancePercent": 1, "ratedPowerW": 0.1}),
            &r_cov,
        ),
        (
            "DERATE-DEMO-R0603-10K",
            "resistor",
            "0603",
            r0603.clone(),
            json!({"resistanceOhm": 10000, "tolerancePercent": 1, "ratedPowerW": 0.1}),
            &r_cov,
        ),
        (
            "DERATE-DEMO-R0603-26K1",
            "resistor",
            "0603",
            r0603.clone(),
            json!({"resistanceOhm": 26100, "tolerancePercent": 1, "ratedPowerW": 0.1}),
            &r_cov,
        ),
        (
            "DERATE-DEMO-R0603-26K7",
            "resistor",
            "0603",
            r0603.clone(),
            json!({"resistanceOhm": 26700, "tolerancePercent": 1, "ratedPowerW": 0.1}),
            &r_cov,
        ),
        (
            "DERATE-DEMO-R0805-50M",
            "resistor",
            "0805",
            r0805,
            json!({"resistanceOhm": 0.05, "tolerancePercent": 1, "ratedPowerW": 0.25}),
            &r_cov,
        ),
        (
            "DERATE-DEMO-C0603-100P",
            "mlcc",
            "0603",
            r0603.clone(),
            json!({"capacitanceF": 1e-10, "ratedVoltageV": 50, "tolerancePercent": 5, "dielectric": "C0G"}),
            &c_cov,
        ),
        (
            "DERATE-DEMO-C0603-1N",
            "mlcc",
            "0603",
            r0603.clone(),
            json!({"capacitanceF": 1e-9, "ratedVoltageV": 50, "tolerancePercent": 5, "dielectric": "C0G"}),
            &c_cov,
        ),
        (
            "DERATE-DEMO-C0603-100N",
            "mlcc",
            "0603",
            r0603.clone(),
            json!({"capacitanceF": 1e-7, "ratedVoltageV": 50, "tolerancePercent": 10, "dielectric": "X7R"}),
            &c_cov,
        ),
        (
            "DERATE-DEMO-C0603-1U",
            "mlcc",
            "0603",
            r0603,
            json!({"capacitanceF": 0.000001, "ratedVoltageV": 25, "tolerancePercent": 10, "dielectric": "X7R"}),
            &c_cov,
        ),
        (
            "DERATE-DEMO-L5030-4U7",
            "inductor",
            "5030",
            l5030.clone(),
            json!({"inductanceH": 0.0000047, "dcrOhm": 0.08, "ratedCurrentA": 1.6, "saturationCurrentA": 2.1}),
            &l_cov,
        ),
        (
            "DERATE-DEMO-L5030-10U",
            "inductor",
            "5030",
            l5030.clone(),
            json!({"inductanceH": 0.00001, "dcrOhm": 0.12, "ratedCurrentA": 1.3, "saturationCurrentA": 1.8}),
            &l_cov,
        ),
        (
            "DERATE-DEMO-L5030-15U",
            "inductor",
            "5030",
            l5030,
            json!({"inductanceH": 0.000015, "dcrOhm": 0.2, "ratedCurrentA": 1, "saturationCurrentA": 1.5}),
            &l_cov,
        ),
    ];

    let parts = source["parts"].as_array().unwrap();
    assert_eq!(parts.len(), expected_parts.len());
    for (mpn, schema_key, pkg, physical, specs, cov) in expected_parts {
        assert!(
            doc_text.contains(&format!("| {mpn} |")),
            "missing table row for {mpn}"
        );
        let row = parts.iter().find(|r| r["mpn"] == mpn).unwrap();
        assert_eq!(row["schemaKey"], schema_key, "{mpn} schemaKey");
        assert_eq!(row["status"], "verified", "{mpn} status");
        assert_eq!(row["packageCode"], pkg, "{mpn} packageCode");
        assert_eq!(row["physical"], physical, "{mpn} physical");
        assert_eq!(row["specs"], specs, "{mpn} specs");
        let evidence = row["evidence"].as_array().unwrap();
        assert_eq!(evidence.len(), 1);
        assert_eq!(evidence[0]["docId"], "reference-1000");
        assert_eq!(
            evidence[0]["locatorText"],
            format!("docs/catalog-reference-seed.md · table row {mpn}")
        );
        let covered: std::collections::BTreeSet<_> = evidence[0]["coveredFields"]
            .as_array()
            .unwrap()
            .iter()
            .map(|v| v.as_str().unwrap())
            .collect();
        let expected_cov: std::collections::BTreeSet<_> = cov.iter().copied().collect();
        assert_eq!(covered, expected_cov, "{mpn} coveredFields");
    }
}

#[test]
fn inspect_returns_manifest_and_original_counts() {
    let s = Scratch::new();
    let dest = s.file("inspection.zip");
    let row = record("EXAMPLE-A");
    let path = s.source(&source(vec![document()], vec![row]));
    let accepted = success(cli("pack", &path, Some(&dest)));
    let inspection = success(cli("inspect", &dest, None));
    assert_eq!(inspection["receipt"], accepted);
    assert_eq!(inspection["manifest"]["protocolVersion"], PROTOCOL);
    assert_eq!(
        inspection["manifest"]["files"]["parts.jsonl"]["sha256"]
            .as_str()
            .unwrap()
            .len(),
        64
    );
    let wrong = s.file("wrong.zip");
    fs::write(&wrong, "not a ZIP").unwrap();
    failure("inspect invalid package", cli("inspect", &wrong, None));
}

#[test]
fn diff_returns_sorted_changes_and_preserves_archive_identity_conflicts() {
    let s = Scratch::new();
    let before = s.file("before.zip");
    let after = s.file("after.zip");
    let doc = document();
    let first = source(
        vec![doc.clone()],
        vec![record("D"), record("B"), record("C")],
    );
    success(cli("pack", &s.source(&first), Some(&before)));
    let mut row = record("B");
    row["schemaKey"] = json!("resistor");
    let mut next_doc = doc;
    next_doc["title"] = json!("Synthetic description");
    let next = source(vec![next_doc], vec![record("Z"), record("A"), row]);
    success(cli("pack", &s.source(&next), Some(&after)));
    let diff = success(cli("diff", &before, Some(&after)));
    assert_eq!(diff["samePackage"], true);
    assert_eq!(diff["sameArchive"], false);
    assert_eq!(diff["versionIdentityConflict"], true);
    assert_eq!(
        diff["partChanges"]["added"],
        json!(["samsung:A", "samsung:Z"])
    );
    assert_eq!(
        diff["partChanges"]["removed"],
        json!(["samsung:C", "samsung:D"])
    );
    assert_eq!(diff["partChanges"]["changed"], json!(["samsung:B"]));
    assert_eq!(diff["documentChanges"]["changed"], json!(["doc-1"]));
    assert_eq!(diff["schemaConflicts"], json!(["samsung:B"]));
    let identical = success(cli("diff", &before, Some(&before)));
    assert_eq!(identical["sameArchive"], true);
    assert_eq!(identical["versionIdentityConflict"], false);
    assert_eq!(
        identical["partChanges"],
        json!({"added":[],"removed":[],"changed":[]})
    );
    assert_eq!(
        identical["documentChanges"],
        json!({"added":[],"removed":[],"changed":[]})
    );
    let invalid = s.file("invalid.zip");
    fs::write(&invalid, "invalid archive").unwrap();
    failure("diff invalid package", cli("diff", &before, Some(&invalid)));
}

#[test]
fn unpack_preserves_original_member_bytes_and_does_not_reuse_a_destination() {
    let s = Scratch::new();
    let input = s.file("archive.zip");
    let dest = s.file("unpacked");
    let rows = format!("{MINIMAL_PART}\r\n");
    let docs = b"";
    let manifest = manifest(docs, rows.as_bytes());
    write_archive(&input, &manifest, docs, rows.as_bytes());
    let initial = fs::read(&input).unwrap();
    let actual = success(cli("unpack", &input, Some(&dest)));
    assert_eq!(actual, success(cli("validate", &input, None)));
    let mut archive = ZipArchive::new(fs::File::open(&input).unwrap()).unwrap();
    for member in ["manifest.json", "documents.jsonl", "parts.jsonl"] {
        let mut original = Vec::new();
        archive
            .by_name(member)
            .unwrap()
            .read_to_end(&mut original)
            .unwrap();
        assert_eq!(fs::read(dest.join(member)).unwrap(), original, "{member}");
    }
    let existing = dest.join("keep.txt");
    fs::write(&existing, "owner data").unwrap();
    assert!(
        failure("unpack existing", cli("unpack", &input, Some(&dest))).contains("output-exists")
    );
    assert_eq!(fs::read_to_string(existing).unwrap(), "owner data");
    assert_eq!(fs::read(&input).unwrap(), initial);
    assert_eq!(fs::read_dir(dest).unwrap().count(), 4);
}

#[test]
fn unpack_failure_does_not_create_destination_or_leave_scratch() {
    let s = Scratch::new();
    let archive = s.file("invalid.zip");
    let dest = s.file("output");
    fs::write(&archive, "not a ZIP").unwrap();
    failure(
        "unpack invalid archive",
        cli("unpack", &archive, Some(&dest)),
    );
    assert!(!dest.exists());
    assert_eq!(fs::read_dir(&s.0).unwrap().count(), 1);
}

#[test]
fn unpack_rejects_a_linked_parent_directory() {
    let s = Scratch::new();
    let real = s.file("real");
    let link = s.file("link");
    fs::create_dir(&real).unwrap();
    #[cfg(unix)]
    std::os::unix::fs::symlink(&real, &link).unwrap();
    // Directory junctions exercise the reparse guard without requiring Developer Mode.
    #[cfg(windows)]
    assert!(Command::new("cmd.exe")
        .current_dir(&s.0)
        .args(["/d", "/c", "mklink", "/J", "link", "real"])
        .output()
        .unwrap()
        .status
        .success());
    let input = s.file("archive.zip");
    let rows = format!("{MINIMAL_PART}\r\n");
    let docs = b"";
    let manifest = manifest(docs, rows.as_bytes());
    write_archive(&input, &manifest, docs, rows.as_bytes());
    let dest = link.join("unpacked");
    let error = failure("unpack linked ancestor", cli("unpack", &input, Some(&dest)));
    assert!(error.contains("output-path-invalid"), "{error}");
    assert!(!real.join("unpacked").exists());
    assert_eq!(fs::read_dir(&real).unwrap().count(), 0);
}

#[cfg(not(feature = "desktop"))]
#[test]
fn local_queries_require_desktop_without_opening_profiles() {
    let scratch = Scratch::new();
    let missing = scratch.file("not-created");
    for command in ["query", "summary", "lookup", "batch"] {
        let out = Command::new(env!("CARGO_BIN_EXE_derate-catalog"))
            .arg(command)
            .arg(&missing)
            .output()
            .unwrap();
        assert!(!out.status.success());
        assert!(String::from_utf8_lossy(&out.stderr).starts_with("query-unavailable"));
        assert!(out.stdout.is_empty());
        assert!(!missing.exists());
    }
}
