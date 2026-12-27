#[cfg(not(feature = "workbench-validation"))]
pub mod diagnostics;
#[cfg(not(feature = "workbench-validation"))]
pub mod managed_mcp;
pub mod material_files;
#[cfg(not(feature = "workbench-validation"))]
pub mod serial;

use std::{
    fs,
    io::{self, Write},
    path::Path,
};

/// Publish a complete export in the destination's own directory. Sync before
/// rename; never remove an existing destination when staging or rename fails.
pub(super) fn atomic_write(path: &Path, bytes: &[u8]) -> io::Result<()> {
    let parent = path
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or_else(|| Path::new("."));
    let staging = parent.join(format!(".derate-{}.tmp", uuid::Uuid::new_v4()));
    let mut file = fs::OpenOptions::new()
        .create_new(true)
        .write(true)
        .open(&staging)?;
    // Only remove a staging path this invocation actually created.
    let result = (|| {
        file.write_all(bytes)?;
        file.sync_all()?;
        drop(file);
        fs::rename(&staging, path)
    })();
    if result.is_err() {
        let _ = fs::remove_file(&staging);
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn atomic_export_replaces_file_and_preserves_directory_on_failure() {
        let root = std::env::temp_dir().join(format!("derate-export-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&root).unwrap();
        let path = root.join("previous.txt");
        fs::write(&path, b"old").unwrap();
        atomic_write(&path, b"new").unwrap();
        assert_eq!(fs::read(&path).unwrap(), b"new");
        let directory = root.join("directory");
        fs::create_dir(&directory).unwrap();
        fs::write(directory.join("preserved"), b"sentinel").unwrap();
        assert!(atomic_write(&directory, b"invalid destination").is_err());
        assert_eq!(fs::read(directory.join("preserved")).unwrap(), b"sentinel");
        assert_eq!(fs::read_dir(&root).unwrap().count(), 2);
        fs::remove_dir_all(root).unwrap();
    }
}
