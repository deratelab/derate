//! Main-window-only Catalog and native file IPC. Native dialogs grant files; Catalog IPC never accepts a path or token for network access.
#[path = "catalog_local_host.rs"]
pub(crate) mod local_commands;
use super::catalog_local::LocalPipeline;
use super::error::{CatalogError, Result as CatalogResult};
use super::file_budget::{open_import_file, FileGrants};
use fs2::FileExt;
use serde_json::json;
use std::{
    collections::HashMap,
    fs::{File, OpenOptions},
    path::PathBuf,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
};
use tauri::{Emitter, Manager};

struct ProfileLock {
    #[cfg(windows)]
    _legacy_lifecycle: Option<super::catalog_lifecycle::Lifecycle>,
    _original: File,
    #[cfg(windows)]
    _path_guards: Option<Vec<File>>,
}
pub(crate) struct Host {
    root: PathBuf,
    profile_lock: Mutex<Option<ProfileLock>>,
    #[cfg(all(windows, not(feature = "workbench-validation")))]
    active_bridge: Mutex<Option<super::catalog_active_bridge::ActiveBridge>>,
    #[cfg(all(windows, not(feature = "workbench-validation")))]
    sharing_op: Mutex<()>,
    #[cfg(all(windows, not(feature = "workbench-validation")))]
    sharing_controller: Mutex<Option<super::super::managed_mcp::controller::Controller>>,
    pub(in crate::desktop) closing: AtomicBool,
    closed: AtomicBool,
    draining: AtomicBool,
    local: Arc<LocalPipeline>,
    pub(in crate::desktop) files: Mutex<FileGrants>,
    pub(in crate::desktop) jobs: Mutex<HashMap<String, Arc<AtomicBool>>>,
    dialog: AtomicBool,
}
pub(in crate::desktop) struct DialogGuard(Arc<Host>);
impl Drop for DialogGuard {
    fn drop(&mut self) {
        self.0.dialog.store(false, Ordering::SeqCst);
    }
}
pub(in crate::desktop) fn window_allowed(window: &tauri::WebviewWindow) -> Result<(), String> {
    allow_label(window.label()).map_err(|e| e.code)?;
    if window
        .try_state::<Arc<Host>>()
        .is_some_and(|host| host.closing.load(Ordering::Acquire))
    {
        return Err("database-unavailable".into());
    }
    Ok(())
}
fn allow_label(label: &str) -> CatalogResult<()> {
    if crate::desktop::is_main_window(label) {
        Ok(())
    } else {
        Err(CatalogError::new(
            "window-denied",
            "Only the main window may access local Catalog data",
        ))
    }
}
fn drain_lock<T>(
    mutex: &Mutex<T>,
    deadline: std::time::Instant,
) -> CatalogResult<std::sync::MutexGuard<'_, T>> {
    loop {
        if std::time::Instant::now() >= deadline {
            return Err(CatalogError::new(
                "database-unavailable",
                "Catalog drain timed out",
            ));
        }
        match mutex.try_lock() {
            Ok(guard) => return Ok(guard),
            Err(std::sync::TryLockError::WouldBlock) => {
                std::thread::sleep(std::time::Duration::from_millis(10))
            }
            Err(std::sync::TryLockError::Poisoned(_)) => {
                return Err(CatalogError::new(
                    "database-unavailable",
                    "Catalog drain lock poisoned",
                ))
            }
        }
    }
}
impl Host {
    pub(super) fn admit_local(&self) -> CatalogResult<Arc<LocalPipeline>> {
        if self.closing.load(Ordering::Acquire) {
            return Err(CatalogError::new(
                "database-unavailable",
                "Catalog is draining",
            ));
        }
        let local = self.local.clone();
        if self.closing.load(Ordering::Acquire) {
            return Err(CatalogError::new(
                "database-unavailable",
                "Catalog is draining",
            ));
        }
        Ok(local)
    }
    fn drain(&self, deadline: std::time::Instant) -> CatalogResult<()> {
        self.closing.store(true, Ordering::Release);
        #[cfg(all(windows, not(feature = "workbench-validation")))]
        {
            let _op = drain_lock(&self.sharing_op, deadline)?;
            self.stop_sharing_locked(deadline)?;
        }
        self.local.database.begin_close();
        drain_lock(&self.files, deadline)?.revoke_window(crate::desktop::MAIN_WINDOW);
        for cancel in drain_lock(&self.jobs, deadline)?.values() {
            cancel.store(true, Ordering::Release);
        }
        // Enqueued local commands own an Arc until their worker returns. Reject
        // new commands first, then wait for these owners; the weak maintenance
        // task stops once its database observes closure admission.
        while Arc::strong_count(&self.local) > 1
            || self.dialog.load(Ordering::Acquire)
            || !drain_lock(&self.jobs, deadline)?.is_empty()
        {
            if std::time::Instant::now() >= deadline {
                return Err(CatalogError::new(
                    "database-unavailable",
                    "Catalog work is still draining",
                ));
            }
            std::thread::sleep(std::time::Duration::from_millis(10));
        }
        drain_lock(&self.files, deadline)?.revoke_window(crate::desktop::MAIN_WINDOW);
        self.local.clear_for_close()?;
        self.local.database.close_until(deadline)?;
        let mut lock = drain_lock(&self.profile_lock, deadline)?;
        lock.take();
        self.closed.store(true, Ordering::Release);
        Ok(())
    }
}

#[cfg(all(windows, not(feature = "workbench-validation")))]
impl Host {
    pub(crate) fn active_catalog_pipe(&self) -> Option<String> {
        self.active_bridge.lock().ok().and_then(|guard| {
            guard
                .as_ref()
                .filter(|bridge| bridge.is_open())
                .map(|bridge| bridge.pipe().to_owned())
        })
    }

    fn expected_peer_image(&self) -> CatalogResult<super::catalog_permit_transport::VerifiedImage> {
        #[cfg(test)]
        let exe = std::env::current_exe().map_err(|_| {
            CatalogError::new("catalog-permit-denied", "peer executable unavailable")
        })?;
        #[cfg(not(test))]
        let exe = super::catalog_permit_transport::sibling_exe("derate-catalog.exe")?;
        super::catalog_permit_transport::VerifiedImage::pin(&exe)
    }

    fn canonical_profile_allowed(&self) -> bool {
        #[cfg(test)]
        {
            self.root.is_dir()
        }
        #[cfg(not(test))]
        {
            let Ok(expected) = super::super::managed_mcp::state::known_catalog_profile() else {
                return false;
            };
            let (Ok(expected), Ok(actual)) = (
                std::fs::canonicalize(&expected),
                std::fs::canonicalize(&self.root),
            ) else {
                return false;
            };
            actual == expected
        }
    }

    pub(crate) fn catalog_sharing_ready(&self) -> bool {
        !self.closing.load(Ordering::Acquire)
            && self
                .profile_lock
                .lock()
                .ok()
                .is_some_and(|guard| guard.is_some())
            && self.canonical_profile_allowed()
            && self.expected_peer_image().is_ok()
    }

    pub(crate) fn sharing_pending(&self) -> bool {
        self.active_bridge
            .lock()
            .map_or(true, |bridge| bridge.is_some())
            || self
                .sharing_controller
                .lock()
                .map_or(true, |grant| grant.is_some())
    }
    pub(crate) fn stop_active_catalog_sharing(
        &self,
        deadline: std::time::Instant,
    ) -> CatalogResult<()> {
        let _op = drain_lock(&self.sharing_op, deadline)?;
        self.stop_sharing_locked(deadline)
    }
    fn stop_sharing_locked(&self, deadline: std::time::Instant) -> CatalogResult<()> {
        let mut bridge = drain_lock(&self.active_bridge, deadline)?;
        let mut grant = drain_lock(&self.sharing_controller, deadline)?;
        if let Some(active) = bridge.as_mut() {
            active.stop(deadline)?;
        }
        // An attempted publication may have persisted before reporting an
        // error. Retain the exact controller and stopped bridge until the
        // epoch revocation actually succeeds; failure never releases host lock.
        if let Some(controller) = grant.as_ref() {
            controller.revoke_active_catalog(deadline)?;
            grant.take();
        }
        bridge.take();
        Ok(())
    }

    pub(in crate::desktop) fn enable_active_catalog_sharing(
        &self,
        controller: &super::super::managed_mcp::controller::Controller,
    ) -> CatalogResult<()> {
        let _op = self.sharing_op.lock().map_err(|_| {
            CatalogError::new("managed-unavailable", "Catalog sharing lock poisoned")
        })?;
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(3);
        if !self.catalog_sharing_ready() {
            return Err(CatalogError::new(
                "query-unavailable",
                "Local Catalog sharing is unavailable",
            ));
        }
        let status = controller.status();
        if status.state != "enabled" {
            return Err(CatalogError::new(
                "managed-disabled",
                "Enable Managed MCP before sharing local Catalog",
            ));
        }
        if self.active_catalog_pipe().is_some() && status.catalog_mode == "active" {
            return Ok(());
        }
        self.stop_sharing_locked(deadline)?;
        let peer_image = self.expected_peer_image()?;
        // The existing exclusive host lock remains held throughout sharing.
        // Qualify WAL and the four-read admission owner before publishing a pipe.
        {
            let mut lock = drain_lock(&self.profile_lock, deadline)?;
            let Some(lock) = lock.as_mut() else {
                return Err(CatalogError::new(
                    "database-unavailable",
                    "Catalog profile is closed",
                ));
            };
            if lock._path_guards.is_none() {
                lock._path_guards = Some(super::catalog_readonly::guard_windows_parent(
                    &self.root.join("catalog-host.lock"),
                )?);
            }
        }
        let pool = Arc::new(super::catalog_active_pool::ActiveReadPool::open(
            &self.local.database,
        )?);
        let bridge = super::catalog_active_bridge::ActiveBridge::start(pool, peer_image)?;
        let pipe = bridge.pipe().to_owned();
        *drain_lock(&self.sharing_controller, deadline)? = Some(controller.clone());
        *drain_lock(&self.active_bridge, deadline)? = Some(bridge);
        if let Err(error) = controller.grant_active_catalog(pipe) {
            let _ = self.stop_sharing_locked(deadline);
            return Err(error.into());
        }
        Ok(())
    }

    pub(in crate::desktop) fn disable_active_catalog_sharing(
        &self,
        controller: &super::super::managed_mcp::controller::Controller,
    ) -> CatalogResult<()> {
        let _op = self.sharing_op.lock().map_err(|_| {
            CatalogError::new("managed-unavailable", "Catalog sharing lock poisoned")
        })?;
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(3);
        // Stop admission and signal the authenticated pipe before changing
        // persisted authority; a saturated launcher can cancel its frame.
        let had_grant = drain_lock(&self.sharing_controller, deadline)?.is_some();
        self.stop_sharing_locked(deadline)?;
        if !had_grant {
            controller.revoke_active_catalog(deadline)?;
        }
        Ok(())
    }

    #[cfg(test)]
    pub(super) fn test_open_profile_host(app_root: &std::path::Path) -> Self {
        let now = std::time::Duration::from_secs(1_800_000_000);
        let (root, profile_lock, local) = open_profile(app_root, now).unwrap();
        Self {
            root,
            profile_lock: Mutex::new(Some(profile_lock)),
            active_bridge: Mutex::new(None),
            sharing_op: Mutex::new(()),
            #[cfg(all(windows, not(feature = "workbench-validation")))]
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

    #[cfg(test)]
    pub(super) fn test_drain(&self, deadline: std::time::Instant) -> CatalogResult<()> {
        self.drain(deadline)
    }
}

pub(crate) fn exit_ready(app: &tauri::AppHandle) -> bool {
    app.try_state::<Arc<Host>>()
        .is_none_or(|host| host.closed.load(Ordering::Acquire))
}

/// All normal native exits enter the same off-thread, idempotent drain.
pub(crate) fn request_exit(app: &tauri::AppHandle, code: i32) {
    let Some(state) = app.try_state::<Arc<Host>>() else {
        return;
    };
    let host = state.inner().clone();
    if host.closed.load(Ordering::Acquire) {
        app.exit(code);
        return;
    }
    if host
        .draining
        .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
        .is_err()
    {
        return;
    }
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(3);
    host.closing.store(true, Ordering::Release);
    let app = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let result = host.drain(deadline);
        host.draining.store(false, Ordering::Release);
        match result {
            Ok(()) => {
                #[cfg(not(feature = "workbench-validation"))]
                if let Some(serial) = app.try_state::<super::super::commands::serial::SerialState>()
                {
                    serial.on_window_destroyed(crate::desktop::MAIN_WINDOW);
                }
                app.exit(code);
            }
            Err(_) => {
                let _=rfd::MessageDialog::new().set_level(rfd::MessageLevel::Warning)
                    .set_title("Derate").set_description("Catalog is still draining or requires recovery. Retry closing. / 器件库仍在排空或需要恢复，请重试关闭。").show();
            }
        }
    });
}

impl Host {
    pub(in crate::desktop) fn dialog(self: &Arc<Self>) -> CatalogResult<DialogGuard> {
        if self.closing.load(Ordering::Acquire) {
            return Err(CatalogError::new(
                "database-unavailable",
                "Catalog is draining",
            ));
        }
        self.dialog
            .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
            .map_err(|_| {
                CatalogError::new("file-dialog-active", "A native dialog is already open")
            })?;
        let guard = DialogGuard(self.clone());
        if self.closing.load(Ordering::Acquire) {
            return Err(CatalogError::new(
                "database-unavailable",
                "Catalog is draining",
            ));
        }
        Ok(guard)
    }
}

async fn blocking<T: Send + 'static>(
    work: impl FnOnce() -> CatalogResult<T> + Send + 'static,
) -> CatalogResult<T> {
    tauri::async_runtime::spawn_blocking(work)
        .await
        .map_err(|e| CatalogError::new("native-task-failed", e.to_string()))?
}

fn open_profile(
    app_root: &std::path::Path,
    now: std::time::Duration,
) -> Result<(PathBuf, ProfileLock, Arc<LocalPipeline>), String> {
    let root = app_root.join("catalog");
    for folder in [app_root, root.as_path()] {
        std::fs::create_dir_all(folder).map_err(|e| e.to_string())?;
        let meta = std::fs::symlink_metadata(folder).map_err(|e| e.to_string())?;
        if !meta.is_dir() || super::catalog_schema::reparse(&meta) {
            return Err("Catalog profile must use plain directories".into());
        }
    }
    let lock_path = root.join("catalog-host.lock");
    #[cfg(windows)]
    let path_guards = if super::catalog_lifecycle::Lifecycle::has_assets(&root)
        .map_err(|e| e.to_string())?
    {
        Some(super::catalog_readonly::guard_windows_parent(&lock_path).map_err(|e| e.to_string())?)
    } else {
        None
    };
    super::catalog_schema::plain_file_exists(&lock_path).map_err(|e| e.to_string())?;
    let mut options = OpenOptions::new();
    options.create(true).truncate(false).read(true).write(true);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        options.share_mode(3).custom_flags(0x00200000);
    }
    let file = options.open(&lock_path).map_err(|e| e.to_string())?;
    let meta = file.metadata().map_err(|e| e.to_string())?;
    if !meta.is_file() || super::catalog_schema::reparse(&meta) {
        return Err("database-recovery-required: Catalog lock is not a plain file".into());
    }
    #[cfg(windows)]
    super::catalog_schema::windows_handle_identity(&file).map_err(|e| e.to_string())?;
    file.try_lock_exclusive()
        .map_err(|_| "catalog-profile-in-use: Another process owns this Catalog profile")?;
    #[cfg(windows)]
    let legacy_lifecycle =
        super::catalog_lifecycle::Lifecycle::existing(&root).map_err(|e| e.to_string())?;
    let profile_lock = ProfileLock {
        _original: file,
        #[cfg(windows)]
        _legacy_lifecycle: legacy_lifecycle,
        #[cfg(windows)]
        _path_guards: path_guards,
    };
    let local = Arc::new(LocalPipeline::open_profile(app_root, now).map_err(|e| e.to_string())?);
    // Clean up only owned input snapshots after profile validation succeeds.
    local_commands::cleanup_input_snapshots(&root).map_err(|e| e.to_string())?;
    Ok((root, profile_lock, local))
}

fn startup_message(reason: &str) -> &'static str {
    match reason.split(':').next() {
        Some("catalog-profile-in-use") => "本地器件库正在使用中，请关闭其他工作台实例后重试。",
        Some("database-version-unsupported") => "检测到旧版或不兼容的器件库。请关闭程序并完整备份原库和旁文件，在兼容环境中导出，或改用独立的空目录。",
        Some("database-recovery-required") => "本地器件库状态异常，已停止打开。请保留原库及全部旁文件，完整备份后再进行恢复。",
        _ => "无法打开本地器件库。请保留原有文件，检查目录权限、系统时间和磁盘状态后重试。",
    }
}

fn grant_dropped_file(files: &Mutex<FileGrants>, paths: &[PathBuf]) -> Result<String, String> {
    // One drop opens one import. Reject a batch before granting any of its files.
    let [path] = paths else {
        return Err("file-drop-limit".into());
    };
    let (file, name) = open_import_file(path)?;
    files
        .lock()
        .map_err(|_| "file-lock-failed")?
        .grant(file, name, crate::desktop::MAIN_WINDOW)
}

pub(crate) fn attach(app: &tauri::AppHandle) -> Result<Arc<Host>, String> {
    let app_root = match validation_profile()? {
        Some(profile) => profile,
        None => app.path().app_data_dir().map_err(|e| e.to_string())?,
    };
    let now = super::catalog_local::clock().map_err(|e| e.to_string())?;
    let (root, file, local) = open_profile(&app_root, now).inspect_err(|reason| {
        rfd::MessageDialog::new()
            .set_level(rfd::MessageLevel::Error)
            .set_title("Derate · 本地器件库")
            .set_description(startup_message(reason))
            .show();
    })?;
    #[cfg(all(windows, feature = "workbench-validation"))]
    if std::env::var("DERATE_CATALOG_VALIDATION_WAL").as_deref() == Ok("1") {
        local
            .database
            .enable_validation_wal()
            .map_err(|e| e.to_string())?;
    }
    let weak = Arc::downgrade(&local);
    tauri::async_runtime::spawn(async move {
        loop {
            tokio::time::sleep(std::time::Duration::from_secs(15)).await;
            let Some(pipeline) = weak.upgrade() else {
                break;
            };
            if pipeline.database.is_closing() {
                break;
            }
            pipeline.expire(std::time::Instant::now());
        }
    });
    let host = Arc::new(Host {
        root,
        profile_lock: Mutex::new(Some(file)),
        #[cfg(all(windows, not(feature = "workbench-validation")))]
        active_bridge: Mutex::new(None),
        #[cfg(all(windows, not(feature = "workbench-validation")))]
        sharing_op: Mutex::new(()),
        #[cfg(all(windows, not(feature = "workbench-validation")))]
        sharing_controller: Mutex::new(None),
        closing: AtomicBool::new(false),
        closed: AtomicBool::new(false),
        draining: AtomicBool::new(false),
        local,
        files: Mutex::new(FileGrants::default()),
        jobs: Mutex::new(HashMap::new()),
        dialog: AtomicBool::new(false),
    });
    if let Some(window) = app.get_webview_window(crate::desktop::MAIN_WINDOW) {
        let emitter = window.clone();
        let files_host = host.clone();
        let exit_app = app.clone();
        window.on_window_event(move |event| match event {
            tauri::WindowEvent::CloseRequested { api, .. }
                if !files_host.closed.load(Ordering::Acquire) =>
            {
                api.prevent_close();
                request_exit(&exit_app, 0);
            }
            tauri::WindowEvent::DragDrop(tauri::DragDropEvent::Drop { paths, .. }) => {
                if files_host.closing.load(Ordering::Acquire) {
                    return;
                }
                if paths.is_empty() {
                    return;
                }
                let payload = match grant_dropped_file(&files_host.files, paths) {
                    Ok(token) => json!({"token":token}),
                    Err(error) => json!({"error":error}),
                };
                let _ = emitter.emit("material-file-drop", payload);
            }
            tauri::WindowEvent::Destroyed => {
                files_host.local.cancel_all();
                if let Ok(mut files) = files_host.files.lock() {
                    files.revoke_window(crate::desktop::MAIN_WINDOW);
                }
                if let Ok(jobs) = files_host.jobs.lock() {
                    for cancel in jobs.values() {
                        cancel.store(true, Ordering::Relaxed);
                    }
                }
            }
            _ => {}
        });
    }
    Ok(host)
}

#[cfg(not(feature = "workbench-validation"))]
fn validation_profile() -> Result<Option<PathBuf>, String> {
    Ok(None)
}

#[cfg(feature = "workbench-validation")]
fn validation_profile() -> Result<Option<PathBuf>, String> {
    let id = std::env::var_os("DERATE_CATALOG_VALIDATION_PROFILE")
        .ok_or("isolated Catalog validation requires a supplied profile UUID")?;
    let id = id
        .to_str()
        .and_then(|s| uuid::Uuid::parse_str(s).ok())
        .ok_or("isolated catalog profile requires a UUID")?;
    let root = std::env::temp_dir().join(format!("derate-catalog-validation-{id}"));
    match std::fs::create_dir(&root) {
        Ok(()) => (),
        Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => (),
        Err(e) => return Err(e.to_string()),
    }
    let meta = std::fs::symlink_metadata(&root).map_err(|e| e.to_string())?;
    if !meta.is_dir() || meta.file_type().is_symlink() {
        return Err("isolated catalog profile is not a plain directory".into());
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if meta.file_attributes() & 0x400 != 0 {
            return Err("isolated catalog profile cannot be a reparse point".into());
        }
    }
    Ok(Some(root))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn drop_rejects_multiple_files_before_opening_any_path() {
        let files = Mutex::new(FileGrants::default());
        let path = std::env::temp_dir().join(format!("{}.csv", uuid::Uuid::new_v4()));
        for count in [2, 32, 33] {
            assert_eq!(
                grant_dropped_file(&files, &vec![path.clone(); count]).unwrap_err(),
                "file-drop-limit"
            );
        }
        std::fs::write(&path, b"Value\n10k").unwrap();
        let token = grant_dropped_file(&files, std::slice::from_ref(&path)).unwrap();
        let granted = files.lock().unwrap().take(&token, "main");
        assert!(granted.is_ok());
        drop(granted);
        std::fs::remove_file(path).unwrap();
    }

    #[test]
    fn isolated_profile_locks_then_reopens_without_reinstalling_seed() {
        let dir = std::env::temp_dir().join(format!("derate-profile-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir(&dir).unwrap();
        let now = std::time::Duration::from_secs(1_800_000_000);
        let (root, lock, first) = open_profile(&dir, now).unwrap();
        assert_eq!(root, dir.join("catalog"));
        let summary = first.database.native_summary().unwrap();
        assert_eq!(summary.generation, 1);
        let reason = open_profile(&dir, now).err().unwrap();
        assert!(reason.starts_with("catalog-profile-in-use"));
        assert!(startup_message(&reason).contains("正在使用"));
        drop(first);
        drop(lock);
        let (_, lock, second) = open_profile(&dir, now).unwrap();
        assert_eq!(
            serde_json::to_value(second.database.native_summary().unwrap()).unwrap(),
            serde_json::to_value(summary).unwrap()
        );
        drop(second);
        drop(lock);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[cfg(windows)]
    #[test]
    fn native_wal_drain_without_new_frames() {
        let dir = std::env::temp_dir().join(format!("derate-wal-idle-{}", uuid::Uuid::new_v4()));
        let now = std::time::Duration::from_secs(1_800_000_000);
        let (root, profile_lock, local) = open_profile(&dir, now).unwrap();
        local.database.enable_validation_wal().unwrap();
        let host = Host {
            root,
            profile_lock: Mutex::new(Some(profile_lock)),
            #[cfg(all(windows, not(feature = "workbench-validation")))]
            active_bridge: Mutex::new(None),
            #[cfg(all(windows, not(feature = "workbench-validation")))]
            sharing_op: Mutex::new(()),
            #[cfg(all(windows, not(feature = "workbench-validation")))]
            sharing_controller: Mutex::new(None),
            closing: AtomicBool::new(false),
            closed: AtomicBool::new(false),
            draining: AtomicBool::new(false),
            local,
            files: Mutex::new(FileGrants::default()),
            jobs: Mutex::new(HashMap::new()),
            dialog: AtomicBool::new(false),
        };
        host.drain(std::time::Instant::now() + std::time::Duration::from_secs(3))
            .unwrap();
        assert_eq!(
            super::super::catalog_readonly::summary_profile(&dir).unwrap()["generation"],
            1
        );
        drop(host);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[cfg(windows)]
    #[test]
    fn native_wal_reopen_materializes_sidecars_without_advancing_generation() {
        let dir = std::env::temp_dir().join(format!("derate-wal-reopen-{}", uuid::Uuid::new_v4()));
        let now = std::time::Duration::from_secs(1_800_000_000);
        let (root, profile_lock, local) = open_profile(&dir, now).unwrap();
        local.database.enable_wal().unwrap();
        let host = Host {
            root: root.clone(),
            profile_lock: Mutex::new(Some(profile_lock)),
            #[cfg(all(windows, not(feature = "workbench-validation")))]
            active_bridge: Mutex::new(None),
            #[cfg(all(windows, not(feature = "workbench-validation")))]
            sharing_op: Mutex::new(()),
            #[cfg(all(windows, not(feature = "workbench-validation")))]
            sharing_controller: Mutex::new(None),
            closing: AtomicBool::new(false),
            closed: AtomicBool::new(false),
            draining: AtomicBool::new(false),
            local,
            files: Mutex::new(FileGrants::default()),
            jobs: Mutex::new(HashMap::new()),
            dialog: AtomicBool::new(false),
        };
        host.drain(std::time::Instant::now() + std::time::Duration::from_secs(3))
            .unwrap();
        drop(host);
        assert!(!root.join("catalog.sqlite3-wal").exists());
        assert!(!root.join("catalog.sqlite3-shm").exists());
        let (root2, profile_lock2, local2) = open_profile(&dir, now).unwrap();
        assert_eq!(local2.database.native_summary().unwrap().generation, 1);
        local2.database.enable_wal().unwrap();
        assert!(root2.join("catalog.sqlite3-wal").is_file());
        assert!(root2.join("catalog.sqlite3-shm").is_file());
        assert_eq!(local2.database.native_summary().unwrap().generation, 1);
        let host2 = Host {
            root: root2,
            profile_lock: Mutex::new(Some(profile_lock2)),
            #[cfg(all(windows, not(feature = "workbench-validation")))]
            active_bridge: Mutex::new(None),
            #[cfg(all(windows, not(feature = "workbench-validation")))]
            sharing_op: Mutex::new(()),
            #[cfg(all(windows, not(feature = "workbench-validation")))]
            sharing_controller: Mutex::new(None),
            closing: AtomicBool::new(false),
            closed: AtomicBool::new(false),
            draining: AtomicBool::new(false),
            local: local2,
            files: Mutex::new(FileGrants::default()),
            jobs: Mutex::new(HashMap::new()),
            dialog: AtomicBool::new(false),
        };
        host2
            .drain(std::time::Instant::now() + std::time::Duration::from_secs(3))
            .unwrap();
        drop(host2);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[cfg(windows)]
    #[test]
    fn native_wal_drain_rejects_busy_then_retries_with_profile_lock_held() {
        use super::super::catalog_store::Mutation;
        let dir = std::env::temp_dir().join(format!("derate-wal-host-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir(&dir).unwrap();
        let now = std::time::Duration::from_secs(1_800_000_000);
        let (root, profile_lock, local) = open_profile(&dir, now).unwrap();
        local.database.enable_validation_wal().unwrap();
        let db = root.join("catalog.sqlite3");
        // An intentionally uncooperative reader in an owned test directory pins a
        // committed old WAL snapshot while the real domain write advances generation.
        let reader =
            rusqlite::Connection::open_with_flags(&db, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY)
                .unwrap();
        reader.execute_batch("BEGIN").unwrap();
        let old: i64 = reader
            .query_row(
                "SELECT generation FROM catalog_state WHERE singleton=1",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(old, 1);
        let generation = local
            .change(
                1,
                Mutation::Enabled {
                    package_id: "deratereference-seed".into(),
                    enabled: false,
                },
            )
            .unwrap();
        assert_eq!(generation, 2);
        assert!(root.join("catalog.sqlite3-wal").exists());
        let host = Host {
            root: root.clone(),
            profile_lock: Mutex::new(Some(profile_lock)),
            #[cfg(all(windows, not(feature = "workbench-validation")))]
            active_bridge: Mutex::new(None),
            #[cfg(all(windows, not(feature = "workbench-validation")))]
            sharing_op: Mutex::new(()),
            #[cfg(all(windows, not(feature = "workbench-validation")))]
            sharing_controller: Mutex::new(None),
            closing: AtomicBool::new(false),
            closed: AtomicBool::new(false),
            draining: AtomicBool::new(false),
            local,
            files: Mutex::new(FileGrants::default()),
            jobs: Mutex::new(HashMap::new()),
            dialog: AtomicBool::new(false),
        };
        let started = std::time::Instant::now();
        assert!(host
            .drain(started + std::time::Duration::from_millis(800))
            .is_err());
        assert!(started.elapsed() < std::time::Duration::from_secs(3));
        assert!(host.admit_local().is_err());
        let probe = File::open(root.join("catalog-host.lock")).unwrap();
        assert!(fs2::FileExt::try_lock_shared(&probe).is_err());
        drop(probe);
        assert!(root.join("catalog.sqlite3-wal").exists());
        assert_eq!(
            reader
                .query_row(
                    "SELECT generation FROM catalog_state WHERE singleton=1",
                    [],
                    |r| r.get::<_, i64>(0)
                )
                .unwrap(),
            1
        );
        reader.execute_batch("ROLLBACK").unwrap();
        reader.close().unwrap();
        host.drain(std::time::Instant::now() + std::time::Duration::from_secs(3))
            .unwrap();
        assert!(host.closed.load(Ordering::Acquire));
        let bytes = std::fs::read(&db).unwrap();
        assert_eq!(&bytes[18..20], &[2, 2]);
        for suffix in ["-wal", "-shm", "-journal"] {
            assert!(!super::super::catalog_schema::sidecar(&db, suffix).exists());
        }
        let summary = super::super::catalog_readonly::summary_profile(&dir).unwrap();
        assert_eq!(summary["generation"], 2);
        drop(host);
        let (_, lock, reopened) = open_profile(&dir, now).unwrap();
        assert_eq!(reopened.database.native_summary().unwrap().generation, 2);
        reopened
            .database
            .close_until(std::time::Instant::now() + std::time::Duration::from_secs(3))
            .unwrap();
        drop(reopened);
        drop(lock);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn native_drain_admission_times_out_without_releasing_busy_rollback_profile() {
        let dir = std::env::temp_dir().join(format!("derate-close-host-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir(&dir).unwrap();
        let now = std::time::Duration::from_secs(1_800_000_000);
        let (root, profile_lock, local) = open_profile(&dir, now).unwrap();
        let host = Host {
            root: root.clone(),
            profile_lock: Mutex::new(Some(profile_lock)),
            #[cfg(all(windows, not(feature = "workbench-validation")))]
            active_bridge: Mutex::new(None),
            #[cfg(all(windows, not(feature = "workbench-validation")))]
            sharing_op: Mutex::new(()),
            #[cfg(all(windows, not(feature = "workbench-validation")))]
            sharing_controller: Mutex::new(None),
            closing: AtomicBool::new(false),
            closed: AtomicBool::new(false),
            draining: AtomicBool::new(false),
            local,
            files: Mutex::new(FileGrants::default()),
            jobs: Mutex::new(HashMap::new()),
            dialog: AtomicBool::new(false),
        };
        let files = host.files.lock().unwrap();
        let start = std::time::Instant::now();
        assert!(host
            .drain(start + std::time::Duration::from_millis(60))
            .is_err());
        assert!(start.elapsed() < std::time::Duration::from_secs(1));
        assert!(!host.closed.load(Ordering::Acquire));
        assert!(host.admit_local().is_err());
        let probe = File::open(root.join("catalog-host.lock")).unwrap();
        assert!(fs2::FileExt::try_lock_shared(&probe).is_err());
        drop(probe);
        drop(files);
        host.drain(std::time::Instant::now() + std::time::Duration::from_secs(3))
            .unwrap();
        assert!(host.closed.load(Ordering::Acquire));
        let db = std::fs::read(root.join("catalog.sqlite3")).unwrap();
        assert_eq!(&db[18..20], &[1, 1]);
        assert_eq!(
            super::super::catalog_readonly::summary_profile(&dir).unwrap()["generation"],
            1
        );
        drop(host);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[cfg(windows)]
    #[test]
    fn native_wal_forced_process_exit_requires_legal_reopen_before_closed_read() {
        const CHILD: &str = "DERATE_CATALOG_CRASH_FIXTURE_UUID";
        let now = std::time::Duration::from_secs(1_800_000_000);
        if let Some(id) = std::env::var_os(CHILD) {
            let id = uuid::Uuid::parse_str(id.to_str().unwrap()).unwrap();
            let dir = std::env::temp_dir().join(format!("derate-catalog-crash-{id}"));
            let (root, _profile_lock, local) = open_profile(&dir, now).unwrap();
            local.database.enable_validation_wal().unwrap();
            let generation = local
                .change(
                    1,
                    super::super::catalog_store::Mutation::Enabled {
                        package_id: "deratereference-seed".into(),
                        enabled: false,
                    },
                )
                .unwrap();
            assert_eq!(generation, 2);
            assert!(root.join("catalog.sqlite3-wal").metadata().unwrap().len() > 0);
            std::fs::write(dir.join("writer-ready"), b"committed").unwrap();
            loop {
                std::thread::sleep(std::time::Duration::from_secs(1));
            }
        }
        let id = uuid::Uuid::new_v4();
        let dir = std::env::temp_dir().join(format!("derate-catalog-crash-{id}"));
        // Child is an exact test executable and exact scoped UUID, never an app
        // process selected by name. Forced exit is limited to this owned fixture.
        let mut child=std::process::Command::new(std::env::current_exe().unwrap())
            .args(["--exact","desktop::catalog::host::tests::native_wal_forced_process_exit_requires_legal_reopen_before_closed_read","--nocapture"])
            .env(CHILD,id.to_string()).spawn().unwrap();
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(8);
        while !dir.join("writer-ready").exists() {
            if child.try_wait().unwrap().is_some() || std::time::Instant::now() >= deadline {
                let _ = child.kill();
                let _ = child.wait();
                panic!("synthetic native writer did not reach committed ready state");
            }
            std::thread::sleep(std::time::Duration::from_millis(20));
        }
        child.kill().unwrap();
        child.wait().unwrap();
        let db = dir.join("catalog/catalog.sqlite3");
        assert!(
            super::super::catalog_schema::sidecar(&db, "-wal")
                .metadata()
                .unwrap()
                .len()
                > 0
        );
        assert_eq!(
            super::super::catalog_readonly::summary_profile(&dir)
                .unwrap_err()
                .code,
            "database-recovery-required"
        );
        let (_, lock, local) = open_profile(&dir, now).unwrap();
        assert_eq!(local.database.native_summary().unwrap().generation, 2);
        local
            .database
            .close_until(std::time::Instant::now() + std::time::Duration::from_secs(3))
            .unwrap();
        drop(local);
        drop(lock);
        assert_eq!(
            super::super::catalog_readonly::summary_profile(&dir).unwrap()["generation"],
            2
        );
        std::fs::remove_dir_all(dir).unwrap();
    }
    #[test]
    fn only_main_window_has_local_authority() {
        assert!(allow_label("main").is_ok());
        for label in ["secondary", "other-webview", "", "main-child", "Main"] {
            assert_eq!(allow_label(label).unwrap_err().code, "window-denied");
        }
    }
}

#[cfg(all(windows, test))]
#[path = "catalog_lifecycle_tests.rs"]
mod lifecycle_tests;
