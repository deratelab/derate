#[cfg(not(feature = "desktop"))]
fn main() {}

#[cfg(feature = "desktop")]
use std::{env, fs, path::PathBuf};

#[cfg(feature = "desktop")]
fn main() {
    println!("cargo:rerun-if-env-changed=DERATE_RELEASE_SEED");
    let child = PathBuf::from(env::var_os("CARGO_MANIFEST_DIR").expect("manifest dir"));
    let seed = env::var_os("DERATE_RELEASE_SEED")
        .map(PathBuf::from)
        .unwrap_or_else(|| child.join("resources/catalog/seed.zip"));
    println!("cargo:rerun-if-changed={}", seed.display());
    let metadata = fs::metadata(&seed).expect("release seed ZIP must exist");
    assert!(
        metadata.is_file() && (1..=64 * 1024 * 1024).contains(&metadata.len()),
        "release seed ZIP must be non-empty and at most 64 MiB"
    );
    let stable =
        PathBuf::from(env::var_os("OUT_DIR").expect("build output")).join("derate-seed.zip");
    fs::copy(seed, stable).expect("copy release seed to isolated build output");
    tauri_build::build()
}
