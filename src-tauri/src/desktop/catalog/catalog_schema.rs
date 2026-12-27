//! Pure SQLite v6 schema validation, graded pre-flight, and legacy zero-write guard.
use super::{
    catalog_store::{reserved, ENABLED_PARTS, LEGACY_CONVERSION_ID},
    error::{CatalogError, Result},
};
use rusqlite::{Connection, OpenFlags, OptionalExtension, Transaction};
use sha2::{Digest, Sha256};
use std::{
    fs::{self, File, OpenOptions},
    io::{self, Read, Write},
    path::{Path, PathBuf},
    sync::OnceLock,
    time::{Duration, SystemTime},
};

pub(super) const PURE_V6_SCHEMA: &str = include_str!("catalog_schema.sql");
pub(super) const SCHEMA_VERSION: i64 = 6;
pub(super) const ISOLATED_DIAGNOSTIC_BUDGET_BYTES: u64 = 128 * 1024 * 1024;
const SQLITE_HEADER_MAGIC: &[u8; 16] = b"SQLite format 3\0";
pub(super) const SIDECARS: [&str; 3] = ["-wal", "-shm", "-journal"];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum PreflightPath {
    #[cfg(test)]
    FreshCreate,
    LightweightReadOnly,
    IsolatedCopyDiagnostic,
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct FileIdentity {
    len: u64,
    modified: Option<SystemTime>,
    #[cfg(windows)]
    creation_time: u64,
    #[cfg(windows)]
    last_write_time: u64,
    #[cfg(windows)]
    attributes: u32,
    #[cfg(windows)]
    file_id: crate::desktop::win32::FileIdentity,
    #[cfg(unix)]
    dev: u64,
    #[cfg(unix)]
    ino: u64,
}

impl FileIdentity {
    #[cfg(unix)]
    fn from_meta(meta: &fs::Metadata) -> Result<Self> {
        use std::os::unix::fs::MetadataExt;
        if !meta.is_file() || meta.nlink() != 1 {
            return Err(damaged("Catalog files cannot have hard links"));
        }
        Ok(Self {
            len: meta.len(),
            modified: meta.modified().ok(),
            dev: meta.dev(),
            ino: meta.ino(),
        })
    }

    fn from_open_file(file: &File) -> Result<Self> {
        let meta = file.metadata()?;
        if !meta.is_file() || reparse(&meta) {
            return Err(damaged("Catalog file is not a plain file"));
        }
        #[cfg(windows)]
        {
            use std::os::windows::fs::MetadataExt;
            Ok(Self {
                file_id: windows_handle_identity(file)?,
                len: meta.len(),
                modified: meta.modified().ok(),
                creation_time: meta.creation_time(),
                last_write_time: meta.last_write_time(),
                attributes: meta.file_attributes(),
            })
        }
        #[cfg(unix)]
        Self::from_meta(&meta)
    }
}

#[cfg(windows)]
pub(super) fn windows_handle_identity(file: &File) -> Result<crate::desktop::win32::FileIdentity> {
    let info = crate::desktop::win32::file_info(file)?;
    if info.links != 1 || info.reparse || info.directory {
        return Err(damaged(
            "Catalog files must be plain, individually linked files",
        ));
    }
    Ok(crate::desktop::win32::file_identity(file)?)
}

fn open_snapshot_file(path: &Path) -> Result<File> {
    let mut options = OpenOptions::new();
    options.read(true);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        options.custom_flags(0x0020_0000); // OPEN_REPARSE_POINT
    }
    Ok(options.open(path)?)
}

fn identity(path: &Path) -> Result<Option<FileIdentity>> {
    let Some(meta) = plain_file_meta(path)? else {
        return Ok(None);
    };
    #[cfg(windows)]
    {
        let _ = meta; // Windows identity comes from the actual open handle.
        Ok(Some(FileIdentity::from_open_file(&open_snapshot_file(
            path,
        )?)?))
    }
    #[cfg(unix)]
    Ok(Some(FileIdentity::from_meta(&meta)?))
}

#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub(super) struct GroupSnapshot {
    main: Option<FileIdentity>,
    sidecars: [Option<FileIdentity>; 3],
}

impl GroupSnapshot {
    pub(super) fn capture(target: &Path) -> Result<Self> {
        Self::capture_sidecars(target, identity(target)?)
    }

    /// The inactive-profile header check can use the same opened main file as
    /// the snapshot identity; callers must never use this during POSIX SQLite
    /// transactions (closing another descriptor can release process locks).
    pub(super) fn capture_with_main_file(target: &Path) -> Result<(Self, Option<File>)> {
        let file = if plain_file_meta(target)?.is_some() {
            Some(open_snapshot_file(target)?)
        } else {
            None
        };
        let main = file
            .as_ref()
            .map(FileIdentity::from_open_file)
            .transpose()?;
        Ok((Self::capture_sidecars(target, main)?, file))
    }

    fn capture_sidecars(target: &Path, main: Option<FileIdentity>) -> Result<Self> {
        let mut sidecars: [Option<FileIdentity>; 3] = [None, None, None];
        for (idx, suffix) in SIDECARS.iter().enumerate() {
            sidecars[idx] = identity(&sidecar(target, suffix))?;
        }
        Ok(Self { main, sidecars })
    }

    pub(super) fn has_main(&self) -> bool {
        self.main.is_some()
    }

    pub(super) fn has_sidecars(&self) -> bool {
        self.sidecars.iter().any(Option::is_some)
    }

    pub(super) fn main_len(&self) -> u64 {
        self.main.as_ref().map_or(0, |id| id.len)
    }

    pub(super) fn wal_len(&self) -> u64 {
        self.sidecars[0].as_ref().map_or(0, |id| id.len)
    }

    pub(super) fn shm_exists(&self) -> bool {
        self.sidecars[1].is_some()
    }

    pub(super) fn journal_len(&self) -> u64 {
        self.sidecars[2].as_ref().map_or(0, |id| id.len)
    }

    pub(super) fn total_bytes(&self) -> u64 {
        let mut total = self.main_len();
        for item in self.sidecars.iter().flatten() {
            total = total.saturating_add(item.len);
        }
        total
    }
}

fn damaged(message: &str) -> CatalogError {
    CatalogError::new("database-recovery-required", message)
}

fn unsupported(message: &str) -> CatalogError {
    CatalogError::new("database-version-unsupported", message)
}

pub(super) fn reparse(meta: &fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        meta.file_attributes() & 0x400 != 0
    }
    #[cfg(not(windows))]
    {
        meta.file_type().is_symlink()
    }
}

pub(super) fn sidecar(path: &Path, suffix: &str) -> PathBuf {
    let mut name = path.as_os_str().to_owned();
    name.push(suffix);
    name.into()
}

pub(super) fn plain_file_meta(path: &Path) -> Result<Option<fs::Metadata>> {
    match fs::symlink_metadata(path) {
        Ok(meta) if meta.is_file() && !reparse(&meta) => Ok(Some(meta)),
        Ok(_) => Err(damaged("Catalog file is not a plain file")),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e.into()),
    }
}

pub(super) fn plain_file_exists(path: &Path) -> Result<bool> {
    Ok(plain_file_meta(path)?.is_some())
}

pub(super) fn check_plain_dir(dir: &Path) -> Result<()> {
    let meta = fs::symlink_metadata(dir)?;
    if !meta.is_dir() || reparse(&meta) {
        return Err(damaged("Catalog profile must use plain directories"));
    }
    Ok(())
}

/// Existence-only probe for pre-v0.1 legacy locations under `app_root`.
/// Never opens, creates, reads, or modifies any legacy file.
/// An empty `catalog-v2/` directory or empty `catalog-host.lock` alone is NOT a legacy DB.
pub(super) fn detect_legacy_databases(app_root: &Path) -> Result<bool> {
    let legacy_dir = app_root.join("catalog-v2");
    if path_exists_raw(&legacy_dir)? {
        check_plain_dir(&legacy_dir)?;
    }
    let legacy_bases = [
        app_root.join("catalog-v2").join("catalog.sqlite3"),
        app_root.join("catalog-exchange.sqlite3"),
    ];
    for base in &legacy_bases {
        if path_exists_raw(base)? {
            return Ok(true);
        }
        for suffix in SIDECARS {
            if path_exists_raw(&sidecar(base, suffix))? {
                return Ok(true);
            }
        }
    }
    Ok(false)
}

fn path_exists_raw(path: &Path) -> Result<bool> {
    match fs::symlink_metadata(path) {
        Ok(_) => Ok(true),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(false),
        Err(e) => Err(e.into()),
    }
}

pub(super) fn publish_no_overwrite(staging: &Path, target: &Path) -> io::Result<()> {
    // MoveFileW (Windows) and hard_link (Unix) refuse to replace an existing target.
    #[cfg(windows)]
    {
        use std::os::windows::ffi::OsStrExt;
        #[link(name = "kernel32")]
        extern "system" {
            fn MoveFileW(from: *const u16, to: *const u16) -> i32;
        }
        fn wide(path: &Path) -> io::Result<Vec<u16>> {
            let mut result = path.as_os_str().encode_wide().collect::<Vec<_>>();
            if result.contains(&0) {
                return Err(io::Error::new(
                    io::ErrorKind::InvalidInput,
                    "path contains NUL",
                ));
            }
            result.push(0);
            Ok(result)
        }
        let from = wide(staging)?;
        let to = wide(target)?;
        if unsafe { MoveFileW(from.as_ptr(), to.as_ptr()) } == 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(())
    }
    #[cfg(not(windows))]
    {
        fs::hard_link(staging, target)?;
        let _ = fs::remove_file(staging);
        Ok(())
    }
}

pub(super) fn initialize_fresh(tx: &Transaction<'_>) -> Result<()> {
    tx.execute_batch(PURE_V6_SCHEMA)?;
    tx.execute("INSERT INTO catalog_state VALUES(1,0)", [])?;
    tx.pragma_update(None, "user_version", SCHEMA_VERSION)?;
    Ok(())
}

pub(super) fn objects(db: &Connection) -> Result<Vec<(String, String, String)>> {
    let mut stmt = db.prepare(
        "SELECT type,name,coalesce(sql,'') FROM sqlite_schema
         WHERE name NOT GLOB 'sqlite_*' ORDER BY type,name",
    )?;
    let rows = stmt.query_map([], |r| {
        Ok((
            r.get(0)?,
            r.get(1)?,
            r.get::<_, String>(2)?.replace("\r\n", "\n"),
        ))
    })?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

type SchemaObject = (String, String, String);

fn reference_objects() -> Result<&'static [SchemaObject]> {
    static REFERENCE: OnceLock<Vec<SchemaObject>> = OnceLock::new();
    if let Some(reference) = REFERENCE.get() {
        return Ok(reference);
    }
    let reference = Connection::open_in_memory()?;
    reference.execute_batch(PURE_V6_SCHEMA)?;
    // Cache only successful initialization; transient failures remain retryable.
    let objects = objects(&reference)?;
    Ok(REFERENCE.get_or_init(|| objects).as_slice())
}

/// Structural and package metadata verification for clean cold starts.
/// Never copies the database, never computes a whole-DB hash, and never scans `catalog_pack_part`.
pub(super) fn verify_lightweight(db: &Connection) -> Result<()> {
    let version: i64 = db.pragma_query_value(None, "user_version", |row| row.get(0))?;
    if version != SCHEMA_VERSION {
        return Err(unsupported(
            "Unsupported Catalog database version; original database preserved",
        ));
    }
    if objects(db)?.as_slice() != reference_objects()? {
        return Err(unsupported(
            "Catalog database schema does not match pure v6 layout; original database preserved",
        ));
    }
    let state_count: i64 = db.query_row("SELECT count(*) FROM catalog_state", [], |r| r.get(0))?;
    let generation: Option<i64> = db
        .query_row(
            "SELECT generation FROM catalog_state WHERE singleton=1",
            [],
            |r| r.get(0),
        )
        .optional()?;
    let Some(generation) = generation else {
        return Err(damaged("Catalog generation state is missing"));
    };
    if state_count != 1 || generation < 0 {
        return Err(damaged("Catalog generation state is invalid"));
    }
    let meta_invalid: bool = db.query_row(
        "SELECT
           EXISTS(
             SELECT 1 FROM catalog_mount m LEFT JOIN catalog_pack p USING(package_id,version)
             WHERE p.package_id IS NULL
           )
           OR EXISTS(
             SELECT 1 FROM catalog_mount m JOIN catalog_pack p USING(package_id,version)
             WHERE m.usage='selection' AND (p.origin<>'external' OR m.package_id=?1)
           )
           OR EXISTS(
             SELECT 1 FROM catalog_mount m LEFT JOIN catalog_source_binding b USING(package_id)
             WHERE m.source_id IS NOT b.source_id
           )
           OR (
             EXISTS(SELECT 1 FROM catalog_mount WHERE enabled=1)
             <> EXISTS(SELECT 1 FROM catalog_effective_part)
           )
           OR (
             ?2 = 0 AND (
               EXISTS(SELECT 1 FROM catalog_mount)
               OR EXISTS(SELECT 1 FROM catalog_pack)
               OR EXISTS(SELECT 1 FROM catalog_effective_part)
             )
           )",
        rusqlite::params![LEGACY_CONVERSION_ID, generation],
        |r| r.get(0),
    )?;
    if meta_invalid {
        return Err(damaged(
            "Catalog mounts, sources, or effective projection metadata are inconsistent",
        ));
    }
    let mut packs = db.prepare(
        "SELECT package_id,origin,source_id,generated_at,generated_order,
                length(archive_sha256)=64 AND archive_sha256 NOT GLOB '*[^0-9a-f]*'
                AND part_count>0 AND json_valid(manifest_json)
                AND json_extract(manifest_json,'$.protocolVersion') IS 'derate.catalog/1.0'
                AND json_extract(manifest_json,'$.packageId') IS package_id
                AND json_extract(manifest_json,'$.version') IS version
                AND json_extract(manifest_json,'$.generatedAt') IS generated_at
         FROM catalog_pack",
    )?;
    let mut rows = packs.query([])?;
    while let Some(row) = rows.next()? {
        let id: String = row.get(0)?;
        let origin: String = row.get(1)?;
        let source: String = row.get(2)?;
        let stamp: String = row.get(3)?;
        let order: String = row.get(4)?;
        if !row.get::<_, bool>(5)?
            || id == LEGACY_CONVERSION_ID
            || !matches!(origin.as_str(), "external" | "embedded")
            || reserved(&id) != (origin == "embedded")
            || (origin == "embedded" && source != "embedded")
            || (origin == "external" && !source.starts_with("external:"))
            || super::package::timestamp_order(&stamp).ok().as_ref() != Some(&order)
        {
            return Err(damaged(
                "Catalog package source or version metadata are inconsistent",
            ));
        }
    }
    Ok(())
}

/// Full integrity, foreign-key, exact DDL, row count, and effective projection verification.
/// Runs before publishing a newly initialized DB, on the isolated-copy diagnostic path,
/// and for explicit integrity verification.
pub(super) fn verify_full(db: &Connection) -> Result<()> {
    if db.query_row("PRAGMA integrity_check", [], |r| r.get::<_, String>(0))? != "ok"
        || db.prepare("PRAGMA foreign_key_check")?.exists([])?
    {
        return Err(damaged(
            "Catalog integrity check failed; original database preserved",
        ));
    }
    verify_lightweight(db)?;
    let invariants = format!(
        "WITH enabled AS ({ENABLED_PARTS}), ranked AS (
           SELECT part_key,package_id,version,schema_key,status,
                  row_number() OVER (PARTITION BY part_key ORDER BY priority) AS rank FROM enabled
         ), expected AS (
           SELECT part_key,package_id,version,schema_key,status FROM ranked WHERE rank=1
         )
         SELECT EXISTS(
           SELECT 1 FROM catalog_pack p
           WHERE p.part_count <> (
             SELECT count(*) FROM catalog_pack_part r
             WHERE r.package_id=p.package_id AND r.version=p.version
           )
         ) OR EXISTS(
           SELECT part_key FROM enabled GROUP BY part_key HAVING min(schema_key)<>max(schema_key)
         ) OR EXISTS(
           SELECT * FROM expected EXCEPT
           SELECT part_key,package_id,version,schema_key,status FROM catalog_effective_part
         ) OR EXISTS(
           SELECT part_key,package_id,version,schema_key,status FROM catalog_effective_part
           EXCEPT SELECT * FROM expected
         )"
    );
    let invalid: bool = db.query_row(&invariants, [], |r| r.get(0))?;
    if invalid {
        return Err(damaged(
            "Catalog mounts, retained rows or effective projection disagree",
        ));
    }
    Ok(())
}

pub(super) fn sqlite_readonly_uri(path: &Path, immutable: bool) -> Result<String> {
    let abs = if path.is_absolute() {
        path.to_path_buf()
    } else {
        std::env::current_dir()?.join(path)
    };
    let raw = abs
        .to_str()
        .ok_or_else(|| damaged("Catalog path cannot be represented as UTF-8"))?;
    #[cfg(windows)]
    let slash = raw.replace('\\', "/");
    #[cfg(unix)]
    let slash = raw;
    let stripped = slash.strip_prefix('/').unwrap_or(slash.as_ref());
    let mut encoded = String::with_capacity(stripped.len() + 32);
    encoded.push_str("file:///");
    for ch in stripped.chars() {
        match ch {
            '%' => encoded.push_str("%25"),
            '?' => encoded.push_str("%3F"),
            '#' => encoded.push_str("%23"),
            other => encoded.push(other),
        }
    }
    if immutable {
        encoded.push_str("?mode=ro&immutable=1");
    } else {
        // Bundled SQLite's Windows and Unix VFS otherwise open -shm writable
        // even for a read-only main file. Preserve the committed WAL view.
        encoded.push_str("?mode=ro&readonly_shm=1");
    }
    Ok(encoded)
}

struct IsolatedDir(PathBuf);
impl IsolatedDir {
    fn new() -> Result<Self> {
        #[cfg(test)]
        tests::DIAGNOSTICS.with(|count| count.set(count.get() + 1));
        let dir =
            std::env::temp_dir().join(format!("derate-catalog-diag-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&dir)?;
        Ok(Self(dir))
    }
}
impl Drop for IsolatedDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn copy_and_hash(src: &Path, dst: &Path, budget_left: &mut u64) -> Result<[u8; 32]> {
    let mut reader = File::open(src)?;
    let mut writer = OpenOptions::new().create_new(true).write(true).open(dst)?;
    let mut hasher = Sha256::new();
    let mut buf = [0u8; 64 * 1024];
    loop {
        let read = reader.read(&mut buf)?;
        if read == 0 {
            break;
        }
        let n = read as u64;
        if n > *budget_left {
            return Err(damaged(
                "Catalog diagnostic copy exceeded safety byte budget",
            ));
        }
        *budget_left -= n;
        hasher.update(&buf[..read]);
        writer.write_all(&buf[..read])?;
    }
    writer.flush()?;
    let digest: [u8; 32] = hasher.finalize().into();
    if file_digest(dst)? != digest {
        return Err(damaged("Isolated diagnostic copy digest mismatch"));
    }
    Ok(digest)
}

fn file_digest(path: &Path) -> Result<[u8; 32]> {
    let mut digest = Sha256::new();
    io::copy(&mut File::open(path)?, &mut digest)?;
    Ok(digest.finalize().into())
}

fn isolated_copy_verify(target: &Path, before: &GroupSnapshot, budget: u64) -> Result<()> {
    if before.total_bytes() > budget {
        return Err(damaged(
            "Catalog database group exceeds isolated diagnostic budget; original preserved",
        ));
    }
    let dir = IsolatedDir::new()?;
    let copy_main = dir.0.join("copy.sqlite3");
    let mut remaining = budget;
    let mut sources = vec![(
        target.to_owned(),
        copy_and_hash(target, &copy_main, &mut remaining)?,
    )];
    for suffix in SIDECARS {
        let src = sidecar(target, suffix);
        if plain_file_exists(&src)? {
            let dst = sidecar(&copy_main, suffix);
            let digest = copy_and_hash(&src, &dst, &mut remaining)?;
            sources.push((src, digest));
        }
    }
    // Verify original file group did not change during copy (no active writer / race).
    let after_copy = GroupSnapshot::capture(target)?;
    if &after_copy != before {
        return Err(damaged(
            "Catalog database files changed during isolated inspection; original preserved",
        ));
    }
    // Open the isolated copy so any WAL/journal replay happens strictly on the copy.
    let conn = Connection::open_with_flags(
        &copy_main,
        OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )?;
    conn.busy_timeout(Duration::from_secs(5))?;
    conn.pragma_update(None, "foreign_keys", "ON")?;
    verify_full(&conn)?;
    drop(conn);
    drop(dir);
    for (path, original) in sources {
        if file_digest(&path)? != original {
            return Err(damaged("Catalog files changed during isolated inspection"));
        }
    }
    let final_snap = GroupSnapshot::capture(target)?;
    if &final_snap != before {
        return Err(damaged(
            "Catalog database files changed after isolated inspection; original preserved",
        ));
    }
    Ok(())
}

/// Graded read-only preflight for an existing database at `target`.
/// Never opens the original writable, never creates SHM/WAL/journal files, and never writes bytes.
pub(super) fn preflight_existing(
    target: &Path,
    budget: u64,
) -> Result<(PreflightPath, GroupSnapshot)> {
    if path_exists_raw(&target.with_extension("recovery-required"))? {
        return Err(damaged(
            "Catalog recovery marker is present; original database preserved",
        ));
    }
    let before = GroupSnapshot::capture(target)?;
    if before.main.is_none() {
        return Err(damaged("Catalog main file disappeared during preflight"));
    }
    if before.main_len() < 100 {
        return Err(damaged(
            "Catalog database file is empty or truncated; original database preserved",
        ));
    }
    let mut header = [0u8; 100];
    File::open(target)?.read_exact(&mut header)?;
    if &header[..16] != SQLITE_HEADER_MAGIC {
        return Err(damaged(
            "Catalog file is not a valid SQLite 3 database; original database preserved",
        ));
    }
    let header_user_version = i64::from(u32::from_be_bytes([
        header[60], header[61], header[62], header[63],
    ]));
    let has_wal = before.wal_len() > 0;
    let has_journal = before.journal_len() > 0;

    // A readable copy cannot prove that an original rollback journal is safe to replay.
    if has_journal {
        return Err(damaged(
            "Pending Catalog rollback journal; preserve the database group",
        ));
    }
    if has_wal {
        if header[18..20] != [2, 2] || before.wal_len() < 32 {
            return Err(damaged("Unexpected or truncated Catalog WAL"));
        }
        // SQLite can silently ignore a malformed log and expose the older main file.
        let mut wal = [0; 12];
        File::open(sidecar(target, "-wal"))?.read_exact(&mut wal)?;
        let page_size = match u16::from_be_bytes([header[16], header[17]]) {
            1 => 65_536,
            n => u32::from(n),
        };
        if !matches!(&wal[..4], [0x37, 0x7f, 0x06, 0x82 | 0x83])
            || wal[4..8] != 3_007_000u32.to_be_bytes()
            || wal[8..12] != page_size.to_be_bytes()
            || (before.wal_len() - 32) % (u64::from(page_size) + 24) != 0
        {
            return Err(damaged("Invalid Catalog WAL header or incomplete frame"));
        }
    }
    if has_wal && !before.shm_exists() {
        isolated_copy_verify(target, &before, budget)?;
        return Ok((PreflightPath::IsolatedCopyDiagnostic, before));
    }

    // Clean rollback or clean WAL file without unmerged WAL: fast header version rejection
    // avoids opening SQLite at all on legacy/unknown versions.
    if !has_wal && header_user_version != SCHEMA_VERSION {
        return Err(unsupported(
            "Unsupported Catalog database version; original database preserved",
        ));
    }

    // Normal clean path: open read-only with `immutable=1` when no active WAL is present
    // so SQLite never creates `-shm` or modifies any byte even for WAL-mode databases.
    let uri = sqlite_readonly_uri(target, !has_wal)?;
    let ro = Connection::open_with_flags(
        &uri,
        OpenFlags::SQLITE_OPEN_READ_ONLY
            | OpenFlags::SQLITE_OPEN_URI
            | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )?;
    ro.busy_timeout(Duration::from_secs(5))?;
    ro.pragma_update(None, "query_only", "ON")?;
    verify_lightweight(&ro)?;
    #[cfg(test)]
    tests::record_page_io(&ro);
    drop(ro);

    let after = GroupSnapshot::capture(target)?;
    if after != before {
        return Err(damaged(
            "Catalog database files changed during preflight; original preserved",
        ));
    }
    Ok((PreflightPath::LightweightReadOnly, before))
}

#[cfg(test)]
#[path = "catalog_schema_tests.rs"]
mod tests;
