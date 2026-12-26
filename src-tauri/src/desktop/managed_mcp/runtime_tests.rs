//! Isolated Windows runtime trust tests. No production profile or configuration.
use super::*;
use std::fs;

struct Scratch {
    root: PathBuf,
}
impl Scratch {
    fn new(script: &[u8]) -> (Self, Vec<u8>) {
        let root = create_private_fixture_root("derate-managed-runtime-中文 with spaces").unwrap();
        fs::create_dir(root.join("mcp")).unwrap();
        fs::write(root.join("derate-catalog.exe"), b"test-only entry").unwrap();
        fs::write(root.join("mcp/derate-mcp.cjs"), script).unwrap();
        let anchor = format!(
            concat!(
                "{{\n  \"schemaVersion\": \"derate.mcp.materials/1.0\",\n",
                "  \"applicationVersion\": \"{}\",\n  \"script\": {{\n",
                "    \"path\": \"mcp/derate-mcp.cjs\",\n    \"bytes\": {},\n",
                "    \"sha256\": \"{}\"\n  }}\n}}\n"
            ),
            env!("CARGO_PKG_VERSION"),
            script.len(),
            hash(script)
        )
        .into_bytes();
        fs::write(root.join("mcp/manifest.json"), &anchor).unwrap();
        (Self { root }, anchor)
    }
    fn script(&self) -> PathBuf {
        self.root.join("mcp/derate-mcp.cjs")
    }
    fn manifest(&self) -> PathBuf {
        self.root.join("mcp/manifest.json")
    }
    fn fake_node(&self) -> PathBuf {
        let file = self.root.join("node.exe");
        fs::write(&file, b"not the verified executable").unwrap();
        file
    }
}
impl Drop for Scratch {
    fn drop(&mut self) {
        validate_private_fixture_root(&self.root).unwrap();
        // Only the fixed fixture files; never recursively remove a computed tree.
        for name in [
            "mcp/derate-mcp.cjs",
            "mcp/manifest.json",
            "mcp/second-link.cjs",
            "mcp/renamed.cjs",
            "node.exe",
            "derate-catalog.exe",
        ] {
            let file = self.root.join(name);
            if file.exists() {
                fs::remove_file(file).unwrap();
            }
        }
        fs::remove_dir(self.root.join("mcp")).unwrap();
        fs::remove_dir(&self.root).unwrap();
    }
}
fn error<T>(value: RuntimeResult<T>) -> &'static str {
    match value {
        Ok(_) => panic!("expected runtime rejection"),
        Err(code) => code,
    }
}

#[test]
fn version_floor_and_volume_root_acl_rules_enforce_bounds() {
    assert_eq!(parse_node_version("v20.0.0"), Some((20, 0, 0)));
    assert_eq!(parse_node_version("v20.19.4"), Some((20, 19, 4)));
    assert_eq!(parse_node_version("v24.24.0"), Some((24, 24, 0)));
    for rejected in ["", "20.0.0", "v20.0", "v20.0.0.1", "v20.0.0-rc1", "vabc"] {
        assert_eq!(parse_node_version(rejected), None, "{rejected}");
    }
    assert_eq!(
        parse_probe_version(&json!({"version":"v20.19.4","platform":"win32","arch":"x64"})),
        Ok("20.19.4".to_owned())
    );
    assert_eq!(
        parse_probe_version(&json!({"version":"v24.24.0","platform":"win32","arch":"x64"})),
        Ok("24.24.0".to_owned())
    );
    assert_eq!(
        parse_probe_version(&json!({"version":"v18.20.4","platform":"win32","arch":"x64"})),
        Err("runtime-version-invalid")
    );
    assert_eq!(
        parse_probe_version(&json!({"version":"v19.9.0","platform":"win32","arch":"x64"})),
        Err("runtime-version-invalid")
    );
    assert_eq!(
        parse_probe_version(&json!({"version":"v20.19.4","platform":"linux","arch":"x64"})),
        Err("runtime-architecture-invalid")
    );
    assert_eq!(
        parse_probe_version(&json!({"version":"v20.19.4","platform":"win32","arch":"arm64"})),
        Err("runtime-architecture-invalid")
    );
    // Standard Windows secondary NTFS volume root Modify mask (0x001301BF)
    // contains only non-child-deleting bits when intersected with MUTATING_ACCESS.
    let secondary_root_modify = 0x0013_01bf_u32 & MUTATING_ACCESS;
    assert_eq!(secondary_root_modify & !VOLUME_ROOT_ALLOWED_MUTATING, 0);
    // FILE_DELETE_CHILD (0x40), WRITE_DAC (0x40000), WRITE_OWNER (0x80000),
    // and generic write/all remain rejected even on volume roots.
    for dangerous in [
        0x0000_0040_u32,
        0x0004_0000,
        0x0008_0000,
        0x1000_0000,
        0x4000_0000,
    ] {
        assert_ne!(
            (dangerous & MUTATING_ACCESS) & !VOLUME_ROOT_ALLOWED_MUTATING,
            0,
            "{dangerous:#x}"
        );
    }
}

#[test]
fn sentinel_and_changed_manifest_never_establish_trust() {
    let (fixture, anchor) = Scratch::new(b"synthetic script");
    let node = fixture.fake_node();
    assert_eq!(
        error(VerifiedRuntime::test_resolve(
            &fixture.root,
            &node,
            b"null\n"
        )),
        "managed-materials-unavailable"
    );
    assert_eq!(
        error(VerifiedRuntime::test_resolve(&fixture.root, &node, &anchor)),
        "runtime-integrity-invalid"
    );
    fs::write(fixture.script(), b"edited script").unwrap();
    assert_eq!(
        error(VerifiedRuntime::test_resolve(&fixture.root, &node, &anchor)),
        "managed-materials-integrity-invalid"
    );
    let mut replacement: Value = serde_json::from_slice(&anchor).unwrap();
    replacement["script"]["bytes"] = json!(13);
    replacement["script"]["sha256"] = json!(hash(b"edited script"));
    fs::write(
        fixture.manifest(),
        serde_json::to_vec(&replacement).unwrap(),
    )
    .unwrap();
    assert_eq!(
        error(VerifiedRuntime::test_resolve(&fixture.root, &node, &anchor)),
        "managed-materials-integrity-invalid"
    );
}

#[test]
fn installation_identity_binds_root_and_immutable_anchor() {
    let (first, anchor) = Scratch::new(b"test");
    let (second, same) = Scratch::new(b"test");
    let a = test_install_identity(&first.root, &anchor).unwrap();
    assert_eq!(a, test_install_identity(&first.root, &anchor).unwrap());
    assert_ne!(a, test_install_identity(&second.root, &same).unwrap());
    fs::write(
        first.root.join("derate-catalog.exe"),
        b"changed synthetic launcher",
    )
    .unwrap();
    let changed = test_install_identity(&first.root, &anchor).unwrap();
    assert_ne!(a, changed);
    let mut different: Value = serde_json::from_slice(&anchor).unwrap();
    different["script"]["sha256"] = json!(hash(b"another"));
    assert_ne!(
        changed,
        test_install_identity(&first.root, &serde_json::to_vec(&different).unwrap()).unwrap()
    );
}

#[test]
fn retained_regular_file_cannot_be_written_moved_or_hardlinked_before_open() {
    let (fixture, _) = Scratch::new(b"test");
    let source = fixture.script();
    let pin = PinnedFile::open(&source).unwrap();
    assert!(fs::OpenOptions::new().write(true).open(&source).is_err());
    assert!(fs::rename(&source, fixture.root.join("mcp/renamed.cjs")).is_err());
    assert_eq!(pin.bytes(8).unwrap(), b"test");
    drop(pin);
    let link = fixture.root.join("mcp/second-link.cjs");
    fs::hard_link(&source, &link).unwrap();
    assert_eq!(error(PinnedFile::open(&source)), "runtime-path-invalid");
    fs::remove_file(link).unwrap();
}

#[test]
fn only_local_absolute_plain_paths_are_accepted() {
    assert_eq!(
        error(PinnedFile::open(Path::new("relative.exe"))),
        "runtime-path-invalid"
    );
    assert_eq!(
        error(PinnedFile::open(Path::new(r"\\unknown\share\node.exe"))),
        "runtime-path-invalid"
    );
    let (fixture, _) = Scratch::new(b"x");
    assert_eq!(
        error(PinnedFile::open(
            &fixture.root.join("mcp/../derate-catalog.exe")
        )),
        "runtime-path-invalid"
    );
    assert_eq!(
        error(PinnedFile::open(
            &fixture.root.join("derate-catalog.exe:stream")
        )),
        "runtime-path-invalid"
    );
}

#[test]
#[ignore = "requires explicitly supplied verified official temporary Node executable and formal staged source"]
fn exact_official_node_runs_bounded_real_protocol_without_grant() {
    let original_node = PathBuf::from(
        std::env::var_os("DERATE_MANAGED_MCP_TEST_NODE").expect("controlled official Node path"),
    );
    let repo = Path::new(env!("CARGO_MANIFEST_DIR")).parent().unwrap();
    let script = fs::read(repo.join(".agent/release-mcp/derate-mcp.cjs")).unwrap();
    assert_eq!(script.len(), 1_028_313);
    assert_eq!(
        hash(&script),
        "4a6c45cdb0c61925ee2a47af0bbf92d1124bc2845f2a48e7242e546f48271f04"
    );
    let manifest = fs::read(repo.join(".agent/release-mcp/manifest.json")).unwrap();
    assert_eq!(
        hash(&manifest),
        "06603bc0552bad47e883d8adbb30fca066d931f6df7b2b2b929ca19f0e78ec90"
    );
    let (fixture, anchor) = Scratch::new(&script);
    assert_eq!(anchor, manifest);
    assert_eq!(
        error(PinnedFile::open(&original_node)),
        "runtime-acl-untrusted"
    );
    let node = fixture.root.join("node.exe");
    test_copy_verified_node(&original_node, &node).unwrap();
    let runtime = VerifiedRuntime::test_resolve(&fixture.root, &node, &anchor).unwrap();
    assert_eq!(
        runtime.identity(),
        test_install_identity(&fixture.root, &anchor).unwrap()
    );
    let (program, managed_script, cwd, system_root) = runtime.launch_parts().unwrap();
    assert_eq!(program, node);
    assert_eq!(managed_script, fixture.script());
    assert_eq!(cwd, fixture.root);
    assert!(system_root.is_absolute());
    assert_eq!(
        runtime.self_check(Instant::now()),
        Err("runtime-self-check-timeout")
    );
    let verified_version = runtime
        .self_check(Instant::now() + Duration::from_secs(8))
        .unwrap();
    let major = verified_version
        .split('.')
        .next()
        .and_then(|v| v.parse::<u64>().ok())
        .unwrap();
    assert!(major >= MIN_NODE_MAJOR, "{verified_version}");
    assert_eq!(fs::read(fixture.script()).unwrap(), script);
}
