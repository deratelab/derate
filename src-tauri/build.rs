#[cfg(not(feature = "desktop"))]
fn main() {}

#[cfg(feature = "desktop")]
use std::{env, fs, path::PathBuf};

#[cfg(feature = "desktop")]
mod managed_mcp_anchor {
    use serde_json::{json, Value};
    use sha2::{Digest, Sha256};
    use std::{
        env,
        fs::{self, File, OpenOptions},
        io::Read,
        path::Path,
    };

    const MARKER: &str = "DERATE_MANAGED_MCP_BUILD";
    const STAGED_DIGEST: &str = "DERATE_MANAGED_MCP_MANIFEST_SHA256";
    const SCRIPT_SOURCE: &str = "../.agent/release-mcp/derate-mcp.cjs";
    const MANIFEST_SOURCE: &str = "../.agent/release-mcp/manifest.json";
    const SCRIPT_DEST: &str = "mcp/derate-mcp.cjs";
    const MANIFEST_DEST: &str = "mcp/manifest.json";
    const OUTPUT: &str = "derate-managed-mcp-anchor.json";

    fn reparse(meta: &fs::Metadata) -> bool {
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
    fn plain_dir(path: &Path) {
        let meta = fs::symlink_metadata(path).expect("managed MCP staging directory missing");
        assert!(
            meta.is_dir() && !reparse(&meta),
            "managed MCP staging directory must be plain"
        );
    }
    fn single_link(file: &File) -> bool {
        #[cfg(unix)]
        {
            use std::os::unix::fs::MetadataExt;
            file.metadata().is_ok_and(|m| m.nlink() == 1)
        }
        #[cfg(windows)]
        {
            use std::os::windows::io::AsRawHandle;
            #[repr(C)]
            #[derive(Default)]
            struct Info {
                attrs: u32,
                times: [u32; 6],
                volume: u32,
                size: [u32; 2],
                links: u32,
                index_high: u32,
                index_low: u32,
            }
            #[link(name = "kernel32")]
            extern "system" {
                fn GetFileInformationByHandle(
                    handle: std::os::windows::io::RawHandle,
                    info: *mut Info,
                ) -> i32;
            }
            let mut info = Info::default();
            // SAFETY: actual open file handle, writable initialized structure
            // matching BY_HANDLE_FILE_INFORMATION. No mutation or other process access.
            (unsafe { GetFileInformationByHandle(file.as_raw_handle(), &mut info) }) != 0
                && info.links == 1
        }
        #[cfg(not(any(unix, windows)))]
        {
            let _ = file;
            false
        }
    }
    fn read_plain(path: &Path, limit: u64) -> Vec<u8> {
        let before = fs::symlink_metadata(path).expect("managed MCP staging file missing");
        assert!(
            before.is_file() && !reparse(&before),
            "managed MCP staging file must be plain"
        );
        let mut options = OpenOptions::new();
        options.read(true);
        #[cfg(windows)]
        {
            use std::os::windows::fs::OpenOptionsExt;
            options.share_mode(1).custom_flags(0x00200000);
        }
        let mut file = options
            .open(path)
            .expect("cannot pin managed MCP staging file");
        let meta = file
            .metadata()
            .expect("cannot inspect managed MCP staging file");
        assert!(
            meta.is_file()
                && !reparse(&meta)
                && single_link(&file)
                && (1..=limit).contains(&meta.len()),
            "invalid managed MCP staging file"
        );
        #[cfg(unix)]
        {
            use std::os::unix::fs::MetadataExt;
            assert_eq!(
                (before.dev(), before.ino()),
                (meta.dev(), meta.ino()),
                "managed MCP staging file changed"
            );
        }
        let mut bytes = Vec::new();
        (&mut file)
            .take(limit + 1)
            .read_to_end(&mut bytes)
            .expect("cannot read managed MCP staging file");
        assert_eq!(
            bytes.len() as u64,
            meta.len(),
            "managed MCP staging file changed while reading"
        );
        let after = fs::symlink_metadata(path).expect("managed MCP staging file disappeared");
        assert!(
            after.is_file() && !reparse(&after) && after.len() == meta.len() && single_link(&file),
            "managed MCP staging file changed"
        );
        #[cfg(unix)]
        {
            use std::os::unix::fs::MetadataExt;
            assert_eq!(
                (after.dev(), after.ino()),
                (meta.dev(), meta.ino()),
                "managed MCP staging file replaced"
            );
        }
        bytes
    }
    fn has_managed_resource(config: &Value) -> bool {
        fn managed_path(text: &str) -> bool {
            let normalized = text.replace('\\', "/").to_ascii_lowercase();
            normalized.contains(".agent/release-mcp/") || normalized.starts_with("mcp/")
        }
        fn any_managed(v: &Value) -> bool {
            match v {
                Value::String(text) => managed_path(text),
                Value::Object(map) => map
                    .iter()
                    .any(|(key, value)| managed_path(key) || any_managed(value)),
                Value::Array(items) => items.iter().any(any_managed),
                _ => false,
            }
        }
        any_managed(&config["bundle"]["resources"])
    }
    #[cfg(feature = "workbench-validation")]
    fn require_desktop_profile() {
        panic!("validation cannot include a managed MCP anchor");
    }
    #[cfg(not(feature = "workbench-validation"))]
    fn require_desktop_profile() {}

    pub(super) fn prepare(child: &Path, out: &Path) {
        println!("cargo:rustc-check-cfg=cfg(derate_mcp_dev)");
        println!("cargo:rerun-if-env-changed={MARKER}");
        println!("cargo:rerun-if-env-changed={STAGED_DIGEST}");
        println!("cargo:rerun-if-env-changed=TAURI_CONFIG");
        let config = match env::var("TAURI_CONFIG") {
            Ok(raw) => serde_json::from_str::<Value>(&raw).expect("invalid TAURI_CONFIG"),
            Err(env::VarError::NotPresent) => Value::Null,
            Err(_) => panic!("invalid TAURI_CONFIG encoding"),
        };
        let marker = env::var_os(MARKER);
        let destination = out.join(OUTPUT);
        if marker.is_none() {
            assert!(
                !has_managed_resource(&config) && env::var_os(STAGED_DIGEST).is_none(),
                "managed MCP resources require the desktop build marker"
            );
            // Never trust or reuse the previous desktop artifact in a bare Cargo
            // or validation build, even with stale ignored staging files.
            fs::write(destination, b"null\n").expect("write unavailable managed MCP anchor");
            return;
        }
        require_desktop_profile();
        match marker.as_deref().and_then(std::ffi::OsStr::to_str) {
            Some("1") => {}
            Some("dev")
                if env::var("PROFILE").as_deref() == Ok("debug")
                    && env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("windows") =>
            {
                println!("cargo:rustc-cfg=derate_mcp_dev");
            }
            _ => panic!("invalid managed MCP build profile"),
        }
        let expected = json!({"bundle":{"resources":{(SCRIPT_SOURCE):SCRIPT_DEST,(MANIFEST_SOURCE):MANIFEST_DEST}}});
        assert!(
            config == expected,
            "desktop managed MCP resource overlay is not the fixed release mapping"
        );
        let stage = child.parent().expect("repo root").join(".agent");
        plain_dir(&stage);
        let stage = stage.join("release-mcp");
        plain_dir(&stage);
        let script = stage.join("derate-mcp.cjs");
        let manifest = stage.join("manifest.json");
        println!("cargo:rerun-if-changed={}", script.display());
        println!("cargo:rerun-if-changed={}", manifest.display());
        let script_bytes = read_plain(&script, 4 * 1024 * 1024);
        let manifest_bytes = read_plain(&manifest, 4096);
        let generated_digest =
            env::var(STAGED_DIGEST).expect("desktop wrapper manifest digest missing");
        assert!(
            generated_digest == format!("{:x}", Sha256::digest(&manifest_bytes)),
            "managed MCP staged manifest differs from desktop wrapper output"
        );
        let digest = format!("{:x}", Sha256::digest(&script_bytes));
        let version = env::var("CARGO_PKG_VERSION").expect("cargo package version");
        let version = serde_json::to_string(&version).expect("encode package version");
        // This exact deterministic serialization independently reconstructs
        // every field; duplicates, unknown keys, wrong versions, drift, and
        // edited digest claims all fail even if JSON would otherwise parse.
        let expected_manifest = format!(
            concat!(
                "{{\n  \"schemaVersion\": \"derate.mcp.materials/1.0\",\n",
                "  \"applicationVersion\": {},\n  \"script\": {{\n",
                "    \"path\": \"mcp/derate-mcp.cjs\",\n    \"bytes\": {},\n",
                "    \"sha256\": \"{}\"\n  }}\n}}\n"
            ),
            version,
            script_bytes.len(),
            digest
        );
        assert!(
            expected_manifest.as_bytes() == manifest_bytes,
            "managed MCP manifest or script bytes differ from the fixed release contract"
        );
        // Embed this immutable build output. No runtime mutable sidecar
        // serves as the trust source; this phase grants no runtime authority.
        fs::write(destination, manifest_bytes).expect("write verified managed MCP anchor");
    }
}

#[cfg(feature = "desktop")]
fn main() {
    let child = PathBuf::from(env::var_os("CARGO_MANIFEST_DIR").expect("manifest dir"));
    let seed = child.join("resources/catalog/seed.zip");
    println!("cargo:rerun-if-changed={}", seed.display());
    let metadata = fs::metadata(&seed).expect("release seed ZIP must exist");
    assert!(
        metadata.is_file() && (1..=64 * 1024 * 1024).contains(&metadata.len()),
        "release seed ZIP must be non-empty and at most 64 MiB"
    );
    let out = PathBuf::from(env::var_os("OUT_DIR").expect("build output"));
    managed_mcp_anchor::prepare(&child, &out);
    let stable = out.join("derate-seed.zip");
    fs::copy(seed, stable).expect("copy release seed to isolated build output");
    tauri_build::build()
}
