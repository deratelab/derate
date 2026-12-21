//! Deterministic read-only operations backed by the same validated exchange codec.
use super::*;
use std::collections::BTreeMap;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Inspection {
    receipt: Receipt,
    manifest: Value,
}

pub fn inspect(reader: &mut (impl Read + Seek), now: Duration) -> Result<Inspection> {
    let receipt = validate(reader, now)?;
    Ok(Inspection {
        manifest: receipt.manifest.clone(),
        receipt,
    })
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Changes {
    added: Vec<String>,
    removed: Vec<String>,
    changed: Vec<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Comparison {
    before: Receipt,
    after: Receipt,
    same_package: bool,
    same_archive: bool,
    same_manifest_metadata: bool,
    version_identity_conflict: bool,
    document_changes: Changes,
    part_changes: Changes,
    schema_conflicts: Vec<String>,
}

type Fingerprint = [u8; 32];
type Documents = BTreeMap<String, Fingerprint>;
type Parts = BTreeMap<String, (Fingerprint, String)>;

fn index(reader: &mut (impl Read + Seek), now: Duration) -> Result<(Receipt, Documents, Parts)> {
    let mut documents = BTreeMap::new();
    let mut parts = BTreeMap::new();
    let receipt = visit(
        reader,
        now,
        |row| {
            let (id, _) = document(row)?;
            documents.insert(
                id.to_owned(),
                Sha256::digest(canonical_jsonl(row, DOCUMENTS)?).into(),
            );
            Ok(())
        },
        |key, row| {
            let schema = field(object(row)?, "schemaKey", 64)?;
            parts.insert(
                key.to_owned(),
                (
                    Sha256::digest(canonical_jsonl(row, PARTS)?).into(),
                    schema.to_owned(),
                ),
            );
            Ok(())
        },
    )?;
    Ok((receipt, documents, parts))
}

fn changes<T: Eq>(before: &BTreeMap<String, T>, after: &BTreeMap<String, T>) -> Changes {
    Changes {
        added: after
            .keys()
            .filter(|key| !before.contains_key(*key))
            .cloned()
            .collect(),
        removed: before
            .keys()
            .filter(|key| !after.contains_key(*key))
            .cloned()
            .collect(),
        changed: before
            .iter()
            .filter(|(key, value)| after.get(*key).is_some_and(|next| next != *value))
            .map(|(key, _)| key.clone())
            .collect(),
    }
}

pub fn diff(
    before: &mut (impl Read + Seek),
    after: &mut (impl Read + Seek),
    now: Duration,
) -> Result<Comparison> {
    let (before, before_docs, before_parts) = index(before, now)?;
    let (after, after_docs, after_parts) = index(after, now)?;
    let same_package = before.package_id == after.package_id;
    let same_archive = before.archive_sha256 == after.archive_sha256;
    let same_manifest_metadata = MANIFEST_META
        .iter()
        .all(|&key| before.manifest.get(key) == after.manifest.get(key));
    let version_identity_conflict =
        same_package && before.version == after.version && !same_archive;
    let schema_conflicts = before_parts
        .iter()
        .filter(|(key, (_, schema))| {
            after_parts
                .get(*key)
                .is_some_and(|(_, next)| next != schema)
        })
        .map(|(key, _)| key.clone())
        .collect();
    Ok(Comparison {
        before,
        after,
        same_package,
        same_archive,
        same_manifest_metadata,
        version_identity_conflict,
        document_changes: changes(&before_docs, &after_docs),
        part_changes: changes(&before_parts, &after_parts),
        schema_conflicts,
    })
}

/// Extract protocol members from one bounded in-memory snapshot. The callback
/// receives only fixed contract names and must stage writes until success.
pub fn copy_validated_members(
    mut input: impl Read,
    now: Duration,
    mut copy: impl FnMut(&'static str, &mut dyn Read) -> Result<()>,
) -> Result<Receipt> {
    let mut data = Vec::new();
    (&mut input)
        .take(ARCHIVE_BYTES + 1)
        .read_to_end(&mut data)?;
    if data.len() as u64 > ARCHIVE_BYTES {
        return Err(limit("archive exceeds 64 MiB"));
    }
    let (mut archive, receipt) = {
        let mut snapshot = io::Cursor::new(data.as_slice());
        let receipt = validate(&mut snapshot, now)?;
        snapshot.set_position(0);
        let manifest = ZipArchive::new(snapshot).map_err(zip_error)?;
        (manifest, receipt)
    };
    for name in [MANIFEST, DOCUMENTS, PARTS] {
        let mut member = archive.by_name(name).map_err(zip_error)?;
        copy(name, &mut member)?;
    }
    Ok(receipt)
}
