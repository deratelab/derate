//! Exclusive, bounded extraction to a new directory; no paths from a package are used.
use derate_lib::catalog_format::{copy_validated_members, CatalogError, Receipt, Result};
use std::{
    fs, io,
    path::{Component, Path, PathBuf},
    time::Duration,
};

fn plain(metadata: &fs::Metadata) -> bool {
    let is_symlink = metadata.file_type().is_symlink();
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        !is_symlink && metadata.file_attributes() & 0x400 == 0
    }
    #[cfg(not(windows))]
    {
        !is_symlink
    }
}

fn path_error() -> CatalogError {
    CatalogError::new(
        "output-path-invalid",
        "unpack requires plain existing parent directories and a new destination name",
    )
}

fn prepare_dir(path: &Path) -> Result<PathBuf> {
    if path.file_name().is_none() || path.components().any(|part| part == Component::ParentDir) {
        return Err(path_error());
    }
    let absolute = if path.is_absolute() {
        path.to_path_buf()
    } else {
        std::env::current_dir()?.join(path)
    };
    for folder in absolute.ancestors().skip(1) {
        let metadata = fs::symlink_metadata(folder).map_err(|_| path_error())?;
        if !plain(&metadata) || !metadata.is_dir() {
            return Err(path_error());
        }
    }
    Ok(absolute)
}

struct Created {
    folder: PathBuf,
    files: Vec<&'static str>,
    keep: bool,
}

impl Drop for Created {
    fn drop(&mut self) {
        if !self.keep
            && prepare_dir(&self.folder).is_ok()
            && fs::symlink_metadata(&self.folder).is_ok_and(|m| m.is_dir() && plain(&m))
        {
            for name in &self.files {
                let _ = fs::remove_file(self.folder.join(name));
            }
            let _ = fs::remove_dir(&self.folder);
        }
    }
}

pub(crate) fn unpack(input: &Path, output: &Path, now: Duration) -> Result<Receipt> {
    let meta = fs::symlink_metadata(input)?;
    if !plain(&meta) || !meta.is_file() {
        return Err(CatalogError::new(
            "file-unavailable",
            "unpack requires a regular archive, not a link",
        ));
    }
    let input = fs::File::open(input)?;
    let dest = prepare_dir(output)?;
    match fs::symlink_metadata(&dest) {
        Ok(_) => {
            return Err(CatalogError::new(
                "output-exists",
                "refusing to reuse an existing destination",
            ))
        }
        Err(error) if error.kind() == io::ErrorKind::NotFound => (),
        Err(error) => return Err(error.into()),
    }
    let parent = dest.parent().ok_or_else(path_error)?;
    let stage = parent.join(format!(".derate-unpack-{}", uuid::Uuid::new_v4()));
    fs::create_dir(&stage)?;
    let mut staging = Created {
        folder: stage,
        files: Vec::new(),
        keep: false,
    };
    let receipt = copy_validated_members(input, now, |name, member| {
        let mut file = fs::OpenOptions::new()
            .create_new(true)
            .write(true)
            .open(staging.folder.join(name))?;
        staging.files.push(name);
        io::copy(member, &mut file)?;
        file.sync_all()?;
        Ok(())
    })?;
    // Reserve the new directory exclusively, then publish complete members
    // without clobbering any file. Rollback removes only our own known files.
    prepare_dir(&dest)?;
    fs::create_dir(&dest).map_err(|error| {
        if error.kind() == io::ErrorKind::AlreadyExists {
            CatalogError::new("output-exists", "refusing to reuse an existing destination")
        } else {
            error.into()
        }
    })?;
    let mut published = Created {
        folder: dest,
        files: Vec::new(),
        keep: false,
    };
    for &name in &staging.files {
        if prepare_dir(&published.folder).is_err()
            || !fs::symlink_metadata(&published.folder).is_ok_and(|m| plain(&m) && m.is_dir())
        {
            return Err(path_error());
        }
        fs::hard_link(staging.folder.join(name), published.folder.join(name))?;
        published.files.push(name);
    }
    published.keep = true;
    Ok(receipt)
}
