//! Windows compatibility and Host ownership tests using fresh synthetic profiles only.
use super::*;
use std::{
    path::{Path, PathBuf},
    process::{Child, Command},
    time::{Duration, Instant},
};
const CHILD: &str = "DERATE_ISOLATED_LIFECYCLE_TEST";
const MODE: &str = "DERATE_ISOLATED_LIFECYCLE_MODE";
const H: &str = "desktop::catalog::host::lifecycle_tests::host_child";
const LEGACY: [&str; 5] = [
    "catalog-lifecycle.lock",
    "catalog-reader-0.lock",
    "catalog-reader-1.lock",
    "catalog-reader-2.lock",
    "catalog-reader-3.lock",
];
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
    fn catalog(&self) -> PathBuf {
        self.root.join("catalog")
    }
    fn target(&self) -> PathBuf {
        self.catalog().join("catalog.sqlite3")
    }
    fn assert_no_legacy(&self) {
        for name in LEGACY {
            assert!(
                !self.catalog().join(name).exists(),
                "{name} unexpectedly created"
            );
        }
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
impl Owned {
    fn wait(&mut self) -> std::process::ExitStatus {
        let end = deadline();
        loop {
            if let Some(status) = self.0.try_wait().unwrap() {
                return status;
            }
            assert!(Instant::now() < end, "owned Host child did not exit");
            std::thread::yield_now();
        }
    }
}
impl Drop for Owned {
    fn drop(&mut self) {
        if self.0.try_wait().ok().flatten().is_none() {
            let _ = self.0.kill();
            let _ = self.0.wait();
        }
    }
}
fn child(f: &Fixture, mode: &str) -> Owned {
    Owned(
        Command::new(std::env::current_exe().unwrap())
            .args(["--exact", H, "--nocapture"])
            .env(CHILD, f.id.to_string())
            .env(MODE, mode)
            .spawn()
            .unwrap(),
    )
}
fn wait_file(path: &Path) {
    let end = deadline();
    while !path.exists() {
        assert!(Instant::now() < end, "controlled Host not ready");
        std::thread::yield_now();
    }
}
fn host(f: &Fixture) -> Host {
    let (root, profile_lock, local) = open_profile(&f.root, now()).unwrap();
    Host {
        root,
        profile_lock: Mutex::new(Some(profile_lock)),
        #[cfg(not(feature = "workbench-validation"))]
        active_bridge: Mutex::new(None),
        #[cfg(not(feature = "workbench-validation"))]
        sharing_op: Mutex::new(()),
        #[cfg(not(feature = "workbench-validation"))]
        sharing_controller: Mutex::new(None),
        closing: AtomicBool::new(false),
        closed: AtomicBool::new(false),
        draining: AtomicBool::new(false),
        local,
        files: Mutex::new(FileGrants::default()),
        jobs: Mutex::new(HashMap::new()),
        dialog: AtomicBool::new(false),
    }
}
fn close_profile(f: &Fixture) {
    let (_, lock, local) = open_profile(&f.root, now()).unwrap();
    local.database.close_until(deadline()).unwrap();
    drop(local);
    drop(lock);
}
fn receipt(f: &Fixture) -> (super::super::catalog_schema::GroupSnapshot, Vec<u8>) {
    (
        super::super::catalog_schema::GroupSnapshot::capture(&f.target()).unwrap(),
        std::fs::read(f.target()).unwrap(),
    )
}

#[test]
fn host_child() {
    let Ok(raw) = std::env::var(CHILD) else {
        return;
    };
    let id = uuid::Uuid::parse_str(&raw).unwrap();
    let root = path(id);
    assert!(root.is_dir());
    let mode = std::env::var(MODE).unwrap();
    if mode == "second" {
        assert!(open_profile(&root, now())
            .err()
            .unwrap()
            .starts_with("catalog-profile-in-use"));
        return;
    }
    assert_eq!(mode, "owner");
    // The parent exclusively owns and removes the fixture.
    let f = std::mem::ManuallyDrop::new(Fixture { id, root });
    let owner = host(&f);
    owner.local.database.enable_validation_wal().unwrap();
    owner.local.database.verify_integrity().unwrap();
    std::fs::write(f.root.join("host-ready"), b"ready").unwrap();
    let end = Instant::now() + Duration::from_secs(20);
    while Instant::now() < end {
        std::thread::park_timeout(Duration::from_millis(20));
    }
}

#[test]
fn only_host_owns_new_profile_and_drain_retry_allows_clean_reentry() {
    let f = Fixture::new();
    let host = host(&f);
    f.assert_no_legacy();
    let mut second = child(&f, "second");
    assert!(second.wait().success());
    assert_eq!(
        super::super::catalog_readonly::summary_profile(&f.root)
            .unwrap_err()
            .code,
        "catalog-profile-in-use"
    );
    let admitted = host.admit_local().unwrap();
    let early = Instant::now() + Duration::from_millis(100);
    assert!(host.drain(early).is_err());
    assert!(
        host.admit_local().is_err(),
        "draining Host accepted new work"
    );
    assert_eq!(
        super::super::catalog_readonly::summary_profile(&f.root)
            .unwrap_err()
            .code,
        "catalog-profile-in-use"
    );
    drop(admitted);
    host.drain(deadline()).unwrap();
    f.assert_no_legacy();
    assert_eq!(
        super::super::catalog_readonly::summary_profile(&f.root).unwrap()["generation"],
        1
    );
    close_profile(&f);
}

#[test]
fn dead_host_reentry_requires_legal_reopen_but_no_external_reader_lease() {
    let f = Fixture::new();
    let mut owner = child(&f, "owner");
    wait_file(&f.root.join("host-ready"));
    f.assert_no_legacy();
    assert_eq!(
        super::super::catalog_readonly::summary_profile(&f.root)
            .unwrap_err()
            .code,
        "catalog-profile-in-use"
    );
    owner.0.kill().unwrap();
    owner.0.wait().unwrap();
    let (_, lock, local) = open_profile(&f.root, now()).unwrap();
    local.database.verify_integrity().unwrap();
    assert_eq!(local.database.generation().unwrap(), 1);
    local.database.close_until(deadline()).unwrap();
    drop(local);
    drop(lock);
    f.assert_no_legacy();
    assert_eq!(
        super::super::catalog_readonly::summary_profile(&f.root).unwrap()["generation"],
        1
    );
}

#[test]
fn complete_legacy_group_waits_for_real_old_reader_lock_and_preserves_files() {
    let f = Fixture::new();
    close_profile(&f);
    for name in LEGACY {
        std::fs::write(f.catalog().join(name), b"").unwrap();
    }
    let before = receipt(&f);
    let old = OpenOptions::new()
        .read(true)
        .write(true)
        .open(f.catalog().join(LEGACY[1]))
        .unwrap();
    old.try_lock_exclusive().unwrap();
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
    assert_eq!(receipt(&f), before);
    FileExt::unlock(&old).unwrap();
    drop(old);
    assert_eq!(
        super::super::catalog_readonly::summary_profile(&f.root).unwrap()["generation"],
        1
    );
    let (root, lock, local) = open_profile(&f.root, now()).unwrap();
    for name in LEGACY {
        let probe = File::open(root.join(name)).unwrap();
        assert!(
            probe.try_lock_exclusive().is_err(),
            "Host failed to retain {name}"
        );
    }
    local.database.close_until(deadline()).unwrap();
    drop(local);
    drop(lock);
    for name in LEGACY {
        assert_eq!(std::fs::metadata(root.join(name)).unwrap().len(), 0);
    }
    assert_eq!(
        super::super::catalog_readonly::summary_profile(&f.root).unwrap()["generation"],
        1
    );
}

#[test]
fn existing_partial_lock_assets_fail_before_database_open_without_creation() {
    let f = Fixture::new();
    close_profile(&f);
    f.assert_no_legacy();
    std::fs::write(f.catalog().join(LEGACY[0]), b"").unwrap();
    let before = receipt(&f);
    assert!(open_profile(&f.root, now()).is_err());
    assert!(super::super::catalog_readonly::summary_profile(&f.root).is_err());
    assert_eq!(receipt(&f), before);
    for name in &LEGACY[1..] {
        assert!(!f.catalog().join(name).exists());
    }
}
