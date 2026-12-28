//! Native managed MCP/Catalog integration uses only a protected synthetic profile.
//! The child harness is test-only; the normal client cannot choose a profile.
use super::{catalog_schema, catalog_store::Mutation, host::Host};
use crate::desktop::managed_mcp::{controller::Controller, launcher, runtime, state::StateStore};
use rusqlite::{params, Connection};
use serde_json::{json, Value};
use std::{
    ffi::c_void,
    fs,
    io::{Read, Write},
    os::windows::io::AsRawHandle,
    path::{Path, PathBuf},
    process::{Child, ChildStdin, ChildStdout, Command, Stdio},
    thread,
    time::{Duration, Instant},
};

const TEST_CHILD: &str = "desktop::catalog::catalog_managed_tests::managed_catalog_child";
const FIXTURE_ENV: &str = "DERATE_MANAGED_CATALOG_TEST_ROOT";
const LABEL_ENV: &str = "DERATE_MANAGED_CATALOG_TEST_LABEL";
const NODE_ENV: &str = "DERATE_MANAGED_MCP_TEST_NODE";
const PREFIX: &str = "derate-managed-catalog-test";

fn deadline() -> Instant {
    Instant::now() + Duration::from_secs(8)
}

fn wait_file(path: &Path) {
    let end = deadline();
    while !path.exists() {
        assert!(
            Instant::now() < end,
            "synthetic process handshake timed out"
        );
        thread::sleep(Duration::from_millis(5));
    }
}

struct Fixture(PathBuf);

impl Fixture {
    fn new() -> Self {
        Self(runtime::create_private_fixture_root(PREFIX).unwrap())
    }

    fn jobs(&self) -> usize {
        fs::read_dir(self.0.join("managed-mcp-state/jobs"))
            .unwrap()
            .count()
    }

    fn assert_no_external_reader_assets(&self) {
        for name in [
            "catalog-lifecycle.lock",
            "catalog-reader-0.lock",
            "catalog-reader-1.lock",
            "catalog-reader-2.lock",
            "catalog-reader-3.lock",
        ] {
            assert!(
                !self.catalog().join(name).exists(),
                "new Host created a legacy reader asset"
            );
        }
    }
    fn catalog(&self) -> PathBuf {
        self.0.join("catalog")
    }

    fn source_receipt(&self) -> Vec<Option<(Vec<u8>, std::time::SystemTime)>> {
        // Windows only: short read-only audit handles while the legitimate
        // writer is idle. SHM is deliberately excluded from this identity
        // invariant; SQLite's native coordination may touch SHM.
        ["catalog.sqlite3", "catalog.sqlite3-wal"]
            .iter()
            .map(|name| {
                let path = self.catalog().join(name);
                if path.exists() {
                    Some((
                        fs::read(&path).unwrap(),
                        fs::metadata(&path).unwrap().modified().unwrap(),
                    ))
                } else {
                    None
                }
            })
            .collect()
    }
    fn install(&self) -> PathBuf {
        self.0.join("install")
    }

    fn node(&self) -> PathBuf {
        self.0.join("node.exe")
    }

    fn prepare_runtime(&self) -> Vec<u8> {
        let local = std::env::var_os(NODE_ENV).expect("Owner-authorized local Node");
        runtime::test_copy_verified_node(Path::new(&local), &self.node()).unwrap();
        let install = self.install();
        fs::create_dir(&install).unwrap();
        fs::create_dir(install.join("mcp")).unwrap();
        // Only the test installation uses the test executable's
        // identity; the actual Node bundle and manifest are the staged ones.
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
        anchor
    }

    fn host(&self) -> Host {
        let root = self.catalog();
        fs::create_dir(&root).unwrap();
        let db = Connection::open(root.join("catalog.sqlite3")).unwrap();
        db.execute_batch(catalog_schema::PURE_V6_SCHEMA).unwrap();
        db.execute_batch("INSERT INTO catalog_state VALUES(1,7); PRAGMA user_version=6;")
            .unwrap();
        for (id, priority, hash, ohm) in [("winner", 0, "a", 10), ("shadow", 1, "b", 20)] {
            let source = format!("external:{id}");
            let stamp = "2025-01-01T00:00:00Z";
            let manifest = json!({"protocolVersion":"derate.catalog/1.0","packageId":id,
                "version":"v1","generatedAt":stamp});
            db.execute(
                "INSERT INTO catalog_pack VALUES(?1,'v1',?2,?3,'2025-01-01T00:00:00.000000000Z',?4,'external',?5,1)",
                params![id, hash.repeat(64), stamp, source, manifest.to_string()],
            ).unwrap();
            db.execute(
                "INSERT INTO catalog_mount VALUES(?1,'v1',?2,'reference',1,?3)",
                params![id, source, priority],
            )
            .unwrap();
            db.execute(
                "INSERT INTO catalog_source_binding VALUES(?1,?2)",
                params![id, source],
            )
            .unwrap();
            let record = json!({"mfr":"test","mpn":"R1","schemaKey":"resistor","status":"verified",
                "specs":{"resistanceOhm":ohm}});
            db.execute(
                "INSERT INTO catalog_pack_part VALUES(?1,'v1','test:R1','test','R1','resistor','verified',?2)",
                params![id,record.to_string()],
            ).unwrap();
        }
        db.execute_batch("INSERT INTO catalog_effective_part VALUES('test:R1','winner','v1','resistor','verified');").unwrap();
        // Long, valid identities ensure the actual managed page cannot fit in
        // a small inherited pipe. All expected keys are independently known.
        for i in 0..50 {
            let mpn = format!("L{i:03}{}", "\u{1F9EA}".repeat(240));
            let key = format!("test:{mpn}");
            let record = json!({"mfr":"test","mpn":mpn,"schemaKey":"resistor","status":"verified",
                "specs":{"resistanceOhm":30+i}});
            db.execute(
                "INSERT INTO catalog_pack_part VALUES('winner','v1',?1,'test',?2,'resistor','verified',?3)",
                params![key,mpn,record.to_string()],
            ).unwrap();
            db.execute(
                "INSERT INTO catalog_effective_part VALUES(?1,'winner','v1','resistor','verified')",
                [key],
            )
            .unwrap();
        }
        db.execute(
            "UPDATE catalog_pack SET part_count=51 WHERE package_id='winner'",
            [],
        )
        .unwrap();
        catalog_schema::verify_full(&db).unwrap();
        drop(db);
        Host::test_open_profile_host(&self.0)
    }

    fn controller(&self) -> (Controller, StateStore) {
        let anchor = self.prepare_runtime();
        let controller = Controller::test_fixture(&self.0, &self.install(), &anchor).unwrap();
        let chosen = controller.choose(Some(self.node()));
        assert_eq!(chosen.state, "disabled");
        assert!(chosen.can_enable);
        let enabled = controller.enable();
        assert_eq!(enabled.state, "enabled");
        assert_eq!(enabled.catalog_mode, "off");
        let runtime =
            runtime::VerifiedRuntime::test_resolve(&self.install(), &self.node(), &anchor).unwrap();
        let store = StateStore::test_open(&self.0, runtime.identity()).unwrap();
        (controller, store)
    }

    fn active(&self) -> (Host, Controller, StateStore) {
        let host = self.host();
        let (controller, store) = self.controller();
        host.enable_active_catalog_sharing(&controller).unwrap();
        assert!(host.active_catalog_pipe().is_some());
        self.assert_no_external_reader_assets();
        (host, controller, store)
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        if runtime::validate_private_fixture_root(&self.0).is_ok()
            && self
                .0
                .file_name()
                .and_then(|n| n.to_str())
                .is_some_and(|v| v.starts_with(PREFIX))
        {
            if let Ok(path) = self.0.canonicalize() {
                let _ = fs::remove_dir_all(path);
            }
        }
    }
}

#[link(name = "kernel32")]
extern "system" {
    fn PeekNamedPipe(
        pipe: *mut c_void,
        buffer: *mut c_void,
        size: u32,
        read: *mut u32,
        available: *mut u32,
        remaining: *mut u32,
    ) -> i32;
}

// Raw inherited output, deliberately not buffered by a helper reader. This
// allows checking actual client bytes (not queued JSON) across revocation.
struct Client {
    child: Child,
    input: Option<ChildStdin>,
    out: ChildStdout,
    pending: Vec<u8>,
}

impl Client {
    fn new(f: &Fixture) -> Self {
        let label = uuid::Uuid::new_v4().to_string();
        let mut child = Command::new(std::env::current_exe().unwrap())
            .args(["--exact", TEST_CHILD, "--nocapture"])
            .env(FIXTURE_ENV, &f.0)
            // The legacy self-managed environment variable is deliberately
            // set to our synthetic profile; it cannot grant managed access.
            .env("DERATE_MCP_CATALOG_PROFILE", f.catalog())
            .env(LABEL_ENV, &label)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::inherit())
            .spawn()
            .unwrap();
        let mut client = Self {
            input: child.stdin.take(),
            out: child.stdout.take().unwrap(),
            child,
            pending: Vec::new(),
        };
        wait_file(&f.0.join(format!("ready-{label}")));
        // Empty the libtest prelude, before the actual inherited synchronous
        // byte-mode pipe is qualified by the production launcher.
        let prelude = client.available().expect("known test prelude");
        assert!(prelude > 0);
        let mut bytes = vec![0; prelude];
        client.out.read_exact(&mut bytes).unwrap();
        assert!(String::from_utf8(bytes).unwrap().contains("running 1 test"));
        assert_eq!(client.available(), Some(0));
        fs::write(f.0.join(format!("go-{label}")), b"go").unwrap();
        client
    }

    fn available(&self) -> Option<usize> {
        let mut count = 0;
        // SAFETY: borrowed handle is our owned child pipe, with no input
        // consumption; actual byte count goes into a live output scalar.
        let ok = unsafe {
            PeekNamedPipe(
                self.out.as_raw_handle(),
                std::ptr::null_mut(),
                0,
                std::ptr::null_mut(),
                &mut count,
                std::ptr::null_mut(),
            )
        };
        (ok != 0).then_some(count as usize)
    }

    fn pull(&mut self) {
        if let Some(count) = self.available() {
            let begin = self.pending.len();
            self.pending.resize(begin + count, 0);
            self.out.read_exact(&mut self.pending[begin..]).unwrap();
        }
    }

    fn send(&mut self, value: Value) {
        let input = self.input.as_mut().unwrap();
        serde_json::to_writer(&mut *input, &value).unwrap();
        input.write_all(b"\n").unwrap();
        input.flush().unwrap();
    }

    fn send_raw(&mut self, frame: &[u8]) {
        assert_eq!(frame.last(), Some(&b'\n'));
        let input = self.input.as_mut().unwrap();
        input.write_all(frame).unwrap();
        input.flush().unwrap();
    }

    fn next_frame(&mut self) -> Value {
        let end = deadline();
        loop {
            self.pull();
            if let Some(index) = self.pending.iter().position(|b| *b == b'\n') {
                let frame: Vec<_> = self.pending.drain(..=index).collect();
                return serde_json::from_slice(&frame).expect("valid MCP frame");
            }
            assert!(Instant::now() < end, "expected managed frame missing");
            assert!(
                self.child.try_wait().unwrap().is_none(),
                "managed launcher exited"
            );
            thread::sleep(Duration::from_millis(5));
        }
    }
    fn reply(&mut self, id: i64) -> Value {
        let end = deadline();
        loop {
            self.pull();
            while let Some(index) = self.pending.iter().position(|b| *b == b'\n') {
                let frame: Vec<_> = self.pending.drain(..=index).collect();
                let v: Value = serde_json::from_slice(&frame).expect("exact MCP frame");
                if v["id"] == id {
                    return v;
                }
                assert!(
                    v.get("result").is_none(),
                    "unexpected result before request {id}: {v}"
                );
            }
            assert!(Instant::now() < end, "managed Catalog result not received");
            assert!(
                self.child.try_wait().unwrap().is_none(),
                "managed launcher exited unexpectedly"
            );
            thread::sleep(Duration::from_millis(5));
        }
    }

    fn init(&mut self) {
        self.send(
            json!({"jsonrpc":"2.0","id":1,"method":"initialize","params":{
            "protocolVersion":"2025-11-25","capabilities":{},
            "clientInfo":{"name":"synthetic-native-catalog","version":"1"}}}),
        );
        assert_eq!(self.reply(1)["result"]["protocolVersion"], "2025-11-25");
        self.send(json!({"jsonrpc":"2.0","method":"notifications/initialized"}));
        self.send(json!({"jsonrpc":"2.0","id":2,"method":"tools/list","params":{}}));
        assert_eq!(
            self.reply(2)["result"]["tools"].as_array().unwrap().len(),
            5
        );
    }

    fn call(&mut self, id: i64, name: &str, args: Value) {
        self.send(json!({"jsonrpc":"2.0","id":id,"method":"tools/call","params":{"name":name,"arguments":args}}));
    }

    fn wait(&mut self) -> std::process::ExitStatus {
        let end = deadline();
        loop {
            if let Some(status) = self.child.try_wait().unwrap() {
                return status;
            }
            assert!(Instant::now() < end, "owned launcher did not retire");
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
fn managed_catalog_child() {
    let Some(path) = std::env::var_os(FIXTURE_ENV) else {
        return;
    };
    let root = PathBuf::from(path);
    runtime::validate_private_fixture_root(&root).unwrap();
    assert!(root
        .file_name()
        .and_then(|v| v.to_str())
        .is_some_and(|v| v.starts_with(PREFIX)));
    let label = uuid::Uuid::parse_str(&std::env::var(LABEL_ENV).unwrap()).unwrap();
    fs::write(root.join(format!("ready-{label}")), b"ready").unwrap();
    wait_file(&root.join(format!("go-{label}")));
    let install = root.join("install");
    let anchor = fs::read(install.join("mcp/manifest.json")).unwrap();
    let rt =
        runtime::VerifiedRuntime::test_resolve(&install, &root.join("node.exe"), &anchor).unwrap();
    let store = StateStore::test_open(&root, rt.identity()).unwrap();
    let auth = store.snapshot(deadline()).unwrap().authorization().unwrap();
    let result = launcher::serve(&store, &rt, auth);
    // Avoid libtest writing its epilogue to the MCP stdout.
    std::process::exit(if result.is_ok() { 0 } else { 1 });
}

fn setup(f: &Fixture) -> StateStore {
    let anchor = f.prepare_runtime();
    let rt = runtime::VerifiedRuntime::test_resolve(&f.install(), &f.node(), &anchor).unwrap();
    let store = StateStore::test_initialize(&f.0, rt.identity()).unwrap();
    store
        .enable_checked(&f.node(), deadline(), || {
            rt.self_check(deadline()).map(|_| ()).map_err(|code| {
                crate::desktop::managed_mcp::ManagedMcpError::new(code, "synthetic runtime failed")
            })
        })
        .unwrap();
    store
}

fn assert_query_denied(value: &Value) {
    assert!(
        value["result"]["isError"].as_bool().unwrap_or(false) || value.get("error").is_some(),
        "explicit Catalog denial expected: {value}"
    );
    assert!(value["result"]["structuredContent"]
        .get("records")
        .is_none());
    assert!(value["result"]["structuredContent"]
        .get("generation")
        .is_none());
}

fn assert_pure(client: &mut Client, id: i64) {
    client.call(
        id,
        "parse_part_number",
        json!({"partNumber":"GR0603F1000T5G00"}),
    );
    let reply = client.reply(id);
    assert!(
        !reply["result"]["isError"].as_bool().unwrap_or(false),
        "{reply}"
    );
    assert!(reply.get("error").is_none(), "{reply}");
    assert!(reply["result"].is_object(), "{reply}");
}

fn finish(f: &Fixture, host: &Host, controller: &Controller, store: &StateStore) {
    // Explicitly revoke our isolated fixture only; Host::drain must not consult real state.
    host.disable_active_catalog_sharing(controller).unwrap();
    host.test_drain(deadline()).unwrap();
    assert!(host.active_catalog_pipe().is_none());
    f.assert_no_external_reader_assets();
    assert!(!f.catalog().join("catalog.sqlite3-wal").exists());
    assert!(!f.catalog().join("catalog.sqlite3-shm").exists());
    assert_eq!(controller.disable().state, "disabled");
    assert_eq!(store.observed_count(deadline()).unwrap(), 0);
    assert_eq!(f.jobs(), 0);
}

fn advance_generation(host: &Host) {
    // A real, ordinary mutation through the Host owner; disable the shadow
    // mount so the effective winner stays 10 ohms while generation advances.
    let local = host.admit_local().unwrap();
    assert_eq!(
        local
            .change(
                7,
                Mutation::Enabled {
                    package_id: "shadow".into(),
                    enabled: false
                }
            )
            .unwrap(),
        8
    );
}

fn query_page(client: &mut Client, id: i64, generation: u64) {
    client.call(
        id,
        "catalog_query",
        json!({"generation":generation,"mode":"page","offset":0,"limit":50}),
    );
}

fn wait_partial_output(client: &Client, full_size: usize) -> usize {
    let end = deadline();
    let mut previous = 0;
    let mut unchanged_since = Instant::now();
    loop {
        let count = client.available().expect("live client stdout");
        if count != previous {
            previous = count;
            unchanged_since = Instant::now();
        }
        assert!(
            count < full_size,
            "fixture unexpectedly fit the complete response"
        );
        if count > 0 && unchanged_since.elapsed() >= Duration::from_millis(100) {
            return count;
        }
        assert!(
            Instant::now() < end,
            "no sustained partial actual output before deadline"
        );
        thread::yield_now();
    }
}

fn assert_partial_never_completes(client: &mut Client) {
    // The exact count of bytes already admitted by the OS is not an authority
    // boundary. The cancelled write must reach terminal state and must not
    // deliver a successful, complete stale Catalog frame after revocation.
    assert!(
        !client.wait().success(),
        "partial old response must retire connection"
    );
    client.out.read_to_end(&mut client.pending).unwrap();
    for line in client.pending.split_inclusive(|b| *b == b'\n') {
        if line.last() == Some(&b'\n') {
            if let Ok(reply) = serde_json::from_slice::<Value>(line) {
                assert_query_denied(&reply);
            } else {
                panic!("malformed complete frame after revocation");
            }
        }
    }
}

#[test]
#[ignore = "requires Owner-authorized local Node, staged managed bundle"]
fn managed_catalog_actual_query_stale_and_catalog_only_revoke() {
    let f = Fixture::new();
    let (host, controller, store) = f.active();
    let positive_before = f.source_receipt();
    let mut client = Client::new(&f);
    client.init();
    client.call(3, "catalog_overview", json!({}));
    let result = client.reply(3);
    assert_eq!(
        result["result"]["structuredContent"]["generation"], 7,
        "{result}"
    );
    assert!(result.get("error").is_none());
    client.call(
        4,
        "catalog_query",
        json!({"generation":7,"mode":"lookup","partKeys":["test:R1","test:missing"]}),
    );
    let result = client.reply(4);
    let view = &result["result"]["structuredContent"];
    assert_eq!(view["generation"], 7, "{result}");
    assert_eq!(
        view["records"][0]["record"]["specs"]["resistanceOhm"], 10,
        "{result}"
    );
    assert_eq!(view["records"][0]["canAutoSelectViaMcp"], false);
    assert_eq!(view["records"].as_array().unwrap().len(), 1);
    assert_eq!(f.source_receipt(), positive_before);
    advance_generation(&host);
    client.call(
        5,
        "catalog_query",
        json!({"generation":7,"mode":"lookup","partKeys":["test:R1"]}),
    );
    let stale = client.reply(5);
    assert_query_denied(&stale);
    assert!(stale.to_string().contains("stale-generation"), "{stale}");
    client.call(6, "catalog_overview", json!({}));
    assert_eq!(
        client.reply(6)["result"]["structuredContent"]["generation"],
        8
    );
    host.disable_active_catalog_sharing(&controller).unwrap();
    client.call(7, "catalog_overview", json!({}));
    assert_query_denied(&client.reply(7));
    assert_pure(&mut client, 8);
    client.input.take();
    assert!(client.wait().success());
    finish(&f, &host, &controller, &store);
}

#[test]
#[ignore = "requires Owner-authorized local Node, staged managed bundle"]
fn managed_catalog_actual_page_backpressure_revocation_retires_old_frame() {
    blocked_page(false);
}

#[test]
#[ignore = "requires Owner-authorized local Node, staged managed bundle"]
fn managed_catalog_actual_host_disconnect_retires_old_frame() {
    blocked_page(true);
}

fn blocked_page(host_disconnect: bool) {
    let f = Fixture::new();
    let (host, controller, store) = f.active();
    let mut client = Client::new(&f);
    let mut other = Client::new(&f);
    client.init();
    other.init();
    query_page(&mut client, 3, 7);
    let full_page = client.reply(3);
    assert_eq!(
        full_page["result"]["structuredContent"]["records"]
            .as_array()
            .unwrap()
            .len(),
        50
    );
    assert_eq!(full_page["result"]["structuredContent"]["generation"], 7);
    let full_size = serde_json::to_vec(&full_page).unwrap().len();
    assert!(
        full_size > 65536,
        "fixture must create a real output backpressure case"
    );
    query_page(&mut client, 4, 7);
    let boundary = wait_partial_output(&client, full_size);
    assert!(boundary < full_size);
    // Backpressure must not pin a DB read transaction or prevent another session using the new snapshot.
    advance_generation(&host);
    other.call(3, "catalog_overview", json!({}));
    assert_eq!(
        other.reply(3)["result"]["structuredContent"]["generation"],
        8
    );
    f.assert_no_external_reader_assets();
    if host_disconnect {
        host.stop_active_catalog_sharing(deadline()).unwrap();
    } else {
        host.disable_active_catalog_sharing(&controller).unwrap();
    }
    assert_partial_never_completes(&mut client);
    assert!(store.snapshot(deadline()).unwrap().enabled);
    assert_pure(&mut other, 4);
    other.call(5, "catalog_overview", json!({}));
    assert_query_denied(&other.reply(5));
    other.input.take();
    assert!(other.wait().success());
    finish(&f, &host, &controller, &store);
}

#[test]
#[ignore = "requires Owner-authorized local Node, staged managed bundle"]
fn managed_unknown_active_host_and_client_envelope_never_grant_read() {
    let f = Fixture::new();
    let host = f.host();
    host.admit_local().unwrap().database.enable_wal().unwrap();
    let denied_before = f.source_receipt();
    let (controller, store) = f.controller();
    assert!(f.catalog().join("catalog.sqlite3-wal").is_file());
    assert!(f.catalog().join("catalog.sqlite3-shm").is_file());
    let mut client = Client::new(&f);
    client.init();
    client.call(3, "catalog_overview", json!({}));
    assert_query_denied(&client.reply(3));
    client.call(4, "catalog_query", json!({"generation":7,"mode":"lookup","partKeys":["test:R1"],"profile":f.catalog(),"sql":"SELECT 1"}));
    assert_query_denied(&client.reply(4));
    client.send(json!({"kind":"catalog-read","requestId":1,"rpcId":5,"request":{"mode":"summary"},"remainingMs":1000}));
    assert_pure(&mut client, 6);
    client.call(7, "catalog_overview", json!({}));
    assert_query_denied(&client.reply(7));
    assert_eq!(f.source_receipt(), denied_before);
    client.input.take();
    assert!(client.wait().success());
    finish(&f, &host, &controller, &store);
}

#[test]
#[ignore = "requires Owner-authorized local Node, staged managed bundle"]
fn managed_catalog_revoke_before_request_admission_never_returns_old_result() {
    let f = Fixture::new();
    let (host, controller, store) = f.active();
    let mut client = Client::new(&f);
    client.init();
    client.call(3, "catalog_overview", json!({}));
    assert_eq!(
        client.reply(3)["result"]["structuredContent"]["generation"],
        7
    );
    host.disable_active_catalog_sharing(&controller).unwrap();
    client.call(4, "catalog_overview", json!({}));
    assert_query_denied(&client.reply(4));
    assert_pure(&mut client, 5);
    host.enable_active_catalog_sharing(&controller).unwrap();
    client.call(6, "catalog_overview", json!({}));
    assert_eq!(
        client.reply(6)["result"]["structuredContent"]["generation"],
        7
    );
    client.input.take();
    assert!(client.wait().success());
    finish(&f, &host, &controller, &store);
}

#[test]
#[ignore = "requires Owner-authorized local Node, staged managed bundle"]
fn two_managed_sessions_share_one_generation_and_revoke_independently() {
    let f = Fixture::new();
    let (host, controller, store) = f.active();
    let mut a = Client::new(&f);
    let mut b = Client::new(&f);
    a.init();
    b.init();
    assert_eq!(store.observed_count(deadline()).unwrap(), 2);
    query_page(&mut a, 3, 7);
    let oracle = a.reply(3);
    assert_eq!(
        oracle["result"]["structuredContent"]["records"]
            .as_array()
            .unwrap()
            .len(),
        50
    );
    let full_size = serde_json::to_vec(&oracle).unwrap().len();
    assert!(full_size > 65536);
    query_page(&mut a, 4, 7);
    b.call(
        3,
        "catalog_query",
        json!({"generation":7,"mode":"lookup","partKeys":["test:R1"]}),
    );
    let b_positive = b.reply(3);
    let facts = &b_positive["result"]["structuredContent"];
    assert_eq!(facts["generation"], 7);
    assert_eq!(facts["records"][0]["record"]["specs"]["resistanceOhm"], 10);
    // The old output is allowed to remain coherent across an ordinary commit.
    // A positive page with known record count and actual partial delivery proves this.
    let boundary = wait_partial_output(&a, full_size);
    assert!(boundary < full_size);
    advance_generation(&host);
    b.call(4, "catalog_overview", json!({}));
    assert_eq!(b.reply(4)["result"]["structuredContent"]["generation"], 8);
    let prior = a.reply(4);
    let old_records = prior["result"]["structuredContent"]["records"]
        .as_array()
        .unwrap();
    assert_eq!(prior["result"]["structuredContent"]["generation"], 7);
    assert_eq!(old_records.len(), 50);
    assert!(old_records.iter().all(|record| record["generation"] == 7));
    let prior_len = serde_json::to_vec(&prior).unwrap().len();
    assert!(prior_len > boundary);
    query_page(&mut a, 5, 8);
    wait_partial_output(&a, prior_len);
    host.disable_active_catalog_sharing(&controller).unwrap();
    assert_partial_never_completes(&mut a);
    assert_pure(&mut b, 5);
    b.call(6, "catalog_overview", json!({}));
    assert_query_denied(&b.reply(6));
    b.input.take();
    assert!(b.wait().success());
    finish(&f, &host, &controller, &store);
}

#[test]
#[ignore = "requires Owner-authorized local Node, staged managed bundle"]
fn actual_managed_revocation_at_snapshot_close_queue_and_serialized_response() {
    for phase in [
        "snapshot",
        "read-closed",
        "broker-queued",
        "post-read-done",
        "rpc-serialized",
    ] {
        let f = Fixture::new();
        let (host, controller, store) = f.active();
        let mut client = Client::new(&f);
        client.init();
        client.call(3, "catalog_overview", json!({}));
        assert_eq!(
            client.reply(3)["result"]["structuredContent"]["generation"],
            7,
            "{phase}"
        );
        let before = f.source_receipt();
        fs::write(f.0.join(format!("pause-{phase}")), b"pause").unwrap();
        client.call(4, "catalog_overview", json!({}));
        wait_file(&f.0.join(format!("reached-{phase}")));
        assert_eq!(
            client.available(),
            Some(0),
            "{phase}: premature client bytes"
        );
        // Revoke the grant without closing the paused Host; releasing the marker
        // then permits the genuine pipeline to observe denial and terminate.
        store.test_revoke_catalog(deadline()).unwrap();
        fs::write(f.0.join(format!("continue-{phase}")), b"continue").unwrap();
        let denial = client.reply(4);
        assert_query_denied(&denial);
        if phase == "post-read-done" {
            let receipt = f.0.join("revoke-sent");
            wait_file(&receipt);
            assert_eq!(fs::read_to_string(receipt).unwrap(), "5");
        }
        assert_pure(&mut client, 5);
        f.assert_no_external_reader_assets();
        assert_eq!(
            f.source_receipt(),
            before,
            "{phase}: original main/WAL changed"
        );
        client.input.take();
        assert!(client.wait().success());
        finish(&f, &host, &controller, &store);
    }
}

#[test]
#[ignore = "requires Owner-authorized local Node, staged managed bundle"]
fn actual_managed_native_token_retires_over_64_silent_cancels_and_invalid_ids() {
    let f = Fixture::new();
    let store = setup(&f);
    let mut client = Client::new(&f);
    client.init();
    let lines: Vec<_> = (0..100)
        .map(|index| format!("10k 0603 1% synthetic {index:03}"))
        .collect();
    let mut confirmed = 0;
    let mut completion_races = 0;
    for i in 0..100 {
        // Real pure TS business Worker, never Catalog transport. Queue the
        // cancellation immediately and require exactly the next independent
        // pure Worker barrier response, with no late cancelled output.
        client.call(11, "bom_precheck", json!({"lines":lines}));
        client.send(
            json!({"jsonrpc":"2.0","method":"notifications/cancelled","params":{"requestId":11}}),
        );
        client.call(
            12,
            "parse_part_number",
            json!({"partNumber":"GR0603F1000T5G00"}),
        );
        let mut barrier = client.next_frame();
        if barrier["id"] == 11 {
            // A completed response preceding cancellation is legitimate, but is not a cancellation witness.
            assert!(barrier.get("error").is_none());
            assert!(barrier["result"].is_object());
            completion_races += 1;
            barrier = client.next_frame();
        } else {
            confirmed += 1;
        }
        assert_eq!(
            barrier["id"], 12,
            "cancelled call or notification emitted a reply at cycle {i}: {barrier}"
        );
        assert!(barrier.get("error").is_none());
        assert!(!barrier["result"]["isError"].as_bool().unwrap_or(false));
        // A new operation with the exact same cancelled public ID receives
        // its own response; the native pending token, not the public ID,
        // must be retired. 66 cycles exceed the frozen pending-map bound.
        client.call(
            11,
            "parse_part_number",
            json!({"partNumber":"GR0603F1000T5G00"}),
        );
        let reuse = client.next_frame();
        assert_eq!(reuse["id"], 11, "reuse failed at cycle {i}: {reuse}");
        assert!(reuse.get("error").is_none());
        assert!(!reuse["result"]["isError"].as_bool().unwrap_or(false));
        if confirmed == 66 {
            break;
        }
    }
    assert_eq!(
        confirmed, 66,
        "not enough actual cancellations; completed-before-cancel={completion_races}"
    );
    for i in 0..66 {
        // Malformed RPC carries an otherwise valid numeric ID, but its
        // protocol rejection uses null. This must retire its native token
        // without poisoning the same valid public ID on a subsequent call.
        client.send(json!({"jsonrpc":"1.0","id":13,"method":"tools/list","params":{}}));
        let rejected = client.next_frame();
        assert!(rejected["id"].is_null(), "{rejected}");
        assert_eq!(rejected["error"]["code"], -32600, "{rejected}");
        client.send(json!({"jsonrpc":"2.0","id":13,"method":"tools/list","params":{}}));
        let reuse = client.next_frame();
        assert_eq!(
            reuse["id"], 13,
            "malformed ID reuse failed at cycle {i}: {reuse}"
        );
        assert_eq!(reuse["result"]["tools"].as_array().unwrap().len(), 5);
    }
    // Numeric IDs follow JS safe-integer identity, not lexical spelling.
    client.send_raw(b"{\"jsonrpc\":\"2.0\",\"id\":1e3,\"method\":\"tools/list\",\"params\":{}}\n");
    let exponent = client.next_frame();
    assert_eq!(exponent["id"], 1000);
    assert_eq!(exponent["result"]["tools"].as_array().unwrap().len(), 5);
    client.send_raw(b"{\"jsonrpc\":\"2.0\",\"id\":-0,\"method\":\"tools/list\",\"params\":{}}\n");
    let negative_zero = client.next_frame();
    assert_eq!(negative_zero["id"], 0);
    assert_eq!(
        negative_zero["result"]["tools"].as_array().unwrap().len(),
        5
    );
    assert_eq!(
        f.jobs(),
        1,
        "pure service must not spawn Catalog reader children"
    );
    client.input.take();
    assert!(client.wait().success());
    assert!(store.disable(deadline()).unwrap());
    assert_eq!(store.observed_count(deadline()).unwrap(), 0);
    assert_eq!(f.jobs(), 0);
    println!("managed actual native: 66 silent Worker cancellations + same ID reuse (legitimate completion races={completion_races}), 66 malformed null-ID errors + same ID reuse, exponent and -0 normalized, only Node job, no residue");
}

#[test]
#[ignore = "requires Owner-authorized local Node, staged managed bundle"]
fn managed_master_disable_during_active_snapshot_drains_host_and_old_result() {
    let f = Fixture::new();
    let (host, controller, store) = f.active();
    let mut client = Client::new(&f);
    client.init();
    client.call(3, "catalog_overview", json!({}));
    assert_eq!(
        client.reply(3)["result"]["structuredContent"]["generation"],
        7
    );
    let before = f.source_receipt();
    fs::write(f.0.join("pause-snapshot"), b"pause").unwrap();
    client.call(4, "catalog_overview", json!({}));
    wait_file(&f.0.join("reached-snapshot"));
    assert_eq!(client.available(), Some(0));
    // Closing the real service retires Node and the control peer; release our
    // explicitly paused in-process fixture before awaiting Host terminal drain.
    assert!(store.disable(deadline()).unwrap());
    assert!(!store.snapshot(deadline()).unwrap().enabled);
    fs::write(f.0.join("continue-snapshot"), b"continue").unwrap();
    host.stop_active_catalog_sharing(deadline()).unwrap();
    assert_eq!(store.observed_count(deadline()).unwrap(), 0);
    assert_eq!(f.jobs(), 0);
    assert!(!client.wait().success());
    let mut tail = Vec::new();
    client.out.read_to_end(&mut tail).unwrap();
    assert!(tail.is_empty());
    assert!(client.pending.is_empty());
    assert_eq!(f.source_receipt(), before);
    assert_eq!(controller.enable().state, "enabled");
    let mut fresh = Client::new(&f);
    fresh.init();
    assert_pure(&mut fresh, 5);
    fresh.call(6, "catalog_overview", json!({}));
    let denial = fresh.reply(6);
    assert_query_denied(&denial);
    assert!(
        denial.to_string().contains("catalog-not-configured"),
        "{denial}"
    );
    fresh.input.take();
    assert!(fresh.wait().success());
    finish(&f, &host, &controller, &store);
}

#[test]
#[ignore = "requires Owner-authorized local Node, staged managed bundle"]
fn managed_catalog_production_bridge_concurrent_clients_and_revoke_keeps_offline_alive() {
    use crate::desktop::{catalog::host::Host, managed_mcp::controller::Controller};

    let f = Fixture::new();
    let anchor = f.prepare_runtime();
    let host = Host::test_open_profile_host(&f.0);
    let controller = Controller::test_fixture(&f.0, &f.install(), &anchor).unwrap();

    // Configure & enable MCP via real controller (Catalog sharing defaults to OFF).
    let chosen = controller.choose(Some(f.node()));
    assert_eq!(chosen.state, "disabled");
    assert!(chosen.can_enable);
    let enabled = controller.enable();
    assert_eq!(enabled.state, "enabled");
    assert_eq!(enabled.catalog_mode, "off");

    // Two concurrent live clients start with MCP ON + Catalog sharing OFF.
    let mut client_a = Client::new(&f);
    let mut client_b = Client::new(&f);
    client_a.init();
    client_b.init();
    assert_pure(&mut client_a, 3);
    assert_pure(&mut client_b, 3);
    let off = Instant::now();
    client_a.call(4, "catalog_overview", json!({}));
    let denied_off = client_a.reply(4);
    assert!(
        off.elapsed() < Duration::from_secs(1),
        "slow default denial"
    );
    assert_query_denied(&denied_off);
    assert!(
        denied_off.to_string().contains("catalog-not-configured"),
        "{denied_off}"
    );

    // Enable production active Catalog sharing via Host::enable_active_catalog_sharing.
    host.enable_active_catalog_sharing(&controller).unwrap();
    let mut status = controller.status();
    let live_pipe = host.active_catalog_pipe();
    assert!(live_pipe.is_some());
    controller.apply_catalog_host(
        &mut status,
        host.catalog_sharing_ready(),
        live_pipe.as_deref(),
    );
    assert!(status.catalog_available);
    assert_eq!(status.catalog_mode, "active");
    assert!(!status.can_enable_catalog);

    let before = f.source_receipt();
    // Both concurrent clients query the active WAL Catalog simultaneously.
    client_a.call(5, "catalog_overview", json!({}));
    client_b.call(
        5,
        "catalog_query",
        json!({"generation":1,"mode":"page","offset":0,"limit":5}),
    );
    let reply_a = client_a.reply(5);
    let reply_b = client_b.reply(5);
    assert_eq!(
        reply_a["result"]["structuredContent"]["generation"], 1,
        "{reply_a}"
    );
    assert_eq!(
        reply_b["result"]["structuredContent"]["generation"], 1,
        "{reply_b}"
    );
    assert_eq!(
        reply_a["result"]["structuredContent"]["grantsLocalTrust"],
        false
    );
    assert_eq!(
        reply_a["result"]["structuredContent"]["automaticRecommendationAllowed"],
        false
    );
    let first_record = &reply_b["result"]["structuredContent"]["records"][0];
    assert_eq!(first_record["canAutoSelectViaMcp"], false, "{reply_b}");
    assert_eq!(first_record["evidenceIncluded"], false, "{reply_b}");
    assert_eq!(f.source_receipt(), before);

    // Catalog-only revoke removes the host pipe without stopping pure tools.
    host.disable_active_catalog_sharing(&controller).unwrap();
    assert!(host.active_catalog_pipe().is_none());
    f.assert_no_external_reader_assets();

    let revoked = Instant::now();
    client_a.call(6, "catalog_overview", json!({}));
    client_b.call(6, "catalog_overview", json!({}));
    assert_query_denied(&client_a.reply(6));
    assert_query_denied(&client_b.reply(6));
    assert!(
        revoked.elapsed() < Duration::from_secs(1),
        "slow revocation denial"
    );
    assert_pure(&mut client_a, 7);
    assert_pure(&mut client_b, 7);

    // Re-enable sharing and confirm graceful Host::drain cleans up bridge + WAL cleanly.
    host.enable_active_catalog_sharing(&controller).unwrap();
    client_a.call(8, "catalog_overview", json!({}));
    assert_eq!(
        client_a.reply(8)["result"]["structuredContent"]["generation"],
        1
    );

    client_a.input.take();
    client_b.input.take();
    assert!(client_a.wait().success());
    assert!(client_b.wait().success());

    host.test_drain(deadline()).unwrap();
    assert!(host.active_catalog_pipe().is_none());
    f.assert_no_external_reader_assets();
    assert!(!f.catalog().join("catalog.sqlite3-wal").exists());
    assert!(!f.catalog().join("catalog.sqlite3-shm").exists());
    let final_disable = controller.disable();
    assert_eq!(final_disable.state, "disabled");
    assert_eq!(f.jobs(), 0);
}
