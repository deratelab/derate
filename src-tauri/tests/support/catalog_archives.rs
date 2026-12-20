//! Shared headless in-memory Catalog archive builders for positive controls and rejection tests.
//! Has zero desktop/Tauri/SQLite dependencies so both library unit tests and headless CLI tests
//! execute against identical archive bytes without checked-in legacy ZIP fixtures.

use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::io::{Cursor, Write};
use zip::{write::SimpleFileOptions, CompressionMethod, ZipWriter};

const DEFAULT_STAMP: &str = "2024-12-01T00:00:00Z";
const DEFAULT_PART: &str =
    r#"{"mfr":"samsung","mpn":"EXAMPLE-A","schemaKey":"mlcc","status":"draft"}"#;

fn sha256_hex(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}

fn write_zip_bytes(entries: &[(&str, &[u8])]) -> Vec<u8> {
    let mut writer = ZipWriter::new(Cursor::new(Vec::new()));
    let options = SimpleFileOptions::default().compression_method(CompressionMethod::Stored);
    for (name, body) in entries {
        writer.start_file(*name, options).unwrap();
        writer.write_all(body).unwrap();
    }
    writer.finish().unwrap().into_inner()
}

fn canonical_manifest(
    protocol: &str,
    package_id: &str,
    version: &str,
    generated_at: &str,
    docs: &[u8],
    parts: &[u8],
) -> Value {
    json!({
        "protocolVersion": protocol,
        "packageId": package_id,
        "version": version,
        "generatedAt": generated_at,
        "files": {
            "documents.jsonl": { "sha256": sha256_hex(docs), "byteLength": docs.len() },
            "parts.jsonl": { "sha256": sha256_hex(parts), "byteLength": parts.len() }
        }
    })
}

/// Isomorphic valid Catalog 1.0 archive used as the positive control alongside counterexamples.
pub fn valid_minimal_v1(package_id: &str, version: &str, generated_at: &str) -> Vec<u8> {
    let docs = b"";
    let parts = format!("{DEFAULT_PART}\n").into_bytes();
    let manifest = canonical_manifest(
        "derate.catalog/1.0",
        package_id,
        version,
        generated_at,
        docs,
        &parts,
    );
    let manifest_bytes = serde_json::to_vec(&manifest).unwrap();
    write_zip_bytes(&[
        ("manifest.json", &manifest_bytes),
        ("documents.jsonl", docs),
        ("parts.jsonl", &parts),
    ])
}

/// Digest-consistent retired two-file `partbench.lite/2.0` archive (`manifest.json` + `parts.json`).
pub fn legacy_lite_v2_archive() -> Vec<u8> {
    let parts = json!([
        {
            "id": 1001,
            "manufacturerId": 42,
            "manufacturerName": "Synthetic Vendor",
            "mpn": "LEGACY-R0603-10K",
            "schemaKey": "resistor",
            "status": "draft",
            "physical": {},
            "categoryId": 1,
            "categoryName": "resistor",
            "documents": [],
            "evidence": [],
            "packageCode": "0603",
            "specs": { "resistanceOhm": 10000, "tolerancePercent": 1, "ratedPowerW": 0.1 }
        }
    ]);
    let parts_json = serde_json::to_vec(&parts).unwrap();
    let manifest = serde_json::to_vec(&json!({
        "protocolVersion": "partbench.lite/2.0",
        "formatVersion": 2,
        "version": "legacy-synthetic-20241201",
        "generatedAt": DEFAULT_STAMP,
        "partCount": 1,
        "files": {"parts.json": {
            "byteLength": parts_json.len(),
            "sha256": sha256_hex(&parts_json)
        }},
        "coverageSummary": {
            "partCount": 1,
            "manufacturers": [{"id": 42, "name": "Synthetic Vendor", "partCount": 1}],
            "categories": [{"id": 1, "name": "resistor", "partCount": 1}]
        },
        "partSnapshots": [{
            "id": 1001, "mpn": parts[0]["mpn"], "physical": {}, "specs": parts[0]["specs"]
        }],
        "changeSummary": null
    }))
    .unwrap();
    write_zip_bytes(&[("manifest.json", &manifest), ("parts.json", &parts_json)])
}

/// Digest-consistent 3-file archive whose only defect is an unknown or retired protocol version.
pub fn unknown_protocol_archive(protocol: &str) -> Vec<u8> {
    let docs = b"";
    let parts = format!("{DEFAULT_PART}\n").into_bytes();
    let manifest = serde_json::to_vec(&canonical_manifest(
        protocol,
        "counterexample",
        "v1",
        DEFAULT_STAMP,
        docs,
        &parts,
    ))
    .unwrap();
    write_zip_bytes(&[
        ("manifest.json", &manifest),
        ("documents.jsonl", docs),
        ("parts.jsonl", &parts),
    ])
}

/// Digest-consistent `derate.catalog/1.0` archive smuggling legacy manifest fields (`formatVersion`).
pub fn spoofed_v1_with_legacy_fields() -> Vec<u8> {
    let docs = b"";
    let parts = format!("{DEFAULT_PART}\n").into_bytes();
    let mut manifest = canonical_manifest(
        "derate.catalog/1.0",
        "counterexample",
        "v1",
        DEFAULT_STAMP,
        docs,
        &parts,
    );
    manifest["formatVersion"] = json!(2);
    let manifest_bytes = serde_json::to_vec(&manifest).unwrap();
    write_zip_bytes(&[
        ("manifest.json", &manifest_bytes),
        ("documents.jsonl", docs),
        ("parts.jsonl", &parts),
    ])
}

/// Valid 3-file `derate.catalog/1.0` members plus an extra legacy `parts.json` member.
pub fn mixed_member_archive() -> Vec<u8> {
    let docs = b"";
    let parts = format!("{DEFAULT_PART}\n").into_bytes();
    let manifest = serde_json::to_vec(&canonical_manifest(
        "derate.catalog/1.0",
        "counterexample",
        "v1",
        DEFAULT_STAMP,
        docs,
        &parts,
    ))
    .unwrap();
    write_zip_bytes(&[
        ("manifest.json", &manifest),
        ("documents.jsonl", docs),
        ("parts.jsonl", &parts),
        ("parts.json", b"[]"),
    ])
}

/// Archive missing the required `documents.jsonl` member.
pub fn missing_documents_member_archive() -> Vec<u8> {
    let docs = b"";
    let parts = format!("{DEFAULT_PART}\n").into_bytes();
    let manifest = serde_json::to_vec(&canonical_manifest(
        "derate.catalog/1.0",
        "counterexample",
        "v1",
        DEFAULT_STAMP,
        docs,
        &parts,
    ))
    .unwrap();
    write_zip_bytes(&[("manifest.json", &manifest), ("parts.jsonl", &parts)])
}

/// Archive containing duplicate `parts.jsonl` ZIP entries.
/// `zip::ZipWriter` refuses writing duplicate names directly, so we write a same-length
/// placeholder (`parts.jsonX`) and patch both local and central headers to `parts.jsonl`.
pub fn duplicate_member_name_archive() -> Vec<u8> {
    let docs = b"";
    let parts = format!("{DEFAULT_PART}\n").into_bytes();
    let manifest = serde_json::to_vec(&canonical_manifest(
        "derate.catalog/1.0",
        "counterexample",
        "v1",
        DEFAULT_STAMP,
        docs,
        &parts,
    ))
    .unwrap();
    let mut bytes = write_zip_bytes(&[
        ("manifest.json", &manifest),
        ("documents.jsonl", docs),
        ("parts.jsonl", &parts),
        ("parts.jsonX", &parts),
    ]);
    let needle = b"parts.jsonX";
    let mut patched = 0usize;
    for i in 0..=bytes.len().saturating_sub(needle.len()) {
        if &bytes[i..i + needle.len()] == needle {
            bytes[i + needle.len() - 1] = b'l';
            patched += 1;
        }
    }
    assert_eq!(
        patched, 2,
        "expected local and central headers to be patched"
    );
    bytes
}

/// 3-file archive whose `parts.jsonl` content does not match the manifest SHA-256.
pub fn digest_mismatch_archive() -> Vec<u8> {
    let docs = b"";
    let expected_parts = format!("{DEFAULT_PART}\n").into_bytes();
    let tampered_parts =
        b"{\"mfr\":\"samsung\",\"mpn\":\"EXAMPLE-B\",\"schemaKey\":\"mlcc\",\"status\":\"draft\"}\n";
    let manifest = serde_json::to_vec(&canonical_manifest(
        "derate.catalog/1.0",
        "counterexample",
        "v1",
        DEFAULT_STAMP,
        docs,
        &expected_parts,
    ))
    .unwrap();
    write_zip_bytes(&[
        ("manifest.json", &manifest),
        ("documents.jsonl", docs),
        ("parts.jsonl", tampered_parts),
    ])
}

/// Truncated ZIP container derived from a valid Catalog 1.0 archive.
pub fn truncated_zip_archive() -> Vec<u8> {
    let mut bytes = valid_minimal_v1("counterexample", "v1", DEFAULT_STAMP);
    bytes.truncate(bytes.len() / 2);
    bytes
}

/// Archive containing a non-root / path-traversal ZIP entry alongside valid members.
pub fn path_traversal_archive() -> Vec<u8> {
    let docs = b"";
    let parts = format!("{DEFAULT_PART}\n").into_bytes();
    let manifest = serde_json::to_vec(&canonical_manifest(
        "derate.catalog/1.0",
        "counterexample",
        "v1",
        DEFAULT_STAMP,
        docs,
        &parts,
    ))
    .unwrap();
    write_zip_bytes(&[
        ("manifest.json", &manifest),
        ("documents.jsonl", docs),
        ("parts.jsonl", &parts),
        ("../escape.json", b"{}"),
    ])
}

/// Digest-consistent 3-file archive whose single JSONL row exceeds the 64 KiB line limit.
pub fn oversized_line_archive() -> Vec<u8> {
    let docs = b"";
    let padding = "x".repeat(65 * 1024);
    let part = json!({
        "mfr": "samsung",
        "mpn": "OVERSIZED-LINE",
        "schemaKey": "mlcc",
        "status": "draft",
        "specsSummary": padding
    });
    let mut parts = serde_json::to_vec(&part).unwrap();
    parts.push(b'\n');
    let manifest = serde_json::to_vec(&canonical_manifest(
        "derate.catalog/1.0",
        "counterexample",
        "v1",
        DEFAULT_STAMP,
        docs,
        &parts,
    ))
    .unwrap();
    write_zip_bytes(&[
        ("manifest.json", &manifest),
        ("documents.jsonl", docs),
        ("parts.jsonl", &parts),
    ])
}

/// Complete counterexample table shared across desktop preview, store, and headless CLI tests.
pub fn all_rejection_counterexamples() -> Vec<(&'static str, Vec<u8>)> {
    vec![
        ("legacy-lite-v2", legacy_lite_v2_archive()),
        (
            "legacy-protocol-2.0",
            unknown_protocol_archive("partbench.lite/2.0"),
        ),
        (
            "unknown-protocol-99",
            unknown_protocol_archive("derate.catalog/99.0"),
        ),
        (
            "legacy-protocol-1.0",
            unknown_protocol_archive("partbench.lite/1.0"),
        ),
        (
            "unknown-partbench-2.0",
            unknown_protocol_archive("partbench.catalog/2.0"),
        ),
        ("spoofed-v1-format-version", spoofed_v1_with_legacy_fields()),
        ("mixed-parts-json", mixed_member_archive()),
        (
            "missing-documents-jsonl",
            missing_documents_member_archive(),
        ),
        ("duplicate-parts-jsonl", duplicate_member_name_archive()),
        ("parts-digest-mismatch", digest_mismatch_archive()),
        ("truncated-zip", truncated_zip_archive()),
        ("path-traversal-member", path_traversal_archive()),
        ("oversized-jsonl-row", oversized_line_archive()),
    ]
}
