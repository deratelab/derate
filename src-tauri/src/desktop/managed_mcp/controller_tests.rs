//! Independent native controller acceptance against private UUID-owned fixtures.
//! Neither the genuine per-user authority nor a production profile is opened.
use super::{
    controller::{managed_mcp_allowed, Controller},
    runtime,
    state::StateStore,
};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    fs,
    path::{Path, PathBuf},
    time::{Duration, Instant},
};
const PREFIX: &str = "derate-managed-controller-test 中文";
const NODE: &str = "DERATE_MANAGED_MCP_TEST_NODE";
const STAMP_CHILD_ROOT: &str = "DERATE_MANAGED_CONTROLLER_STAMP_TEST_ROOT";
const STAMP_CHILD: &str =
    "desktop::managed_mcp::controller_tests::stale_stamp_native_launcher_child";

fn deadline() -> Instant {
    Instant::now() + Duration::from_secs(5)
}

struct Fixture {
    root: PathBuf,
    anchor: Vec<u8>,
}

impl Fixture {
    fn new(formal: bool) -> Self {
        let root = runtime::create_private_fixture_root(PREFIX).unwrap();
        let install = root.join("install");
        fs::create_dir(&install).unwrap();
        fs::create_dir(install.join("mcp")).unwrap();
        let anchor = if formal {
            // The local Node selected later will run the exact staged
            // managed bundle; this copied Rust entry provides only the
            // independently pinned fixture installation identity.
            fs::copy(
                std::env::current_exe().unwrap(),
                install.join("derate-catalog.exe"),
            )
            .unwrap();
            let stage = Path::new(env!("CARGO_MANIFEST_DIR"))
                .parent()
                .unwrap()
                .join(".agent/release-mcp");
            fs::copy(
                stage.join("derate-mcp.cjs"),
                install.join("mcp/derate-mcp.cjs"),
            )
            .unwrap();
            fs::read(stage.join("manifest.json")).unwrap()
        } else {
            // No executable Node and a synthetic material anchor. Default
            // status and canceled selection must not attempt to execute it.
            fs::write(
                install.join("derate-catalog.exe"),
                b"test-only native identity",
            )
            .unwrap();
            let script = b"// synthetic non-executed controller fixture";
            fs::write(install.join("mcp/derate-mcp.cjs"), script).unwrap();
            serde_json::to_vec(&json!({"schemaVersion":"derate.mcp.materials/1.0",
                "applicationVersion":env!("CARGO_PKG_VERSION"),"script":{
                "path":"mcp/derate-mcp.cjs","bytes":script.len(),
                "sha256":format!("{:x}",Sha256::digest(script))}}))
            .unwrap()
        };
        fs::write(install.join("mcp/manifest.json"), &anchor).unwrap();
        Self { root, anchor }
    }

    fn install(&self) -> PathBuf {
        self.root.join("install")
    }

    fn node(&self) -> PathBuf {
        self.root.join("node.exe")
    }

    fn authority(&self) -> PathBuf {
        self.root.join("managed-mcp-state")
    }

    fn controller(&self) -> Controller {
        Controller::test_fixture(&self.root, &self.install(), &self.anchor).unwrap()
    }

    fn copy_local_node(&self) {
        let source = std::env::var_os(NODE).expect("Owner-authorized local Node");
        runtime::test_copy_verified_node(Path::new(&source), &self.node()).unwrap();
    }

    fn state_bytes(&self) -> Vec<u8> {
        fs::read(self.authority().join("state.json")).unwrap()
    }

    fn jobs(&self) -> usize {
        fs::read_dir(self.authority().join("jobs")).unwrap().count()
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        if runtime::validate_private_fixture_root(&self.root).is_ok()
            && self
                .root
                .file_name()
                .and_then(|v| v.to_str())
                .is_some_and(|v| v.starts_with(PREFIX))
        {
            if let Ok(path) = self.root.canonicalize() {
                let _ = fs::remove_dir_all(path);
            }
        }
    }
}

#[test]
fn native_control_surface_is_only_normal_main_window() {
    assert!(managed_mcp_allowed("main", "io.github.deratelab.derate"));
    for (label, identifier) in [
        ("secondary", "io.github.deratelab.derate"),
        ("Main", "io.github.deratelab.derate"),
        ("main", "io.github.deratelab.derate.validation"),
        ("main", "com.example.other"),
        ("main", ""),
        ("", "io.github.deratelab.derate"),
    ] {
        assert!(
            !managed_mcp_allowed(label, identifier),
            "{label}/{identifier}"
        );
    }
}

#[test]
fn default_status_and_native_picker_cancellation_are_read_only() {
    let f = Fixture::new(false);
    let controller = f.controller();
    assert!(!f.authority().exists());
    let before = controller.status();
    assert!(before.supported);
    assert_eq!(before.state, "unconfigured");
    assert!(!before.node_selected);
    assert!(!before.can_enable);
    assert!(!before.catalog_available);
    assert_eq!(before.observed_sessions, 0);
    let canceled = controller.choose(None);
    assert_eq!(canceled.cancelled, Some(true));
    assert_eq!(canceled.state, before.state);
    assert_eq!(canceled.node_selected, before.node_selected);
    assert_eq!(canceled.can_enable, before.can_enable);
    assert!(
        !f.authority().exists(),
        "opening settings or cancelling native picker created authority"
    );
    assert!(!f.node().exists());
    let invalid = controller.choose(Some(PathBuf::from("node.exe")));
    assert!(!invalid.can_enable);
    assert!(!invalid.node_selected);
    fs::write(f.node(), b"synthetic invalid non-executable").unwrap();
    let invalid_absolute = controller.choose(Some(f.node()));
    assert!(!invalid_absolute.can_enable);
    assert!(!invalid_absolute.node_selected);
    assert!(
        !f.authority().exists(),
        "unverified absolute selection created authority"
    );
    assert!(
        !f.authority().exists(),
        "relative non-picker path created authority"
    );
}

#[test]
#[ignore = "requires Owner-authorized local Node and exact staged managed bundle"]
fn actual_native_controller_choose_enable_recheck_fail_closed_and_retry_stop() {
    let f = Fixture::new(true);
    let controller = f.controller();
    assert_eq!(controller.status().state, "unconfigured");
    assert!(!f.authority().exists());
    let installed = PathBuf::from(std::env::var_os(NODE).unwrap());
    let preview = super::controller::ManagedStatus::preview(Some(installed.clone()));
    assert!(!preview.can_enable && !preview.node_selected && !f.authority().exists());
    assert!(preview.node_path.is_some());
    let manual = controller.choose(Some(installed.clone()));
    assert!(manual.can_enable, "{manual:?}");
    assert_eq!(manual.source, Some("user-selected"));
    assert_eq!(manual.node_path.as_deref(), installed.to_str());
    f.copy_local_node();
    let selected = controller.choose(Some(f.node()));
    assert_eq!(selected.state, "disabled");
    assert!(selected.node_selected);
    assert!(selected.can_enable);
    assert!(!selected.catalog_available);
    let selected_json = serde_json::to_value(&selected).unwrap();
    let version = selected_json["version"].as_str().unwrap();
    let major = version
        .split('.')
        .next()
        .and_then(|v| v.parse::<u64>().ok())
        .unwrap();
    assert!(major >= runtime::MIN_NODE_MAJOR, "{selected_json}");
    assert_eq!(selected_json["architecture"], "x64");
    assert_eq!(selected_json["minNodeMajor"], runtime::MIN_NODE_MAJOR);
    // Local settings UI may display the selected path on demand; client
    // templates below still never expose node.exe or any local runtime path.
    assert_eq!(selected_json["nodePath"].as_str(), f.node().to_str());
    let before_cancel = f.state_bytes();
    let canceled = controller.choose(None);
    assert_eq!(canceled.cancelled, Some(true));
    assert_eq!(canceled.state, "disabled");
    assert_eq!(f.state_bytes(), before_cancel);
    let wrong = f.root.join("wrong-node.exe");
    fs::write(&wrong, b"synthetic invalid image").unwrap();
    let failed_switch = controller.choose(Some(wrong));
    assert_ne!(failed_switch.state, "enabled");
    assert_eq!(
        f.state_bytes(),
        before_cancel,
        "failed switch mutated the selected authority"
    );

    let started = Instant::now();
    let enabled = controller.enable();
    assert_eq!(
        enabled.state,
        "enabled",
        "{}",
        serde_json::to_string(&enabled).unwrap()
    );
    assert!(!enabled.catalog_available);
    assert_eq!(enabled.observed_sessions, 0);
    assert_eq!(
        f.jobs(),
        0,
        "actual Node selfcheck child must have retired before publishing enabled"
    );
    let store = StateStore::test_open(&f.root, controller.install_id()).unwrap();
    let live = store.snapshot(deadline()).unwrap();
    let old = live.authorization().unwrap();
    assert!(live.enabled);
    let fresh_controller = f.controller();
    assert_eq!(
        fresh_controller.status().state,
        "enabled",
        "fresh desktop controller did not reload protected state"
    );
    let template: Value = serde_json::to_value(controller.template().unwrap()).unwrap();
    let command = PathBuf::from(template["command"].as_str().unwrap());
    assert_eq!(
        command.canonicalize().unwrap(),
        f.install()
            .join("derate-catalog.exe")
            .canonicalize()
            .unwrap()
    );
    assert_eq!(template["args"], json!(["managed-mcp"]));
    assert_eq!(template.as_object().unwrap().len(), 2);
    let serialized = serde_json::to_string(&template).unwrap();
    assert!(serialized.contains(PREFIX));
    assert!(serialized.contains("\\"));
    for forbidden in [
        "node.exe",
        "profile",
        "DERATE_MCP_CATALOG_PROFILE",
        "env",
        "shell",
    ] {
        assert!(
            !serialized.contains(forbidden),
            "template exposed {forbidden}"
        );
    }
    println!("native selected local Node actual selfcheck enabled in {}ms, no child residue, fixed two-field template",started.elapsed().as_millis());

    // Alter only the expendable staged script. The immutable formal anchor
    // remains unchanged; no new untrusted executable is executed.
    let script = f.install().join("mcp/derate-mcp.cjs");
    let original = fs::read(&script).unwrap();
    let mut changed = original.clone();
    changed.extend(b"\n// synthetic integrity fault\n");
    fs::write(&script, changed).unwrap();
    let observed_drift = fresh_controller.status();
    assert_ne!(observed_drift.state, "enabled");
    assert!(!observed_drift.can_enable);
    assert_eq!(
        observed_drift.code.as_deref(),
        Some("managed-materials-integrity-invalid")
    );
    assert!(!store.snapshot(deadline()).unwrap().enabled);
    assert!(store.delivery_snapshot(&old, deadline()).is_err());
    let failed = fresh_controller.recheck();
    assert!(!failed.can_enable);
    assert_ne!(failed.state, "enabled");
    assert!(!store.snapshot(deadline()).unwrap().enabled);
    assert!(store.delivery_snapshot(&old, deadline()).is_err());
    assert_eq!(f.jobs(), 0);
    assert!(
        serde_json::to_string(&failed)
            .unwrap()
            .contains("managed-materials-integrity-invalid"),
        "{}",
        serde_json::to_string(&failed).unwrap()
    );
    fs::write(&script, original).unwrap();
    let repaired = controller.recheck();
    assert_eq!(
        repaired.state,
        "disabled",
        "{}",
        serde_json::to_string(&repaired).unwrap()
    );
    assert!(repaired.can_enable);
    assert!(
        !store.snapshot(deadline()).unwrap().enabled,
        "repair must not silently re-enable"
    );
    assert_eq!(controller.enable().state, "enabled");
    let newer = store.snapshot(deadline()).unwrap().authorization().unwrap();
    assert_ne!(newer, old);
    assert!(store.admit(&old, deadline()).is_err());

    // An isolated selected Node copy with identical bytes but changed
    // filesystem write-time must lose its last-verified metadata stamp.
    // No process spawn or original local source is changed.
    let selected_path = f.node();
    let digest = |path: &Path| {
        use std::io::Read;
        let mut input = fs::File::open(path).unwrap();
        let mut sha = Sha256::new();
        let mut chunk = [0; 65536];
        loop {
            let n = input.read(&mut chunk).unwrap();
            if n == 0 {
                break;
            }
            sha.update(&chunk[..n]);
        }
        sha.finalize()
    };
    let before_hash = digest(&selected_path);
    let old_time = fs::metadata(&selected_path).unwrap().modified().unwrap();
    let metadata_handle = fs::File::options()
        .write(true)
        .open(&selected_path)
        .unwrap();
    metadata_handle
        .set_times(fs::FileTimes::new().set_modified(old_time + Duration::from_secs(2)))
        .unwrap();
    drop(metadata_handle);
    assert_ne!(
        fs::metadata(&selected_path).unwrap().modified().unwrap(),
        old_time
    );
    assert_eq!(
        digest(&selected_path),
        before_hash,
        "metadata-only fixture changed Node bytes"
    );
    // Neither template nor direct managed launcher may depend on a settings
    // page's status observation to enforce the persisted selected stamp.
    let authority_before_direct = f.state_bytes();
    let template_error = controller.template().unwrap_err();
    assert_eq!(template_error.code, "runtime-recheck-required");
    let rejected = std::process::Command::new(std::env::current_exe().unwrap())
        .args(["--exact", STAMP_CHILD, "--nocapture"])
        .env_clear()
        .env("SystemRoot", runtime::system_root().unwrap())
        .env(STAMP_CHILD_ROOT, &f.root)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped())
        .output()
        .unwrap();
    let diagnostic = String::from_utf8_lossy(&rejected.stderr)
        .replace(&f.root.to_string_lossy()[..], "<owned-fixture>");
    let diagnostic = diagnostic.replace(
        &super::state::known_home().unwrap().to_string_lossy()[..],
        "<known-home>",
    );
    let diagnostic: String = diagnostic.chars().take(1200).collect();
    assert_eq!(
        rejected.status.code(),
        Some(23),
        "owned child stderr (bounded/redacted): {diagnostic}"
    );
    assert_eq!(
        String::from_utf8_lossy(&rejected.stderr).trim(),
        "managed stamp gate runtime-recheck-required"
    );
    assert!(
        rejected.stdout == b"\nrunning 1 test\n" || rejected.stdout == b"\r\nrunning 1 test\r\n",
        "unexpected managed stdout before admission"
    );
    assert_eq!(f.jobs(), 0, "stale direct launcher created a job");
    assert_eq!(
        f.state_bytes(),
        authority_before_direct,
        "read-only direct launcher/template mutated authority"
    );
    assert!(store.snapshot(deadline()).unwrap().enabled);
    println!("direct native launcher/template reject stale exact Node stamp before status; no jobs, state byte-identical and still enabled");
    let observed_node = fresh_controller.status();
    assert_eq!(
        observed_node.code.as_deref(),
        Some("runtime-recheck-required")
    );
    assert!(!observed_node.can_enable);
    assert!(!store.snapshot(deadline()).unwrap().enabled);
    assert!(store.delivery_snapshot(&newer, deadline()).is_err());
    // Identical local bytes are permitted only after the full new check;
    // restoring a path or metadata is not implicit activation.
    let revalidated = controller.recheck();
    assert_eq!(revalidated.state, "disabled");
    assert!(revalidated.can_enable);
    assert!(!store.snapshot(deadline()).unwrap().enabled);
    assert_eq!(controller.enable().state, "enabled");
    let newer = store.snapshot(deadline()).unwrap().authorization().unwrap();
    assert_eq!(digest(&selected_path), before_hash);
    println!("native cheap status proactively withdrew script-integrity and Node metadata drift; identical Node bytes, recheck stayed off");
    // Hold the real lifecycle lease while the UI-level native controller
    // stops. TTL expiry must not be represented as confirmed drain.
    let held = store.admit(&newer, deadline()).unwrap();
    let stopping = controller.disable();
    assert_eq!(
        stopping.state,
        "stopping",
        "{}",
        serde_json::to_string(&stopping).unwrap()
    );
    assert!(!stopping.can_enable);
    assert!(!store.snapshot(deadline()).unwrap().enabled);
    assert!(store.delivery_snapshot(&newer, deadline()).is_err());
    assert_eq!(controller.status().state, "stopping");
    assert!(!controller.status().can_enable);
    drop(held);
    let stopped = controller.disable();
    assert_eq!(
        stopped.state,
        "disabled",
        "{}",
        serde_json::to_string(&stopped).unwrap()
    );
    assert_eq!(store.observed_count(deadline()).unwrap(), 0);
    assert_eq!(f.jobs(), 0);
    assert!(!store.snapshot(deadline()).unwrap().enabled);
    // Also call native enable directly on a previously verified disabled
    // selection after metadata drift, before status is requested.
    let changed_again =
        fs::metadata(&selected_path).unwrap().modified().unwrap() + Duration::from_secs(2);
    fs::File::options()
        .write(true)
        .open(&selected_path)
        .unwrap()
        .set_times(fs::FileTimes::new().set_modified(changed_again))
        .unwrap();
    assert_eq!(digest(&selected_path), before_hash);
    let rejected_enable = controller.enable();
    assert_eq!(
        rejected_enable.code.as_deref(),
        Some("runtime-recheck-required")
    );
    assert_eq!(rejected_enable.state, "disabled");
    assert!(!rejected_enable.can_enable);
    assert!(!store.snapshot(deadline()).unwrap().enabled);
    assert_eq!(f.jobs(), 0, "failed direct enable left a job");
    println!("direct native enable on changed disabled stamp requires explicit recheck; no state activation or job residue");
    println!("native recheck integrity failure revoked; repair stayed off; lifecycle-lock stop pending then retry drained");
}

#[test]
fn stale_stamp_native_launcher_child() {
    let Some(root) = std::env::var_os(STAMP_CHILD_ROOT) else {
        return;
    };
    let root = PathBuf::from(root);
    runtime::validate_private_fixture_root(&root).unwrap();
    let name = root.file_name().and_then(|n| n.to_str()).unwrap();
    let uuid = name
        .strip_prefix(PREFIX)
        .and_then(|tail| tail.strip_prefix('-'))
        .unwrap();
    uuid::Uuid::parse_str(uuid).unwrap();
    // No path, selected runtime or install anchor comes from a client. The
    // test-only UUID fixture determines each fixed child path.
    let install = root.join("install");
    let anchor = fs::read(install.join("mcp/manifest.json")).unwrap();
    let runtime =
        runtime::VerifiedRuntime::test_resolve(&install, &root.join("node.exe"), &anchor).unwrap();
    let store = StateStore::test_open(&root, runtime.identity()).unwrap();
    let snapshot = store.snapshot(deadline()).unwrap();
    assert!(snapshot.enabled);
    let error = super::launcher::serve_selected(&store, &runtime, &snapshot).unwrap_err();
    assert_eq!(error.code, "runtime-recheck-required");
    eprintln!("managed stamp gate runtime-recheck-required");
    std::process::exit(23);
}

#[test]
fn overwrite_upgrade_rebinds_install_id_safely_without_inheriting_enable() {
    let f = Fixture::new(false);
    let controller = f.controller();
    let old_install_id = "previous-install-identity-before-nsis-upgrade";
    assert_ne!(old_install_id, controller.install_id());

    // Simulate a previously enabled installation in the shared production
    // authority directory before an NSIS overwrite-upgrade replaces binaries.
    let old_node = f.node();
    fs::write(&old_node, b"placeholder-old-node").unwrap();
    let old_store = StateStore::test_initialize(&f.root, old_install_id).unwrap();
    let old_auth = old_store.test_enable(&old_node, deadline()).unwrap();
    assert_eq!(old_auth.service_epoch, 1);

    // 1. Strict launcher / direct store read must still fail closed on mismatch.
    let new_store = StateStore::test_open(&f.root, controller.install_id()).unwrap();
    assert_eq!(
        new_store.snapshot(deadline()).unwrap_err().code,
        "managed-unavailable"
    );

    // 2. Desktop status surfaces a recoverable recheck state without inheriting
    //    the old enabled grant, and refuses direct enable / template.
    let status = controller.status();
    assert_eq!(status.state, "disabled");
    assert!(status.node_selected);
    assert_eq!(status.node_path.as_deref(), old_node.to_str());
    assert!(!status.can_enable);
    assert_eq!(status.code.as_deref(), Some("runtime-recheck-required"));

    let direct_enable = controller.enable();
    assert_eq!(direct_enable.state, "disabled");
    assert!(!direct_enable.can_enable);
    assert_eq!(
        direct_enable.code.as_deref(),
        Some("runtime-recheck-required")
    );
    assert!(controller.template().is_err());

    // 3. Active old session holding the shared lifecycle lock blocks rebind and
    //    surfaces stopping until revoked and drained.
    let held = old_store.admit(&old_auth, deadline()).unwrap();
    let busy_status = controller.status();
    assert_eq!(busy_status.state, "stopping");
    assert!(!busy_status.can_enable);
    assert_eq!(
        busy_status.code.as_deref(),
        Some("managed-child-stop-incomplete")
    );
    let stamp = super::state::NodeStamp {
        volume: 1,
        file_index: 2,
        bytes: 20,
        write_time: 3,
    };
    assert_eq!(
        new_store
            .select_verified(&old_node, stamp.clone(), "20.19.4".into(), deadline())
            .unwrap_err()
            .code,
        "managed-child-stop-incomplete"
    );
    let stopping = controller.disable();
    assert_eq!(stopping.state, "stopping");
    assert!(old_store.delivery_snapshot(&old_auth, deadline()).is_err());
    drop(held);
    let drained = controller.disable();
    assert_eq!(drained.state, "disabled");
    assert!(!drained.can_enable);
    assert_eq!(drained.code.as_deref(), Some("runtime-recheck-required"));

    // 4. Failed recheck during upgrade rebind must NOT claim the new install_id.
    assert_eq!(
        new_store
            .recheck_selected::<()>(deadline(), |_| {
                Err(super::state::error("runtime-file-unavailable"))
            })
            .unwrap_err()
            .code,
        "runtime-file-unavailable"
    );
    assert_eq!(
        new_store.snapshot(deadline()).unwrap_err().code,
        "managed-unavailable"
    );

    // 5. Verified recheck atomically rebinds install_id, increments epochs,
    //    keeps enabled=false and catalog off.
    new_store
        .recheck_selected(deadline(), |path| {
            assert_eq!(path, old_node.as_path());
            Ok((stamp.clone(), "20.19.4".into(), ()))
        })
        .unwrap();
    let rebound = new_store.snapshot(deadline()).unwrap();
    assert!(!rebound.enabled);
    assert!(rebound.node_verified);
    assert_eq!(rebound.service_epoch, 3);
    assert_eq!(rebound.catalog_epoch, 3);
    assert_eq!(rebound.node.as_deref(), Some(old_node.as_path()));

    // 6. Explicit selection on a mismatched install_id also rebinds cleanly.
    let v2_store = StateStore::test_open(&f.root, "second-upgrade-id").unwrap();
    let v2_stamp = super::state::NodeStamp {
        volume: 4,
        file_index: 5,
        bytes: 6,
        write_time: 7,
    };
    v2_store
        .select_verified(&old_node, v2_stamp, "22.0.0".into(), deadline())
        .unwrap();
    let v2_state = v2_store.snapshot(deadline()).unwrap();
    assert!(!v2_state.enabled);
    assert!(v2_state.node_verified);
    assert_eq!(v2_state.service_epoch, 4);
    assert_eq!(v2_state.catalog_epoch, 4);

    // 7. Corrupt state.json still fails closed as unavailable (never rebound).
    fs::write(f.authority().join("state.json"), b"{corrupt").unwrap();
    let corrupt = controller.status();
    assert_eq!(corrupt.state, "unavailable");
    assert_eq!(corrupt.code.as_deref(), Some("managed-unavailable"));
}

#[test]
fn catalog_sharing_mode_defaults_off_increments_epoch_and_clears_stale_active() {
    let f = Fixture::new(false);
    let controller = f.controller();
    let store = StateStore::test_initialize(&f.root, controller.install_id()).unwrap();
    let node = f.root.join("synthetic-node.exe");
    fs::write(&node, b"non-executed").unwrap();
    let stamp = super::state::NodeStamp {
        volume: 1,
        file_index: 2,
        bytes: 12,
        write_time: 3,
    };
    store
        .select_verified(&node, stamp.clone(), "20.19.4".into(), deadline())
        .unwrap();

    // Unconfigured/disabled MCP: catalog_available reflects host capability, but sharing cannot be enabled.
    let mut disabled_status = controller.status();
    controller.apply_catalog_host(&mut disabled_status, true, None);
    assert!(disabled_status.catalog_available);
    assert_eq!(disabled_status.catalog_mode, "off");
    assert!(!disabled_status.can_enable_catalog);

    // Enable MCP directly in state: sharing stays OFF by default until explicit grant.
    store.enable_checked(&node, deadline(), || Ok(())).unwrap();
    let before_epoch = store.snapshot(deadline()).unwrap().catalog_epoch;
    let pipe = format!(
        r"\\.\pipe\derate-catalog-validation-{}",
        uuid::Uuid::new_v4().simple()
    );
    controller.grant_active_catalog(pipe.clone()).unwrap();
    let granted_epoch = store.snapshot(deadline()).unwrap().catalog_epoch;
    assert_eq!(granted_epoch, before_epoch + 1);

    // Live matching pipe => active; mismatched/missing live pipe => stays off and reconciles.
    let mut active_status = disabled_status.clone();
    active_status.state = "enabled";
    controller.apply_catalog_host(&mut active_status, true, Some(&pipe));
    assert_eq!(active_status.catalog_mode, "active");
    assert!(!active_status.can_enable_catalog);

    // Stale Active (no live host bridge) is automatically revoked with epoch bump.
    controller.reconcile_catalog_state(None);
    let after_reconcile = store.snapshot(deadline()).unwrap();
    assert_eq!(after_reconcile.catalog_epoch, granted_epoch + 1);
    assert!(after_reconcile.catalog_active_pipe().is_none());

    // Explicit grant then revoke monotonically increments catalog_epoch again.
    controller.grant_active_catalog(pipe).unwrap();
    let regranted_epoch = store.snapshot(deadline()).unwrap().catalog_epoch;
    assert_eq!(regranted_epoch, after_reconcile.catalog_epoch + 1);
    controller.revoke_active_catalog(deadline()).unwrap();
    let revoked = store.snapshot(deadline()).unwrap();
    assert_eq!(revoked.catalog_epoch, regranted_epoch + 1);
    assert!(revoked.catalog_active_pipe().is_none());

    // Host unavailable => fail closed even when MCP is enabled.
    let mut host_off = disabled_status;
    host_off.state = "enabled";
    controller.apply_catalog_host(&mut host_off, false, None);
    assert!(!host_off.catalog_available);
    assert_eq!(host_off.catalog_mode, "off");
    assert!(!host_off.can_enable_catalog);
}
