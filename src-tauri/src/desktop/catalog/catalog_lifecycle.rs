//! Compatibility fence for old external-reader lock groups. Never creates or publishes them.
use super::{
    catalog_readonly::guard_windows_parent,
    catalog_schema,
    error::{CatalogError, Result},
};
use fs2::FileExt;
use std::{
    fs::{File, OpenOptions},
    os::windows::fs::OpenOptionsExt,
    path::Path,
};
const MAINTENANCE: &str = "catalog-lifecycle.lock";
const SLOTS: [&str; 4] = [
    "catalog-reader-0.lock",
    "catalog-reader-1.lock",
    "catalog-reader-2.lock",
    "catalog-reader-3.lock",
];
fn rejected(code: &str) -> CatalogError {
    CatalogError::new(
        code,
        "Catalog lifecycle authorization unavailable; original profile preserved",
    )
}
fn lock_file(path: &Path) -> Result<File> {
    let file = OpenOptions::new()
        .read(true)
        .share_mode(3)
        .custom_flags(0x00200000)
        .open(path)?;
    let meta = file.metadata()?;
    if !meta.is_file() || catalog_schema::reparse(&meta) || meta.len() != 0 {
        return Err(rejected("database-recovery-required"));
    }
    catalog_schema::windows_handle_identity(&file)?; // rejects hard links under retained deny-delete handle
    Ok(file)
}
fn contested(error: &std::io::Error) -> bool {
    error.raw_os_error() == Some(33)
}
fn exclusive(file: &File) -> Result<()> {
    file.try_lock_exclusive().map_err(|error| {
        if contested(&error) {
            rejected("catalog-profile-in-use")
        } else {
            rejected("database-unavailable")
        }
    })
}
/// Retain an exclusive lock on every prior-version coordination file. A complete
/// group with no live owner is compatible; incomplete groups are rejected intact.
pub(super) struct Lifecycle {
    _files: Vec<File>,
    _guards: Vec<File>,
}
impl Lifecycle {
    pub(super) fn has_assets(root: &Path) -> Result<bool> {
        let mut present = catalog_schema::plain_file_exists(&root.join(MAINTENANCE))?;
        for name in SLOTS {
            present |= catalog_schema::plain_file_exists(&root.join(name))?;
        }
        Ok(present)
    }
    pub(super) fn existing(root: &Path) -> Result<Option<Self>> {
        if !Self::has_assets(root)? {
            return Ok(None);
        }
        let guards = guard_windows_parent(&root.join(MAINTENANCE))?;
        let mut files = Vec::new();
        for name in std::iter::once(MAINTENANCE).chain(SLOTS) {
            if !catalog_schema::plain_file_exists(&root.join(name))? {
                return Err(rejected("database-recovery-required"));
            }
            let file = lock_file(&root.join(name))?;
            exclusive(&file)?;
            files.push(file);
        }
        Ok(Some(Self {
            _files: files,
            _guards: guards,
        }))
    }
}
