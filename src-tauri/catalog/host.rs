//! Main-window-only Catalog and native file IPC. Native dialogs grant files; Catalog IPC never accepts a path or token for network access.
#[path = "catalog_local_host.rs"]
pub(crate) mod local_commands;
use super::catalog_local::LocalPipeline;
use super::error::{CatalogError, Result as CatalogResult};
use super::file_budget::FileGrants;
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

pub(crate) struct Host {
    root: PathBuf,
    _profile_lock: Option<File>,
    local: Arc<LocalPipeline>,
    files: Mutex<FileGrants>,
    jobs: Mutex<HashMap<String, Arc<AtomicBool>>>,
    dialog: AtomicBool,
}
struct DialogGuard(Arc<Host>);
impl Drop for DialogGuard {
    fn drop(&mut self) {
        self.0.dialog.store(false, Ordering::SeqCst);
    }
}
fn window_allowed(window: &tauri::WebviewWindow) -> Result<(), String> {
    allow_label(window.label()).map_err(|e| e.code)
}
fn allow_label(label: &str) -> CatalogResult<()> {
    if label == "main" {
        Ok(())
    } else {
        Err(CatalogError::new(
            "window-denied",
            "Only the main window may access local Catalog data",
        ))
    }
}
impl Host {
    fn dialog(self: &Arc<Self>) -> CatalogResult<DialogGuard> {
        self.dialog
            .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
            .map_err(|_| {
                CatalogError::new("file-dialog-active", "A native dialog is already open")
            })?;
        Ok(DialogGuard(self.clone()))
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
) -> Result<(PathBuf, File, Arc<LocalPipeline>), String> {
    let root = app_root.join("catalog");
    for folder in [app_root, root.as_path()] {
        std::fs::create_dir_all(folder).map_err(|e| e.to_string())?;
        let meta = std::fs::symlink_metadata(folder).map_err(|e| e.to_string())?;
        if !meta.is_dir() || super::catalog_schema::reparse(&meta) {
            return Err("Catalog profile must use plain directories".into());
        }
    }
    let lock_path = root.join("catalog-host.lock");
    super::catalog_schema::plain_file_exists(&lock_path).map_err(|e| e.to_string())?;
    let file = OpenOptions::new()
        .create(true)
        .truncate(false)
        .read(true)
        .write(true)
        .open(lock_path)
        .map_err(|e| e.to_string())?;
    file.try_lock_exclusive()
        .map_err(|_| "catalog-profile-in-use: Another process owns this Catalog profile")?;
    let local = Arc::new(LocalPipeline::open_profile(app_root, now).map_err(|e| e.to_string())?);
    // Clean up only owned input snapshots after profile validation succeeds.
    local_commands::cleanup_input_snapshots(&root).map_err(|e| e.to_string())?;
    Ok((root, file, local))
}

fn startup_message(reason: &str) -> &'static str {
    match reason.split(':').next() {
        Some("catalog-profile-in-use") => "本地器件库正在使用中，请关闭其他工作台实例后重试。",
        Some("database-version-unsupported") => "检测到旧版或不兼容的器件库。请关闭程序并完整备份原库和旁文件，在兼容环境中导出，或改用独立的空目录。",
        Some("database-recovery-required") => "本地器件库状态异常，已停止打开。请保留原库及全部旁文件，完整备份后再进行恢复。",
        _ => "无法打开本地器件库。请保留原有文件，检查目录权限、系统时间和磁盘状态后重试。",
    }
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
    let weak = Arc::downgrade(&local);
    tauri::async_runtime::spawn(async move {
        loop {
            tokio::time::sleep(std::time::Duration::from_secs(15)).await;
            let Some(pipeline) = weak.upgrade() else {
                break;
            };
            pipeline.expire(std::time::Instant::now());
        }
    });
    let host = Arc::new(Host {
        root,
        _profile_lock: Some(file),
        local,
        files: Mutex::new(FileGrants::default()),
        jobs: Mutex::new(HashMap::new()),
        dialog: AtomicBool::new(false),
    });
    if let Some(window) = app.get_webview_window("main") {
        let emitter = window.clone();
        let files_host = host.clone();
        window.on_window_event(move |event| match event {
            tauri::WindowEvent::DragDrop(tauri::DragDropEvent::Drop { paths, .. }) => {
                if paths.len() > 32 {
                    let _ = emitter.emit("material-file-drop", json!({"error":"file-drop-limit"}));
                    return;
                }
                for path in paths.iter().take(32) {
                    let result = (|| {
                        let name = path
                            .file_name()
                            .and_then(|value| value.to_str())
                            .ok_or("file-name-invalid")?
                            .to_string();
                        let file = File::open(path).map_err(|e| e.to_string())?;
                        files_host
                            .files
                            .lock()
                            .map_err(|_| "file-lock-failed")?
                            .grant(file, name, "main")
                    })();
                    let _ = emitter.emit(
                        "material-file-drop",
                        match result {
                            Ok(token) => json!({"token":token}),
                            Err(error) => json!({"error":error}),
                        },
                    );
                }
            }
            tauri::WindowEvent::Destroyed => {
                files_host.local.cancel_all();
                if let Ok(mut files) = files_host.files.lock() {
                    files.revoke_window("main");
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

#[cfg(feature = "workbench-validation")]
pub fn run() {
    tauri::Builder::default()
        .setup(|app| {
            if crate::release::validation_identifier(app.config())
                != Some(app.config().identifier.as_str())
            {
                return Err("validation identity required".into());
            }
            app.manage(attach(app.handle())?);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            local_commands::catalog_local_summary,
            local_commands::catalog_local_parts,
            local_commands::catalog_local_part,
            local_commands::catalog_local_lookup,
            local_commands::catalog_local_hold,
            local_commands::catalog_local_release,
            local_commands::catalog_local_preview,
            local_commands::catalog_local_confirm,
            local_commands::catalog_local_discard,
            local_commands::catalog_local_change,
            local_commands::catalog_local_history_preview,
            local_commands::catalog_local_history_confirm,
            local_commands::catalog_local_seed_restore,
            material_file_choose,
            material_file_consume,
            material_file_cancel,
            material_file_export
        ])
        .run(tauri::generate_context!())
        .expect("error while running validation application");
}

#[cfg(test)]
mod tests {
    use super::*;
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
    #[test]
    fn only_main_window_has_local_authority() {
        assert!(allow_label("main").is_ok());
        for label in ["admin", "remote-admin", "", "main-child", "Main"] {
            assert_eq!(allow_label(label).unwrap_err().code, "window-denied");
        }
    }
}

#[tauri::command]
pub(crate) async fn material_file_choose(
    window: tauri::WebviewWindow,
    host: tauri::State<'_, Arc<Host>>,
) -> Result<Option<String>, String> {
    window_allowed(&window)?;
    let host = host.inner().clone();
    if host
        .dialog
        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .is_err()
    {
        return Err("file-dialog-active".into());
    }
    let guard = DialogGuard(host.clone());
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = guard;
        let Some(path) = rfd::FileDialog::new()
            .set_directory(&host.root)
            .add_filter("BOM", &["xlsx", "csv"])
            .add_filter("旧版 XLS（需转存）", &["xls"])
            .pick_file()
        else {
            return Ok(None);
        };
        let name = path
            .file_name()
            .and_then(|name| name.to_str())
            .ok_or("file-name-invalid")?
            .to_string();
        let file = File::open(path).map_err(|e| e.to_string())?;
        host.files
            .lock()
            .map_err(|_| "file-lock-failed")?
            .grant(file, name, "main")
            .map(Some)
    })
    .await
    .map_err(|e| e.to_string())?
}
#[tauri::command]
pub(crate) async fn material_file_consume(
    window: tauri::WebviewWindow,
    host: tauri::State<'_, Arc<Host>>,
    token: String,
    job_id: String,
) -> Result<tauri::ipc::Response, String> {
    window_allowed(&window)?;
    if job_id.is_empty() || job_id.len() > 128 {
        return Err("job-id-invalid".into());
    }
    let host = host.inner().clone();
    let cancel = Arc::new(AtomicBool::new(false));
    {
        let mut jobs = host.jobs.lock().map_err(|_| "job-lock-failed")?;
        if jobs.len() >= 8 || jobs.contains_key(&job_id) {
            return Err("job-limit".into());
        }
        jobs.insert(job_id.clone(), cancel.clone());
    }
    tauri::async_runtime::spawn_blocking(move||{
        let granted=host.files.lock().map_err(|_|"file-lock-failed".to_string()).and_then(|mut files|files.take(&token,"main"));
        let result=granted.and_then(|(file,name)|super::file_budget::read_import(file,name,&cancel));
        if let Ok(mut jobs)=host.jobs.lock(){jobs.remove(&job_id);}
        let artifact=result?;super::file_frame::encode(&json!({"name":artifact.name,"format":artifact.format,"sha256":artifact.sha256,"preflight":artifact.preflight}),artifact.bytes).map(tauri::ipc::Response::new)
    }).await.map_err(|e|e.to_string())?
}
#[tauri::command]
pub(crate) fn material_file_cancel(
    window: tauri::WebviewWindow,
    host: tauri::State<'_, Arc<Host>>,
    job_id: String,
) -> Result<(), String> {
    window_allowed(&window)?;
    if let Some(cancel) = host
        .jobs
        .lock()
        .map_err(|_| "job-lock-failed")?
        .get(&job_id)
    {
        cancel.store(true, Ordering::Relaxed);
    }
    Ok(())
}
#[tauri::command]
pub(crate) async fn material_file_export(
    window: tauri::WebviewWindow,
    host: tauri::State<'_, Arc<Host>>,
    request: tauri::ipc::Request<'_>,
) -> Result<bool, String> {
    window_allowed(&window)?;
    let (metadata, bytes) = match request.body() {
        tauri::ipc::InvokeBody::Raw(bytes) => super::file_frame::decode(bytes)?,
        _ => return Err("file-binary-request-required".into()),
    };
    let name = metadata["name"]
        .as_str()
        .ok_or("file-name-invalid")?
        .to_string();
    let root = host.root.clone();
    if std::path::Path::new(&name)
        .file_name()
        .and_then(|name| name.to_str())
        != Some(name.as_str())
    {
        return Err("file-name-invalid".into());
    }
    let format = super::file_budget::extension(&name)?;
    let dialog_host = host.inner().clone();
    if dialog_host
        .dialog
        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .is_err()
    {
        return Err("file-dialog-active".into());
    }
    let guard = DialogGuard(dialog_host);
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = guard;
        let Some(path) = rfd::FileDialog::new()
            .set_directory(root)
            .set_file_name(&name)
            .add_filter("Spreadsheet", &[format.as_str()])
            .save_file()
        else {
            return Ok(false);
        };
        let selected_name = path
            .file_name()
            .and_then(|name| name.to_str())
            .ok_or("file-name-invalid")?;
        if super::file_budget::extension(selected_name)? != format {
            return Err("file-format-unsupported".into());
        }
        // Stage and sync in the selected directory. Never delete an existing destination on failure.
        let parent = path.parent().ok_or("file-parent-invalid")?;
        let staging = parent.join(format!(".derate-{}.tmp", uuid::Uuid::new_v4()));
        let result = (|| {
            use std::io::Write;
            let mut file = std::fs::OpenOptions::new()
                .create_new(true)
                .write(true)
                .open(&staging)
                .map_err(|e| e.to_string())?;
            file.write_all(&bytes).map_err(|e| e.to_string())?;
            file.sync_all().map_err(|e| e.to_string())?;
            drop(file);
            std::fs::rename(&staging, &path).map_err(|e| e.to_string())?;
            Ok(true)
        })();
        if result.is_err() {
            let _ = std::fs::remove_file(&staging);
        }
        result
    })
    .await
    .map_err(|e| e.to_string())?
}
