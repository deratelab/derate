//! Native managed MCP/Catalog integration uses only a protected synthetic profile.
//! The child harness is test-only; the normal client cannot choose a profile.
use super::{
    catalog_lifecycle::Lifecycle,
    catalog_permit_transport::{Server, VerifiedImage},
    catalog_schema,
};
use crate::desktop::managed_mcp::{launcher, runtime, state::StateStore};
use fs2::FileExt;
use rusqlite::{params, Connection};
use serde_json::{json, Value};
use std::{
    ffi::c_void,
    fs::{self, File, OpenOptions},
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
const SLOT_ENV: &str = "DERATE_MANAGED_CATALOG_TEST_SLOT";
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

    fn assert_reader_locks_released(&self) {
        // Independent real kernel observation: every reader slot and the
        // shared maintenance lock must be available before TS/stdout waits.
        for name in [
            "catalog-lifecycle.lock",
            "catalog-reader-0.lock",
            "catalog-reader-1.lock",
            "catalog-reader-2.lock",
            "catalog-reader-3.lock",
        ] {
            let lock = File::open(self.catalog().join(name)).unwrap();
            lock.try_lock_exclusive()
                .expect("reader lease survived DB close");
            FileExt::unlock(&lock).unwrap();
        }
    }
    fn catalog(&self) -> PathBuf {
        self.0.join("catalog")
    }

    fn source_receipt(&self) -> Vec<(Vec<u8>, std::time::SystemTime)> {
        // Windows only: short read-only audit handles while the legitimate
        // writer is idle. SHM is deliberately excluded from this identity
        // invariant; SQLite's native coordination may touch SHM.
        ["catalog.sqlite3", "catalog.sqlite3-wal"]
            .iter()
            .map(|name| {
                let path = self.catalog().join(name);
                (
                    fs::read(&path).unwrap(),
                    fs::metadata(&path).unwrap().modified().unwrap(),
                )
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

    fn writer(&self) -> (File, Lifecycle, Connection) {
        let root = self.catalog();
        fs::create_dir(&root).unwrap();
        let lock = OpenOptions::new()
            .create_new(true)
            .read(true)
            .write(true)
            .open(root.join("catalog-host.lock"))
            .unwrap();
        lock.try_lock_exclusive().unwrap();
        let mut life = Lifecycle::initialize(&root).unwrap();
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
        assert_eq!(
            db.query_row("PRAGMA journal_mode=WAL", [], |r| r.get::<_, String>(0))
                .unwrap(),
            "wal",
        );
        db.execute_batch("PRAGMA wal_autocheckpoint=0; PRAGMA synchronous=FULL; UPDATE catalog_state SET generation=7;").unwrap();
        assert!(root.join("catalog.sqlite3-wal").is_file());
        assert!(root.join("catalog.sqlite3-shm").is_file());
        catalog_schema::verify_full(&db).unwrap();
        life.publish().unwrap();
        (lock, life, db)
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
        Self::new_slot(f, 0)
    }
    fn new_slot(f: &Fixture, slot: usize) -> Self {
        let label = uuid::Uuid::new_v4().to_string();
        let mut child = Command::new(std::env::current_exe().unwrap())
            .args(["--exact", TEST_CHILD, "--nocapture"])
            .env(FIXTURE_ENV, &f.0)
            // The legacy self-managed environment variable is deliberately
            // set to our synthetic profile; it cannot grant managed access.
            .env("DERATE_MCP_CATALOG_PROFILE", f.catalog())
            .env(LABEL_ENV, &label)
            .env(SLOT_ENV, slot.to_string())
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
    let slot = std::env::var(SLOT_ENV).unwrap().parse::<usize>().unwrap();
    let result = launcher::serve_test_slot(&store, &rt, auth, slot);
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
                crate::catalog_format::CatalogError::new(code, "synthetic runtime failed")
            })
        })
        .unwrap();
    store
}

fn authorize_one(
    control: &mut super::catalog_permit_transport::Channel,
    life: &mut Lifecycle,
    image: &VerifiedImage,
) {
    use super::managed_active::{ControlOffer, ControlRequest};
    let request: ControlRequest = control.receive(deadline()).unwrap();
    let mut reader = Server::bind().unwrap();
    control
        .send(
            &ControlOffer {
                request_id: request.request_id,
                pipe: reader.name().to_owned(),
            },
            deadline(),
        )
        .unwrap();
    let channel = reader.accept(image, deadline()).unwrap();
    life.authorize(channel, deadline()).unwrap();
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

#[test]
#[ignore = "requires Owner-authorized local Node, staged managed bundle"]
fn managed_catalog_actual_query_stale_and_catalog_only_revoke() {
    let f = Fixture::new();
    let (_lock, mut life, db) = f.writer();
    let positive_before = f.source_receipt();
    let store = setup(&f);
    let image = VerifiedImage::pin(&std::env::current_exe().unwrap()).unwrap();
    let mut server = Server::bind().unwrap();
    store
        .test_grant_active(server.name().to_owned(), deadline())
        .unwrap();
    let mut client = Client::new(&f);
    client.init();
    client.call(3, "catalog_overview", json!({}));
    let mut control = server.accept(&image, deadline()).unwrap();
    authorize_one(&mut control, &mut life, &image);
    let result = client.reply(3);
    assert_eq!(
        result["result"]["structuredContent"]["generation"], 7,
        "{result}"
    );
    assert!(result.get("error").is_none());
    client.call(
        4,
        "catalog_query",
        json!({"generation":7,"mode":"lookup","partKeys":["test:R1"]}),
    );
    authorize_one(&mut control, &mut life, &image);
    let result = client.reply(4);
    let view = &result["result"]["structuredContent"];
    assert_eq!(view["generation"], 7, "{result}");
    assert_eq!(
        view["records"][0]["record"]["specs"]["resistanceOhm"], 10,
        "{result}"
    );
    assert_eq!(view["records"][0]["canAutoSelectViaMcp"], false);
    assert_eq!(f.source_receipt(), positive_before);
    // This is a legitimate ordinary committed update, not source revocation.
    db.execute("UPDATE catalog_state SET generation=8", [])
        .unwrap();
    client.call(
        5,
        "catalog_query",
        json!({"generation":7,"mode":"lookup","partKeys":["test:R1"]}),
    );
    authorize_one(&mut control, &mut life, &image);
    let stale = client.reply(5);
    assert_query_denied(&stale);
    assert!(stale.to_string().contains("stale-generation"), "{stale}");
    client.call(6, "catalog_overview", json!({}));
    authorize_one(&mut control, &mut life, &image);
    assert_eq!(
        client.reply(6)["result"]["structuredContent"]["generation"],
        8
    );
    // Catalog-only revoke must not stop pure computations on this session.
    store.test_revoke_catalog(deadline()).unwrap();
    client.call(7, "catalog_overview", json!({}));
    assert_query_denied(&client.reply(7));
    assert_pure(&mut client, 8);
    client.input.take();
    assert!(client.wait().success());
    life.drain(deadline()).unwrap();
    assert!(store.disable(deadline()).unwrap());
    assert_eq!(store.observed_count(deadline()).unwrap(), 0);
    assert_eq!(f.jobs(), 0, "managed job receipts not retired");
}

#[test]
#[ignore = "requires Owner-authorized local Node, staged managed bundle"]
fn managed_catalog_actual_page_backpressure_revocation_stops_at_exact_byte() {
    blocked_page(false);
}

#[test]
#[ignore = "requires Owner-authorized local Node, staged managed bundle"]
fn managed_catalog_actual_host_disconnect_stops_at_exact_byte() {
    blocked_page(true);
}

fn blocked_page(host_disconnect: bool) {
    let f = Fixture::new();
    let (_lock, mut life, _db) = f.writer();
    let store = setup(&f);
    let image = VerifiedImage::pin(&std::env::current_exe().unwrap()).unwrap();
    let mut server = Server::bind().unwrap();
    store
        .test_grant_active(server.name().to_owned(), deadline())
        .unwrap();
    let mut client = Client::new(&f);
    client.init();
    client.call(
        3,
        "catalog_query",
        json!({"generation":7,"mode":"page","offset":0,"limit":50}),
    );
    let mut control = server.accept(&image, deadline()).unwrap();
    authorize_one(&mut control, &mut life, &image);
    let full_page = client.reply(3);
    assert_eq!(
        full_page["result"]["structuredContent"]["records"]
            .as_array()
            .unwrap()
            .len(),
        50
    );
    assert_eq!(full_page["result"]["structuredContent"]["generation"], 7);
    let serialized_page = serde_json::to_vec(&full_page).unwrap().len();
    assert!(
        serialized_page > 65536,
        "positive page must exceed measured default stdio capacity; got {serialized_page}"
    );
    // Same query now withhold the client reader. This gives a separate
    // positive, actual Node/Worker/SQLite transaction as the page oracle.
    client.call(
        4,
        "catalog_query",
        json!({"generation":7,"mode":"page","offset":0,"limit":50}),
    );
    authorize_one(&mut control, &mut life, &image);
    let end = deadline();
    let mut stable_since = Instant::now();
    let mut old = 0;
    let boundary = loop {
        let n = client.available().expect("live client stdout");
        if n != old {
            old = n;
            stable_since = Instant::now();
        }
        if n > 0 && stable_since.elapsed() >= Duration::from_millis(100) {
            break n;
        }
        assert!(Instant::now() < end, "no actual bytes under backpressure");
        thread::sleep(Duration::from_millis(5));
    };
    // Confirm it is an actual partial page, not a test observer's queued
    // result. The final no-new-byte assertion is made before consuming it.
    assert!(
        boundary < serialized_page,
        "backpressure prerequisite: actual buffered {boundary}, full serialized {serialized_page}"
    );
    f.assert_reader_locks_released();
    assert_eq!(
        f.jobs(),
        1,
        "only the managed Node job may remain during client backpressure"
    );
    let started = Instant::now();
    if host_disconnect {
        // No change to state epoch: the genuine native host channel itself
        // is the independent final-delivery authority in this case.
        drop(control);
    } else {
        store.test_revoke_catalog(deadline()).unwrap();
    }
    assert_eq!(client.available(), Some(boundary));
    client.pull();
    assert_eq!(client.pending.len(), boundary);
    assert!(
        !client.pending.contains(&b'\n'),
        "positive response unexpectedly fit entire pipe"
    );
    let status = client.wait();
    assert!(
        !status.success(),
        "partial old frame must retire connection"
    );
    let mut rest = Vec::new();
    client.out.read_to_end(&mut rest).unwrap();
    assert!(rest.is_empty(), "old epoch produced late client bytes");
    assert!(store.snapshot(deadline()).unwrap().enabled);
    println!(
        "managed active blocked-pipe hostDisconnect={host_disconnect}, full serialized body={serialized_page}, exact prefix={boundary}, late bytes=0, elapsedMs={}",
        started.elapsed().as_millis()
    );
    life.drain(deadline()).unwrap();
    let mut new = Client::new(&f);
    new.init();
    assert_pure(&mut new, 4);
    new.call(5, "catalog_overview", json!({}));
    assert_query_denied(&new.reply(5));
    new.input.take();
    assert!(new.wait().success());
    assert!(store.disable(deadline()).unwrap());
    assert_eq!(store.observed_count(deadline()).unwrap(), 0);
    assert_eq!(f.jobs(), 0, "managed job receipts not retired");
}

#[test]
#[ignore = "requires Owner-authorized local Node, staged managed bundle"]
fn managed_unknown_active_host_and_client_envelope_never_grant_read() {
    let f = Fixture::new();
    let (_lock, mut life, _db) = f.writer();
    let denied_before = f.source_receipt();
    let store = setup(&f);
    // The real v6 writer has WAL and SHM and retains its kernel lock. Merely
    // having these files / valid data / apparently local owner is not a grant.
    assert!(f.catalog().join("catalog.sqlite3-wal").is_file());
    assert!(f.catalog().join("catalog.sqlite3-shm").is_file());
    let mut client = Client::new(&f);
    client.init();
    client.call(3, "catalog_overview", json!({}));
    assert_query_denied(&client.reply(3));
    client.call(
        4,
        "catalog_query",
        json!({"generation":7,"mode":"lookup","partKeys":["test:R1"],
        "profile":f.catalog(),"sql":"SELECT 1"}),
    );
    assert_query_denied(&client.reply(4));
    // An internal-looking client frame remains untrusted MCP input, never a
    // native sideband message. Keep the value deliberately harmless.
    client.send(json!({"kind":"catalog-read","requestId":1,"rpcId":5,
        "request":{"mode":"summary"},"remainingMs":1000}));
    // A known real pure call after the malformed message is an independent
    // transport liveness check; no internal result may have leaked first.
    assert_pure(&mut client, 6);
    client.call(7, "catalog_overview", json!({}));
    assert_query_denied(&client.reply(7));
    assert_eq!(f.source_receipt(), denied_before);
    client.input.take();
    assert!(client.wait().success());
    life.drain(deadline()).unwrap();
    assert!(store.disable(deadline()).unwrap());
    assert_eq!(store.observed_count(deadline()).unwrap(), 0);
    assert_eq!(f.jobs(), 0, "managed job receipts not retired");
}

#[test]
#[ignore = "requires Owner-authorized local Node, staged managed bundle"]
fn managed_catalog_revoke_before_reader_admission_never_returns_old_result() {
    let f = Fixture::new();
    let (_lock, mut life, _db) = f.writer();
    let store = setup(&f);
    let image = VerifiedImage::pin(&std::env::current_exe().unwrap()).unwrap();
    let mut server = Server::bind().unwrap();
    store
        .test_grant_active(server.name().to_owned(), deadline())
        .unwrap();
    let mut client = Client::new(&f);
    client.init();
    client.call(3, "catalog_overview", json!({}));
    let mut control = server.accept(&image, deadline()).unwrap();
    let request: super::managed_active::ControlRequest = control.receive(deadline()).unwrap();
    assert!(request.request_id > 0);
    // The real native request reached its authenticated host, but the host
    // has not issued a reader's pipe/lease; no SQLite query can have started.
    // Remove the Catalog grant while the broker is waiting. Dropping our
    // owned host channel also prevents it from issuing a late offer.
    store.test_revoke_catalog(deadline()).unwrap();
    drop(control);
    assert_query_denied(&client.reply(3));
    assert_pure(&mut client, 4);
    client.input.take();
    assert!(client.wait().success());
    life.drain(deadline()).unwrap();
    assert!(store.disable(deadline()).unwrap());
    assert_eq!(store.observed_count(deadline()).unwrap(), 0);
    assert_eq!(f.jobs(), 0, "managed job receipts not retired");
}

#[test]
#[ignore = "requires Owner-authorized local Node, staged managed bundle"]
fn two_managed_sessions_share_one_generation_and_revoke_independently() {
    let f = Fixture::new();
    let (_lock, mut life, db) = f.writer();
    let store = setup(&f);
    let image = VerifiedImage::pin(&std::env::current_exe().unwrap()).unwrap();
    let mut first_server = Server::bind().unwrap();
    let mut second_server = Server::bind().unwrap();
    store
        .test_grant_active_many(
            vec![
                first_server.name().to_owned(),
                second_server.name().to_owned(),
            ],
            deadline(),
        )
        .unwrap();
    let mut a = Client::new_slot(&f, 0);
    let mut b = Client::new_slot(&f, 1);
    a.init();
    b.init();
    assert_eq!(store.observed_count(deadline()).unwrap(), 2);
    a.call(
        3,
        "catalog_query",
        json!({"generation":7,"mode":"page","offset":0,"limit":50}),
    );
    b.call(
        3,
        "catalog_query",
        json!({"generation":7,"mode":"lookup","partKeys":["test:R1"]}),
    );
    let mut ac = first_server.accept(&image, deadline()).unwrap();
    let mut bc = second_server.accept(&image, deadline()).unwrap();
    // Both actual managed sessions have authenticated their separate host
    // control channels before either is offered a reader permit.
    use super::managed_active::{ControlOffer, ControlRequest};
    let ar: ControlRequest = ac.receive(deadline()).unwrap();
    let br: ControlRequest = bc.receive(deadline()).unwrap();
    let mut ap = Server::bind().unwrap();
    let mut bp = Server::bind().unwrap();
    ac.send(
        &ControlOffer {
            request_id: ar.request_id,
            pipe: ap.name().to_owned(),
        },
        deadline(),
    )
    .unwrap();
    bc.send(
        &ControlOffer {
            request_id: br.request_id,
            pipe: bp.name().to_owned(),
        },
        deadline(),
    )
    .unwrap();
    // Both actual native reader jobs connect before either receives a grant.
    let ach = ap.accept(&image, deadline()).unwrap();
    let bch = bp.accept(&image, deadline()).unwrap();
    assert_ne!(ach.peer().process_identity(), bch.peer().process_identity());
    life.authorize(ach, deadline()).unwrap();
    life.authorize(bch, deadline()).unwrap();
    let b_positive = b.reply(3);
    let facts = &b_positive["result"]["structuredContent"];
    assert_eq!(facts["generation"], 7, "{b_positive}");
    assert_eq!(facts["records"][0]["record"]["specs"]["resistanceOhm"], 10);
    // B received generation 7 while A has not been consuming its actual
    // client pipe. An ordinary commit then advances the writer to generation 8.
    let end = deadline();
    let mut old = 0;
    let mut stable_since = Instant::now();
    let boundary = loop {
        let n = a.available().expect("actual live client pipe");
        if n != old {
            old = n;
            stable_since = Instant::now();
        }
        if n > 0 && stable_since.elapsed() >= Duration::from_millis(100) {
            break n;
        }
        assert!(
            Instant::now() < end,
            "first client did not reach real output backpressure"
        );
        thread::sleep(Duration::from_millis(5));
    };
    db.execute("UPDATE catalog_state SET generation=8", [])
        .unwrap();
    f.assert_reader_locks_released();
    assert_eq!(
        f.jobs(),
        2,
        "only the two Node jobs may remain at client delivery"
    );
    // Ordinary commit is not a source revocation. Drain A now: all delivered
    // records must remain in its original generation 7, never a mixture.
    let prior = a.reply(3);
    assert_eq!(
        prior["result"]["structuredContent"]["generation"], 7,
        "{prior}"
    );
    let old_records = prior["result"]["structuredContent"]["records"]
        .as_array()
        .unwrap();
    assert_eq!(old_records.len(), 50);
    assert!(old_records.iter().all(|record| record["generation"] == 7));
    let prior_len = serde_json::to_vec(&prior).unwrap().len();
    assert!(
        prior_len > boundary,
        "old page must actually block: full body={prior_len}, buffered={boundary}"
    );
    println!("ordinary gen7 fully delivered after gen8 commit, body={prior_len}, initial buffered={boundary}");
    a.call(
        4,
        "catalog_query",
        json!({"generation":8,"mode":"page","offset":0,"limit":50}),
    );
    authorize_one(&mut ac, &mut life, &image);
    let end = deadline();
    let mut old = 0;
    let mut stable_since = Instant::now();
    let boundary = loop {
        let n = a.available().expect("actual second blocked client pipe");
        if n != old {
            old = n;
            stable_since = Instant::now();
        }
        if n > 0 && stable_since.elapsed() >= Duration::from_millis(100) {
            break n;
        }
        assert!(Instant::now() < end);
        thread::sleep(Duration::from_millis(5));
    };
    f.assert_reader_locks_released();
    assert_eq!(f.jobs(), 2);
    // A's new generation 8 page is now under explicit Catalog revocation.
    // Unlike the ordinary update, it may not deliver another byte.
    store.test_revoke_catalog(deadline()).unwrap();
    assert_eq!(a.available(), Some(boundary));
    a.pull();
    assert_eq!(a.pending.len(), boundary);
    assert!(!a.pending.contains(&b'\n'));
    assert!(!a.wait().success());
    let mut late = Vec::new();
    a.out.read_to_end(&mut late).unwrap();
    assert!(late.is_empty());
    // B had no partial frame, so its pure service remains available with the
    // same original service epoch. Catalog authority is revoked for both.
    assert_pure(&mut b, 4);
    b.call(5, "catalog_overview", json!({}));
    assert_query_denied(&b.reply(5));
    b.input.take();
    assert!(b.wait().success());
    life.drain(deadline()).unwrap();
    assert!(store.disable(deadline()).unwrap());
    assert_eq!(store.observed_count(deadline()).unwrap(), 0);
    assert_eq!(f.jobs(), 0, "managed job receipts not retired");
    println!("two distinct managed reader jobs reached host; same gen=7 and coherent old response allowed after writer gen=8; revoked gen=8 partial bytes={boundary}, late bytes=0");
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
        let (_lock, mut life, _db) = f.writer();
        let store = setup(&f);
        let image = VerifiedImage::pin(&std::env::current_exe().unwrap()).unwrap();
        let mut server = Server::bind().unwrap();
        store
            .test_grant_active(server.name().to_owned(), deadline())
            .unwrap();
        let mut client = Client::new(&f);
        client.init();
        // First validate this actual controlled path in its ordinary state.
        client.call(3, "catalog_overview", json!({}));
        let mut control = server.accept(&image, deadline()).unwrap();
        authorize_one(&mut control, &mut life, &image);
        assert_eq!(
            client.reply(3)["result"]["structuredContent"]["generation"],
            7,
            "{phase}"
        );
        let before = f.source_receipt();

        fs::write(f.0.join(format!("pause-{phase}")), b"pause").unwrap();
        client.call(4, "catalog_overview", json!({}));
        authorize_one(&mut control, &mut life, &image);
        wait_file(&f.0.join(format!("reached-{phase}")));
        // The marker is reached inside the real controlled execution path,
        // prior to final client egress. Verify independent OS observations.
        assert_eq!(
            client.available(),
            Some(0),
            "{phase}: premature client bytes"
        );
        if phase == "snapshot" {
            let maintenance = File::open(f.catalog().join("catalog-lifecycle.lock")).unwrap();
            assert_eq!(
                maintenance.try_lock_exclusive().unwrap_err().raw_os_error(),
                Some(33)
            );
            assert_eq!(
                f.jobs(),
                2,
                "reader and managed Node jobs must both exist in snapshot"
            );
        } else {
            f.assert_reader_locks_released();
            if phase != "read-closed" {
                assert_eq!(
                    f.jobs(),
                    1,
                    "read child must have retired before broker/serialized response"
                );
            }
        }
        let started = Instant::now();
        store.test_revoke_catalog(deadline()).unwrap();
        fs::write(f.0.join(format!("continue-{phase}")), b"continue").unwrap();
        let denial = client.reply(4);
        assert_query_denied(&denial);
        assert!(
            denial.to_string().contains("cancelled")
                || denial.to_string().contains("managed-stale"),
            "{phase}: expected explicit revocation/cancellation, got {denial}"
        );
        if phase == "post-read-done" {
            // Native broker increments its private token per actual client
            // frame: initialize (1), initialized notification (2), list (3),
            // positive summary (4), then revoked call (5). Token 5 is not
            // that request's externally chosen RPC ID 4.
            let receipt = f.0.join("revoke-sent");
            wait_file(&receipt);
            assert_eq!(fs::read_to_string(receipt).unwrap(), "5");
            println!("managed actual post-read revoke operationToken=5, private Node stdin write+flush accepted");
        }
        assert_pure(&mut client, 5);
        f.assert_reader_locks_released();
        assert_eq!(
            f.jobs(),
            1,
            "{phase}: reader job not fully retired; pure Node still running"
        );
        assert_eq!(
            f.source_receipt(),
            before,
            "{phase}: original main/WAL changed"
        );
        client.input.take();
        assert!(client.wait().success());
        life.drain(deadline()).unwrap();
        assert!(store.disable(deadline()).unwrap());
        assert_eq!(store.observed_count(deadline()).unwrap(), 0);
        assert_eq!(f.jobs(), 0);
        println!("managed actual phase={phase}, deny before first byte, no reader residue, pure service survived, elapsedMs={}",started.elapsed().as_millis());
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
fn managed_master_disable_during_active_snapshot_drains_native_reader_and_old_result() {
    let f = Fixture::new();
    let (_lock, mut life, _db) = f.writer();
    let store = setup(&f);
    let image = VerifiedImage::pin(&std::env::current_exe().unwrap()).unwrap();
    let mut server = Server::bind().unwrap();
    store
        .test_grant_active(server.name().to_owned(), deadline())
        .unwrap();
    let mut client = Client::new(&f);
    client.init();
    client.call(3, "catalog_overview", json!({}));
    let mut control = server.accept(&image, deadline()).unwrap();
    authorize_one(&mut control, &mut life, &image);
    assert_eq!(
        client.reply(3)["result"]["structuredContent"]["generation"],
        7
    );
    let before = f.source_receipt();
    fs::write(f.0.join("pause-snapshot"), b"pause").unwrap();
    client.call(4, "catalog_overview", json!({}));
    authorize_one(&mut control, &mut life, &image);
    wait_file(&f.0.join("reached-snapshot"));
    let maintenance = File::open(f.catalog().join("catalog-lifecycle.lock")).unwrap();
    assert_eq!(
        maintenance.try_lock_exclusive().unwrap_err().raw_os_error(),
        Some(33)
    );
    assert_eq!(
        f.jobs(),
        2,
        "actual managed Node plus native reader in active snapshot"
    );
    assert_eq!(client.available(), Some(0));
    // Distinct master-service disable, not only Catalog epoch revocation.
    // Do not release the paused reader via the fixture hook: the real owned
    // job cancellation/retirement must drain it and the Node on its own.
    let started = Instant::now();
    let drain_deadline = started + Duration::from_secs(3);
    assert!(
        store.disable(drain_deadline).unwrap(),
        "master disable did not prove drain"
    );
    let elapsed = started.elapsed();
    assert!(elapsed <= Duration::from_secs(3));
    assert!(!store.snapshot(deadline()).unwrap().enabled);
    assert_eq!(store.observed_count(deadline()).unwrap(), 0);
    assert_eq!(
        f.jobs(),
        0,
        "master disable must prove both owned jobs retired"
    );
    f.assert_reader_locks_released();
    assert!(!client.wait().success());
    let mut tail = Vec::new();
    client.out.read_to_end(&mut tail).unwrap();
    assert!(
        tail.is_empty(),
        "master-disabled request delivered client bytes"
    );
    assert!(client.pending.is_empty());
    assert_eq!(f.source_receipt(), before);
    life.drain(deadline()).unwrap();

    // Explicitly re-enable only the master using the same local runtime.
    // The old Catalog grant is not carried across this service epoch.
    let anchor = fs::read(f.install().join("mcp/manifest.json")).unwrap();
    let rt = runtime::VerifiedRuntime::test_resolve(&f.install(), &f.node(), &anchor).unwrap();
    store
        .enable_checked(&f.node(), deadline(), || {
            rt.self_check(deadline()).map(|_| ()).map_err(|code| {
                crate::catalog_format::CatalogError::new(code, "synthetic runtime failed")
            })
        })
        .unwrap();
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
    assert!(store.disable(deadline()).unwrap());
    assert_eq!(store.observed_count(deadline()).unwrap(), 0);
    assert_eq!(f.jobs(), 0);
    println!("actual master disable during pinned snapshot: elapsedMs={}, old client bytes=0, both Node/reader jobs and leases retired, new pure service with Catalog off",elapsed.as_millis());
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
    client_a.call(4, "catalog_overview", json!({}));
    let denied_off = client_a.reply(4);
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

    // Disable Catalog sharing only: host reclaims exclusive catalog-lifecycle.lock,
    // all 4 reader slots are free, catalog queries fail immediately, pure tools keep working.
    host.disable_active_catalog_sharing(&controller).unwrap();
    assert!(host.active_catalog_pipe().is_none());
    let maintenance = File::open(f.catalog().join("catalog-lifecycle.lock")).unwrap();
    assert_eq!(
        FileExt::try_lock_shared(&maintenance)
            .unwrap_err()
            .raw_os_error(),
        Some(33)
    );
    drop(maintenance);
    for slot in 0..4 {
        let lock = File::open(f.catalog().join(format!("catalog-reader-{slot}.lock"))).unwrap();
        lock.try_lock_exclusive()
            .expect("reader slot survived catalog sharing disable");
        FileExt::unlock(&lock).unwrap();
    }

    client_a.call(6, "catalog_overview", json!({}));
    client_b.call(6, "catalog_overview", json!({}));
    assert_query_denied(&client_a.reply(6));
    assert_query_denied(&client_b.reply(6));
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
    f.assert_reader_locks_released();
    assert!(!f.catalog().join("catalog.sqlite3-wal").exists());
    assert!(!f.catalog().join("catalog.sqlite3-shm").exists());
    let final_disable = controller.disable();
    assert_eq!(final_disable.state, "disabled");
    assert_eq!(f.jobs(), 0);
}
