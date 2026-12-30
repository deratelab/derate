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
            "derate.exe",
            "mcp/derate-catalog.exe",
        ] {
            let file = self.root.join(name);
            if file.exists() {
                super::super::tests::retry_fixture_removal(|| fs::remove_file(&file))
                    .unwrap_or_else(|error| panic!("could not remove fixture {name}: {error}"));
            }
        }
        super::super::tests::retry_fixture_removal(|| fs::remove_dir(self.root.join("mcp")))
            .unwrap();
        super::super::tests::retry_fixture_removal(|| fs::remove_dir(&self.root)).unwrap();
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
        Ok("20.19.4".to_owned())
    );
    assert_eq!(
        parse_probe_version(&json!({"version":"v20.19.4","platform":"win32","arch":"ia32"})),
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
fn launcher_gate_rejects_legacy_collisions_in_high_file_id_and_volume_bits() {
    let (fixture, _) = Scratch::new(b"test");
    let path = fixture.root.join("derate-catalog.exe");
    let mut entry = PinnedFile::open(&path).unwrap();
    let mut launcher = PinnedFile::open(&path).unwrap();
    // Actual handles are retained, but their identity observations are synthetic:
    // equal old volume/index, differing high 64 bits of FILE_ID_INFO or volume.
    // This specifically does not claim to reproduce a real ReFS collision.
    let mut file_id = [0u8; 16];
    file_id[..8].copy_from_slice(&0x1122_3344_5566_7788u64.to_le_bytes());
    let volume = 0x0123_4567_89ab_cdef;
    entry.identity = (volume as u32, 0x1122_3344_5566_7788);
    launcher.identity = entry.identity;
    entry.full_identity = win32::FileIdentity::test_from_parts(volume, file_id);
    launcher.full_identity = entry.full_identity;
    assert_eq!(verify_entry_launcher(&entry, &launcher), Ok(()));

    let mut collided_file_id = file_id;
    collided_file_id[15] = 1;
    for different in [
        win32::FileIdentity::test_from_parts(volume, collided_file_id),
        win32::FileIdentity::test_from_parts(volume ^ (1u64 << 32), file_id),
    ] {
        launcher.full_identity = different;
        assert_eq!(entry.identity, launcher.identity);
        assert_ne!(entry.full_identity, launcher.full_identity);
        assert_eq!(
            verify_entry_launcher(&entry, &launcher),
            Err("managed-materials-integrity-invalid")
        );
    }
}

#[test]
fn launcher_gate_accepts_same_file_hardlinks_and_distinct_desktop_entry() {
    let (fixture, anchor) = Scratch::new(b"test");
    let launcher_path = fixture.root.join("derate-catalog.exe");
    let alias_path = fixture.root.join("mcp/derate-catalog.exe");
    let desktop_path = fixture.root.join("derate.exe");
    fs::hard_link(&launcher_path, &alias_path).unwrap();
    fs::write(&desktop_path, b"independent desktop entry").unwrap();
    let launcher = PinnedFile::open(&launcher_path).unwrap();
    let alias = PinnedFile::open(&alias_path).unwrap();
    let desktop = PinnedFile::open(&desktop_path).unwrap();
    assert_eq!(launcher.full_identity, alias.full_identity);
    assert_ne!(launcher.full_identity, desktop.full_identity);
    assert_eq!(verify_entry_launcher(&launcher, &launcher), Ok(()));
    assert_eq!(verify_entry_launcher(&alias, &launcher), Ok(()));
    assert_eq!(verify_entry_launcher(&desktop, &launcher), Ok(()));
    launcher.verify().unwrap();
    alias.verify().unwrap();
    desktop.verify().unwrap();
    // Full resolve must advance past the identity gate for both actual entries,
    // including a launcher with a second legitimate filesystem name. Neither
    // path may execute the deliberately invalid synthetic Node.
    let node = fixture.fake_node();
    for path in [&launcher_path, &desktop_path] {
        assert_eq!(
            error(VerifiedRuntime::resolve_with_anchor(path, &node, &anchor)),
            "runtime-integrity-invalid"
        );
    }
}

#[test]
fn legacy_install_identity_and_node_stamp_keep_the_exact_wire_shape() {
    let (fixture, anchor) = Scratch::new(b"test");
    let launcher = PinnedFile::open(&fixture.root.join("derate-catalog.exe")).unwrap();
    let parent = launcher._ancestors.last().unwrap();
    let (volume, index) = win32::file_info(parent).unwrap().legacy_id;
    let (launcher_volume, launcher_index) = win32::file_info(&launcher.file).unwrap().legacy_id;
    let expected = format!(
        "{volume:08x}:{index:016x}:{launcher_volume:08x}:{launcher_index:016x}:{}:{}",
        hash(b"test-only entry"),
        hash(&anchor)
    );
    assert_eq!(
        test_install_identity(&fixture.root, &anchor).unwrap(),
        expected
    );

    // A pre-existing NodeStamp record has exactly the old four fields.
    let raw = json!({"volume": 7u32, "fileIndex": 0x1122_3344_5566_7788u64,
        "bytes": 64u64, "writeTime": 123456u64});
    let legacy: super::super::state::NodeStamp = serde_json::from_value(raw.clone()).unwrap();
    assert_eq!(serde_json::to_value(&legacy).unwrap(), raw);

    let node = PinnedFile::open(&fixture.fake_node()).unwrap();
    let info = win32::file_info(&node.file).unwrap();
    let metadata = node.file.metadata().unwrap();
    assert_eq!(
        serde_json::to_value(stamp(&node).unwrap()).unwrap(),
        json!({"volume": info.legacy_id.0, "fileIndex": info.legacy_id.1,
            "bytes": metadata.len(), "writeTime": metadata.last_write_time()})
    );
}

#[test]
fn retained_regular_file_preserves_identity_and_denies_write_through_any_link() {
    let (fixture, _) = Scratch::new(b"test");
    let source = fixture.script();
    let link = fixture.root.join("mcp/second-link.cjs");
    fs::hard_link(&source, &link).unwrap();
    let pin = PinnedFile::open(&source).unwrap();
    let alias = PinnedFile::open(&link).unwrap();
    assert_eq!(pin.full_identity, alias.full_identity);
    assert!(fs::OpenOptions::new().write(true).open(&source).is_err());
    assert!(fs::OpenOptions::new().write(true).open(&link).is_err());
    assert!(fs::rename(&source, fixture.root.join("mcp/renamed.cjs")).is_err());
    assert_eq!(alias.bytes(8).unwrap(), b"test");
    pin.verify().unwrap();
    alias.verify().unwrap();
    drop(alias);
    drop(pin);
    fs::remove_file(link).unwrap();
}

#[test]
fn ordinary_hardlinks_are_not_cargo_path_specific() {
    let (fixture, _) = Scratch::new(b"test");
    let exe = fixture.root.join("node.exe");
    let alias1 = fixture.root.join("managed-node.exe");
    let alias2 = fixture.root.join("second-managed-node.exe");
    fs::write(&exe, b"fixture").unwrap();
    fs::hard_link(&exe, &alias1).unwrap();
    fs::hard_link(&exe, &alias2).unwrap();
    let pin = PinnedFile::open(&exe).unwrap();
    let peer = PinnedFile::open(&alias2).unwrap();
    assert_eq!(pin.full_identity, peer.full_identity);
    pin.verify().unwrap();
    peer.verify().unwrap();
    drop(peer);
    drop(pin);
    fs::remove_file(alias2).unwrap();
    fs::remove_file(alias1).unwrap();
    fs::remove_file(exe).unwrap();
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
    let manifest = fs::read(repo.join(".agent/release-mcp/manifest.json")).unwrap();
    // Scratch independently reconstructs the version, length and digest.
    // Pin both staged files to the verified build before executing Node.
    assert_eq!(
        ANCHOR,
        manifest.as_slice(),
        "build anchor must match staged resources"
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
    drop(runtime);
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
