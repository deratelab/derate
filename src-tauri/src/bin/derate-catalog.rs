//! Headless command-line frontend to the Catalog 1.0 codec.
#[path = "../../catalog/error.rs"]
mod error;
#[path = "../../catalog/exchange.rs"]
mod exchange;
// The desktop consumes additional fields from these same shared wire/reader modules.
#[allow(dead_code)]
#[path = "../../catalog/package.rs"]
mod package;
#[allow(dead_code)]
#[path = "../../catalog/zip_safety.rs"]
mod zip_safety;

use error::{CatalogError, Result};
use std::{
    env, fs,
    path::{Path, PathBuf},
    process::ExitCode,
};
const USAGE: &str =
    "Usage:\n  derate-catalog validate PACKAGE.zip\n  derate-catalog pack SOURCE.json OUTPUT.zip";

fn regular(path: &Path) -> Result<fs::File> {
    let file = fs::File::open(path)?;
    if !file.metadata()?.is_file() {
        return Err(CatalogError::new(
            "file-unavailable",
            "expected a regular file",
        ));
    }
    Ok(file)
}

struct Temporary(PathBuf);
impl Drop for Temporary {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.0);
    }
}

fn stage(path: &Path) -> Result<(Temporary, fs::File)> {
    let parent = path
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or_else(|| Path::new("."));
    let staging = parent.join(format!(".derate-catalog-{}.tmp", uuid::Uuid::new_v4()));
    let file = fs::OpenOptions::new()
        .read(true)
        .write(true)
        .create_new(true)
        .open(&staging)?;
    Ok((Temporary(staging), file))
}

fn publish(path: &Path, temporary: &Temporary, file: fs::File) -> Result<()> {
    let synced = file.sync_all();
    drop(file);
    synced?;
    // Same-directory hard link publishes a complete file without clobbering any destination.
    fs::hard_link(&temporary.0, path).map_err(|error| {
        if error.kind() == std::io::ErrorKind::AlreadyExists {
            CatalogError::new("output-exists", "refusing to overwrite an existing output")
        } else {
            CatalogError::new(
                "file-unavailable",
                format!("publishing requires a writable directory with hard-link support: {error}"),
            )
        }
    })?;
    Ok(())
}

fn with_path<T>(result: Result<T>, path: &Path) -> Result<T> {
    result.map_err(|error| {
        CatalogError::new(
            &error.code,
            format!("{}: {}", path.display(), error.message),
        )
    })
}

fn clock() -> Result<std::time::Duration> {
    std::time::SystemTime::now()
        .duration_since(std::time::SystemTime::UNIX_EPOCH)
        .map_err(|_| {
            CatalogError::new(
                "clock-invalid",
                "system clock precedes Unix epoch; check clock",
            )
        })
}

fn run() -> Result<()> {
    let args: Vec<_> = env::args_os().skip(1).collect();
    match args.as_slice() {
        [cmd, input] if cmd == "validate" => {
            let path = Path::new(input);
            let result = with_path(
                regular(path).and_then(|mut f| exchange::validate(&mut f, clock()?)),
                path,
            )?;
            println!("{}", serde_json::to_string(&result)?);
            return Ok(());
        }
        [cmd, source, output] if cmd == "pack" => {
            let (source, output) = (Path::new(source), Path::new(output));
            let input = with_path(regular(source), source)?;
            let (tmp, mut file) = with_path(stage(output), output)?;
            // Ensure the handle closes before temporary cleanup on error.
            let result = match with_path(
                clock().and_then(|now| exchange::pack(input, &mut file, now)),
                source,
            ) {
                Ok(result) => result,
                Err(error) => {
                    drop(file);
                    return Err(error);
                }
            };
            with_path(publish(output, &tmp, file), output)?;
            println!("{}", serde_json::to_string(&result)?);
            return Ok(());
        }
        [arg] if matches!(arg.to_str(), Some("--help" | "-h")) => {
            println!("{USAGE}");
            return Ok(());
        }
        _ => (),
    }
    Err(CatalogError::new("usage", USAGE))
}

fn main() -> ExitCode {
    match run() {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("{error}");
            ExitCode::from(if error.code == "usage" { 2 } else { 1 })
        }
    }
}
