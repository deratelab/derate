//! Read and recovery operations for the Catalog 1.0 native boundary.
use super::{
    catalog_store::{
        check_generation, generation, winner_sql, CatalogDatabase, StagedArchive, ENABLED_PARTS,
    },
    error::{CatalogError, Result},
};
use rusqlite::{params, Connection, OptionalExtension, Params, Row, TransactionBehavior};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{BTreeSet, HashMap};

const PROTOCOL: &str = "derate.catalog/1.0";
const PAGE_ROWS: u32 = 200;
const PAGE_BYTES: usize = 4 * 1024 * 1024;
const DETAIL_BYTES: usize = 4 * 1024 * 1024;
const PROJECTION_ROWS: usize = 20_000;
const PROJECTION_BYTES: usize = 16 * 1024 * 1024;

#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub(super) struct ProjectionSize {
    pub(super) rows: usize,
    pub(super) bytes: usize,
}
impl ProjectionSize {
    fn excess(self) -> (usize, usize) {
        (
            self.rows.saturating_sub(PROJECTION_ROWS),
            self.bytes.saturating_sub(PROJECTION_BYTES),
        )
    }
    pub(super) fn check(self, recovery_before: Option<Self>) -> Result<()> {
        let (rows, bytes) = self.excess();
        if rows == 0 && bytes == 0 {
            return Ok(());
        }
        if let Some(before) = recovery_before {
            let (old_rows, old_bytes) = before.excess();
            if rows <= old_rows && bytes <= old_bytes && (rows < old_rows || bytes < old_bytes) {
                return Ok(());
            }
        }
        Err(failure(
            "catalog-local-budget",
            "effective projection exceeds the isolated row or byte budget",
        ))
    }
}

#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct NativeCounts {
    pub(super) draft: u64,
    pub(super) verified: u64,
    pub(super) tombstone: u64,
}
impl NativeCounts {
    fn from_row(row: &Row<'_>, start: usize) -> rusqlite::Result<Self> {
        Ok(Self {
            draft: unsigned(row, start)?,
            verified: unsigned(row, start + 1)?,
            tombstone: unsigned(row, start + 2)?,
        })
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct NativeMount {
    package_id: String,
    version: String,
    archive_sha256: String,
    source_id: String,
    usage: String,
    enabled: bool,
    priority: u64,
    generated_at: String,
    part_count: u64,
    origin: String,
    counts: NativeCounts,
    shadowed_count: u64,
}
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct RecoverablePackage {
    pub(super) package_id: String,
    pub(super) source_id: String,
    pub(super) generated_at: String,
    pub(super) versions: u32,
    pub(super) version_ids: Vec<String>,
}
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct NativeSummary {
    pub(super) protocol_version: &'static str,
    pub(super) generation: u64,
    mounts: Vec<NativeMount>,
    pub(super) history: Vec<RecoverablePackage>,
    pub(super) counts: NativeCounts,
    pub(super) projection_bytes: usize,
    snapshot_key: String,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub(super) legacy_detected: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct NativeRecord {
    pub(super) part_key: String,
    pub(super) package_id: String,
    pub(super) version: String,
    pub(super) archive_sha256: String,
    pub(super) usage: String,
    pub(super) origin: String,
    pub(super) record: Value,
}
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct NativePage {
    pub(super) generation: u64,
    total: u64,
    offset: u32,
    pub(super) projection_bytes: usize,
    parts: Vec<NativeRecord>,
}
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct NativeDetail {
    #[serde(flatten)]
    pub(super) part: NativeRecord,
    pub(super) documents: Vec<Value>,
}
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct DetailIdentity {
    pub(super) expected_generation: u64,
    pub(super) part_key: String,
    pub(super) package_id: String,
    pub(super) version: String,
    pub(super) archive_sha256: String,
}
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct HistoryRecovery {
    pub(super) expected_generation: u64,
    pub(super) package_id: String,
    pub(super) expected_source_id: String,
    pub(super) expected_generated_at: String,
    pub(super) expected_versions: u32,
}

fn failure(code: &str, message: &str) -> CatalogError {
    CatalogError::new(code, message)
}
fn unsigned(row: &Row<'_>, index: usize) -> rusqlite::Result<u64> {
    let value = row.get(index)?;
    u64::try_from(value).map_err(|_| rusqlite::Error::IntegralValueOutOfRange(index, value))
}
fn parse_value(row: &Row<'_>, index: usize) -> rusqlite::Result<Value> {
    let raw: String = row.get(index)?;
    serde_json::from_str(&raw).map_err(|err| {
        rusqlite::Error::FromSqlConversionFailure(index, rusqlite::types::Type::Text, Box::new(err))
    })
}
fn read_mounts(connection: &Connection) -> Result<Vec<NativeMount>> {
    let mut stmt = connection.prepare(
        "WITH part_counts AS (
           SELECT r.package_id,r.version,
             sum(r.status='draft') AS draft,
             sum(r.status='verified') AS verified,
             sum(r.status='tombstone') AS tombstone,
             sum(e.package_id=r.package_id AND e.version=r.version) AS winners,
             max(m.enabled AND (
               w.priority IS NULL OR NOT w.enabled OR w.priority>m.priority
               OR e.schema_key<>r.schema_key OR (w.priority=m.priority AND e.status<>r.status)
             )) AS inconsistent
           FROM catalog_mount m JOIN catalog_pack_part r USING(package_id,version)
           LEFT JOIN catalog_effective_part e ON e.part_key=r.part_key
           LEFT JOIN catalog_mount w ON w.package_id=e.package_id AND w.version=e.version
           GROUP BY r.package_id,r.version
         )
         SELECT m.package_id,m.version,p.archive_sha256,m.source_id,m.usage,m.enabled,m.priority,
                p.generated_at,p.part_count,p.origin,c.draft,c.verified,c.tombstone,
                CASE m.enabled WHEN 1 THEN p.part_count-coalesce(c.winners,0) ELSE 0 END,
                coalesce(c.inconsistent,1) OR c.draft+c.verified+c.tombstone<>p.part_count
         FROM catalog_mount m JOIN catalog_pack p USING(package_id,version)
         LEFT JOIN part_counts c USING(package_id,version)
         ORDER BY m.priority",
    )?;
    let mut rows = stmt.query([])?;
    let mut mounts = Vec::new();
    while let Some(row) = rows.next()? {
        if row.get::<_, bool>(14)? {
            return Err(failure(
                "database-recovery-required",
                "Inconsistent Catalog projection",
            ));
        }
        mounts.push(NativeMount {
            package_id: row.get(0)?,
            version: row.get(1)?,
            archive_sha256: row.get(2)?,
            source_id: row.get(3)?,
            usage: row.get(4)?,
            enabled: row.get(5)?,
            priority: unsigned(row, 6)?,
            generated_at: row.get(7)?,
            part_count: unsigned(row, 8)?,
            origin: row.get(9)?,
            counts: NativeCounts::from_row(row, 10)?,
            shadowed_count: unsigned(row, 13)?,
        });
    }
    Ok(mounts)
}
const RECOVERABLE: &str =
    "WITH grouped AS (
       SELECT package_id,count(*) AS versions
         FROM catalog_pack GROUP BY package_id HAVING min(origin)='external' AND max(origin)='external'
     ), ranked AS (
       SELECT p.package_id,p.generated_at,p.generated_order,
         row_number() OVER (PARTITION BY p.package_id ORDER BY p.generated_order DESC,p.version) AS newest
       FROM catalog_pack p JOIN grouped g USING(package_id)
     )
     SELECT r.package_id,b.source_id,r.generated_at,g.versions,r.generated_order,
            (SELECT json_group_array(version ORDER BY generated_order DESC,version)
               FROM catalog_pack p WHERE p.package_id=r.package_id)
       FROM ranked r JOIN grouped g USING(package_id) JOIN catalog_source_binding b USING(package_id)
       LEFT JOIN catalog_mount m USING(package_id)
      WHERE r.newest=1 AND m.package_id IS NULL";

fn recoverable_row(row: &Row<'_>) -> rusqlite::Result<RecoverablePackage> {
    Ok(RecoverablePackage {
        package_id: row.get(0)?,
        source_id: row.get(1)?,
        generated_at: row.get(2)?,
        versions: row.get(3)?,
        version_ids: serde_json::from_str(&row.get::<_, String>(5)?).map_err(|err| {
            rusqlite::Error::FromSqlConversionFailure(5, rusqlite::types::Type::Text, Box::new(err))
        })?,
    })
}

const ROW_JOINS: &str = "JOIN catalog_pack_part r USING(package_id,version,part_key)
         JOIN catalog_mount m USING(package_id,version)
         JOIN catalog_pack p USING(package_id,version)";
const FIELDS: &str = "e.part_key,e.package_id,e.version,p.archive_sha256,m.usage,p.origin";
fn native_record(row: &Row<'_>) -> rusqlite::Result<NativeRecord> {
    Ok(NativeRecord {
        part_key: row.get(0)?,
        package_id: row.get(1)?,
        version: row.get(2)?,
        archive_sha256: row.get(3)?,
        usage: row.get(4)?,
        origin: row.get(5)?,
        record: parse_value(row, 6)?,
    })
}

const NATIVE_PROJECTION: &str =
    "json_remove(r.raw_json,'$.documents','$.evidence','$.verification')";
/// Measure precisely the row representation used by native snapshot paging.
fn measure_projection(
    connection: &Connection,
    sql: &str,
    parameters: impl Params,
) -> Result<ProjectionSize> {
    let mut statement = connection.prepare(sql)?;
    let rows = statement.query_map(parameters, native_record)?;
    let mut size = ProjectionSize::default();
    for row in rows {
        let bytes = serde_json::to_vec(&row?)?.len();
        size.rows = size
            .rows
            .checked_add(1)
            .ok_or_else(|| failure("catalog-local-budget", "projection size overflow"))?;
        size.bytes = size
            .bytes
            .checked_add(bytes)
            .ok_or_else(|| failure("catalog-local-budget", "projection size overflow"))?;
    }
    Ok(size)
}

pub(super) fn effective_projection_size(connection: &Connection) -> Result<ProjectionSize> {
    measure_projection(
        connection,
        &format!("SELECT {FIELDS}, {NATIVE_PROJECTION} FROM catalog_effective_part e {ROW_JOINS}"),
        [],
    )
}

/// Prospective winners use the same ranking SQL as the committed projection.
/// Only a transaction-local TEMP table is written; main database rows/generation
/// are never changed by preview.
pub(super) fn preview_projection_size(
    connection: &Connection,
    staged: &StagedArchive,
    priority: i64,
    insert_before_seed: bool,
    enabled: bool,
    usage: &str,
) -> Result<ProjectionSize> {
    connection.execute_batch(
        "CREATE TEMP TABLE catalog_preview_parts (
           part_key TEXT PRIMARY KEY, schema_key TEXT, status TEXT, raw_json TEXT
         ) STRICT;",
    )?;
    {
        let mut source = staged
            .connection
            .prepare("SELECT key,schema_key,status,raw FROM part ORDER BY key")?;
        let mut rows = source.query([])?;
        let mut insert =
            connection.prepare("INSERT INTO catalog_preview_parts VALUES(?1,?2,?3,?4)")?;
        while let Some(row) = rows.next()? {
            insert.execute(params![
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, String>(3)?
            ])?;
        }
    }
    let candidates = format!(
        "SELECT a.part_key,a.package_id,a.version,a.schema_key,a.status,
                a.priority + CASE WHEN ?5 AND a.priority>=?4 THEN 1 ELSE 0 END AS priority
           FROM ({ENABLED_PARTS}) a WHERE a.package_id<>?1
         UNION ALL
         SELECT part_key,?1,?2,schema_key,status,?4 FROM catalog_preview_parts WHERE ?6"
    );
    let winners = winner_sql(&candidates);
    let sql = format!(
        "WITH winners AS ({winners})
         SELECT {FIELDS}, {NATIVE_PROJECTION} FROM winners e {ROW_JOINS}
           WHERE e.package_id<>?1
         UNION ALL
         SELECT e.part_key,e.package_id,e.version,?3,?7,'external',{NATIVE_PROJECTION}
           FROM winners e JOIN catalog_preview_parts r USING(part_key)
           WHERE e.package_id=?1"
    );
    let r = &staged.receipt;
    let size = measure_projection(
        connection,
        &sql,
        params![
            r.package_id,
            r.version,
            r.archive_sha256,
            priority,
            insert_before_seed,
            enabled,
            usage
        ],
    )?;
    connection.execute_batch("DROP TABLE catalog_preview_parts")?;
    Ok(size)
}

const PUBLIC_EVIDENCE_PROJECTION: &str = "CASE WHEN json_type(r.raw_json,'$.evidence')='array' THEN
       EXISTS(SELECT 1 FROM json_each(r.raw_json,'$.evidence') ev
       WHERE CASE WHEN ev.type='object' THEN json_type(ev.value,'$.needsRecheck')='true' ELSE 0 END) ELSE 0 END";
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct PublicRecord {
    #[serde(flatten)]
    native: NativeRecord,
    evidence_needs_recheck: bool,
}
fn public_record(row: &Row<'_>) -> rusqlite::Result<PublicRecord> {
    Ok(PublicRecord {
        native: native_record(row)?,
        evidence_needs_recheck: row.get(7)?,
    })
}
fn read_page_rows<T: Serialize>(
    tx: &Connection,
    expected_generation: u64,
    offset: u32,
    limit: u32,
    projection: &str,
    mapper: impl FnMut(&Row<'_>) -> rusqlite::Result<T>,
) -> Result<(u64, Vec<T>, usize)> {
    if !(1..=PAGE_ROWS).contains(&limit) {
        return Err(failure(
            "query-invalid",
            "page size is outside the native budget",
        ));
    }
    check_generation(tx, expected_generation)?;
    let total = tx.query_row("SELECT count(*) FROM catalog_effective_part", [], |row| {
        unsigned(row, 0)
    })?;
    if u64::from(offset) > total {
        return Err(failure(
            "query-invalid",
            "page offset is beyond the snapshot",
        ));
    }
    let (parts, projection_bytes) = {
        let query = format!(
            "SELECT {FIELDS},
               {projection}
               FROM catalog_effective_part e {ROW_JOINS} ORDER BY e.part_key LIMIT ?1 OFFSET ?2"
        );
        let mut stmt = tx.prepare(&query)?;
        let rows = stmt.query_map(params![limit, offset], mapper)?;
        let mut parts = Vec::new();
        let mut bytes = 256;
        let mut projection_bytes = 0usize;
        for row in rows {
            let row = row?;
            let size = serde_json::to_vec(&row)?.len();
            if bytes + size + 1 > PAGE_BYTES {
                if parts.is_empty() {
                    return Err(failure(
                        "package-limit",
                        "one projected row exceeds the page byte budget",
                    ));
                }
                break;
            }
            bytes += size + 1;
            projection_bytes += size;
            parts.push(row);
        }
        (parts, projection_bytes)
    };
    Ok((total, parts, projection_bytes))
}

pub(super) fn read_effective_page(
    tx: &Connection,
    expected_generation: u64,
    offset: u32,
    limit: u32,
) -> Result<NativePage> {
    let (total, parts, projection_bytes) = read_page_rows(
        tx,
        expected_generation,
        offset,
        limit,
        NATIVE_PROJECTION,
        native_record,
    )?;
    Ok(NativePage {
        generation: expected_generation,
        total,
        offset,
        projection_bytes,
        parts,
    })
}

pub(super) fn read_public_page(
    tx: &Connection,
    expected_generation: u64,
    offset: u32,
    limit: u32,
) -> Result<Value> {
    let (total, parts, _) = read_page_rows(
        tx,
        expected_generation,
        offset,
        limit,
        &format!("{NATIVE_PROJECTION}, {PUBLIC_EVIDENCE_PROJECTION}"),
        public_record,
    )?;
    Ok(
        serde_json::json!({"generation":expected_generation,"total":total,"offset":offset,"parts":parts}),
    )
}

fn read_counts(tx: &Connection, mounts: &[NativeMount]) -> Result<NativeCounts> {
    let counts = tx.query_row(
        "SELECT count(CASE WHEN status='draft' THEN 1 END),
                count(CASE WHEN status='verified' THEN 1 END),
                count(CASE WHEN status='tombstone' THEN 1 END)
         FROM catalog_effective_part",
        [],
        |row| NativeCounts::from_row(row, 0),
    )?;
    let winners: u64 = mounts
        .iter()
        .filter(|m| m.enabled)
        .map(|m| m.part_count - m.shadowed_count)
        .sum();
    if winners != counts.draft + counts.verified + counts.tombstone {
        return Err(failure(
            "database-recovery-required",
            "Unexpected Catalog projection rows",
        ));
    }
    Ok(counts)
}

pub(super) fn read_public_summary(tx: &Connection, legacy_detected: bool) -> Result<Value> {
    let generation = generation(tx)?;
    let mounts = read_mounts(tx)?;
    let counts = read_counts(tx, &mounts)?;
    let identity: Vec<_> = mounts
        .iter()
        .map(|m| {
            (
                &m.package_id,
                &m.version,
                &m.archive_sha256,
                &m.origin,
                &m.usage,
                m.enabled,
                m.priority,
            )
        })
        .collect();
    let snapshot = serde_json::to_vec(&(generation, identity))?;
    let snapshot_key = super::package::sha256_hex(&snapshot);
    let projected: Vec<_> = mounts
        .iter()
        .map(|m| {
            serde_json::json!({
                "packageId": m.package_id, "version": m.version,
                "archiveSha256": m.archive_sha256, "origin": m.origin,
                "desktopMountUsage": m.usage, "enabled": m.enabled,
                "priority": m.priority, "partCount": m.part_count,
                "shadowedCount": m.shadowed_count
            })
        })
        .collect();
    Ok(
        serde_json::json!({"protocolVersion":PROTOCOL,"generation":generation,
        "counts":counts,"mounts":projected,"snapshotKey":snapshot_key,
        "legacyDetected":legacy_detected}),
    )
}

fn read_effective_lookup(tx: &Connection, part_key: &str) -> Result<Option<NativeRecord>> {
    check_part_key(part_key)?;
    let query = format!("SELECT {FIELDS}, {NATIVE_PROJECTION} FROM catalog_effective_part e {ROW_JOINS} WHERE e.part_key=?1");
    Ok(tx.query_row(&query, [part_key], native_record).optional()?)
}

pub(super) fn read_public_lookup(tx: &Connection, expected: u64, keys: &[String]) -> Result<Value> {
    check_generation(tx, expected)?;
    // CLI and batch callers bound each lookup to at most 50 keys.
    if keys.len() > 50 {
        return Err(failure("query-invalid", "lookup exceeds the key budget"));
    }
    for key in keys {
        check_public_key(key)?;
    }
    let placeholders = std::iter::repeat_n("?", keys.len())
        .collect::<Vec<_>>()
        .join(",");
    let query = format!(
        "SELECT {FIELDS}, {NATIVE_PROJECTION}, {PUBLIC_EVIDENCE_PROJECTION} FROM catalog_effective_part e {ROW_JOINS}
         WHERE e.part_key IN ({placeholders})"
    );
    let mut stmt = tx.prepare(&query)?;
    let rows = stmt.query_map(rusqlite::params_from_iter(keys), public_record)?;
    let mut by_key = HashMap::new();
    let mut unique_bytes = 256usize;
    for row in rows {
        let row = row?;
        let encoded_bytes = serde_json::to_vec(&row)?.len() + 1;
        unique_bytes += encoded_bytes;
        if unique_bytes > PAGE_BYTES {
            return Err(failure("package-limit", "lookup exceeds the byte budget"));
        }
        by_key.insert(row.native.part_key.clone(), (row, encoded_bytes));
    }
    let mut parts = Vec::new();
    let mut missing = Vec::new();
    let mut bytes = 256usize;
    // Preserve input order, repeated keys, missing order and the serialized byte budget.
    for key in keys {
        match by_key.get(key) {
            Some((row, encoded_bytes)) => {
                bytes += encoded_bytes;
                parts.push(row);
            }
            None => {
                bytes += serde_json::to_vec(key)?.len() + 1;
                missing.push(key);
            }
        }
        if bytes > PAGE_BYTES {
            return Err(failure("package-limit", "lookup exceeds the byte budget"));
        }
    }
    Ok(serde_json::json!({"generation":expected,"parts":parts,"missingPartKeys":missing}))
}

impl CatalogDatabase {
    pub(super) fn native_summary(&self) -> Result<NativeSummary> {
        let mut connection = self.lock()?;
        let tx = connection.transaction()?;
        let generation = generation(&tx)?;
        let mounts = read_mounts(&tx)?;
        let history = {
            let mut stmt = tx.prepare(&format!("{RECOVERABLE} ORDER BY r.package_id"))?;
            let rows = stmt.query_map([], recoverable_row)?;
            rows.collect::<rusqlite::Result<_>>()?
        };
        let counts = read_counts(&tx, &mounts)?;
        let projection = effective_projection_size(&tx)?;
        if projection.rows as u64 != counts.draft + counts.verified + counts.tombstone {
            return Err(failure(
                "database-recovery-required",
                "Unexpected Catalog projection size",
            ));
        }
        // Array tuples prevent delimiter ambiguities in package/version IDs.
        let identity: Vec<_> = mounts
            .iter()
            .map(|m| {
                (
                    &m.package_id,
                    &m.version,
                    &m.archive_sha256,
                    &m.source_id,
                    &m.usage,
                    m.enabled,
                    m.priority,
                )
            })
            .collect();
        let snapshot_key = serde_json::to_string(&(generation, identity))?;
        tx.commit()?;
        Ok(NativeSummary {
            protocol_version: PROTOCOL,
            generation,
            mounts,
            history,
            counts,
            projection_bytes: projection.bytes,
            snapshot_key,
            legacy_detected: self.legacy_detected(),
        })
    }

    pub(super) fn native_page(
        &self,
        expected_generation: u64,
        offset: u32,
        limit: u32,
    ) -> Result<NativePage> {
        if !(1..=PAGE_ROWS).contains(&limit) {
            return Err(failure(
                "query-invalid",
                "page size is outside the native budget",
            ));
        }
        let mut connection = self.lock()?;
        let tx = connection.transaction()?;
        check_generation(&tx, expected_generation)?;
        let page = read_effective_page(&tx, expected_generation, offset, limit)?;
        tx.commit()?;
        Ok(page)
    }

    pub(super) fn native_lookup(
        &self,
        expected_generation: u64,
        part_key: &str,
    ) -> Result<Option<NativeRecord>> {
        check_part_key(part_key)?;
        let mut connection = self.lock()?;
        let tx = connection.transaction()?;
        check_generation(&tx, expected_generation)?;
        let row = read_effective_lookup(&tx, part_key)?;
        tx.commit()?;
        Ok(row)
    }

    /// Caller supplies the usage recorded by an authenticated snapshot lease.
    /// Never resolve these immutable coordinates through the live winner.
    pub(super) fn native_held_detail(
        &self,
        identity: &DetailIdentity,
        usage: &str,
    ) -> Result<Option<NativeDetail>> {
        check_part_key(&identity.part_key)?;
        let sha = identity.archive_sha256.as_str();
        if !matches!(usage, "reference" | "selection") {
            return Err(failure(
                "catalog-identity-conflict",
                "unrecognized snapshot source usage",
            ));
        }
        let mut connection = self.lock()?;
        let tx = connection.transaction()?;
        let part = tx
            .query_row(
                "SELECT r.part_key,r.package_id,r.version,p.archive_sha256,
               CASE WHEN p.origin='external' THEN ?5 ELSE 'reference' END,p.origin,r.raw_json
               FROM catalog_pack_part r JOIN catalog_pack p USING(package_id,version)
               WHERE r.part_key=?1 AND r.package_id=?2 AND r.version=?3 AND p.archive_sha256=?4",
                params![
                    identity.part_key,
                    identity.package_id,
                    identity.version,
                    sha,
                    usage
                ],
                native_record,
            )
            .optional()?;
        let Some(part) = part else { return Ok(None) };
        let documents = read_evidence_documents(&tx, &part)?;
        tx.commit()?;
        Ok(Some(NativeDetail { part, documents }))
    }

    pub(super) fn native_detail(&self, identity: &DetailIdentity) -> Result<Option<NativeDetail>> {
        check_part_key(&identity.part_key)?;
        let mut connection = self.lock()?;
        let tx = connection.transaction()?;
        check_generation(&tx, identity.expected_generation)?;
        let query = format!("SELECT {FIELDS},r.raw_json FROM catalog_effective_part e {ROW_JOINS} WHERE e.part_key=?1");
        let part = tx
            .query_row(&query, [&identity.part_key], native_record)
            .optional()?;
        let Some(part) = part else { return Ok(None) };
        if part.package_id != identity.package_id
            || part.version != identity.version
            || part.archive_sha256 != identity.archive_sha256
        {
            return Err(failure(
                "catalog-identity-conflict",
                "detail does not match the selected snapshot identity",
            ));
        }
        let documents = read_evidence_documents(&tx, &part)?;
        tx.commit()?;
        Ok(Some(NativeDetail { part, documents }))
    }

    pub(super) fn native_recovery_candidate(
        &self,
        expected_generation: u64,
        id: &str,
    ) -> Result<(String, String, Vec<String>)> {
        let mut connection = self.lock()?;
        let tx = connection.transaction()?;
        check_generation(&tx, expected_generation)?;
        let query = format!("{RECOVERABLE} AND r.package_id=?1");
        let entry = tx
            .query_row(&query, [id], recoverable_row)
            .optional()?
            .ok_or_else(|| {
                failure(
                    "catalog-recovery-conflict",
                    "package is mounted, built in, or has no recoverable history",
                )
            })?;
        tx.commit()?;
        Ok((entry.source_id, entry.generated_at, entry.version_ids))
    }

    /// The host must separately authenticate main-window user confirmation
    /// and serialize this call against any native snapshot leases for package_id.
    pub(super) fn recover_history(&self, request: &HistoryRecovery) -> Result<u64> {
        let mut connection = self.lock()?;
        let tx = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
        check_generation(&tx, request.expected_generation)?;
        let query = format!("{RECOVERABLE} AND r.package_id=?1");
        let found = tx
            .query_row(&query, [&request.package_id], |row| {
                Ok((recoverable_row(row)?, row.get::<_, String>(4)?))
            })
            .optional()?;
        let Some((recovered, order)) = found else {
            return Err(failure(
                "catalog-recovery-conflict",
                "package is mounted, built in, or has no recoverable history",
            ));
        };
        if recovered.source_id != request.expected_source_id
            || recovered.generated_at != request.expected_generated_at
            || recovered.versions != request.expected_versions
        {
            return Err(failure(
                "catalog-recovery-conflict",
                "confirmed history no longer matches stored history",
            ));
        }
        tx.execute(
            "UPDATE catalog_state SET generation=generation+1 WHERE singleton=1",
            [],
        )?;
        let next = generation(&tx)?;
        let next_sql = i64::try_from(next)
            .map_err(|_| failure("catalog-conflict", "generation out of range"))?;
        let id = &request.package_id;
        tx.execute(
            "INSERT INTO catalog_recovery VALUES(?1,?2,?3,?4)",
            params![next_sql, id, recovered.source_id, order],
        )?;
        // Quarantine the old package, evidence and part payloads in a separate
        // epoch. They are not candidates for version arbitration, mounts or reuse.
        tx.execute(
            "INSERT INTO catalog_recovered_pack
             SELECT ?1,p.version,p.archive_sha256,p.generated_at,p.generated_order,p.source_id,p.manifest_json,p.part_count
             FROM catalog_pack p WHERE p.package_id=?2",
            params![next_sql, id],
        )?;
        tx.execute(
            "INSERT INTO catalog_recovered_document
             SELECT ?1,version,doc_id,mfr,file_sha256,raw_json FROM catalog_document WHERE package_id=?2",
            params![next_sql, id],
        )?;
        tx.execute(
            "INSERT INTO catalog_recovered_part
             SELECT ?1,version,part_key,mfr,mpn,schema_key,status,raw_json FROM catalog_pack_part WHERE package_id=?2",
            params![next_sql, id],
        )?;
        for table in [
            "catalog_document",
            "catalog_pack_part",
            "catalog_pack",
            "catalog_source_binding",
        ] {
            tx.execute(&format!("DELETE FROM {table} WHERE package_id=?1"), [id])?;
        }
        tx.commit()?;
        Ok(next)
    }
}

pub(super) fn check_part_key(key: &str) -> Result<()> {
    if key.len() > 1085
        || key.chars().any(char::is_control)
        || !key
            .split_once(':')
            .is_some_and(|(mfr, mpn)| !mfr.is_empty() && !mpn.is_empty())
    {
        return Err(failure("query-invalid", "invalid canonical part key"));
    }
    Ok(())
}

pub(super) fn check_public_key(key: &str) -> Result<()> {
    check_part_key(key)?;
    let (mfr, mpn) = key.split_once(':').expect("checked part key");
    if !super::exchange::slug(mfr) || mpn != mpn.trim() || mpn.chars().count() > 255 {
        return Err(failure("query-invalid", "invalid canonical part key"));
    }
    Ok(())
}

fn read_evidence_documents(connection: &Connection, part: &NativeRecord) -> Result<Vec<Value>> {
    let mfr = part
        .record
        .get("mfr")
        .and_then(Value::as_str)
        .ok_or_else(|| {
            failure(
                "catalog-identity-conflict",
                "effective row has no manufacturer",
            )
        })?;
    let mut documents = Vec::new();
    let mut seen = BTreeSet::new();
    let mut bytes = serde_json::to_vec(part)?.len() + 256;
    for proof in part
        .record
        .get("evidence")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
    {
        let doc_id = proof.get("docId").and_then(Value::as_str).ok_or_else(|| {
            failure(
                "catalog-evidence-conflict",
                "missing evidence document identity",
            )
        })?;
        if !seen.insert(doc_id) {
            continue;
        }
        let doc = connection
            .query_row(
                "SELECT raw_json FROM catalog_document
             WHERE package_id=?1 AND version=?2 AND doc_id=?3 AND mfr=?4",
                params![part.package_id, part.version, doc_id, mfr],
                |row| parse_value(row, 0),
            )
            .optional()?
            .ok_or_else(|| {
                failure(
                    "catalog-evidence-conflict",
                    "no document in the selected package, version and manufacturer",
                )
            })?;
        bytes += serde_json::to_vec(&doc)?.len() + 1;
        if bytes > DETAIL_BYTES {
            return Err(failure(
                "package-limit",
                "evidence detail exceeds the native byte budget",
            ));
        }
        documents.push(doc);
    }
    Ok(documents)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::desktop::catalog::{
        catalog_store::{Mutation, Source, StagedArchive, Usage},
        exchange,
    };
    use serde_json::json;
    use std::{fs, io::Cursor, path::PathBuf, time::Duration};

    const NOW: Duration = Duration::from_secs(1_767_225_600);
    const EARLY: &str = "2025-11-05T00:00:00Z";
    const LATE: &str = "2025-11-09T00:00:00Z";
    const KEY: &str = "mfr:R-10k:B";

    struct Scratch(PathBuf);
    impl Scratch {
        fn new() -> Self {
            let dir = std::env::temp_dir()
                .join(format!("derate-native-catalog-{}", uuid::Uuid::new_v4()));
            fs::create_dir(&dir).unwrap();
            Self(dir)
        }
        fn path(&self) -> PathBuf {
            self.0.join("isolated.sqlite3")
        }
        fn open(&self) -> CatalogDatabase {
            CatalogDatabase::open(&self.path()).unwrap()
        }
        fn sql(&self) -> Connection {
            Connection::open(self.path()).unwrap()
        }
    }
    impl Drop for Scratch {
        fn drop(&mut self) {
            for file in [
                "isolated.sqlite3",
                "isolated.sqlite3-journal",
                "isolated.sqlite3-wal",
                "isolated.sqlite3-shm",
            ] {
                let path = self.0.join(file);
                if path.exists() {
                    fs::remove_file(path).unwrap();
                }
            }
            fs::remove_dir(&self.0).unwrap();
        }
    }
    fn bare(mpn: &str, status: &str) -> Value {
        json!({"mfr":"mfr","mpn":mpn,"schemaKey":"resistor","status":status})
    }
    fn verified(label: &str, ohm: u32) -> (Value, Value) {
        let doc = json!({
            "id":"spec","mfr":"mfr","fileSha256":super::super::package::sha256_hex(label.as_bytes()),"title":label
        });
        let mut part = bare("R-10k:B", "verified");
        part["specs"] = json!({"resistanceOhm":ohm});
        part["verification"] = json!({"verifiedAt":EARLY,"verifiedBy":"unit-test"});
        part["evidence"] = json!([{"docId":"spec","pageNo":1,"locatorText":"table","coveredFields":["specs.resistanceOhm"],"needsRecheck":false}]);
        (doc, part)
    }
    fn stage(
        id: &str,
        version: &str,
        stamp: &str,
        docs: &[Value],
        parts: &[Value],
    ) -> StagedArchive {
        let source = serde_json::to_vec(&json!({
            "protocolVersion":PROTOCOL,"packageId":id,"version":version,"generatedAt":stamp,
            "documents":docs,"parts":parts
        }))
        .unwrap();
        let mut zip = Cursor::new(Vec::new());
        exchange::pack(&source[..], &mut zip, NOW).unwrap();
        StagedArchive::read(&mut zip, NOW).unwrap()
    }
    fn apply(db: &CatalogDatabase, stage: &StagedArchive, source: &str, expected: u64) -> u64 {
        db.apply(
            stage,
            &Source::External(source.into()),
            expected,
            NOW,
            false,
        )
        .unwrap()
    }
    fn identity(row: &NativeRecord, generation: u64) -> DetailIdentity {
        DetailIdentity {
            expected_generation: generation,
            part_key: row.part_key.clone(),
            package_id: row.package_id.clone(),
            version: row.version.clone(),
            archive_sha256: row.archive_sha256.clone(),
        }
    }
    fn recovery(summary: &NativeSummary) -> HistoryRecovery {
        let item = &summary.history[0];
        HistoryRecovery {
            expected_generation: summary.generation,
            package_id: item.package_id.clone(),
            expected_source_id: item.source_id.clone(),
            expected_generated_at: item.generated_at.clone(),
            expected_versions: item.versions,
        }
    }

    #[test]
    fn native_summary_and_pages_keep_shadowing_and_exact_document_scope() {
        let scratch = Scratch::new();
        let db = scratch.open();
        let (doc, part) = verified("winner", 10000);
        let a = stage(
            "alpha",
            "old",
            EARLY,
            &[doc],
            &[part, bare("R-10K:B", "draft")],
        );
        let (doc, part) = verified("shadowed", 9000);
        let b = stage(
            "bravo",
            "first",
            EARLY,
            &[doc],
            &[part, bare("Z:off", "tombstone")],
        );
        let generation = apply(&db, &a, "a", 0);
        let generation = apply(&db, &b, "b", generation);
        let summary = db.native_summary().unwrap();
        assert_eq!(summary.generation, generation);
        assert_eq!(summary.counts.verified, 1);
        assert_eq!(summary.counts.draft, 1);
        assert_eq!(summary.counts.tombstone, 1);
        assert_eq!(
            summary
                .mounts
                .iter()
                .map(|m| (m.package_id.as_str(), m.shadowed_count))
                .collect::<Vec<_>>(),
            [("alpha", 0), ("bravo", 1)]
        );
        let first = db.native_page(generation, 0, 2).unwrap();
        assert_eq!(first.total, 3);
        assert_eq!(first.parts[0].part_key, "mfr:R-10K:B");
        assert_eq!(first.parts[1].part_key, KEY);
        assert_eq!(first.parts[1].record["specs"]["resistanceOhm"], 10000);
        assert!(first.parts[1].record.get("evidence").is_none());
        assert!(first.parts[1].record.get("verification").is_none());
        assert_eq!(
            db.native_page(generation, 2, 1).unwrap().parts[0].record["status"],
            "tombstone"
        );
        assert!(db.native_page(generation, 0, PAGE_ROWS + 1).is_err());
        assert!(db.native_page(generation, 4, 1).is_err());
        assert!(db.native_page(generation, 3, 1).unwrap().parts.is_empty());
        let id = identity(&first.parts[1], generation);
        let detail = db.native_detail(&id).unwrap().unwrap();
        assert_eq!(detail.documents[0]["title"], "winner");
        assert_eq!(detail.part.record["evidence"][0]["docId"], "spec");
        let mut forged = identity(&first.parts[1], generation);
        forged.archive_sha256 = "0".repeat(64);
        assert_eq!(
            db.native_detail(&forged).unwrap_err().code,
            "catalog-identity-conflict"
        );
        let (doc, part) = verified("new winner", 9500);
        let update = stage("alpha", "new", LATE, &[doc], &[part]);
        let next = apply(&db, &update, "a", generation);
        assert_ne!(
            db.native_summary().unwrap().snapshot_key,
            summary.snapshot_key
        );
        assert_eq!(db.native_detail(&id).unwrap_err().code, "stale-generation");
        assert_eq!(
            db.native_held_detail(&id, "reference")
                .unwrap()
                .unwrap()
                .documents[0]["title"],
            "winner"
        );
        assert!(db
            .native_held_detail(&forged, "reference")
            .unwrap()
            .is_none());
        assert_eq!(db.native_lookup(next, KEY).unwrap().unwrap().version, "new");
        assert_eq!(
            db.native_lookup(generation, KEY).unwrap_err().code,
            "stale-generation"
        );

        let page = db.native_page(next, 0, 1).unwrap();
        assert_eq!(
            db.native_detail(&identity(&page.parts[0], next))
                .unwrap()
                .unwrap()
                .documents[0]["title"],
            "new winner"
        );
    }

    #[test]
    fn explicit_recovery_clears_arbitration_and_grant_but_preserves_evidence() {
        let scratch = Scratch::new();
        let db = scratch.open();
        let (doc, part) = verified("preserved", 4700);
        let old = stage("archive", "r2", LATE, &[doc], &[part]);
        let changed = stage("archive", "r2", EARLY, &[], &[bare("R-10k:B", "draft")]);
        let generation = apply(&db, &old, "local", 0);
        let generation = db
            .mutate(
                generation,
                Mutation::Usage {
                    package_id: "archive".into(),
                    usage: Usage::Selection,
                },
            )
            .unwrap();
        assert!(db.native_summary().unwrap().history.is_empty());
        assert_eq!(
            db.apply(
                &changed,
                &Source::External("local".into()),
                generation,
                NOW,
                false
            )
            .unwrap_err()
            .code,
            "catalog-version-conflict"
        );
        let generation = db
            .mutate(generation, Mutation::Unmount("archive".into()))
            .unwrap();
        let state = db.native_summary().unwrap();
        assert_eq!(state.history.len(), 1);
        assert_eq!(state.history[0].versions, 1);
        assert_eq!(state.history[0].generated_at, LATE);
        let mut bad = recovery(&state);
        bad.expected_versions = 2;
        assert_eq!(
            db.recover_history(&bad).unwrap_err().code,
            "catalog-recovery-conflict"
        );
        assert_eq!(db.native_summary().unwrap().generation, generation);
        let cleared = db.recover_history(&recovery(&state)).unwrap();
        assert_eq!(cleared, generation + 1);
        assert!(db.native_summary().unwrap().history.is_empty());
        drop(db);

        let db = scratch.open();
        let sql = scratch.sql();
        assert_eq!(
            sql.query_row("SELECT count(*) FROM catalog_recovery", [], |r| r
                .get::<_, i64>(0))
                .unwrap(),
            1
        );
        assert_eq!(
            sql.query_row(
                "SELECT json_extract(raw_json,'$.title') FROM catalog_recovered_document",
                [],
                |r| r.get::<_, String>(0)
            )
            .unwrap(),
            "preserved"
        );
        assert_eq!(
            sql.query_row(
                "SELECT json_extract(raw_json,'$.evidence[0].docId') FROM catalog_recovered_part",
                [],
                |r| r.get::<_, String>(0)
            )
            .unwrap(),
            "spec"
        );
        assert_eq!(
            sql.query_row("SELECT count(*) FROM catalog_source_binding", [], |r| r
                .get::<_, i64>(0))
                .unwrap(),
            0
        );
        let next = apply(&db, &changed, "new-local-source", cleared);
        let effective = db.native_page(next, 0, 1).unwrap();
        assert_eq!(effective.parts[0].usage, "reference");
        assert_eq!(effective.parts[0].record["status"], "draft");
        assert_eq!(
            sql.query_row("SELECT count(*) FROM catalog_recovered_pack", [], |r| r
                .get::<_, i64>(0))
                .unwrap(),
            1
        );
    }

    #[test]
    fn stale_recovery_and_failed_archive_write_leave_unmounted_history_intact() {
        let scratch = Scratch::new();
        let db = scratch.open();
        let (doc, part) = verified("preserved", 100);
        let old = stage("archive", "old", LATE, &[doc], &[part]);
        let generation = apply(&db, &old, "a", 0);
        let generation = db
            .mutate(generation, Mutation::Unmount("archive".into()))
            .unwrap();
        let mut req = recovery(&db.native_summary().unwrap());
        req.expected_generation -= 1;
        assert_eq!(
            db.recover_history(&req).unwrap_err().code,
            "stale-generation"
        );

        let sql = scratch.sql();
        sql.execute_batch("CREATE TRIGGER stop_recovery BEFORE INSERT ON catalog_recovered_document BEGIN SELECT RAISE(ABORT, 'isolated recovery failure'); END;").unwrap();
        assert!(db
            .recover_history(&recovery(&db.native_summary().unwrap()))
            .is_err());
        let state = db.native_summary().unwrap();
        assert_eq!(state.generation, generation);
        assert_eq!(state.history.len(), 1);
        assert_eq!(
            sql.query_row("SELECT count(*) FROM catalog_recovery", [], |r| r
                .get::<_, i64>(0))
                .unwrap(),
            0
        );
        assert_eq!(
            sql.query_row("SELECT count(*) FROM catalog_pack", [], |r| r
                .get::<_, i64>(0))
                .unwrap(),
            1
        );
        sql.execute_batch("DROP TRIGGER stop_recovery").unwrap();
        drop(sql);
        drop(db);
        let reopened = scratch.open();
        assert_eq!(reopened.native_summary().unwrap().history.len(), 1);
    }
}
