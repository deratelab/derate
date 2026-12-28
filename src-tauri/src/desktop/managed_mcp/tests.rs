//! Synthetic native process tests. The local Node path is supplied only to
//! this test process by the explicitly authorized Owner, never production.
use super::{launcher, runtime::VerifiedRuntime, state::StateStore};
use serde_json::{json, Value};
use std::{
    fs,
    io::{BufRead, BufReader, Write},
    path::{Path, PathBuf},
    process::{Child, ChildStdin, Command, Stdio},
    sync::mpsc::{self, Receiver},
    thread,
    time::{Duration, Instant},
};
const CHILD: &str = "DERATE_MANAGED_MCP_SESSION_TEST_UUID";
const NODE: &str = "DERATE_MANAGED_MCP_TEST_NODE";
const TEST: &str = "desktop::managed_mcp::tests::managed_session_child";
const LABEL: &str = "DERATE_MANAGED_MCP_SESSION_TEST_LABEL";

// Exited Windows test children can leave the copied executable temporarily
// busy. Only retry that precise OS error during synthetic fixture removal.
pub(super) fn retry_fixture_removal(
    mut remove: impl FnMut() -> std::io::Result<()>,
) -> std::io::Result<()> {
    let deadline = Instant::now() + Duration::from_secs(3);
    loop {
        match remove() {
            Err(error) if error.raw_os_error() == Some(32) => {
                let remaining = deadline.saturating_duration_since(Instant::now());
                if remaining.is_zero() {
                    return Err(error);
                }
                thread::sleep(remaining.min(Duration::from_millis(25)));
                if Instant::now() >= deadline {
                    return Err(error);
                }
            }
            result => return result,
        }
    }
}

#[test]
fn fixture_removal_retries_sharing_violation_only() {
    use std::os::windows::fs::OpenOptionsExt;
    let root = super::runtime::create_private_fixture_root("derate-managed-removal-test").unwrap();
    let path = root.join("held.txt");
    fs::write(&path, b"synthetic").unwrap();
    let held = fs::OpenOptions::new()
        .read(true)
        .share_mode(0)
        .open(&path)
        .unwrap();
    let (release, wait_release) = mpsc::channel();
    let (released, wait_released) = mpsc::channel();
    let holder = thread::spawn(move || {
        wait_release.recv().unwrap();
        drop(held);
        released.send(()).unwrap();
    });
    let mut attempts = 0;
    retry_fixture_removal(|| {
        attempts += 1;
        let result = fs::remove_file(&path);
        if attempts == 1 {
            assert_eq!(result.as_ref().unwrap_err().raw_os_error(), Some(32));
            release.send(()).unwrap();
            wait_released.recv_timeout(Duration::from_secs(1)).unwrap();
        }
        result
    })
    .unwrap();
    holder.join().unwrap();
    assert_eq!(attempts, 2);
    assert!(!path.exists());
    let mut denied_attempts = 0;
    let denied = retry_fixture_removal(|| {
        denied_attempts += 1;
        Err(std::io::Error::from_raw_os_error(5))
    })
    .unwrap_err();
    assert_eq!(denied.raw_os_error(), Some(5));
    assert_eq!(denied_attempts, 1);
    super::runtime::validate_private_fixture_root(&root).unwrap();
    fs::remove_dir(&root).unwrap();
}
struct Fixture {
    root: PathBuf,
}
impl Fixture {
    fn new() -> Self {
        Self {
            root: super::runtime::create_private_fixture_root("derate-managed-mcp-test").unwrap(),
        }
    }
}
impl Drop for Fixture {
    fn drop(&mut self) {
        if super::runtime::validate_private_fixture_root(&self.root).is_ok()
            && self
                .root
                .file_name()
                .and_then(|v| v.to_str())
                .is_some_and(|v| v.starts_with("derate-managed-mcp-test"))
        {
            if let Ok(resolved) = self.root.canonicalize() {
                let _ = fs::remove_dir_all(resolved);
            }
        }
    }
}
fn deadline() -> Instant {
    Instant::now() + Duration::from_secs(5)
}
#[test]
fn protected_state_epochs_and_observations_never_substitute_for_drain() {
    let f = Fixture::new();
    let store = StateStore::test_initialize(&f.root, "synthetic-install").unwrap();
    let disabled = store.snapshot(deadline()).unwrap();
    assert!(!disabled.enabled);
    assert_eq!(disabled.service_epoch, 0);
    assert!(disabled.authorization().is_err());
    assert!(StateStore::test_open(&f.root, "wrong-install")
        .unwrap()
        .snapshot(deadline())
        .is_err());
    let node = std::env::current_exe().unwrap();
    assert!(store
        .enable_checked(&node, deadline(), || Err(super::state::error(
            "synthetic-selfcheck-failed"
        )))
        .is_err());
    assert!(!store.snapshot(deadline()).unwrap().enabled);
    let auth = store.test_enable(&node, deadline()).unwrap();
    assert_eq!(auth.service_epoch, 1);
    assert_eq!(store.observed_count(deadline()).unwrap(), 0);
    let lease = store.admit(&auth, deadline()).unwrap();
    assert_eq!(store.observed_count(deadline()).unwrap(), 1);
    assert!(fs::rename(
        f.root.join("managed-mcp-state/authority.lock"),
        f.root.join("managed-mcp-state/replaced.lock")
    )
    .is_err());
    thread::sleep(Duration::from_millis(3100));
    assert_eq!(store.observed_count(deadline()).unwrap(), 0);
    // TTL expired but real kernel lifecycle lock is still held. Disabling is
    // authoritative immediately and drain remains explicitly pending.
    assert!(!store
        .disable(Instant::now() + Duration::from_millis(100))
        .unwrap());
    let now = store.snapshot(deadline()).unwrap();
    assert!(!now.enabled);
    assert_eq!(now.service_epoch, 2);
    assert_eq!(now.catalog_epoch, 2);
    assert!(store.delivery_snapshot(&auth, deadline()).is_err());
    drop(lease);
    assert!(store.disable(deadline()).unwrap());
    let newer = store.test_enable(&node, deadline()).unwrap();
    assert_eq!(newer.service_epoch, 3);
    assert!(store.admit(&auth, deadline()).is_err());
    assert!(store.disable(deadline()).unwrap());
}
#[test]
fn malformed_state_and_incomplete_authority_root_fail_closed() {
    let f = Fixture::new();
    fs::create_dir(f.root.join("managed-mcp-state")).unwrap();
    assert!(StateStore::test_open(&f.root, "synthetic-install").is_err());
    let f = Fixture::new();
    let store = StateStore::test_initialize(&f.root, "synthetic-install").unwrap();
    fs::write(f.root.join("managed-mcp-state/state.json"), b"{bad json").unwrap();
    assert!(store.snapshot(deadline()).is_err());
}
fn install_fixture(root: &Path) -> (PathBuf, Vec<u8>) {
    let install = root.join("install");
    fs::create_dir(&install).unwrap();
    fs::create_dir(install.join("mcp")).unwrap();
    fs::copy(
        std::env::current_exe().unwrap(),
        install.join("derate-catalog.exe"),
    )
    .unwrap();
    let staged = Path::new(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .unwrap()
        .join(".agent/release-mcp");
    let anchor = fs::read(staged.join("manifest.json")).unwrap();
    fs::copy(
        staged.join("derate-mcp.cjs"),
        install.join("mcp/derate-mcp.cjs"),
    )
    .unwrap();
    fs::write(install.join("mcp/manifest.json"), &anchor).unwrap();
    (install, anchor)
}
#[test]
fn managed_session_child() {
    let Some(raw) = std::env::var_os(CHILD) else {
        return;
    };
    let root = PathBuf::from(raw);
    super::runtime::validate_private_fixture_root(&root).unwrap();
    assert!(root
        .file_name()
        .and_then(|v| v.to_str())
        .is_some_and(|v| v.starts_with("derate-managed-mcp-test")));
    let label = uuid::Uuid::parse_str(&std::env::var(LABEL).unwrap()).unwrap();
    fs::write(root.join(format!("ready-{label}")), b"ready").unwrap();
    let end = deadline();
    while !root.join(format!("go-{label}")).exists() {
        assert!(Instant::now() < end);
        thread::sleep(Duration::from_millis(5));
    }
    let install = root.join("install");
    let node = PathBuf::from(std::env::var_os(NODE).unwrap());
    let anchor = fs::read(install.join("mcp/manifest.json")).unwrap();
    let result = (|| {
        let identity = super::runtime::test_install_identity(&install, &anchor)
            .map_err(super::runtime_error)?;
        let store = StateStore::test_open(&root, &identity)?;
        let auth = store.snapshot(deadline())?.authorization()?;
        let runtime = VerifiedRuntime::test_resolve(&install, &node, &anchor)
            .map_err(super::runtime_error)?;
        launcher::serve(&store, &runtime, auth)
    })();
    // Bypass libtest's postamble after the owned egress closes. Production
    // derate-catalog is a console binary and emits no libtest preamble.
    std::process::exit(if result.is_ok() { 0 } else { 1 });
}
struct Client {
    child: Child,
    input: Option<ChildStdin>,
    lines: Receiver<String>,
}
impl Client {
    fn new(f: &Fixture, node: &Path) -> Self {
        let label = uuid::Uuid::new_v4();
        let mut child = Command::new(std::env::current_exe().unwrap())
            .args(["--exact", TEST, "--nocapture"])
            .env(CHILD, &f.root)
            .env(LABEL, label.to_string())
            .env(NODE, node)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .unwrap();
        let input = child.stdin.take();
        let out = child.stdout.take().unwrap();
        let (tx, lines) = mpsc::sync_channel(16);
        thread::spawn(move || {
            let mut reader = BufReader::new(out);
            loop {
                let mut line = String::new();
                match reader.read_line(&mut line) {
                    Ok(0) | Err(_) => break,
                    Ok(_) => {
                        if tx.send(line).is_err() {
                            break;
                        }
                    }
                }
            }
        });
        // Windows PIPE_NOWAIT qualification fails while libtest prelude bytes
        // still occupy the inherited pipe. Drain the exact known test prelude
        // before the child reaches the same production Egress::stdout path.
        let end = deadline();
        loop {
            let line = lines
                .recv_timeout(end.saturating_duration_since(Instant::now()))
                .unwrap();
            if line.trim() == "running 1 test" {
                break;
            }
            assert!(line.trim().is_empty());
        }
        while !f.root.join(format!("ready-{label}")).exists() {
            assert!(Instant::now() < end);
            thread::sleep(Duration::from_millis(5));
        }
        fs::write(f.root.join(format!("go-{label}")), b"go").unwrap();
        Self {
            child,
            input,
            lines,
        }
    }
    fn send(&mut self, v: Value) {
        let input = self.input.as_mut().unwrap();
        serde_json::to_writer(&mut *input, &v).unwrap();
        input.write_all(b"\n").unwrap();
        input.flush().unwrap();
    }
    fn reply(&self, id: i64) -> Value {
        let end = deadline();
        loop {
            let line = self
                .lines
                .recv_timeout(end.saturating_duration_since(Instant::now()))
                .unwrap();
            if line.trim().is_empty() || line.trim() == "running 1 test" {
                continue;
            }
            let value: Value =
                serde_json::from_str(&line).expect("nonprotocol output after test preamble");
            if value["id"] == id {
                return value;
            }
            assert!(Instant::now() < end);
        }
    }
    fn init(&mut self) {
        self.send(json!({"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-11-25","capabilities":{},"clientInfo":{"name":"synthetic-client","version":"1"}}}));
        assert_eq!(self.reply(1)["result"]["protocolVersion"], "2025-11-25");
        self.send(json!({"jsonrpc":"2.0","method":"notifications/initialized"}));
        self.send(json!({"jsonrpc":"2.0","id":2,"method":"tools/list","params":{}}));
        assert_eq!(
            self.reply(2)["result"]["tools"].as_array().unwrap().len(),
            5
        );
    }
    fn wait(&mut self) -> std::process::ExitStatus {
        let end = deadline();
        loop {
            if let Some(status) = self.child.try_wait().unwrap() {
                return status;
            }
            assert!(Instant::now() < end, "managed child did not exit");
            thread::sleep(Duration::from_millis(5));
        }
    }
}
impl Drop for Client {
    fn drop(&mut self) {
        self.input.take();
        if self.child.try_wait().ok().flatten().is_none() {
            let _ = self.child.kill();
            let _ = self.child.wait();
        }
    }
}
#[test]
#[ignore = "requires Owner-authorized local Node and staged manifest"]
fn two_real_managed_sessions_disable_idle_and_inflight_then_reenable() {
    let source = PathBuf::from(std::env::var_os(NODE).expect("authorized Node path"));
    let f = Fixture::new();
    let node = f.root.join("node.exe");
    super::runtime::test_copy_verified_node(&source, &node).unwrap();
    let (install, anchor) = install_fixture(&f.root);
    let runtime = VerifiedRuntime::test_resolve(&install, &node, &anchor).unwrap();
    let store = StateStore::test_initialize(&f.root, runtime.identity()).unwrap();
    let mut off = Client::new(&f, &node);
    assert_eq!(off.wait().code(), Some(1));
    let auth = store
        .enable_checked(&node, deadline(), || {
            runtime
                .self_check(deadline())
                .map(|_| ())
                .map_err(super::runtime_error)
        })
        .unwrap();
    let mut a = Client::new(&f, &node);
    let mut b = Client::new(&f, &node);
    a.init();
    b.init();
    assert_eq!(store.observed_count(deadline()).unwrap(), 2);
    b.send(json!({"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"parse_part_number","arguments":{"partNumber":"GR0603F1000T5G00"}}}));
    let started = Instant::now();
    assert!(store.disable(deadline()).unwrap());
    println!(
        "managed two-session drain elapsedMs={}",
        started.elapsed().as_millis()
    );
    assert_eq!(a.wait().code(), Some(1));
    assert_eq!(b.wait().code(), Some(1));
    assert_eq!(store.observed_count(deadline()).unwrap(), 0);
    assert!(store.delivery_snapshot(&auth, deadline()).is_err());
    let mut denied = Client::new(&f, &node);
    assert_eq!(denied.wait().code(), Some(1));
    let new = store
        .enable_checked(&node, deadline(), || {
            runtime
                .self_check(deadline())
                .map(|_| ())
                .map_err(super::runtime_error)
        })
        .unwrap();
    assert!(new.service_epoch > auth.service_epoch);
    let mut c = Client::new(&f, &node);
    c.init();
    c.send(json!({"jsonrpc":"2.0","id":4,"method":"tools/call","params":{"name":"parse_part_number","arguments":{"partNumber":"GR0603F1000T5G00"}}}));
    let result = c.reply(4);
    assert!(
        !result["result"]["isError"].as_bool().unwrap_or(false),
        "{result}"
    );
    assert!(store.disable(deadline()).unwrap());
    assert_eq!(c.wait().code(), Some(1));
    store
        .enable_checked(&node, deadline(), || {
            runtime
                .self_check(deadline())
                .map(|_| ())
                .map_err(super::runtime_error)
        })
        .unwrap();
    let mut crashed = Client::new(&f, &node);
    crashed.init();
    assert!(
        fs::read_dir(f.root.join("managed-mcp-state/jobs"))
            .unwrap()
            .count()
            > 0
    );
    // Force only this directly spawned synthetic launcher. Its atomic owned
    // job kills its Node child; durable receipt proves the job gone/zero before
    // the independent controller can mark stop complete.
    crashed.child.kill().unwrap();
    crashed.child.wait().unwrap();
    let started = Instant::now();
    assert!(store.disable(deadline()).unwrap());
    assert_eq!(
        fs::read_dir(f.root.join("managed-mcp-state/jobs"))
            .unwrap()
            .count(),
        0
    );
    println!(
        "managed forced launcher retirement and job proof elapsedMs={}",
        started.elapsed().as_millis()
    );
}
