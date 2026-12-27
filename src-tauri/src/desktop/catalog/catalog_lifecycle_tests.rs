//! Native subprocess lifecycle tests. All roots are fresh UUIDs in OS temp.
use super::super::{
    catalog_lifecycle::ReadLease,
    catalog_permit_transport::{Channel, Server, VerifiedImage},
};
use super::*;
use std::{
    path::{Path, PathBuf},
    process::{Child, Command},
    time::{Duration, Instant},
};
const CHILD: &str = "DERATE_ISOLATED_LIFECYCLE_TEST";
const PIPE: &str = "DERATE_ISOLATED_LIFECYCLE_PIPE";
const MODE: &str = "DERATE_ISOLATED_LIFECYCLE_MODE";
const N: &str = "desktop::catalog::host::lifecycle_tests::reader_child";
const H: &str = "desktop::catalog::host::lifecycle_tests::host_child";
fn deadline() -> Instant {
    Instant::now() + Duration::from_secs(8)
}
fn now() -> Duration {
    Duration::from_secs(1_800_000_000)
}
fn path(id: uuid::Uuid) -> PathBuf {
    std::env::temp_dir().join(format!("derate-lifecycle-test-{id}"))
}
struct Fixture {
    id: uuid::Uuid,
    root: PathBuf,
}
impl Fixture {
    fn new() -> Self {
        let id = uuid::Uuid::new_v4();
        let root = path(id);
        std::fs::create_dir(&root).unwrap();
        Self { id, root }
    }
}
impl Drop for Fixture {
    fn drop(&mut self) {
        let Ok(temp) = std::env::temp_dir().canonicalize() else {
            return;
        };
        let Ok(resolved) = self.root.canonicalize() else {
            return;
        };
        let Ok(meta) = std::fs::symlink_metadata(&self.root) else {
            return;
        };
        if self.root == path(self.id)
            && resolved.parent() == Some(temp.as_path())
            && meta.is_dir()
            && !super::super::catalog_schema::reparse(&meta)
        {
            let _ = std::fs::remove_dir_all(&resolved);
        }
    }
}
struct Owned(Child);
impl Drop for Owned {
    fn drop(&mut self) {
        if self.0.try_wait().ok().flatten().is_none() {
            let _ = self.0.kill();
            let _ = self.0.wait();
        }
    }
}
fn child(f: &Fixture, test: &str, pipe: &str, mode: &str) -> Owned {
    Owned(
        Command::new(std::env::current_exe().unwrap())
            .args(["--exact", test, "--nocapture"])
            .env(CHILD, f.id.to_string())
            .env(PIPE, pipe)
            .env(MODE, mode)
            .spawn()
            .unwrap(),
    )
}
fn wait_file(path: &Path) {
    let end = deadline();
    while !path.exists() {
        assert!(Instant::now() < end, "controlled fixture timed out");
        std::thread::sleep(Duration::from_millis(10));
    }
}
fn host(f: &Fixture) -> Host {
    let (root, profile_lock, local) = open_profile_inner(&f.root, now(), true).unwrap();
    local.database.enable_validation_wal().unwrap();
    local.database.verify_integrity().unwrap();
    for suffix in ["-wal", "-shm"] {
        assert!(super::super::catalog_schema::plain_file_exists(
            &super::super::catalog_schema::sidecar(&root.join("catalog.sqlite3"), suffix)
        )
        .unwrap());
    }
    let mut host = Host {
        root,
        profile_lock: Mutex::new(Some(profile_lock)),
        #[cfg(all(windows, not(feature = "workbench-validation")))]
        active_bridge: Mutex::new(None),
        #[cfg(all(windows, not(feature = "workbench-validation")))]
        sharing_op: Mutex::new(()),
        closing: AtomicBool::new(false),
        closed: AtomicBool::new(false),
        draining: AtomicBool::new(false),
        local,
        files: Mutex::new(FileGrants::default()),
        jobs: Mutex::new(HashMap::new()),
        dialog: AtomicBool::new(false),
    };
    host.profile_lock
        .get_mut()
        .unwrap()
        .as_mut()
        .unwrap()
        .lifecycle
        .as_mut()
        .unwrap()
        .publish()
        .unwrap();
    host
}
fn authorize(host: &Host, server: &mut Server) -> CatalogResult<()> {
    let end = deadline();
    let image = VerifiedImage::pin(&std::env::current_exe().unwrap())?;
    let channel = server.accept(&image, end)?;
    host.profile_lock
        .lock()
        .unwrap()
        .as_mut()
        .unwrap()
        .lifecycle
        .as_mut()
        .unwrap()
        .authorize(channel, end)
}
#[test]
fn reader_child() {
    let Ok(raw) = std::env::var(CHILD) else {
        return;
    };
    let id = uuid::Uuid::parse_str(&raw).unwrap();
    let root = path(id);
    let mode = std::env::var(MODE).unwrap();
    assert!(["no-lock", "excess", "0", "1", "2", "3", "replacement"].contains(&mode.as_str()));
    let image = VerifiedImage::pin(&std::env::current_exe().unwrap()).unwrap();
    let end = deadline();
    let mut channel = Channel::connect(&std::env::var(PIPE).unwrap(), &image, end).unwrap();
    if mode == "no-lock" {
        let offer: serde_json::Value = channel.receive(end).unwrap();
        channel
            .send(
                &json!({"session":offer["session"],"nonce":offer["nonce"],"slot":0}),
                end,
            )
            .unwrap();
        assert!(channel.receive::<serde_json::Value>(end).is_err());
        return;
    }
    let result = ReadLease::acquire(&root.join("catalog"), channel, end);
    if mode == "excess" {
        assert!(result.is_err());
        return;
    }
    let lease = result.unwrap();
    assert!(lease.is_live());
    std::fs::write(root.join(format!("ready-{mode}")), b"ready").unwrap();
    let end = Instant::now() + Duration::from_secs(20);
    while !root.join("release").exists() && !root.join(format!("release-{mode}")).exists() {
        if !lease.is_live() {
            let _ = std::fs::write(root.join(format!("revoked-{mode}")), b"revoked");
        }
        assert!(Instant::now() < end, "synthetic hold exceeded deadline");
        std::thread::sleep(Duration::from_millis(10));
    }
    drop(lease);
}
#[test]
fn only_authenticated_reader_processes_hold_four_leases_and_drain() {
    let f = Fixture::new();
    let host = host(&f);
    assert!(open_profile(&f.root, now())
        .err()
        .unwrap()
        .starts_with("catalog-profile-in-use"));
    assert!(std::fs::rename(
        host.root.join("catalog-host.lock"),
        host.root.join("test-lock-rename-denied")
    )
    .is_err());
    assert!(super::super::catalog_readonly::summary_profile(&f.root).is_err());
    let mut competing = child(&f, H, "", "second");
    assert!(competing.0.wait().unwrap().success());
    let mut forged = Server::bind().unwrap();
    let mut bad = child(&f, N, forged.name(), "no-lock");
    assert!(authorize(&host, &mut forged).is_err());
    assert!(bad.0.wait().unwrap().success());
    let foreign = Fixture::new();
    let foreign_host = self::host(&foreign);
    let mut cross = Server::bind().unwrap();
    let mut wrong = child(&foreign, N, cross.name(), "excess");
    assert!(authorize(&host, &mut cross).is_err());
    assert!(wrong.0.wait().unwrap().success());
    foreign_host
        .drain(Instant::now() + Duration::from_secs(3))
        .unwrap();
    let mut readers = Vec::new();
    for n in 0..4 {
        let mut server = Server::bind().unwrap();
        let mode = n.to_string();
        let reader = child(&f, N, server.name(), &mode);
        authorize(&host, &mut server).unwrap();
        wait_file(&f.root.join(format!("ready-{mode}")));
        readers.push(reader);
        if n == 0 {
            let mut stolen = Server::bind().unwrap();
            let mut bad = child(&f, N, stolen.name(), "no-lock");
            assert!(authorize(&host, &mut stolen).is_err());
            assert!(bad.0.wait().unwrap().success());
        }
    }
    let mut server = Server::bind().unwrap();
    let mut excess = child(&f, N, server.name(), "excess");
    assert!(authorize(&host, &mut server).is_err());
    assert!(excess.0.wait().unwrap().success());
    std::fs::write(f.root.join("release-0"), b"release").unwrap();
    assert!(readers.remove(0).0.wait().unwrap().success());
    let mut replacement_server = Server::bind().unwrap();
    let replacement = child(&f, N, replacement_server.name(), "replacement");
    authorize(&host, &mut replacement_server).unwrap();
    wait_file(&f.root.join("ready-replacement"));
    readers.push(replacement);
    assert!(host
        .drain(Instant::now() + Duration::from_millis(100))
        .is_err());
    assert!(!host.closed.load(Ordering::Acquire));
    assert!(open_profile(&f.root, now()).is_err());
    for n in ["1", "2", "3", "replacement"] {
        wait_file(&f.root.join(format!("revoked-{n}")));
    }
    std::fs::write(f.root.join("release"), b"release").unwrap();
    for reader in &mut readers {
        assert!(reader.0.wait().unwrap().success());
    }
    host.drain(Instant::now() + Duration::from_secs(3)).unwrap();
    assert_eq!(
        super::super::catalog_readonly::summary_profile(&f.root).unwrap()["generation"],
        1
    );
}
#[test]
fn host_child() {
    let Ok(raw) = std::env::var(CHILD) else {
        return;
    };
    let id = uuid::Uuid::parse_str(&raw).unwrap();
    let root = path(id);
    let mode = std::env::var(MODE).unwrap();
    if mode == "second" {
        assert!(open_profile(&root, now())
            .err()
            .unwrap()
            .starts_with("catalog-profile-in-use"));
        return;
    }
    assert_eq!(mode, "owner");
    // Parent owns and removes the fixture; this controlled child never deletes it.
    let f = std::mem::ManuallyDrop::new(Fixture { id, root });
    let host = host(&f);
    let mut server = Server::bind().unwrap();
    std::fs::write(f.root.join("endpoint"), server.name()).unwrap();
    authorize(&host, &mut server).unwrap();
    std::fs::write(f.root.join("host-ready"), b"ready").unwrap();
    let end = Instant::now() + Duration::from_secs(20);
    while Instant::now() < end {
        std::thread::sleep(Duration::from_millis(20));
    }
}
#[test]
fn dead_host_revokes_peer_but_reentry_waits_for_real_reader_lock() {
    let f = Fixture::new();
    let mut owner = child(&f, H, "", "owner");
    wait_file(&f.root.join("endpoint"));
    let name = std::fs::read_to_string(f.root.join("endpoint")).unwrap();
    let image = VerifiedImage::pin(&std::env::current_exe().unwrap()).unwrap();
    let end = deadline();
    let channel = Channel::connect(&name, &image, end).unwrap();
    let lease = ReadLease::acquire(&f.root.join("catalog"), channel, end).unwrap();
    wait_file(&f.root.join("host-ready"));
    owner.0.kill().unwrap();
    owner.0.wait().unwrap();
    assert!(!lease.is_live());
    let target = f.root.join("catalog/catalog.sqlite3");
    let before = super::super::catalog_schema::GroupSnapshot::capture(&target).unwrap();
    assert!(open_profile(&f.root, now())
        .err()
        .unwrap()
        .starts_with("catalog-profile-in-use"));
    assert_eq!(
        super::super::catalog_readonly::summary_profile(&f.root)
            .unwrap_err()
            .code,
        "catalog-profile-in-use"
    );
    assert_eq!(
        before,
        super::super::catalog_schema::GroupSnapshot::capture(&target).unwrap()
    );
    drop(lease);
    let (_, lock, local) = open_profile(&f.root, now()).unwrap();
    local
        .database
        .close_until(Instant::now() + Duration::from_secs(3))
        .unwrap();
    drop(local);
    drop(lock);
    assert_eq!(
        super::super::catalog_readonly::summary_profile(&f.root).unwrap()["generation"],
        1
    );
}

#[test]
fn existing_partial_lock_assets_fail_before_database_open_without_creation() {
    let f = Fixture::new();
    let (root, lock, local) = open_profile(&f.root, now()).unwrap();
    local
        .database
        .close_until(Instant::now() + Duration::from_secs(3))
        .unwrap();
    drop(local);
    drop(lock);
    let target = root.join("catalog.sqlite3");
    let initial = std::fs::read(&target).unwrap();
    assert!(!root.join("catalog-lifecycle.lock").exists());
    std::fs::write(root.join("catalog-lifecycle.lock"), b"").unwrap();
    let before = super::super::catalog_schema::GroupSnapshot::capture(&target).unwrap();
    assert!(open_profile(&f.root, now()).is_err());
    assert!(super::super::catalog_readonly::summary_profile(&f.root).is_err());
    assert_eq!(
        before,
        super::super::catalog_schema::GroupSnapshot::capture(&target).unwrap()
    );
    assert_eq!(initial, std::fs::read(&target).unwrap());
    assert!(!root.join("catalog-reader-0.lock").exists());
}
