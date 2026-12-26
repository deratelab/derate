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
fn version_floor_enforces_platform_and_architecture() {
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
fn only_the_matching_cargo_executable_pair_can_share_a_file() {
    let (fixture, _) = Scratch::new(b"test");
    let root = fixture.root.join("release");
    let deps = root.join("deps");
    fs::create_dir_all(&deps).unwrap();
    for (name, target) in [
        ("derate.exe", "derate.exe"),
        ("derate-catalog.exe", "derate_catalog.exe"),
        ("node.exe", "node.exe"),
    ] {
        let exe = root.join(name);
        let peer = deps.join(target);
        let other = root.join("other.exe");
        fs::write(&exe, b"fixture").unwrap();
        fs::hard_link(&exe, &other).unwrap();
        fs::write(&peer, b"fixture").unwrap();
        assert_eq!(error(PinnedFile::open(&exe)), "runtime-path-invalid");
        fs::remove_file(&peer).unwrap();
        fs::hard_link(&exe, &peer).unwrap();
        assert_eq!(error(PinnedFile::open(&exe)), "runtime-path-invalid");
        fs::remove_file(&other).unwrap();
        if name == "node.exe" {
            assert_eq!(error(PinnedFile::open(&exe)), "runtime-path-invalid");
        } else {
            PinnedFile::open(&exe).unwrap().verify().unwrap();
        }
        fs::remove_file(peer).unwrap();
        fs::remove_file(exe).unwrap();
    }
    fs::remove_dir(deps).unwrap();
    fs::remove_dir(root).unwrap();
}

#[test]
#[ignore = "requires a matching desktop build and user-confirmed local Node"]
fn built_desktop_and_launcher_share_materials_and_pass_node_self_check() {
    let node = PathBuf::from(std::env::var_os("DERATE_MANAGED_MCP_TEST_NODE").unwrap());
    let test = std::env::current_exe().unwrap();
    let root = test.parent().unwrap().parent().unwrap();
    let desktop = root.join("derate.exe");
    let launcher = root.join("derate-catalog.exe");
    let manifest = fs::read(root.join("mcp/manifest.json")).unwrap();
    assert_eq!(ANCHOR, manifest);
    for entry in [&desktop, &launcher] {
        let binary = fs::read(entry).unwrap();
        assert!(binary.windows(manifest.len()).any(|w| w == manifest));
    }
    let runtime = VerifiedRuntime::resolve_with_anchor(&desktop, &node, ANCHOR).unwrap();
    let companion = VerifiedRuntime::resolve_with_anchor(&launcher, &node, ANCHOR).unwrap();
    assert_eq!(runtime.identity(), companion.identity());
    runtime
        .self_check(Instant::now() + Duration::from_secs(10))
        .unwrap();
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
#[ignore = "requires explicitly supplied verified local temporary Node executable and formal staged source"]
fn exact_local_node_runs_bounded_real_protocol_without_grant() {
    let original_node = PathBuf::from(
        std::env::var_os("DERATE_MANAGED_MCP_TEST_NODE").expect("controlled local Node path"),
    );
    let repo = Path::new(env!("CARGO_MANIFEST_DIR")).parent().unwrap();
    let script = fs::read(repo.join(".agent/release-mcp/derate-mcp.cjs")).unwrap();
    assert_eq!(script.len(), 1_029_629);
    assert_eq!(
        hash(&script),
        "812add960cdeaeba1cd6ce66bf3db61376291f5dc90c1a263c097e13488411a0"
    );
    let manifest = fs::read(repo.join(".agent/release-mcp/manifest.json")).unwrap();
    assert_eq!(
        hash(&manifest),
        "88cc111806e5af2982bf4fc39c7ee77a5899051147c17ca0d8181c9ea180ba92"
    );
    #[cfg(derate_mcp_dev)]
    assert_eq!(
        ANCHOR,
        manifest.as_slice(),
        "development anchor must match staged resources"
    );
    let (fixture, anchor) = Scratch::new(&script);
    assert_eq!(anchor, manifest);
    let detected = detect_local_nodes(Instant::now() + Duration::from_secs(8)).unwrap();
    assert!(detected
        .iter()
        .any(|item| item.path == resolve_node(&original_node).unwrap() && item.eligible));
    verify_node(&PinnedFile::open(&resolve_node(&original_node).unwrap()).unwrap()).unwrap();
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

#[test]
fn discovery_rejects_nonlocal_names_before_inspection_and_bounds_work() {
    let paths = [
        r"\\host\share\node.exe",
        r"\\?\C:\node.exe",
        r"\\.\C:\node.exe",
        r"C:node.exe",
        r".\node.exe",
        r"C:\..\node.exe",
    ];
    let end = Instant::now() + Duration::from_secs(1);
    assert!(scan(paths.into_iter().map(PathBuf::from), end, |_| panic!(
        "unexpected file access"
    ))
    .unwrap()
    .is_empty());
    let valid = PathBuf::from(r"C:\node.exe");
    assert_eq!(
        scan(std::iter::once(valid.clone()), Instant::now(), |_| panic!(
            "expired"
        ))
        .unwrap_err(),
        "runtime-self-check-timeout"
    );
    let mut count = 0;
    scan(std::iter::repeat(valid.clone()), end, |_| {
        count += 1;
        Err("missing")
    })
    .unwrap();
    assert_eq!(count, 68);
    let result = scan(
        std::iter::once(valid),
        Instant::now() + Duration::from_millis(10),
        |_| {
            std::thread::sleep(Duration::from_millis(30));
            Err("missing")
        },
    );
    assert_eq!(result.unwrap_err(), "runtime-self-check-timeout");
}

#[test]
fn slow_native_inspection_returns_before_worker_finishes() {
    let (release, wait) = std::sync::mpsc::channel::<()>();
    let end = Instant::now() + Duration::from_millis(50);
    let result = bounded(end, move || {
        let _ = wait.recv_timeout(Duration::from_secs(3));
    });
    assert_eq!(result, Err("runtime-self-check-timeout"));
    assert!(Instant::now() < end + Duration::from_secs(2));
    let _ = release.send(());
}

#[test]
fn unsigned_header_is_a_candidate_only_and_scripts_are_never_candidates() {
    let (fixture, _) = Scratch::new(b"not an executable script");
    let mut image = [0u8; 96];
    image[..2].copy_from_slice(b"MZ");
    image[60..64].copy_from_slice(&64u32.to_le_bytes());
    image[64..70].copy_from_slice(b"PE\0\0\x64\x86");
    image[88..90].copy_from_slice(&0x20bu16.to_le_bytes());
    let path = fixture.root.join("node.exe");
    fs::write(&path, image).unwrap();
    let list = scan(
        ["node.cmd", "node.bat", "node.exe"]
            .into_iter()
            .map(|name| fixture.root.join(name)),
        Instant::now() + Duration::from_secs(2),
        resolve_node,
    )
    .unwrap();
    assert_eq!(list.len(), 1);
    assert_eq!(list[0].path, path);
    assert!(list[0].eligible && list[0].version.is_none());
}
