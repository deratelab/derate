//! Multi-package Catalog 1.0 SQLite v6 store.
#[cfg(test)]
use super::catalog_schema::PreflightPath;
use super::{
    catalog_native_store::{effective_projection_size, ProjectionSize},
    catalog_schema::{
        self, check_plain_dir, detect_legacy_databases, plain_file_exists, preflight_existing,
        publish_no_overwrite, sidecar, GroupSnapshot, ISOLATED_DIAGNOSTIC_BUDGET_BYTES, SIDECARS,
    },
    error::{CatalogError, Result},
    exchange::{self, Receipt},
    package,
};
use rusqlite::{
    params, Connection, OpenFlags, OptionalExtension, Row, Transaction, TransactionBehavior,
};
use serde::Serialize;
use serde_json::Value;
use std::{
    collections::BTreeSet,
    io::{Read, Seek},
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        Mutex, MutexGuard,
    },
    time::{Duration, Instant},
};

// Do not grant selection to already converted reference archives.
pub(super) const LEGACY_CONVERSION_ID: &str = "legacy-lite-file";
pub(super) const SEED_ID: &str = "deratereference-seed";
pub(super) fn reserved(id: &str) -> bool {
    id == SEED_ID
        || id
            .strip_prefix(SEED_ID)
            .is_some_and(|suffix| suffix.starts_with('-'))
}
fn failure(code: &str, detail: &str) -> CatalogError {
    CatalogError::new(code, detail)
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) enum Source {
    External(String),
    Embedded,
}
impl Source {
    fn validate(&self, package_id: &str) -> Result<(String, &'static str)> {
        match self {
            Self::External(id)
                if !reserved(package_id)
                    && package_id != LEGACY_CONVERSION_ID
                    && !id.trim().is_empty()
                    && id.len() <= 256
                    && !id.chars().any(char::is_control) =>
            {
                Ok((format!("external:{id}"), "external"))
            }
            Self::Embedded if reserved(package_id) => Ok(("embedded".into(), "embedded")),
            _ => Err(failure(
                "catalog-source-conflict",
                "invalid local source or reserved package identity",
            )),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Usage {
    Reference,
    Selection,
}
impl Usage {
    fn wire(self) -> &'static str {
        match self {
            Self::Reference => "reference",
            Self::Selection => "selection",
        }
    }
}
pub(super) enum Mutation {
    Usage { package_id: String, usage: Usage },
    Enabled { package_id: String, enabled: bool },
    Reorder(Vec<String>),
    Unmount(String),
    DisableBatch(Vec<String>),
}

#[cfg(test)]
#[derive(Debug)]
pub(super) struct EffectivePart {
    pub(super) package_id: String,
    pub(super) version: String,
    pub(super) status: String,
    pub(super) usage: Usage,
    pub(super) raw: Value,
}

// An empty filename gives SQLite its own private temporary database; the file
// is deleted on close. Staging is neither the live connection nor an app-data path.
pub(super) struct StagedArchive {
    pub(super) connection: Connection,
    pub(super) receipt: Receipt,
}
impl StagedArchive {
    pub(super) fn read(reader: &mut (impl Read + Seek), now: Duration) -> Result<Self> {
        let mut connection = Connection::open("")?;
        connection.execute_batch(
            "CREATE TABLE document(id TEXT PRIMARY KEY, mfr TEXT, sha TEXT, raw TEXT) STRICT;
             CREATE TABLE part(key TEXT PRIMARY KEY, mfr TEXT, mpn TEXT,
                               schema_key TEXT, status TEXT, raw TEXT) STRICT;",
        )?;
        let tx = connection.transaction()?;
        let receipt = {
            let mut document = tx.prepare("INSERT INTO document VALUES (?1,?2,?3,?4)")?;
            let mut part = tx.prepare("INSERT INTO part VALUES (?1,?2,?3,?4,?5,?6)")?;
            exchange::visit(
                reader,
                now,
                |row| {
                    document.execute(params![
                        text(row, "id")?,
                        text(row, "mfr")?,
                        text(row, "fileSha256")?.to_ascii_lowercase(),
                        serde_json::to_string(row)?
                    ])?;
                    Ok(())
                },
                |key, row| {
                    let mut raw = row.clone();
                    let mpn = text(row, "mpn")?.trim();
                    raw["mpn"] = Value::String(mpn.to_owned());
                    part.execute(params![
                        key,
                        text(row, "mfr")?,
                        mpn,
                        text(row, "schemaKey")?,
                        text(row, "status")?,
                        serde_json::to_string(&raw)?
                    ])?;
                    Ok(())
                },
            )?
        };
        tx.commit()?;
        Ok(Self {
            connection,
            receipt,
        })
    }

    fn copy_into(&self, tx: &Transaction<'_>) -> Result<()> {
        let id = &self.receipt.package_id;
        let version = &self.receipt.version;
        let mut docs = self
            .connection
            .prepare("SELECT id,mfr,sha,raw FROM document ORDER BY id")?;
        let mut doc_rows = docs.query([])?;
        let mut insert_doc = tx.prepare(
            "INSERT INTO catalog_document(package_id,version,doc_id,mfr,file_sha256,raw_json)
             VALUES (?1,?2,?3,?4,?5,?6)",
        )?;
        while let Some(row) = doc_rows.next()? {
            insert_doc.execute(params![
                id,
                version,
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, String>(3)?
            ])?;
        }
        let mut parts = self
            .connection
            .prepare("SELECT key,mfr,mpn,schema_key,status,raw FROM part ORDER BY key")?;
        let mut part_rows = parts.query([])?;
        let mut insert_part = tx.prepare(
            "INSERT INTO catalog_pack_part(package_id,version,part_key,mfr,mpn,schema_key,status,raw_json)
             VALUES (?1,?2,?3,?4,?5,?6,?7,?8)"
        )?;
        let mut count = 0;
        while let Some(row) = part_rows.next()? {
            insert_part.execute(params![
                id,
                version,
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, String>(3)?,
                row.get::<_, String>(4)?,
                row.get::<_, String>(5)?
            ])?;
            count += 1;
        }
        if count != self.receipt.part_count {
            return Err(failure("catalog-conflict", "staged part count mismatch"));
        }
        Ok(())
    }
}

fn text<'a>(value: &'a Value, key: &str) -> Result<&'a str> {
    value[key]
        .as_str()
        .ok_or_else(|| failure("catalog-conflict", "staged record has no required field"))
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct VersionPoint {
    pub(super) version: String,
    pub(super) generated_at: String,
    pub(super) archive_sha256: String,
    #[serde(skip)]
    order: String,
}

pub(super) struct VersionPlan {
    pub(super) current: Option<VersionPoint>,
    pub(super) highest: Option<VersionPoint>,
    pub(super) known: bool,
    pub(super) older: bool,
    pub(super) no_op: bool,
    pub(super) direction: Option<&'static str>,
}

#[derive(Default)]
pub(super) struct ImportApproval {
    pub(super) replace_source: bool,
    pub(super) use_older_version: bool,
    pub(super) reauthorize_selection: bool,
}

pub(super) fn upgrade_can_reauthorize(
    db: &Connection,
    receipt: &Receipt,
    source_changed: bool,
    plan: &VersionPlan,
) -> Result<bool> {
    if !source_changed
        || plan.no_op
        || plan.older
        || reserved(&receipt.package_id)
        || receipt.package_id == LEGACY_CONVERSION_ID
    {
        return Ok(false);
    }
    let Some(previous) = &plan.current else {
        return Ok(false);
    };
    if package::timestamp_order(&receipt.generated_at)? <= previous.order
        || previous.archive_sha256 == receipt.archive_sha256
    {
        return Ok(false);
    }
    Ok(db
        .prepare(
            "SELECT 1 FROM catalog_mount m JOIN catalog_pack p USING(package_id,version)
         WHERE m.package_id=?1 AND m.enabled=1 AND m.usage='selection'
           AND p.origin='external' AND p.source_id=m.source_id
           AND p.version=?2 AND p.archive_sha256=?3",
        )?
        .exists(params![
            receipt.package_id,
            previous.version,
            previous.archive_sha256
        ])?)
}

pub(super) fn plan_version(
    db: &Connection,
    receipt: &Receipt,
    source_changed: bool,
) -> Result<VersionPlan> {
    let id = &receipt.package_id;
    let order = package::timestamp_order(&receipt.generated_at)?;
    let exact: Option<String> = db
        .query_row(
            "SELECT archive_sha256 FROM catalog_pack WHERE package_id=?1 AND version=?2",
            params![id, receipt.version],
            |row| row.get(0),
        )
        .optional()?;
    if exact
        .as_deref()
        .is_some_and(|digest| digest != receipt.archive_sha256.as_str())
    {
        return Err(failure(
            "catalog-version-conflict",
            "same package and version have different archive identity",
        ));
    }
    let read = |row: &Row<'_>| {
        Ok(VersionPoint {
            version: row.get(0)?,
            generated_at: row.get(1)?,
            archive_sha256: row.get(2)?,
            order: row.get(3)?,
        })
    };
    let highest = db
        .query_row(
            "SELECT version,generated_at,archive_sha256,generated_order FROM catalog_pack
         WHERE package_id=?1 ORDER BY generated_order DESC,version LIMIT 1",
            [id],
            read,
        )
        .optional()?;
    let current = db
        .query_row(
            "SELECT p.version,p.generated_at,p.archive_sha256,p.generated_order
         FROM catalog_mount m JOIN catalog_pack p USING(package_id,version) WHERE m.package_id=?1",
            [id],
            read,
        )
        .optional()?;
    if exact.is_none() && highest.as_ref().is_some_and(|high| high.order == order) {
        return Err(failure(
            "catalog-version-rollback",
            "unknown version at the same time as the high-water mark",
        ));
    }
    let no_op = exact.is_some()
        && !source_changed
        && current
            .as_ref()
            .is_some_and(|point| point.version == receipt.version);
    let older = !no_op && highest.as_ref().is_some_and(|high| order < high.order);
    let direction = older.then(
        || match current.as_ref().map(|point| order.cmp(&point.order)) {
            Some(std::cmp::Ordering::Less) => "backward",
            Some(std::cmp::Ordering::Greater) => "forward",
            Some(std::cmp::Ordering::Equal) => "same-time",
            None => "unmounted",
        },
    );
    Ok(VersionPlan {
        current,
        highest,
        known: exact.is_some(),
        older,
        no_op,
        direction,
    })
}

struct StagingFile(PathBuf);
impl Drop for StagingFile {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.0);
        for suffix in SIDECARS {
            let _ = std::fs::remove_file(sidecar(&self.0, suffix));
        }
    }
}

type SeedLoader = fn(Duration) -> Result<StagedArchive>;
pub(super) struct CatalogDatabase {
    connection: Mutex<Option<Connection>>,
    closing: AtomicBool,
    target: PathBuf,
    #[cfg(test)]
    preflight_path: PreflightPath,
    legacy_detected: bool,
}
pub(super) struct ConnectionGuard<'a>(MutexGuard<'a, Option<Connection>>);
impl std::ops::Deref for ConnectionGuard<'_> {
    type Target = Connection;
    fn deref(&self) -> &Connection {
        self.0.as_ref().expect("checked connection guard")
    }
}
impl std::ops::DerefMut for ConnectionGuard<'_> {
    fn deref_mut(&mut self) -> &mut Connection {
        self.0.as_mut().expect("checked connection guard")
    }
}
impl CatalogDatabase {
    /// Open or freshly initialize a pure v6 SQLite catalog at `path`.
    #[cfg(test)]
    pub(super) fn open(path: &Path) -> Result<Self> {
        Self::open_internal(path, None, None, ISOLATED_DIAGNOSTIC_BUDGET_BYTES)
    }

    #[cfg(test)]
    pub(super) fn open_with_budget(path: &Path, budget: u64) -> Result<Self> {
        Self::open_internal(path, None, None, budget)
    }

    /// Opens the Catalog profile database at `<app_root>/catalog/catalog.sqlite3`.
    /// Rejects initialization without touching legacy files if `<app_root>/catalog-v2/catalog.sqlite3`
    /// or `<app_root>/catalog-exchange.sqlite3` (or their sidecars) exists while the new DB is absent.
    pub(super) fn open_profile(app_root: &Path, seed: SeedLoader, clock: Duration) -> Result<Self> {
        check_plain_dir(app_root)?;
        let catalog_dir = app_root.join("catalog");
        check_plain_dir(&catalog_dir)?;
        let target = catalog_dir.join("catalog.sqlite3");
        Self::open_internal(
            &target,
            Some(app_root),
            Some((seed, clock)),
            ISOLATED_DIAGNOSTIC_BUDGET_BYTES,
        )
    }

    fn open_internal(
        target: &Path,
        app_root: Option<&Path>,
        initial_seed: Option<(SeedLoader, Duration)>,
        diagnostic_budget: u64,
    ) -> Result<Self> {
        if plain_file_exists(&target.with_extension("recovery-required"))? {
            return Err(failure(
                "database-recovery-required",
                "Catalog recovery marker is present; original database preserved",
            ));
        }
        if let Some(parent) = target.parent() {
            if !parent.as_os_str().is_empty() {
                check_plain_dir(parent)?;
            }
        }
        let exists = plain_file_exists(target)?;
        if !exists {
            for suffix in SIDECARS {
                if plain_file_exists(&sidecar(target, suffix))? {
                    return Err(failure(
                        "database-recovery-required",
                        "orphaned target SQLite sidecars; original files preserved",
                    ));
                }
            }
            if let Some(root) = app_root {
                if detect_legacy_databases(root)? {
                    return Err(failure(
                        "database-version-unsupported",
                        "检测到旧版或预发布元器件库，原文件未改写；请关闭旧程序、完整备份旧库组并在兼容环境导出，移走旧库组或改用独立干净环境后再启动。",
                    ));
                }
            }
            let initial_seed = match initial_seed {
                Some((load, clock)) => Some((load(clock)?, clock)),
                None => None,
            };
            let connection = Self::create_fresh(
                target,
                initial_seed.as_ref().map(|(seed, clock)| (seed, *clock)),
            )?;
            return Ok(Self {
                connection: Mutex::new(Some(connection)),
                closing: AtomicBool::new(false),
                target: target.to_path_buf(),
                #[cfg(test)]
                preflight_path: PreflightPath::FreshCreate,
                legacy_detected: false,
            });
        }

        let (_preflight_path, before) = preflight_existing(target, diagnostic_budget)?;
        let legacy_detected = match app_root {
            Some(root) => detect_legacy_databases(root)?,
            None => false,
        };
        // Re-verify file group identity immediately before opening the writable handle.
        if GroupSnapshot::capture(target)? != before
            || plain_file_exists(&target.with_extension("recovery-required"))?
        {
            return Err(failure(
                "database-recovery-required",
                "Catalog database changed before opening write path; original preserved",
            ));
        }
        let connection = Connection::open_with_flags(
            target,
            OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_NO_MUTEX,
        )?;
        connection.busy_timeout(Duration::from_secs(5))?;
        connection.pragma_update(None, "foreign_keys", "ON")?;
        Ok(Self {
            connection: Mutex::new(Some(connection)),
            closing: AtomicBool::new(false),
            target: target.to_path_buf(),
            #[cfg(test)]
            preflight_path: _preflight_path,
            legacy_detected,
        })
    }

    fn create_fresh(
        target: &Path,
        initial_seed: Option<(&StagedArchive, Duration)>,
    ) -> Result<Connection> {
        let parent = target.parent().ok_or_else(|| {
            failure(
                "database-recovery-required",
                "target has no profile directory",
            )
        })?;
        let staging_path = parent.join(format!(".catalog-init-{}.sqlite3", uuid::Uuid::new_v4()));
        std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&staging_path)?;
        let staging = StagingFile(staging_path);
        {
            let mut conn = Connection::open_with_flags(
                &staging.0,
                OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_NO_MUTEX,
            )?;
            conn.busy_timeout(Duration::from_secs(5))?;
            conn.pragma_update(None, "foreign_keys", "ON")?;
            let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
            catalog_schema::initialize_fresh(&tx)?;
            tx.commit()?;
            if let Some((seed, clock)) = initial_seed {
                apply_in_connection(
                    &mut conn,
                    seed,
                    &Source::Embedded,
                    0,
                    clock,
                    ImportApproval::default(),
                )?;
            }
            catalog_schema::verify_full(&conn)?;
        }
        std::fs::OpenOptions::new()
            .write(true)
            .open(&staging.0)?
            .sync_all()?;
        if GroupSnapshot::capture(target)? != GroupSnapshot::default()
            || plain_file_exists(&target.with_extension("recovery-required"))?
        {
            return Err(failure(
                "database-recovery-required",
                "Catalog target group appeared during initialization",
            ));
        }
        publish_no_overwrite(&staging.0, target).map_err(|e| {
            failure(
                "database-recovery-required",
                &format!("Cannot publish the newly initialized Catalog database: {e}"),
            )
        })?;
        let conn = Connection::open_with_flags(
            target,
            OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_NO_MUTEX,
        )?;
        conn.busy_timeout(Duration::from_secs(5))?;
        conn.pragma_update(None, "foreign_keys", "ON")?;
        Ok(conn)
    }

    #[cfg(test)]
    pub(super) fn verify_integrity(&self) -> Result<()> {
        catalog_schema::verify_full(&*self.lock()?)
    }

    #[cfg(test)]
    pub(super) fn preflight_path(&self) -> PreflightPath {
        self.preflight_path
    }

    pub(super) fn legacy_detected(&self) -> bool {
        self.legacy_detected
    }

    pub(super) fn is_closing(&self) -> bool {
        self.closing.load(Ordering::Acquire)
    }
    pub(super) fn begin_close(&self) {
        self.closing.store(true, Ordering::Release);
    }
    pub(super) fn lock(&self) -> Result<ConnectionGuard<'_>> {
        if self.is_closing() {
            return Err(failure("database-unavailable", "Catalog is draining"));
        }
        let guard = self
            .connection
            .lock()
            .map_err(|_| failure("database-unavailable", "Catalog lock poisoned"))?;
        if self.is_closing() || guard.is_none() {
            return Err(failure("database-unavailable", "Catalog is draining"));
        }
        Ok(ConnectionGuard(guard))
    }

    #[cfg(any(test, all(windows, not(feature = "workbench-validation"))))]
    pub(super) fn active_target(&self) -> &Path {
        &self.target
    }

    #[cfg(any(windows, test))]
    pub(super) fn enable_wal(&self) -> Result<()> {
        let connection = self.lock()?;
        catalog_schema::verify_full(&connection)?;
        let locking: String =
            connection.query_row("PRAGMA locking_mode=NORMAL", [], |row| row.get(0))?;
        if locking != "normal" {
            return Err(failure(
                "database-unavailable",
                "Catalog requires NORMAL locking",
            ));
        }
        let journal: String =
            connection.query_row("PRAGMA journal_mode=WAL", [], |row| row.get(0))?;
        if journal != "wal" {
            return Err(failure(
                "database-unavailable",
                "Catalog WAL opt-in was rejected",
            ));
        }
        connection.pragma_update(None, "synchronous", "FULL")?;
        connection.pragma_update(None, "wal_autocheckpoint", 1000)?;
        // Enter the WAL pager through an actual bounded read. Switching mode
        // alone may leave SQLite unable to checkpoint an idle connection.
        let _ = generation(&connection)?;
        let wal = sidecar(&self.target, "-wal");
        let shm = sidecar(&self.target, "-shm");
        if !plain_file_exists(&wal)? || !plain_file_exists(&shm)? {
            connection.execute(
                "UPDATE catalog_state SET generation = generation WHERE singleton = 1",
                [],
            )?;
        }
        if !plain_file_exists(&wal)? || !plain_file_exists(&shm)? {
            return Err(failure(
                "database-unavailable",
                "Catalog WAL sidecars did not initialize",
            ));
        }
        let sync: i64 = connection.pragma_query_value(None, "synchronous", |r| r.get(0))?;
        if sync != 2 {
            return Err(failure(
                "database-unavailable",
                "Catalog WAL durability verification failed",
            ));
        }
        Ok(())
    }

    #[cfg(all(windows, any(test, feature = "workbench-validation")))]
    pub(super) fn enable_validation_wal(&self) -> Result<()> {
        self.enable_wal()
    }

    /// Retain ownership on a busy/failed checkpoint. No user files are removed
    /// manually and no connection is silently reopened after a failed close.
    pub(super) fn close_until(&self, deadline: Instant) -> Result<()> {
        self.begin_close();
        let mut holder = loop {
            if Instant::now() >= deadline {
                return Err(failure("database-unavailable", "Catalog drain timed out"));
            }
            match self.connection.try_lock() {
                Ok(guard) => break guard,
                Err(std::sync::TryLockError::WouldBlock) => {
                    std::thread::sleep(Duration::from_millis(10))
                }
                Err(std::sync::TryLockError::Poisoned(_)) => {
                    return Err(failure("database-unavailable", "Catalog lock poisoned"))
                }
            }
        };
        if let Some(connection) = holder.as_ref() {
            let remaining = deadline.saturating_duration_since(Instant::now());
            if remaining.is_zero() {
                return Err(failure("database-unavailable", "Catalog drain timed out"));
            }
            connection.busy_timeout(remaining.min(Duration::from_millis(500)))?;
            let mode: String = connection.pragma_query_value(None, "journal_mode", |r| r.get(0))?;
            if mode == "wal" {
                let (busy, log, checkpointed): (i64, i64, i64) =
                    connection.query_row("PRAGMA wal_checkpoint(TRUNCATE)", [], |row| {
                        Ok((row.get(0)?, row.get(1)?, row.get(2)?))
                    })?;
                if (busy, log, checkpointed) != (0, 0, 0) {
                    return Err(failure(
                        "database-unavailable",
                        "Catalog checkpoint did not drain",
                    ));
                }
            }
            if Instant::now() >= deadline {
                return Err(failure("database-unavailable", "Catalog drain timed out"));
            }
        }
        if let Some(connection) = holder.take() {
            if let Err((connection, error)) = connection.close() {
                *holder = Some(connection);
                return Err(error.into());
            }
        }
        for suffix in SIDECARS {
            if plain_file_exists(&sidecar(&self.target, suffix))? {
                return Err(failure(
                    "database-recovery-required",
                    "Catalog close left a sidecar; preserve original files",
                ));
            }
        }
        if Instant::now() >= deadline {
            return Err(failure("database-unavailable", "Catalog drain timed out"));
        }
        Ok(())
    }

    #[cfg(test)]
    pub(super) fn generation(&self) -> Result<u64> {
        generation(&*self.lock()?)
    }

    pub(super) fn apply(
        &self,
        staged: &StagedArchive,
        source: &Source,
        expected: u64,
        now: Duration,
        replace_source: bool,
    ) -> Result<u64> {
        self.apply_confirmed(
            staged,
            source,
            expected,
            now,
            ImportApproval {
                replace_source,
                use_older_version: false,
                reauthorize_selection: false,
            },
        )
    }

    pub(super) fn apply_confirmed(
        &self,
        staged: &StagedArchive,
        source: &Source,
        expected: u64,
        now: Duration,
        approval: ImportApproval,
    ) -> Result<u64> {
        let mut connection = self.lock()?;
        apply_in_connection(&mut connection, staged, source, expected, now, approval)
    }

    pub(super) fn mutate(&self, expected: u64, change: Mutation) -> Result<u64> {
        let mut connection = self.lock()?;
        let tx = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
        check_generation(&tx, expected)?;
        let recovery_before = if matches!(
            &change,
            Mutation::Enabled { enabled: false, .. }
                | Mutation::Unmount(_)
                | Mutation::DisableBatch(_)
        ) {
            Some(effective_projection_size(&tx)?)
        } else {
            None
        };
        let changed = match change {
            Mutation::Usage { package_id, usage } => {
                let origin: Option<String> = tx
                    .query_row(
                        "SELECT p.origin FROM catalog_mount m
                     JOIN catalog_pack p USING(package_id,version) WHERE m.package_id=?1",
                        [&package_id],
                        |row| row.get(0),
                    )
                    .optional()?;
                let origin = origin.ok_or_else(|| failure("catalog-conflict", "not mounted"))?;
                if usage == Usage::Selection
                    && (origin != "external"
                        || reserved(&package_id)
                        || package_id == LEGACY_CONVERSION_ID)
                {
                    return Err(failure(
                        "catalog-source-conflict",
                        "embedded and ambiguous legacy identities cannot authorize selection",
                    ));
                }
                tx.execute(
                    "UPDATE catalog_mount SET usage=?2 WHERE package_id=?1 AND usage<>?2",
                    params![package_id, usage.wire()],
                )? > 0
            }
            Mutation::Enabled {
                package_id,
                enabled,
            } => {
                if !tx
                    .prepare("SELECT 1 FROM catalog_mount WHERE package_id=?1")?
                    .exists([&package_id])?
                {
                    return Err(failure("catalog-conflict", "not mounted"));
                }
                tx.execute(
                    "UPDATE catalog_mount SET enabled=?2 WHERE package_id=?1 AND enabled<>?2",
                    params![package_id, enabled],
                )? > 0
            }
            Mutation::Reorder(ids) => {
                let old = ordered_ids(&tx)?;
                let to_set = |list: &[String]| list.iter().cloned().collect::<BTreeSet<_>>();
                if ids.len() != old.len() || to_set(&ids) != to_set(&old) {
                    return Err(failure(
                        "catalog-conflict",
                        "new order must be a full permutation of mounts",
                    ));
                }
                if ids != old {
                    rewrite_priorities(&tx, &ids)?;
                }
                ids != old
            }
            Mutation::Unmount(id) => {
                tx.execute("DELETE FROM catalog_mount WHERE package_id=?1", [id])? > 0
            }
            Mutation::DisableBatch(ids) => {
                let distinct: BTreeSet<_> = ids.iter().collect();
                if ids.is_empty() || distinct.len() != ids.len() {
                    return Err(failure(
                        "catalog-conflict",
                        "batch requires distinct mounted package IDs",
                    ));
                }
                let mut exists = tx.prepare("SELECT 1 FROM catalog_mount WHERE package_id=?1")?;
                for id in &ids {
                    if !exists.exists([id])? {
                        return Err(failure("catalog-conflict", "not mounted"));
                    }
                }
                let mut changed = false;
                let mut disable = tx.prepare(
                    "UPDATE catalog_mount SET enabled=0 WHERE package_id=?1 AND enabled=1",
                )?;
                for id in &ids {
                    changed |= disable.execute([id])? > 0;
                }
                changed
            }
        };
        if changed {
            finish_mutation(tx, recovery_before)
        } else {
            effective_projection_size(&tx)?.check(recovery_before)?;
            tx.commit()?;
            Ok(expected)
        }
    }

    #[cfg(test)]
    pub(super) fn effective(&self, part_key: &str, expected: u64) -> Result<Option<EffectivePart>> {
        let mut connection = self.lock()?;
        let tx = connection.transaction()?;
        check_generation(&tx, expected)?;
        let sql = format!("{EFFECTIVE_SELECT} WHERE e.part_key=?1");
        let row = tx.query_row(&sql, [part_key], effective_row).optional()?;
        tx.commit()?;
        Ok(row)
    }

    #[cfg(test)]
    pub(super) fn list_verified(
        &self,
        schema_key: &str,
        expected: u64,
        offset: u32,
        limit: u32,
    ) -> Result<Vec<EffectivePart>> {
        if !(1..=1000).contains(&limit) {
            return Err(failure(
                "catalog-conflict",
                "page limit must be in 1..=1000",
            ));
        }
        let mut connection = self.lock()?;
        let tx = connection.transaction()?;
        check_generation(&tx, expected)?;
        let rows = {
            let sql = format!("{EFFECTIVE_SELECT}
                WHERE e.schema_key=?1 AND e.status='verified' ORDER BY e.part_key LIMIT ?2 OFFSET ?3");
            let mut query = tx.prepare(&sql)?;
            let rows = query.query_map(params![schema_key, limit, offset], effective_row)?;
            rows.collect::<rusqlite::Result<Vec<_>>>()?
        };
        tx.commit()?;
        Ok(rows)
    }

    #[cfg(test)]
    pub(super) fn document(
        &self,
        package_id: &str,
        version: &str,
        doc_id: &str,
    ) -> Result<Option<Value>> {
        let connection = self.lock()?;
        let json: Option<String> = connection.query_row(
            "SELECT raw_json FROM catalog_document WHERE package_id=?1 AND version=?2 AND doc_id=?3",
            params![package_id, version, doc_id], |row| row.get(0),
        ).optional()?;
        Ok(json.as_deref().map(serde_json::from_str).transpose()?)
    }
}

fn apply_in_connection(
    connection: &mut Connection,
    staged: &StagedArchive,
    source: &Source,
    expected: u64,
    now: Duration,
    approval: ImportApproval,
) -> Result<u64> {
    let receipt = &staged.receipt;
    let id = &receipt.package_id;
    let version = &receipt.version;
    let (source_id, origin) = source.validate(id)?;
    let order = package::timestamp_order(&receipt.generated_at)?;

    let tx = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
    check_generation(&tx, expected)?;
    exchange::check_clock(&receipt.generated_at, now)?;
    let mount: Option<(String, String)> = tx
        .query_row(
            "SELECT version,source_id FROM catalog_mount WHERE package_id=?1",
            [id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()?;
    let highest: Option<(String, String)> = tx
        .query_row(
            "SELECT generated_order,source_id FROM catalog_pack WHERE package_id=?1
         ORDER BY generated_order DESC LIMIT 1",
            [id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()?;
    let binding: Option<String> = tx
        .query_row(
            "SELECT source_id FROM catalog_source_binding WHERE package_id=?1",
            [id],
            |row| row.get(0),
        )
        .optional()?;
    let prior_source = mount
        .as_ref()
        .map(|entry| &entry.1)
        .or(binding.as_ref())
        .or(highest.as_ref().map(|entry| &entry.1));
    let source_changed = prior_source.is_some_and(|prior| prior != &source_id);
    let plan = plan_version(&tx, receipt, source_changed)?;
    let builtin_upgrade = matches!(source, Source::Embedded) && reserved(id);
    if source_changed && !approval.replace_source && !builtin_upgrade {
        return Err(failure(
            "catalog-source-conflict",
            "explicit source replacement is required",
        ));
    }
    if plan.older && (!approval.use_older_version || !matches!(source, Source::External(_))) {
        return Err(failure(
            "catalog-version-rollback",
            "explicit use of this older version is required",
        ));
    }
    if approval.reauthorize_selection
        && (!approval.replace_source
            || approval.use_older_version
            || origin != "external"
            || source_id != format!("external:archive:{}", receipt.archive_sha256)
            || !upgrade_can_reauthorize(&tx, receipt, source_changed, &plan)?)
    {
        return Err(failure(
            "catalog-selection-ineligible",
            "only an enabled authorized external mount may grant selection to its strict upgrade",
        ));
    }
    if plan.no_op {
        effective_projection_size(&tx)?.check(None)?;
        tx.commit()?;
        return Ok(expected);
    }
    if !plan.known {
        tx.execute(
            "INSERT INTO catalog_pack(package_id,version,archive_sha256,generated_at,generated_order,
                                      source_id,origin,manifest_json,part_count)
             VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9)",
            params![
                id,
                version,
                receipt.archive_sha256,
                receipt.generated_at,
                order,
                source_id,
                origin,
                serde_json::to_string(&receipt.manifest)?,
                i64::try_from(receipt.part_count)
                    .map_err(|_| failure("catalog-conflict", "part count out of range"))?
            ],
        )?;
        staged.copy_into(&tx)?;
    }
    tx.execute(
        "INSERT INTO catalog_source_binding VALUES(?1,?2)
         ON CONFLICT(package_id) DO UPDATE SET source_id=excluded.source_id",
        params![id, source_id],
    )?;
    if mount.is_some() {
        tx.execute(
            "UPDATE catalog_mount SET version=?2,source_id=?3,
               usage=CASE WHEN ?5 THEN 'selection' WHEN source_id<>?3 THEN 'reference' ELSE usage END,
               enabled=CASE WHEN ?4 THEN 1 ELSE enabled END WHERE package_id=?1",
            params![id, version, source_id, builtin_upgrade, approval.reauthorize_selection],
        )?;
    } else {
        let old_ids = ordered_ids(&tx)?;
        let priority = maximum_priority(&tx)?
            .checked_add(1)
            .ok_or_else(|| failure("catalog-conflict", "mount ordering exhausted"))?;
        tx.execute(
            "INSERT INTO catalog_mount(package_id,version,source_id,usage,enabled,priority)
                    VALUES (?1,?2,?3,'reference',1,?4)",
            params![id, version, source_id, priority],
        )?;
        if !reserved(id) && old_ids.last().is_some_and(|last| reserved(last)) {
            let mut order = old_ids;
            order.insert(order.len() - 1, id.clone());
            rewrite_priorities(&tx, &order)?;
        }
    }
    if matches!(source, Source::External(_)) && (plan.current.is_some() || plan.older) {
        tx.execute(
            "INSERT INTO catalog_version_switch(generation,package_id,from_version,from_archive_sha256,
                to_version,to_archive_sha256,used_older_version)
             SELECT generation+1,?1,?2,?3,?4,?5,?6 FROM catalog_state WHERE singleton=1",
            params![
                id,
                plan.current.as_ref().map(|v| &v.version),
                plan.current.as_ref().map(|v| v.archive_sha256.as_str()),
                version,
                receipt.archive_sha256,
                plan.older
            ],
        )?;
    }
    finish_mutation(tx, None)
}

#[cfg(test)]
const EFFECTIVE_SELECT: &str =
    "SELECT e.package_id,e.version,e.status,m.usage,p.raw_json FROM catalog_effective_part e
     JOIN catalog_pack_part p USING(package_id,version,part_key)
     JOIN catalog_mount m USING(package_id,version)";

#[cfg(test)]
fn effective_row(row: &Row<'_>) -> rusqlite::Result<EffectivePart> {
    let raw: String = row.get(4)?;
    let raw = serde_json::from_str(&raw).map_err(|err| {
        rusqlite::Error::FromSqlConversionFailure(4, rusqlite::types::Type::Text, Box::new(err))
    })?;
    let usage: String = row.get(3)?;
    Ok(EffectivePart {
        package_id: row.get(0)?,
        version: row.get(1)?,
        status: row.get(2)?,
        raw,
        usage: if usage == "selection" {
            Usage::Selection
        } else {
            Usage::Reference
        },
    })
}

pub(super) fn generation(connection: &Connection) -> Result<u64> {
    let generation: i64 = connection.query_row(
        "SELECT generation FROM catalog_state WHERE singleton=1",
        [],
        |row| row.get(0),
    )?;
    u64::try_from(generation)
        .map_err(|_| failure("database-recovery-required", "invalid generation"))
}
pub(super) fn check_generation(connection: &Connection, expected: u64) -> Result<()> {
    if generation(connection)? != expected {
        return Err(failure("stale-generation", "catalog generation changed"));
    }
    Ok(())
}
fn ordered_ids(tx: &Transaction<'_>) -> Result<Vec<String>> {
    let mut query = tx.prepare("SELECT package_id FROM catalog_mount ORDER BY priority")?;
    let rows = query.query_map([], |row| row.get(0))?;
    Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
}
fn maximum_priority(tx: &Transaction<'_>) -> Result<i64> {
    Ok(tx.query_row(
        "SELECT coalesce(max(priority),-1) FROM catalog_mount",
        [],
        |row| row.get(0),
    )?)
}
fn rewrite_priorities(tx: &Transaction<'_>, ids: &[String]) -> Result<()> {
    let max = maximum_priority(tx)?;
    let offset = max
        .checked_add(1)
        .filter(|offset| max.checked_add(*offset).is_some())
        .ok_or_else(|| failure("catalog-conflict", "mount ordering exhausted"))?;
    tx.execute("UPDATE catalog_mount SET priority=priority+?1", [offset])?;
    for (priority, package_id) in ids.iter().enumerate() {
        tx.execute(
            "UPDATE catalog_mount SET priority=?2 WHERE package_id=?1",
            params![
                package_id,
                i64::try_from(priority)
                    .map_err(|_| failure("catalog-conflict", "mount ordering exhausted"))?
            ],
        )?;
    }
    Ok(())
}

pub(super) const ENABLED_PARTS: &str =
    "SELECT p.part_key,p.package_id,p.version,p.schema_key,p.status,m.priority
       FROM catalog_pack_part p JOIN catalog_mount m USING(package_id,version)
      WHERE m.enabled=1";
pub(super) fn winner_sql(enabled_parts: &str) -> String {
    format!(
        "SELECT part_key,package_id,version,schema_key,status
        FROM (SELECT a.*, row_number() OVER(PARTITION BY part_key ORDER BY priority) AS winner
              FROM ({enabled_parts}) a) WHERE winner=1"
    )
}

fn finish_mutation(tx: Transaction<'_>, recovery_before: Option<ProjectionSize>) -> Result<u64> {
    let conflict = format!(
        "SELECT 1 FROM ({ENABLED_PARTS}) GROUP BY part_key HAVING min(schema_key)<>max(schema_key)"
    );
    if tx.prepare(&conflict)?.exists([])? {
        return Err(failure(
            "catalog-conflict",
            "same part identity has different schemas across enabled mounts",
        ));
    }
    tx.execute("DELETE FROM catalog_effective_part", [])?;
    tx.execute(
        &format!(
            "INSERT INTO catalog_effective_part(part_key,package_id,version,schema_key,status) {}",
            winner_sql(ENABLED_PARTS)
        ),
        [],
    )?;
    effective_projection_size(&tx)?.check(recovery_before)?;
    tx.execute(
        "UPDATE catalog_state SET generation=generation+1 WHERE singleton=1",
        [],
    )?;
    let next = generation(&tx)?;
    tx.commit()?;
    Ok(next)
}
