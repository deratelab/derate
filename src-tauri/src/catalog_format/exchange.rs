//! Catalog 1.0 exchange codec. Does not open the active catalog or grant source trust.
use super::{
    error::{CatalogError, Result},
    package::{self, Parameter},
};
use serde::{
    de::{self, MapAccess, SeqAccess, Visitor},
    Deserialize, Deserializer, Serialize,
};
use serde_json::{Map, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::{HashMap, HashSet},
    fmt,
    io::{self, BufRead, BufReader, Read, Seek, SeekFrom, Write},
    time::Duration,
};
use zip::{write::SimpleFileOptions, CompressionMethod, ZipArchive, ZipWriter};

use super::zip_safety;

#[path = "exchange_zip.rs"]
mod container;

#[path = "exchange_tools.rs"]
mod tools;
pub use tools::{copy_validated_members, diff, inspect, Changes, Comparison, Inspection};

pub(super) const PROTOCOL: &str = "derate.catalog/1.0";
const MANIFEST: &str = "manifest.json";
const DOCUMENTS: &str = "documents.jsonl";
const PARTS: &str = "parts.jsonl";
pub const ARCHIVE_BYTES: u64 = 64 << 20;
const MANIFEST_BYTES: u64 = 64 << 10;
const TOTAL_BYTES: u64 = 128 << 20;
const DOCUMENT_BYTES: u64 = 32 << 20;
const DOCUMENTS_MAX: usize = 10_000;
const DOCUMENT_MEMORY: usize = 16 << 20;
const PART_INDEX_MEMORY: usize = 32 << 20;
const LINE_BYTES: usize = 64 << 10;
const RATIO: u64 = 1000;
const META: &[&str] = &[
    "manufacturerName",
    "series",
    "seriesName",
    "packageCode",
    "packingCode",
    "qualificationGrade",
    "rohsStatus",
    "reachStatus",
    "mslLevel",
    "spq",
    "specsSummary",
    "displayFields",
    "lifecycleStatus",
];
const MANIFEST_META: &[&str] = &["note", "license", "homepage", "extensions"];
const DOC_META: &[&str] = &[
    "title",
    "sourceUrl",
    "docNo",
    "revision",
    "docType",
    "extensions",
];

fn invalid(message: impl Into<String>) -> CatalogError {
    CatalogError::new("package-invalid", message)
}
fn limit(message: impl Into<String>) -> CatalogError {
    CatalogError::new("package-limit", message)
}
fn at(error: CatalogError, member: &'static str, row: usize) -> CatalogError {
    error.located(member, Some(row))
}
fn zip_error(error: zip::result::ZipError) -> CatalogError {
    invalid(format!("ZIP: {error}"))
}
type Fields = Map<String, Value>;

// serde_json's ordinary Value decoder overwrites duplicate map keys. Retain its
// recursion limit, but reject duplicates at every depth before making a Value.
struct Unique(Value);
impl<'de> Deserialize<'de> for Unique {
    fn deserialize<D: Deserializer<'de>>(d: D) -> std::result::Result<Self, D::Error> {
        struct Json;
        impl<'de> Visitor<'de> for Json {
            type Value = Unique;
            fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
                f.write_str("a JSON value")
            }
            fn visit_unit<E: de::Error>(self) -> std::result::Result<Unique, E> {
                Ok(Unique(Value::Null))
            }
            fn visit_bool<E: de::Error>(self, v: bool) -> std::result::Result<Unique, E> {
                Ok(Unique(v.into()))
            }
            fn visit_i64<E: de::Error>(self, v: i64) -> std::result::Result<Unique, E> {
                Ok(Unique(v.into()))
            }
            fn visit_u64<E: de::Error>(self, v: u64) -> std::result::Result<Unique, E> {
                Ok(Unique(v.into()))
            }
            fn visit_f64<E: de::Error>(self, v: f64) -> std::result::Result<Unique, E> {
                Ok(Unique(v.into()))
            }
            fn visit_str<E: de::Error>(self, v: &str) -> std::result::Result<Unique, E> {
                Ok(Unique(v.into()))
            }
            fn visit_string<E: de::Error>(self, v: String) -> std::result::Result<Unique, E> {
                Ok(Unique(v.into()))
            }
            fn visit_seq<A: SeqAccess<'de>>(
                self,
                mut a: A,
            ) -> std::result::Result<Unique, A::Error> {
                let mut values = Vec::new();
                while let Some(Unique(value)) = a.next_element()? {
                    values.push(value);
                }
                Ok(Unique(Value::Array(values)))
            }
            fn visit_map<A: MapAccess<'de>>(
                self,
                mut a: A,
            ) -> std::result::Result<Unique, A::Error> {
                let mut map = Map::new();
                while let Some((key, Unique(value))) = a.next_entry::<String, Unique>()? {
                    if map.contains_key(&key) {
                        return Err(de::Error::custom(format!("duplicate JSON key {key}")));
                    }
                    map.insert(key, value);
                }
                Ok(Unique(Value::Object(map)))
            }
        }
        d.deserialize_any(Json)
    }
}

fn object(value: &Value) -> Result<&Fields> {
    value
        .as_object()
        .ok_or_else(|| invalid("expected JSON object"))
}
fn keys(map: &Fields, required: &[&str], optional: &[&str]) -> Result<()> {
    for key in map.keys() {
        if !required.contains(&key.as_str()) && !optional.contains(&key.as_str()) {
            return Err(invalid(format!("unknown field {key}")));
        }
    }
    for key in required {
        if map.get(*key).is_none_or(Value::is_null) {
            return Err(invalid(format!("{key} is required and must not be null")));
        }
    }
    Ok(())
}
fn field<'a>(map: &'a Fields, key: &str, max: usize) -> Result<&'a str> {
    map.get(key)
        .and_then(Value::as_str)
        .filter(|s| !s.trim().is_empty() && s.len() <= max && !s.chars().any(char::is_control))
        .ok_or_else(|| {
            invalid(format!(
                "{key} must be nonempty text of at most {max} bytes"
            ))
        })
}
pub(crate) fn slug(value: &str) -> bool {
    value.len() <= 64
        && value
            .as_bytes()
            .first()
            .is_some_and(u8::is_ascii_alphanumeric)
        && value
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b"._-".contains(&b))
}
fn digest(value: &str) -> bool {
    value.len() == 64 && value.bytes().all(|b| b.is_ascii_hexdigit())
}
fn extension(value: &Value, depth: usize) -> Result<()> {
    if depth > 4 {
        return Err(invalid("extensions nesting exceeds depth 4"));
    }
    match value {
        Value::Object(map) => {
            for (key, value) in map {
                if matches!(key.as_str(), "filePath" | "file_path") {
                    return Err(invalid("private field in extensions"));
                }
                extension(value, depth + 1)?;
            }
        }
        Value::Array(values) => {
            for value in values {
                extension(value, depth + 1)?;
            }
        }
        _ => (),
    }
    Ok(())
}
fn optional_text(map: &Fields, fields: &[&str]) -> Result<()> {
    for key in fields {
        if let Some(value) = map.get(*key).filter(|v| !v.is_null()) {
            if *key == "extensions" {
                object(value)?;
                extension(value, 0)?;
                if serde_json::to_vec(value)?.len() > 4096 {
                    return Err(limit("extensions exceed 4096 bytes"));
                }
            } else if value.as_str().is_none_or(|v| v.len() > 4096) {
                return Err(invalid(format!("{key} must be text")));
            }
        }
    }
    Ok(())
}

fn utc(value: &str) -> Result<i128> {
    let canonical = package::timestamp_order(value)?;
    let b = canonical.as_bytes();
    if ![
        &b[..4],
        &b[5..7],
        &b[8..10],
        &b[11..13],
        &b[14..16],
        &b[17..19],
    ]
    .into_iter()
    .flatten()
    .all(u8::is_ascii_digit)
    {
        return Err(invalid("timestamp components must be ASCII digits"));
    }
    let n = |start, end| canonical[start..end].parse::<i128>().unwrap();
    let (y, m, d) = (n(0, 4), n(5, 7), n(8, 10));
    let elapsed_years = y - 1;
    let months = [0, 31, 59, 90, 120, 151, 181, 212, 243, 273, 304, 334];
    let leap = y % 4 == 0 && (y % 100 != 0 || y % 400 == 0);
    let days = 365 * elapsed_years + elapsed_years / 4 - elapsed_years / 100
        + elapsed_years / 400
        + months[(m - 1) as usize]
        + i128::from(m > 2 && leap)
        + d
        - 1
        - 719_162;
    Ok((((days * 24 + n(11, 13)) * 60 + n(14, 16)) * 60 + n(17, 19)) * 1_000_000_000 + n(20, 29))
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Member {
    byte_length: u64,
    sha256: String,
}
fn header(map: &Fields, now: Duration, extra: &[&str]) -> Result<()> {
    let mut required = vec!["protocolVersion", "packageId", "version", "generatedAt"];
    required.extend(extra);
    keys(map, &required, MANIFEST_META)?;
    if field(map, "protocolVersion", 64)? != PROTOCOL {
        return Err(invalid(
            "unsupported protocolVersion (expected derate.catalog/1.0)",
        ));
    }
    if !slug(field(map, "packageId", 64)?) || !package::valid_version(field(map, "version", 100)?) {
        return Err(invalid("invalid packageId or version"));
    }
    optional_text(map, MANIFEST_META)?;
    check_clock(field(map, "generatedAt", 30)?, now)
}

pub(crate) fn check_clock(generated_at: &str, now: Duration) -> Result<()> {
    let latest = now
        .checked_add(Duration::from_secs(24 * 3600))
        .ok_or_else(|| invalid("clock out of range"))?;
    if utc(generated_at)? > latest.as_nanos() as i128 {
        return Err(CatalogError::new(
            "catalog-generated-in-future",
            "generatedAt is more than 24 hours in the future; check clock",
        )
        .located(MANIFEST, None));
    }
    Ok(())
}

fn document(row: &Value) -> Result<(&str, &str)> {
    let map = object(row)?;
    keys(map, &["id", "mfr", "fileSha256"], DOC_META)?;
    let id = field(map, "id", 128)?;
    let mfr = field(map, "mfr", 64)?;
    if id != id.trim() || !slug(mfr) || !digest(field(map, "fileSha256", 64)?) {
        return Err(invalid("invalid id, mfr or fileSha256"));
    }
    optional_text(map, DOC_META)?;
    Ok((id, mfr))
}

fn specs(
    map: &Fields,
    definitions: Option<&Vec<Parameter>>,
    verified: bool,
) -> Result<HashSet<String>> {
    let mut filled = HashSet::new();
    for section in ["physical", "specs"] {
        let Some(data) = map.get(section) else {
            continue;
        };
        for (key, value) in object(data)? {
            if section == "specs" && key == "customParams" {
                let list = value
                    .as_array()
                    .ok_or_else(|| invalid("specs.customParams must be an array"))?;
                for item in list {
                    let item = object(item)?;
                    keys(item, &["key", "label", "value"], &["unit"])?;
                    let key = field(item, "key", 256)?;
                    field(item, "label", 4096)?;
                    field(item, "value", 4096)?;
                    if item.get("unit").is_some_and(|v| !v.is_string())
                        || !filled.insert(format!("specs.customParams.{key}"))
                    {
                        return Err(invalid("duplicate custom parameter key or invalid unit"));
                    }
                }
                continue;
            }
            let path = format!("{section}.{key}");
            let parameter = definitions
                .and_then(|fields| fields.iter().find(|p| p.key == path))
                .ok_or_else(|| invalid(format!("unknown parameter {path}")))?;
            parameter.validate(value)?;
            filled.insert(path);
        }
    }
    if let (Some(a), Some(b)) = (
        map.get("physical")
            .and_then(|v| v["operatingMinC"].as_f64()),
        map.get("physical")
            .and_then(|v| v["operatingMaxC"].as_f64()),
    ) {
        if a > b {
            return Err(invalid("operating temperature range reversed"));
        }
    }
    if verified {
        for p in definitions.into_iter().flatten().filter(|p| p.required) {
            if !filled.contains(&p.key) {
                return Err(invalid(format!("verified record missing {}", p.key)));
            }
        }
    }
    Ok(filled)
}

fn part<'a>(
    row: &'a Value,
    docs: &HashMap<String, String>,
    definitions: &HashMap<String, Vec<Parameter>>,
) -> Result<(String, &'a str)> {
    let map = object(row)?;
    let required = ["mfr", "mpn", "schemaKey", "status"];
    let status = field(map, "status", 16)?;
    let verified = status == "verified";
    if status == "tombstone" {
        keys(map, &required, &[])?;
    } else if matches!(status, "verified" | "draft") {
        let mut optional = META.to_vec();
        optional.extend(["physical", "specs", "verification", "evidence"]);
        keys(map, &required, &optional)?;
    } else {
        return Err(invalid("unknown status"));
    }
    let mfr = field(map, "mfr", 64)?;
    let mpn = field(map, "mpn", 1020)?.trim();
    let schema = field(map, "schemaKey", 16)?;
    if !slug(mfr)
        || mpn.chars().count() > 255
        || !matches!(
            schema,
            "resistor" | "mlcc" | "inductor" | "mcu" | "dcdc" | "ldo" | "charger"
        )
    {
        return Err(invalid("invalid mfr, mpn or schemaKey"));
    }
    for &key in META {
        if let Some(value) = map.get(key).filter(|v| !v.is_null()) {
            match key {
                "displayFields" => {
                    let values = value
                        .as_array()
                        .ok_or_else(|| invalid("displayFields must be an array"))?;
                    let mut seen = HashSet::new();
                    if values.len() > 10
                        || !values.iter().all(|v| {
                            v.as_str()
                                .is_some_and(|s| package::check_path(s).is_ok() && seen.insert(s))
                        })
                    {
                        return Err(invalid(
                            "displayFields must be valid, unique and at most 10",
                        ));
                    }
                }
                "spq" => {
                    if !value
                        .as_u64()
                        .is_some_and(|n| n > 0 && n <= i32::MAX as u64)
                    {
                        return Err(invalid("spq must be a positive integer"));
                    }
                }
                _ => {
                    let v = field(map, key, 4096)?;
                    if key == "lifecycleStatus"
                        && !matches!(v, "unknown" | "active" | "nrnd" | "eol" | "obsolete")
                    {
                        return Err(invalid("unknown lifecycleStatus"));
                    }
                    if key == "qualificationGrade"
                        && !matches!(
                            v,
                            "AEC-Q100"
                                | "AEC-Q200"
                                | "AEC-Q101"
                                | "industrial"
                                | "commercial"
                                | "unknown"
                        )
                    {
                        return Err(invalid("unknown qualificationGrade"));
                    }
                }
            }
        }
    }
    let fields = specs(map, definitions.get(schema), verified)?;
    let mut covered = HashSet::new();
    if let Some(value) = map.get("verification") {
        let meta = object(value)?;
        keys(meta, &["verifiedAt", "verifiedBy"], &[])?;
        utc(field(meta, "verifiedAt", 30)?)?;
        field(meta, "verifiedBy", 4096)?;
    } else if verified {
        return Err(invalid("verified record needs verification"));
    }
    if let Some(value) = map.get("evidence") {
        let rows = value
            .as_array()
            .ok_or_else(|| invalid("evidence must be an array"))?;
        if verified && rows.is_empty() {
            return Err(invalid("verified record needs evidence"));
        }
        for row in rows {
            let proof = object(row)?;
            keys(
                proof,
                &[
                    "docId",
                    "pageNo",
                    "locatorText",
                    "coveredFields",
                    "needsRecheck",
                ],
                &[],
            )?;
            let id = field(proof, "docId", 128)?;
            if docs.get(id).is_none_or(|owner| owner != mfr) {
                return Err(CatalogError::new(
                    "catalog-evidence-document-conflict",
                    "evidence.docId has missing document or mismatched manufacturer",
                ));
            }
            if !proof["pageNo"]
                .as_u64()
                .is_some_and(|n| n > 0 && n <= i32::MAX as u64)
            {
                return Err(invalid("evidence.pageNo must be a positive integer"));
            }
            field(proof, "locatorText", 4096)?;
            let recheck = proof["needsRecheck"]
                .as_bool()
                .ok_or_else(|| invalid("evidence.needsRecheck must be boolean"))?;
            let names = proof["coveredFields"]
                .as_array()
                .ok_or_else(|| invalid("evidence.coveredFields must be an array"))?;
            let mut seen = HashSet::new();
            for item in names {
                let path = item
                    .as_str()
                    .ok_or_else(|| invalid("invalid evidence.coveredFields path"))?;
                if !fields.contains(path) || !seen.insert(path) {
                    return Err(invalid(format!("unknown or repeated evidence path {path}")));
                }
                if !recheck {
                    covered.insert(path);
                }
            }
        }
    } else if verified {
        return Err(invalid("verified record needs evidence"));
    }
    if verified {
        if let Some(field) = fields.iter().find(|p| !covered.contains(p.as_str())) {
            return Err(invalid(format!("missing valid evidence for {field}")));
        }
    }
    Ok((format!("{mfr}:{mpn}"), status))
}

#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Receipt {
    pub(crate) archive_sha256: String,
    pub(crate) package_id: String,
    pub(crate) version: String,
    pub(crate) generated_at: String,
    document_count: usize,
    pub(crate) part_count: usize,
    draft_count: usize,
    verified_count: usize,
    tombstone_count: usize,
    #[serde(skip)]
    pub(crate) manifest: Value,
}

fn bytes_hash(reader: &mut (impl Read + Seek), len: u64) -> Result<String> {
    reader.seek(SeekFrom::Start(0))?;
    let mut hash = Sha256::new();
    if io::copy(&mut reader.take(ARCHIVE_BYTES + 1), &mut hash)? != len {
        return Err(invalid("archive length changed during validation"));
    }
    Ok(format!("{:x}", hash.finalize()))
}

fn member_limits(
    zip: &mut ZipArchive<impl Read + Seek>,
    name: &str,
    max: u64,
) -> Result<(u64, u64)> {
    let member = zip.by_name(name).map_err(zip_error)?;
    let compressed = member.compressed_size();
    let size = member.size();
    if size > max || size > compressed.saturating_mul(RATIO) {
        return Err(limit(format!(
            "{name} exceeds member size or compression ratio"
        )));
    }
    Ok((size, max.min(compressed.saturating_mul(RATIO))))
}

// Read at most one physical line (+ CRLF) at a time. Actual decompressed bytes
// are measured and hashed before trimming the record delimiter.
fn jsonl(
    reader: impl Read,
    name: &'static str,
    max: u64,
    expected: &Member,
    actual: &mut u64,
    mut visit: impl FnMut(&Value) -> Result<()>,
) -> Result<usize> {
    let mut reader = BufReader::new(reader);
    let mut line = Vec::with_capacity(LINE_BYTES + 2);
    let mut hash = Sha256::new();
    let mut bytes = 0u64;
    let mut rows = 0;
    loop {
        line.clear();
        (&mut reader)
            .take((LINE_BYTES + 2) as u64)
            .read_until(b'\n', &mut line)
            .map_err(|e| at(invalid(format!("read or CRC error: {e}")), name, rows + 1))?;
        if line.is_empty() {
            break;
        }
        rows += 1;
        bytes += line.len() as u64;
        *actual += line.len() as u64;
        if bytes > max || *actual > TOTAL_BYTES {
            return Err(at(
                limit("actual decompressed byte or compression ratio budget exceeded"),
                name,
                rows,
            ));
        }
        if bytes > expected.byte_length {
            return Err(at(invalid("byteLength does not match member"), name, rows));
        }
        hash.update(&line);
        let body = if let Some(body) = line.strip_suffix(b"\n") {
            body.strip_suffix(b"\r").unwrap_or(body)
        } else {
            if line.ends_with(b"\r") {
                return Err(at(
                    invalid("bare CR is not a JSONL line terminator"),
                    name,
                    rows,
                ));
            }
            &line
        };
        if body.len() > LINE_BYTES {
            return Err(at(limit("JSONL line exceeds 64 KiB"), name, rows));
        }
        if body.is_empty() || body.starts_with(&[0xef, 0xbb, 0xbf]) {
            return Err(at(invalid("empty JSONL line or UTF-8 BOM"), name, rows));
        }
        let Unique(value) =
            serde_json::from_slice::<Unique>(body).map_err(|err| at(err.into(), name, rows))?;
        visit(&value).map_err(|err| at(err, name, rows))?;
    }
    if bytes != expected.byte_length
        || !format!("{:x}", hash.finalize()).eq_ignore_ascii_case(&expected.sha256)
    {
        return Err(invalid(format!("{name} byteLength or SHA-256 mismatch")));
    }
    Ok(rows)
}

struct Budget {
    used: usize,
    max: usize,
}
impl Budget {
    fn charge(&mut self, n: usize, what: &str) -> Result<()> {
        if n > self.max - self.used {
            return Err(limit(format!("{what} memory budget exceeded")));
        }
        self.used += n;
        Ok(())
    }
}

pub fn validate(reader: &mut (impl Read + Seek), now: Duration) -> Result<Receipt> {
    visit(reader, now, |_| Ok(()), |_, _| Ok(()))
}

/// Callbacks are provisional: the caller must isolate staged rows and
/// discard them on any error (including the final archive hash check).
pub(crate) fn visit(
    reader: &mut (impl Read + Seek),
    now: Duration,
    mut on_document: impl FnMut(&Value) -> Result<()>,
    mut on_part: impl FnMut(&str, &Value) -> Result<()>,
) -> Result<Receipt> {
    let len = reader.seek(SeekFrom::End(0))?;
    if len > ARCHIVE_BYTES {
        return Err(limit("archive exceeds 64 MiB"));
    }
    let archive_sha256 = bytes_hash(reader, len)?;
    container::check(reader, len)?;
    reader.seek(SeekFrom::Start(0))?;
    let mut zip = ZipArchive::new(&mut *reader).map_err(zip_error)?;
    let (manifest_size, manifest_max) = member_limits(&mut zip, MANIFEST, MANIFEST_BYTES)?;
    let (documents_size, documents_max) = member_limits(&mut zip, DOCUMENTS, DOCUMENT_BYTES)?;
    let (parts_size, parts_max) = member_limits(&mut zip, PARTS, TOTAL_BYTES)?;
    if manifest_size + documents_size + parts_size > TOTAL_BYTES {
        return Err(limit("total decompressed size exceeds 128 MiB"));
    }
    let mut manifest = Vec::new();
    zip.by_name(MANIFEST)
        .map_err(zip_error)?
        .take(manifest_max + 1)
        .read_to_end(&mut manifest)?;
    if manifest.len() as u64 > manifest_max {
        return Err(limit(
            "actual manifest member size or compression ratio exceeded",
        ));
    }
    if manifest.len() as u64 != manifest_size {
        return Err(invalid(
            "manifest actual size differs from declared ZIP size",
        ));
    }
    let manifest_error = |error: CatalogError| error.located(MANIFEST, None);
    let Unique(value) = serde_json::from_slice::<Unique>(&manifest)
        .map_err(|error| manifest_error(error.into()))?;
    let map = object(&value).map_err(manifest_error)?;
    header(map, now, &["files"]).map_err(manifest_error)?;
    let files = object(&map["files"])?;
    keys(files, &[DOCUMENTS, PARTS], &[])?;
    let declared = |name: &str, size| -> Result<Member> {
        let entry: Member = serde_json::from_value(files[name].clone())?;
        if !digest(&entry.sha256) || entry.byte_length != size {
            return Err(invalid(format!(
                "{name} byteLength or SHA-256 declaration invalid"
            )));
        }
        Ok(entry)
    };
    let documents_expected = declared(DOCUMENTS, documents_size)?;
    let parts_expected = declared(PARTS, parts_size)?;
    let definitions = package::parameter_definitions()?;
    let mut docs = HashMap::new();
    let mut actual = manifest.len() as u64;
    // Reserve 4 MiB for one bounded JSON tree + parser and line buffer. Charge
    // retained UTF-8 and hash table growth (including rehash overlap) separately.
    let mut doc_budget = Budget {
        used: 4 << 20,
        max: DOCUMENT_MEMORY,
    };
    let document_count = jsonl(
        zip.by_name(DOCUMENTS).map_err(zip_error)?,
        DOCUMENTS,
        documents_max,
        &documents_expected,
        &mut actual,
        |row| {
            if docs.len() == DOCUMENTS_MAX {
                return Err(limit("document count exceeds 10000"));
            }
            let (id, mfr) = document(row)?;
            if docs.contains_key(id) {
                return Err(invalid("duplicate document id"));
            }
            doc_budget.charge(
                160 + 8 * (id.len() + mfr.len()),
                "document index and parser",
            )?;
            docs.insert(id.to_owned(), mfr.to_owned());
            on_document(row)
        },
    )?;
    let mut identities = HashSet::new();
    let mut identities_budget = Budget {
        used: 0,
        max: PART_INDEX_MEMORY,
    };
    let (mut draft_count, mut verified_count, mut tombstone_count) = (0, 0, 0);
    let part_count = jsonl(
        zip.by_name(PARTS).map_err(zip_error)?,
        PARTS,
        parts_max,
        &parts_expected,
        &mut actual,
        |row| {
            let (identity, status) = part(row, &docs, &definitions)?;
            identities_budget.charge(160 + 8 * identity.len(), "part identity index")?;
            if identities.contains(&identity) {
                return Err(invalid("duplicate partKey derived from mfr and mpn"));
            }
            on_part(&identity, row)?;
            identities.insert(identity);
            match status {
                "verified" => verified_count += 1,
                "draft" => draft_count += 1,
                _ => tombstone_count += 1,
            }
            Ok(())
        },
    )?;
    drop(zip);
    if part_count == 0 {
        return Err(invalid("parts.jsonl must contain at least one record"));
    }
    if bytes_hash(reader, len)? != archive_sha256 {
        return Err(invalid("archive changed during validation"));
    }
    Ok(Receipt {
        archive_sha256,
        package_id: field(map, "packageId", 64)?.to_owned(),
        version: field(map, "version", 100)?.to_owned(),
        generated_at: field(map, "generatedAt", 30)?.to_owned(),
        document_count,
        part_count,
        draft_count,
        verified_count,
        tombstone_count,
        manifest: value,
    })
}

fn canonical_jsonl(row: &Value, name: &str) -> Result<Vec<u8>> {
    let mut row = row.clone();
    let map = row
        .as_object_mut()
        .ok_or_else(|| invalid("row must be an object"))?;
    let allowed = if name == DOCUMENTS {
        DOC_META
    } else if map.get("status").and_then(Value::as_str) == Some("tombstone") {
        &[]
    } else {
        META
    };
    map.retain(|key, val| !(val.is_null() && allowed.contains(&key.as_str())));
    if name == DOCUMENTS {
        if let Some(Value::String(sha)) = map.get_mut("fileSha256") {
            sha.make_ascii_lowercase();
        }
    } else if map.get("mpn").is_some_and(Value::is_string) {
        // Check the raw input too; pack must not sanitize a disallowed control
        // character into a valid key, or accept a larger identifier than validate.
        let mpn = field(map, "mpn", 1020)?.trim().to_owned();
        map.insert("mpn".into(), Value::String(mpn));
    }
    row.sort_all_objects();
    let mut bytes = serde_json::to_vec(&row)?;
    if bytes.len() > LINE_BYTES {
        return Err(limit("JSONL line exceeds 64 KiB"));
    }
    bytes.push(b'\n');
    Ok(bytes)
}

/// Writes only to an uncommitted, isolated destination supplied by the caller.
/// Caller publishes after validating the completed archive; never publish in place.
pub fn pack(
    source: impl Read,
    target: &mut (impl Read + Write + Seek),
    now: Duration,
) -> Result<Receipt> {
    const SOURCE_BYTES: u64 = 16 << 20;
    let mut input = Vec::new();
    source.take(SOURCE_BYTES + 1).read_to_end(&mut input)?;
    if input.len() as u64 > SOURCE_BYTES {
        return Err(limit("pack source exceeds 16 MiB"));
    }
    let Unique(mut value) = serde_json::from_slice::<Unique>(&input)?;
    drop(input);
    let map = value
        .as_object_mut()
        .ok_or_else(|| invalid("expected JSON object"))?;
    header(map, now, &["documents", "parts"])?;
    let documents = map.remove("documents").unwrap();
    let parts = map.remove("parts").unwrap();
    let documents = documents
        .as_array()
        .ok_or_else(|| invalid("documents must be an array"))?;
    let parts = parts
        .as_array()
        .ok_or_else(|| invalid("parts must be an array"))?;
    map.retain(|k, v| !(v.is_null() && MANIFEST_META.contains(&k.as_str())));
    let mut files = Map::new();
    let mut members = Vec::with_capacity(2);
    let mut total_bytes = 0;
    for (name, rows) in [(DOCUMENTS, documents), (PARTS, parts)] {
        let mut hash = Sha256::new();
        let mut content = Vec::new();
        let member_limit = if name == DOCUMENTS {
            DOCUMENT_BYTES
        } else {
            TOTAL_BYTES
        };
        for (i, row) in rows.iter().enumerate() {
            let line = canonical_jsonl(row, name).map_err(|e| at(e, name, i + 1))?;
            total_bytes += line.len() as u64;
            if content.len() as u64 + line.len() as u64 > member_limit {
                return Err(limit(format!(
                    "{name} exceeds member size or compression ratio"
                )));
            }
            // Pack emits STORED members: the archive cannot fit once content alone
            // exceeds the archive byte budget. Bound retained canonical bytes too.
            if total_bytes > ARCHIVE_BYTES {
                return Err(limit("archive exceeds 64 MiB"));
            }
            hash.update(&line);
            content.extend_from_slice(&line);
        }
        files.insert(
            name.to_owned(),
            serde_json::to_value(Member {
                byte_length: content.len() as u64,
                sha256: format!("{:x}", hash.finalize()),
            })?,
        );
        members.push((name, content));
    }
    map.insert("files".to_owned(), Value::Object(files));
    value.sort_all_objects();
    let mut zip = ZipWriter::new(&mut *target);
    let options = SimpleFileOptions::default()
        .compression_method(CompressionMethod::Stored)
        .last_modified_time(zip::DateTime::default())
        .unix_permissions(0o644);
    zip.start_file(MANIFEST, options).map_err(zip_error)?;
    serde_json::to_writer(&mut zip, &value)?;
    for (name, content) in members {
        zip.start_file(name, options).map_err(zip_error)?;
        zip.write_all(&content)?;
    }
    zip.finish().map_err(zip_error)?;
    validate(target, now)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fixed_clock_future_boundary_is_inclusive_and_does_not_rewrite_time() {
        // 2024-02-28T00:00:00.123456789Z; the boundary crosses leap day.
        let now = Duration::new(1_709_078_400, 123_456_789);
        let value = |generated_at| {
            serde_json::json!({
                "protocolVersion": PROTOCOL, "packageId": "sample",
                "version": "wire-1", "generatedAt": generated_at, "files": {},
            })
        };
        for (timestamp, valid) in [
            ("2024-02-29T00:00:00.123456788Z", true),
            ("2024-02-29T00:00:00.123456789Z", true),
            ("2024-02-29T00:00:00.123456790Z", false),
            ("2024-02-29T00:00:00Z", true),
            ("2024-02-29T00:00:00+00:00", false),
            ("2024-02-29T00:00:00.1234567890Z", false),
            ("2023-02-29T00:00:00Z", false),
            ("2100-02-29T00:00:00Z", false),
            ("2024-02-29T00:00:60Z", false),
            ("+024-02-29T00:00:00Z", false),
        ] {
            let got = header(value(timestamp).as_object().unwrap(), now, &["files"]);
            assert_eq!(
                got.is_ok(),
                valid,
                "{timestamp}: {got:?}, utc={:?}",
                utc(timestamp)
            );
        }
        let source = br#"{"protocolVersion":"derate.catalog/1.0","packageId":"sample","version":"wire-1","generatedAt":"2024-02-29T00:00:00.123456789Z","documents":[],"parts":[{"mfr":"test","mpn":"A","schemaKey":"mlcc","status":"draft"}]}"#;
        let mut archive = io::Cursor::new(Vec::new());
        let receipt = pack(&source[..], &mut archive, now).unwrap();
        assert_eq!(receipt.generated_at, "2024-02-29T00:00:00.123456789Z");
        assert_eq!(validate(&mut archive, now).unwrap(), receipt);
        let rejected = validate(&mut archive, now - Duration::from_nanos(1)).unwrap_err();
        assert_eq!(rejected.code, "catalog-generated-in-future");
        assert_eq!(rejected.member, Some(MANIFEST));
        assert_eq!(rejected.row, None);
        assert_eq!(validate(&mut archive, now).unwrap(), receipt);
    }
    #[test]
    fn validation_error_locates_the_known_member_and_physical_row() {
        let raw = b"{}\r\n{\n";
        let expected = Member {
            byte_length: raw.len() as u64,
            sha256: format!("{:x}", Sha256::digest(raw)),
        };
        let error = jsonl(&raw[..], PARTS, raw.len() as u64, &expected, &mut 0, |_| {
            Ok(())
        })
        .unwrap_err();
        assert_eq!(error.code, "json-invalid");
        assert_eq!(error.member, Some(PARTS));
        assert_eq!(error.row, Some(2));
        let shape = serde_json::to_value(&error).unwrap();
        assert_eq!(shape["member"], PARTS);
        assert_eq!(shape["row"], 2);
        assert_eq!(CatalogError::new("unavailable", "test").row, None);
    }

    #[test]
    fn canonical_pack_is_independent_of_json_object_insertion_order() {
        let first = br#"{"protocolVersion":"derate.catalog/1.0","packageId":"sample","version":"v1","generatedAt":"2024-02-28T00:00:00Z","extensions":{"z":{"b":2,"a":1},"a":[]}, "documents":[],"parts":[{"status":"draft","schemaKey":"mlcc","mpn":"A","mfr":"test"}]}"#;
        let second = br#"{"parts":[{"mfr":"test","mpn":"A","schemaKey":"mlcc","status":"draft"}],"documents":[],"generatedAt":"2024-02-28T00:00:00Z","version":"v1","packageId":"sample","protocolVersion":"derate.catalog/1.0","extensions":{"a":[],"z":{"a":1,"b":2}}}"#;
        let now = Duration::from_secs(1_709_078_400);
        let mut a = io::Cursor::new(Vec::new());
        let mut b = io::Cursor::new(Vec::new());
        assert_eq!(
            pack(&first[..], &mut a, now).unwrap(),
            pack(&second[..], &mut b, now).unwrap()
        );
        assert_eq!(a.into_inner(), b.into_inner());
    }
}
