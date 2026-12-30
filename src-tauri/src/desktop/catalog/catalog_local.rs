//! Isolated Catalog exchange orchestration. Its only caller is the native IPC boundary.
use super::{
    catalog_native_store::{
        preview_projection_size, DetailIdentity, HistoryRecovery, NativeDetail, NativeRecord,
    },
    catalog_store::{
        check_generation, plan_version, reserved, upgrade_can_reauthorize, CatalogDatabase,
        ImportApproval, Mutation, Source, StagedArchive, VersionPlan, VersionPoint,
        LEGACY_CONVERSION_ID, SEED_ID,
    },
    error::{CatalogError, Result},
};
use rusqlite::{params, OptionalExtension};
use serde::Serialize;
use std::{
    collections::{HashMap, HashSet},
    io::{Read, Seek},
    path::Path,
    sync::{Mutex, MutexGuard},
    time::{Duration, Instant, SystemTime},
};

#[cfg(not(test))]
const BUNDLED_SEED: &[u8] = include_bytes!(concat!(env!("OUT_DIR"), "/derate-seed.zip"));
#[cfg(test)]
const BUNDLED_SEED: &[u8] = include_bytes!(concat!(
    env!("CARGO_MANIFEST_DIR"),
    "/resources/catalog/seed.zip"
));

const IMPORT_LIMIT: usize = 4;
const IMPORT_TTL: Duration = Duration::from_secs(120);
const SNAPSHOTS_LIMIT: usize = 8;
const SNAPSHOT_TTL: Duration = Duration::from_secs(600);
const ROW_LIMIT: usize = 20_000;
const PAYLOAD_LIMIT: i64 = 16 << 20;

fn error(code: &str, message: &str) -> CatalogError {
    CatalogError::new(code, message)
}
pub(super) fn clock() -> Result<Duration> {
    SystemTime::now()
        .duration_since(SystemTime::UNIX_EPOCH)
        .map_err(|_| error("clock-invalid", "system clock precedes Unix epoch"))
}
fn lock<T>(mutex: &Mutex<T>) -> Result<MutexGuard<'_, T>> {
    mutex.lock().map_err(|_| {
        error(
            "catalog-local-lock",
            "catalog operation cannot acquire state",
        )
    })
}

#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Impact {
    pub(super) added: u64,
    pub(super) overridden: u64,
    pub(super) shadowed: u64,
    pub(super) draft: u64,
    pub(super) tombstone: u64,
    pub(super) retired_winners: u64,
}
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ImportPreview {
    pub(super) token: String,
    pub(super) expected_generation: u64,
    pub(super) package_id: String,
    pub(super) version: String,
    pub(super) archive_sha256: String,
    pub(super) generated_at: String,
    pub(super) part_count: usize,
    pub(super) source_changed: bool,
    pub(super) can_reauthorize_selection: bool,
    pub(super) current: Option<VersionPoint>,
    pub(super) highest: Option<VersionPoint>,
    pub(super) older_direction: Option<&'static str>,
    pub(super) impact: Impact,
}
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct HistoryPreview {
    pub(super) token: String,
    pub(super) expected_generation: u64,
    pub(super) package_id: String,
    pub(super) source_id: String,
    pub(super) generated_at: String,
    pub(super) versions: Vec<String>,
}

enum Pending {
    Import {
        expected: u64,
        source: Source,
        staged: Box<StagedArchive>,
        older: bool,
        can_reauthorize_selection: bool,
    },
    History(HistoryRecovery),
}

#[derive(Clone, Debug, Eq, Hash, PartialEq)]
struct Identity {
    part: String,
    package: String,
    version: String,
    hash: String,
}
impl Identity {
    fn from_detail(id: &DetailIdentity) -> Self {
        Self {
            part: id.part_key.clone(),
            package: id.package_id.clone(),
            version: id.version.clone(),
            hash: id.archive_sha256.clone(),
        }
    }
}
struct Snapshot {
    generation: u64,
    identities: HashMap<Identity, String>,
    packages: HashSet<String>,
}

pub(super) struct LocalPipeline {
    pub(super) database: CatalogDatabase,
    operations: Mutex<()>,
    pending: Mutex<HashMap<String, (Instant, Pending)>>,
    snapshots: Mutex<HashMap<String, (Instant, Snapshot)>>,
}
impl LocalPipeline {
    #[cfg(test)]
    pub(super) fn open(path: &Path) -> Result<Self> {
        Ok(Self::from_database(CatalogDatabase::open(path)?))
    }
    fn from_database(database: CatalogDatabase) -> Self {
        Self {
            database,
            operations: Mutex::new(()),
            pending: Mutex::new(HashMap::new()),
            snapshots: Mutex::new(HashMap::new()),
        }
    }

    pub(super) fn open_profile(app_root: &Path, clock: Duration) -> Result<Self> {
        // Existing profiles are independent of the embedded archive. Only fresh
        // creation loads and validates the seed before publishing persistent data.
        let db = CatalogDatabase::open_profile(app_root, Self::bundled_seed, clock)?;
        Ok(Self::from_database(db))
    }

    fn bundled_seed(now: Duration) -> Result<StagedArchive> {
        let seed = StagedArchive::read(&mut std::io::Cursor::new(BUNDLED_SEED), now)?;
        if seed.receipt.package_id != SEED_ID {
            return Err(error(
                "catalog-source-conflict",
                "Built-in Catalog 1.0 Seed has unexpected identity",
            ));
        }
        Ok(seed)
    }

    #[cfg(test)]
    pub(super) fn install_seed_if_empty(&self, utc_now: Duration) -> Result<()> {
        if self.database.generation()? == 0 {
            self.restore_seed(0, utc_now)?;
        }
        Ok(())
    }

    pub(super) fn restore_seed(&self, expected: u64, utc_now: Duration) -> Result<u64> {
        let seed = Self::bundled_seed(utc_now)?;
        self.restore_seed_from(&seed, expected, utc_now)
    }

    pub(super) fn restore_seed_from(
        &self,
        seed: &StagedArchive,
        expected: u64,
        utc_now: Duration,
    ) -> Result<u64> {
        if seed.receipt.package_id != SEED_ID {
            return Err(error(
                "catalog-source-conflict",
                "Built-in Catalog 1.0 Seed has unexpected identity",
            ));
        }
        let _gate = lock(&self.operations)?;
        let mounted: Option<(String, String, String)> = {
            let connection = self.database.lock()?;
            check_generation(&connection, expected)?;
            connection
                .query_row(
                    "SELECT p.origin, m.version, p.archive_sha256 \
                     FROM catalog_mount m \
                     JOIN catalog_pack p USING(package_id, version) \
                     WHERE m.package_id = 'deratereference-seed'",
                    [],
                    |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
                )
                .optional()?
        };
        if let Some((origin, version, archive_sha256)) = mounted {
            if origin == "embedded" && version == seed.receipt.version {
                if archive_sha256 != seed.receipt.archive_sha256 {
                    return Err(error(
                        "catalog-version-immutable",
                        "Built-in Seed version already exists with different archive bytes",
                    ));
                }
                // The normal mutation gate also checks an already-enabled Seed
                // against the effective snapshot budget without advancing generation.
                return self.database.mutate(
                    expected,
                    Mutation::Enabled {
                        package_id: "deratereference-seed".into(),
                        enabled: true,
                    },
                );
            }
        }
        self.database
            .apply(seed, &Source::Embedded, expected, utc_now, false)
    }

    fn issue(&self, value: Pending, now: Instant) -> Result<String> {
        let mut pending = lock(&self.pending)?;
        pending.retain(|_, (issued, _)| now.saturating_duration_since(*issued) < IMPORT_TTL);
        if pending.len() >= IMPORT_LIMIT {
            return Err(error(
                "preview-unavailable",
                "too many open catalog previews",
            ));
        }
        let token = uuid::Uuid::new_v4().to_string();
        pending.insert(token.clone(), (now, value));
        Ok(token)
    }
    fn take(&self, token: &str, now: Instant) -> Result<Pending> {
        let mut pending = lock(&self.pending)?;
        let selected = pending.remove(token);
        pending.retain(|_, (issued, _)| now.saturating_duration_since(*issued) < IMPORT_TTL);
        let Some((issued, value)) = selected else {
            return Err(error(
                "preview-invalid",
                "catalog preview is absent or already consumed",
            ));
        };
        if now.saturating_duration_since(issued) >= IMPORT_TTL {
            return Err(error("preview-expired", "catalog preview has expired"));
        }
        Ok(value)
    }
    pub(super) fn discard(&self, token: &str) -> Result<()> {
        lock(&self.pending)?.remove(token);
        Ok(())
    }
    pub(super) fn clear_for_close(&self) -> Result<()> {
        self.pending
            .try_lock()
            .map_err(|_| {
                error(
                    "database-unavailable",
                    "Catalog pending imports have not drained",
                )
            })?
            .clear();
        self.snapshots
            .try_lock()
            .map_err(|_| error("database-unavailable", "Catalog snapshots have not drained"))?
            .clear();
        Ok(())
    }

    pub(super) fn expire(&self, now: Instant) {
        if let Ok(mut pending) = self.pending.lock() {
            pending.retain(|_, (issued, _)| now.saturating_duration_since(*issued) < IMPORT_TTL);
        }
        if let Ok(mut holds) = self.snapshots.lock() {
            holds.retain(|_, (issued, _)| now.saturating_duration_since(*issued) < SNAPSHOT_TTL);
        }
    }
    pub(super) fn cancel_all(&self) {
        if let Ok(mut pending) = self.pending.lock() {
            pending.clear();
        }
        if let Ok(mut holds) = self.snapshots.lock() {
            holds.clear();
        }
    }

    pub(super) fn preview(
        &self,
        reader: &mut (impl Read + Seek),
        expected: u64,
        utc_now: Duration,
        now: Instant,
    ) -> Result<ImportPreview> {
        let staged = StagedArchive::read(reader, utc_now)?;
        let r = &staged.receipt;
        let payload: i64 = staged.connection.query_row(
            "SELECT coalesce(sum(length(CAST(raw AS BLOB))),0) FROM part",
            [],
            |row| row.get(0),
        )?;
        if r.part_count > ROW_LIMIT || payload > PAYLOAD_LIMIT {
            return Err(error(
                "catalog-local-budget",
                "archive exceeds the isolated full-snapshot budget",
            ));
        }
        if reserved(&r.package_id) || r.package_id == LEGACY_CONVERSION_ID {
            return Err(error(
                "catalog-source-conflict",
                "reserved package identity cannot be imported from a file",
            ));
        }
        // File selection proves neither authorship nor producer continuity.
        // A changed archive requires explicit confirmation and loses any old grant.
        let source = format!("archive:{}", r.archive_sha256);
        let _gate = lock(&self.operations)?;
        let (source_changed, can_reauthorize_selection, impact, version) =
            preview_impact(&self.database, &staged, expected, &source)?;
        let mut result = ImportPreview {
            token: String::new(),
            expected_generation: expected,
            package_id: r.package_id.clone(),
            version: r.version.clone(),
            archive_sha256: r.archive_sha256.clone(),
            generated_at: r.generated_at.clone(),
            part_count: r.part_count,
            source_changed,
            can_reauthorize_selection,
            current: version.current,
            highest: version.highest,
            older_direction: version.direction,
            impact,
        };
        result.token = self.issue(
            Pending::Import {
                expected,
                source: Source::External(source),
                staged: Box::new(staged),
                older: version.older,
                can_reauthorize_selection,
            },
            now,
        )?;
        Ok(result)
    }
    #[cfg(test)]
    pub(super) fn confirm(
        &self,
        token: &str,
        replace_source: bool,
        utc_now: Duration,
        now: Instant,
    ) -> Result<u64> {
        self.confirm_import(token, replace_source, false, utc_now, now)
    }

    #[cfg(test)]
    pub(super) fn confirm_import(
        &self,
        token: &str,
        replace_source: bool,
        use_older_version: bool,
        utc_now: Duration,
        now: Instant,
    ) -> Result<u64> {
        self.confirm_import_with_selection(
            token,
            replace_source,
            use_older_version,
            false,
            utc_now,
            now,
        )
    }

    pub(super) fn confirm_import_with_selection(
        &self,
        token: &str,
        replace_source: bool,
        use_older_version: bool,
        reauthorize_selection: bool,
        utc_now: Duration,
        now: Instant,
    ) -> Result<u64> {
        let _gate = lock(&self.operations)?;
        match self.take(token, now)? {
            Pending::Import {
                expected,
                source,
                staged,
                older,
                can_reauthorize_selection,
            } => {
                if reauthorize_selection && !can_reauthorize_selection {
                    return Err(error(
                        "catalog-selection-ineligible",
                        "preview cannot grant selection",
                    ));
                }
                if use_older_version && !older {
                    return Err(error(
                        "preview-invalid",
                        "preview does not authorize older-version selection",
                    ));
                }
                self.database.apply_confirmed(
                    &staged,
                    &source,
                    expected,
                    utc_now,
                    ImportApproval {
                        replace_source,
                        use_older_version,
                        reauthorize_selection,
                    },
                )
            }
            _ => Err(error("preview-invalid", "wrong catalog confirmation type")),
        }
    }
    pub(super) fn change(&self, expected: u64, change: Mutation) -> Result<u64> {
        let _gate = lock(&self.operations)?;
        self.database.mutate(expected, change)
    }

    pub(super) fn history_preview(
        &self,
        expected: u64,
        id: &str,
        now: Instant,
    ) -> Result<HistoryPreview> {
        let _gate = lock(&self.operations)?;
        let (source_id, generated_at, versions) =
            self.database.native_recovery_candidate(expected, id)?;
        self.assert_recoverable_not_held(id, now)?;
        let token = self.issue(
            Pending::History(HistoryRecovery {
                expected_generation: expected,
                package_id: id.to_owned(),
                expected_source_id: source_id.clone(),
                expected_generated_at: generated_at.clone(),
                expected_versions: versions
                    .len()
                    .try_into()
                    .map_err(|_| error("catalog-local-budget", "too many historical versions"))?,
            }),
            now,
        )?;
        Ok(HistoryPreview {
            token,
            expected_generation: expected,
            package_id: id.to_owned(),
            source_id,
            generated_at,
            versions,
        })
    }
    pub(super) fn history_confirm(&self, token: &str, now: Instant) -> Result<u64> {
        let _gate = lock(&self.operations)?;
        match self.take(token, now)? {
            Pending::History(value) => {
                self.assert_recoverable_not_held(&value.package_id, now)?;
                let generation = self.database.recover_history(&value)?;
                lock(&self.pending)?.clear();
                Ok(generation)
            }
            _ => Err(error("preview-invalid", "wrong catalog confirmation type")),
        }
    }
    fn assert_recoverable_not_held(&self, id: &str, now: Instant) -> Result<()> {
        let mut held = lock(&self.snapshots)?;
        held.retain(|_, (issued, _)| now.saturating_duration_since(*issued) < SNAPSHOT_TTL);
        if held.values().any(|(_, snap)| snap.packages.contains(id)) {
            return Err(error(
                "catalog-history-in-use",
                "a retained catalog snapshot still references this package",
            ));
        }
        Ok(())
    }
    pub(super) fn hold(&self, expected: u64, now: Instant) -> Result<String> {
        let _gate = lock(&self.operations)?;
        let mut holds = lock(&self.snapshots)?;
        holds.retain(|_, (issued, _)| now.saturating_duration_since(*issued) < SNAPSHOT_TTL);
        if holds.len() >= SNAPSHOTS_LIMIT {
            return Err(error("catalog-local-budget", "too many retained snapshots"));
        }
        let mut connection = self.database.lock()?;
        let tx = connection.transaction()?;
        check_generation(&tx, expected)?;
        let packages = {
            let mut stmt = tx.prepare("SELECT DISTINCT package_id FROM catalog_effective_part")?;
            let rows = stmt.query_map([], |row| row.get::<_, String>(0))?;
            let mut packages = HashSet::new();
            for row in rows {
                if packages.len() >= ROW_LIMIT {
                    return Err(error(
                        "catalog-local-budget",
                        "too many sources for retained snapshot",
                    ));
                }
                packages.insert(row?);
            }
            packages
        };
        let mut identities = HashMap::new();
        {
            let mut stmt = tx.prepare(
                "SELECT e.part_key,e.package_id,e.version,p.archive_sha256,m.usage
                 FROM catalog_effective_part e JOIN catalog_mount m USING(package_id,version)
                   JOIN catalog_pack p USING(package_id,version)
                 WHERE e.status='verified'",
            )?;
            let rows = stmt.query_map([], |r| {
                Ok((
                    Identity {
                        part: r.get(0)?,
                        package: r.get(1)?,
                        version: r.get(2)?,
                        hash: r.get(3)?,
                    },
                    r.get(4)?,
                ))
            })?;
            let mut bytes = 0usize;
            for row in rows {
                let (identity, usage): (Identity, String) = row?;
                bytes += 256
                    + 4 * (identity.part.len()
                        + identity.package.len()
                        + identity.version.len()
                        + 64);
                if identities.len() >= ROW_LIMIT || bytes > PAYLOAD_LIMIT as usize {
                    return Err(error(
                        "catalog-local-budget",
                        "retained snapshot exceeds its index budget",
                    ));
                }
                identities.insert(identity, usage);
            }
        }
        tx.commit()?;
        let token = uuid::Uuid::new_v4().to_string();
        holds.insert(
            token.clone(),
            (
                now,
                Snapshot {
                    generation: expected,
                    identities,
                    packages,
                },
            ),
        );
        Ok(token)
    }
    pub(super) fn release(&self, token: &str) -> Result<()> {
        let _gate = lock(&self.operations)?;
        lock(&self.snapshots)?.remove(token);
        Ok(())
    }
    pub(super) fn detail(
        &self,
        id: &DetailIdentity,
        snapshot: Option<&str>,
        now: Instant,
    ) -> Result<Option<NativeDetail>> {
        let Some(token) = snapshot else {
            return self.database.native_detail(id);
        };
        let _gate = lock(&self.operations)?;
        let mut holds = lock(&self.snapshots)?;
        holds.retain(|_, (issued, _)| now.saturating_duration_since(*issued) < SNAPSHOT_TTL);
        let Some((last, held)) = holds.get_mut(token) else {
            return Err(error(
                "catalog-snapshot-unavailable",
                "snapshot not retained or expired",
            ));
        };
        if held.generation != id.expected_generation {
            return Err(error(
                "stale-generation",
                "snapshot generation does not match",
            ));
        }
        let identity = Identity::from_detail(id);
        let usage = held.identities.get(&identity).ok_or_else(|| {
            error(
                "catalog-snapshot-unavailable",
                "record was not a winner in the retained snapshot",
            )
        })?;
        let detail = self.database.native_held_detail(id, usage)?;
        *last = now;
        Ok(detail)
    }

    pub(super) fn lookup(&self, expected: u64, key: &str) -> Result<Option<NativeRecord>> {
        self.database.native_lookup(expected, key)
    }
}

fn preview_impact(
    db: &CatalogDatabase,
    staged: &StagedArchive,
    expected: u64,
    source: &str,
) -> Result<(bool, bool, Impact, VersionPlan)> {
    let mut connection = db.lock()?;
    let tx = connection.transaction()?;
    check_generation(&tx, expected)?;
    let r = &staged.receipt;
    let id = &r.package_id;
    let bound_source: Option<String> = tx
        .query_row(
            "SELECT source_id FROM catalog_source_binding WHERE package_id=?1",
            [id],
            |x| x.get(0),
        )
        .optional()?;
    let source_changed =
        bound_source.is_some_and(|current| current != format!("external:{source}"));
    let version = plan_version(&tx, r, source_changed)?;
    let can_reauthorize_selection = upgrade_can_reauthorize(&tx, r, source_changed, &version)?;
    let existing: Option<(String, bool, i64, String)> = tx
        .query_row(
            "SELECT version,enabled,priority,usage FROM catalog_mount WHERE package_id=?1",
            [id],
            |x| Ok((x.get(0)?, x.get(1)?, x.get(2)?, x.get(3)?)),
        )
        .optional()?;
    let already_mounted = existing
        .as_ref()
        .is_some_and(|(version, _, _, _)| version == &r.version);
    let enabled = existing.as_ref().is_none_or(|(_, enabled, _, _)| *enabled);
    let tail: Option<(String, i64)> = tx
        .query_row(
            "SELECT package_id,priority FROM catalog_mount ORDER BY priority DESC LIMIT 1",
            [],
            |x| Ok((x.get(0)?, x.get(1)?)),
        )
        .optional()?;
    let insert_before_seed =
        existing.is_none() && tail.as_ref().is_some_and(|(id, _)| reserved(id));
    let priority = existing.as_ref().map(|(_, _, p, _)| *p).or_else(|| {
        tail.as_ref()
            .and_then(|(tail_id, p)| reserved(tail_id).then_some(*p))
    });
    let prospective_priority = match priority {
        Some(priority) => priority,
        None => tail.as_ref().map_or(Ok(0), |(_, p)| {
            p.checked_add(1)
                .ok_or_else(|| error("catalog-conflict", "mount ordering exhausted"))
        })?,
    };
    // Reauthorization is a confirm-time choice; both permitted usage strings
    // have the same serialized length.
    let usage = existing
        .as_ref()
        .filter(|_| !source_changed)
        .map_or("reference", |(_, _, _, usage)| usage.as_str());
    let mut impact = Impact::default();
    let mut incoming = HashSet::new();
    let mut rows = staged
        .connection
        .prepare("SELECT key,schema_key,status FROM part ORDER BY key")?;
    let records = rows.query_map([], |x| {
        Ok((
            x.get::<_, String>(0)?,
            x.get::<_, String>(1)?,
            x.get::<_, String>(2)?,
        ))
    })?;
    let mut other = tx.prepare(
        "SELECT r.schema_key,m.priority FROM catalog_pack_part r
         JOIN catalog_mount m USING(package_id,version)
         WHERE m.enabled=1 AND r.part_key=?1 AND m.package_id<>?2 ORDER BY m.priority",
    )?;
    let mut old_exists = tx.prepare("SELECT 1 FROM catalog_effective_part WHERE part_key=?1")?;
    for record in records {
        let (key, schema, status) = record?;
        if status == "draft" {
            impact.draft += 1
        }
        if status == "tombstone" {
            impact.tombstone += 1
        }
        let mut candidates = other.query(params![key, id])?;
        let mut stronger_other = false;
        while let Some(c) = candidates.next()? {
            let other_schema: String = c.get(0)?;
            let other_priority: i64 = c.get(1)?;
            if enabled && schema != other_schema {
                return Err(error(
                    "catalog-conflict",
                    "same part identity has different schemas across enabled mounts",
                )
                .for_part(id, &key));
            }
            stronger_other |= priority.is_none_or(|own| other_priority < own);
        }
        if !enabled || stronger_other {
            impact.shadowed += 1;
        } else if !already_mounted {
            if old_exists.exists([&key])? {
                impact.overridden += 1
            } else {
                impact.added += 1
            }
        }
        incoming.insert(key);
    }
    let mut old = tx.prepare("SELECT part_key FROM catalog_effective_part WHERE package_id=?1")?;
    let old_keys = old.query_map([id], |row| row.get::<_, String>(0))?;
    for key in old_keys {
        if !incoming.contains(&key?) {
            impact.retired_winners += 1;
        }
    }
    drop(old);
    drop(old_exists);
    drop(other);
    preview_projection_size(
        &tx,
        staged,
        prospective_priority,
        insert_before_seed,
        enabled,
        usage,
    )?
    .check(None)?;
    tx.commit()?;
    Ok((source_changed, can_reauthorize_selection, impact, version))
}

#[cfg(test)]
#[path = "catalog_local_tests.rs"]
mod tests;
