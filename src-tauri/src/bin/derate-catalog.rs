//! Headless command-line frontend to the Catalog 1.0 codec.
use derate_lib::catalog_format::{diff, inspect, pack, validate, CatalogError, Result};
#[path = "../catalog_cli/unpack.rs"]
mod catalog_unpack;
use std::{
    env, fs,
    path::{Path, PathBuf},
    process::ExitCode,
};
const USAGE: &str = "Usage:\n  derate-catalog validate PACKAGE.zip\n  derate-catalog pack SOURCE.json OUTPUT.zip\n  derate-catalog inspect PACKAGE.zip\n  derate-catalog diff BEFORE.zip AFTER.zip\n  derate-catalog unpack PACKAGE.zip NEW_DIRECTORY\n  derate-catalog query PROFILE GENERATION OFFSET LIMIT (desktop feature)\n  derate-catalog summary PROFILE\n  derate-catalog lookup PROFILE GENERATION PART_KEY...";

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
    result.map_err(|mut error| {
        error.message = format!("{}: {}", path.display(), error.message);
        error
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

#[cfg(feature = "desktop")]
fn batch_cli(profile: &Path, guarded: bool) -> Result<()> {
    use std::io::{self, BufRead, Read};
    const MAX: usize = 512 * 1024;
    let mut reader = io::BufReader::new(io::stdin());
    let mut input = Vec::new();
    if guarded {
        (&mut reader)
            .take(MAX as u64 + 2)
            .read_until(b'\n', &mut input)
            .map_err(|_| CatalogError::new("query-invalid", "invalid batch input"))?;
        if input.pop() != Some(b'\n') || input.len() > MAX {
            return Err(CatalogError::new(
                "query-invalid",
                "expected bounded batch input line",
            ));
        }
        // The trusted bridge retains the writing end for the entire operation.
        // A vanished parent, closed pipe, or unexpected second frame aborts the child.
        std::thread::spawn(move || {
            let _ = reader.read(&mut [0u8; 1]);
            eprintln!("batch-parent-disconnected");
            std::process::exit(1);
        });
    } else {
        reader
            .take(MAX as u64 + 1)
            .read_to_end(&mut input)
            .map_err(|_| CatalogError::new("query-invalid", "invalid batch input"))?;
        if input.len() > MAX {
            return Err(CatalogError::new("query-invalid", "batch input too large"));
        }
    }
    derate_lib::batch_profile(profile, &input, io::stdout().lock())
}

fn run() -> Result<()> {
    let args: Vec<_> = env::args_os().skip(1).collect();
    match args.as_slice() {
        [cmd, input] if cmd == "validate" => {
            let path = Path::new(input);
            let result = with_path(
                regular(path).and_then(|mut f| validate(&mut f, clock()?)),
                path,
            )?;
            println!("{}", serde_json::to_string(&result)?);
            return Ok(());
        }
        [cmd, input] if cmd == "inspect" => {
            let path = Path::new(input);
            let result = with_path(
                regular(path).and_then(|mut file| inspect(&mut file, clock()?)),
                path,
            )?;
            println!("{}", serde_json::to_string(&result)?);
            return Ok(());
        }
        [cmd, before, after] if cmd == "diff" => {
            let (before, after) = (Path::new(before), Path::new(after));
            let (mut before, mut after) = (
                with_path(regular(before), before)?,
                with_path(regular(after), after)?,
            );
            let result = diff(&mut before, &mut after, clock()?)?;
            println!("{}", serde_json::to_string(&result)?);
            return Ok(());
        }
        [cmd, input, destination] if cmd == "unpack" => {
            let result =
                catalog_unpack::unpack(Path::new(input), Path::new(destination), clock()?)?;
            println!("{}", serde_json::to_string(&result)?);
            return Ok(());
        }
        [cmd, source, output] if cmd == "pack" => {
            let (source, output) = (Path::new(source), Path::new(output));
            let input = with_path(regular(source), source)?;
            let (tmp, mut file) = with_path(stage(output), output)?;
            // Ensure the handle closes before temporary cleanup on error.
            let result =
                match with_path(clock().and_then(|now| pack(input, &mut file, now)), source) {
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
        #[cfg(feature = "desktop")]
        [cmd, profile, generation, offset, limit] if cmd == "query" => {
            fn parse<T: std::str::FromStr>(arg: &std::ffi::OsStr) -> Result<T> {
                arg.to_str()
                    .and_then(|v| v.parse().ok())
                    .ok_or_else(|| CatalogError::new("query-invalid", "invalid page argument"))
            }
            let value = derate_lib::query_profile(
                Path::new(profile),
                parse(generation)?,
                parse(offset)?,
                parse(limit)?,
            )?;
            println!("{}", serde_json::to_string(&value)?);
            return Ok(());
        }
        #[cfg(feature = "desktop")]
        [cmd, profile] if cmd == "summary" => {
            println!(
                "{}",
                serde_json::to_string(&derate_lib::summary_profile(Path::new(profile))?)?
            );
            return Ok(());
        }
        #[cfg(feature = "desktop")]
        [cmd, profile, generation, keys @ ..] if cmd == "lookup" => {
            if !(1..=50).contains(&keys.len()) {
                return Err(CatalogError::new(
                    "query-invalid",
                    "lookup expects 1–50 keys",
                ));
            }
            let generation = generation
                .to_str()
                .and_then(|v| v.parse().ok())
                .ok_or_else(|| CatalogError::new("query-invalid", "invalid generation"))?;
            let keys = keys
                .iter()
                .map(|v| {
                    v.to_str()
                        .map(str::to_owned)
                        .ok_or_else(|| CatalogError::new("query-invalid", "invalid part key"))
                })
                .collect::<Result<Vec<_>>>()?;
            println!(
                "{}",
                serde_json::to_string(&derate_lib::lookup_profile(
                    Path::new(profile),
                    generation,
                    &keys
                )?)?
            );
            return Ok(());
        }
        #[cfg(feature = "desktop")]
        [cmd, profile] if cmd == "batch" => return batch_cli(Path::new(profile), false),
        #[cfg(feature = "desktop")]
        [cmd, profile, flag] if cmd == "batch" && flag == "--guarded" => {
            return batch_cli(Path::new(profile), true)
        }
        #[cfg(not(feature = "desktop"))]
        [cmd, ..] if cmd == "query" || cmd == "summary" || cmd == "lookup" || cmd == "batch" => {
            return Err(CatalogError::new(
                "query-unavailable",
                "query requires the desktop feature",
            ))
        }
        #[cfg(all(feature = "desktop", windows, not(feature = "workbench-validation")))]
        [cmd] if cmd == "managed-mcp" => return derate_lib::managed_mcp(),
        #[cfg(all(feature = "desktop", windows, not(feature = "workbench-validation")))]
        [cmd] if cmd == "managed-mcp-reader" => return derate_lib::managed_mcp_reader(),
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
