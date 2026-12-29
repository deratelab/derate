//! Main-window-only user-selected material-file commands. No frontend path grants.
use super::atomic_write;
use crate::desktop::{
    catalog::{
        file_budget, file_frame,
        host::{window_allowed, Host},
    },
    MAIN_WINDOW,
};
use serde_json::json;
use std::{
    path::Path,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
};

fn write_export_file(path: &Path, bytes: &[u8]) -> Result<(), String> {
    atomic_write(path, bytes).map_err(|_| "file-write-failed".to_string())
}

#[tauri::command]
pub(crate) async fn material_file_choose(
    window: tauri::WebviewWindow,
    allow_tsv: Option<bool>,
    host: tauri::State<'_, Arc<Host>>,
) -> Result<Option<String>, String> {
    window_allowed(&window)?;
    let host = host.inner().clone();
    let guard = host.dialog().map_err(|e| e.code)?;
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = guard;
        let Some(path) = rfd::FileDialog::new()
            .add_filter(
                "BOM",
                if allow_tsv == Some(true) {
                    &["xlsx", "csv", "tsv"][..]
                } else {
                    &["xlsx", "csv"][..]
                },
            )
            .add_filter("旧版 XLS（需转存）", &["xls"])
            .pick_file()
        else {
            return Ok(None);
        };
        let (file, name) = file_budget::open_import_file(&path)?;
        host.files
            .lock()
            .map_err(|_| "file-lock-failed")?
            .grant_import(file, name, MAIN_WINDOW, allow_tsv == Some(true))
            .map(Some)
    })
    .await
    .map_err(|_| "file-read-failed".to_string())?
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
        if host.closing.load(Ordering::Acquire) {
            return Err("database-unavailable".into());
        }
        if jobs.len() >= 8 || jobs.contains_key(&job_id) {
            return Err("job-limit".into());
        }
        jobs.insert(job_id.clone(), cancel.clone());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let granted = host
            .files
            .lock()
            .map_err(|_| "file-lock-failed".to_string())
            .and_then(|mut files| files.take(&token, MAIN_WINDOW));
        let result = granted.and_then(|(file, name)| file_budget::read_import(file, name, &cancel));
        let response = result.and_then(|artifact| {
            file_frame::encode(
                &json!({"name": artifact.name, "format": artifact.format,
                        "sha256": artifact.sha256, "preflight": artifact.preflight}),
                artifact.bytes,
            )
            .map(tauri::ipc::Response::new)
        });
        if let Ok(mut jobs) = host.jobs.lock() {
            jobs.remove(&job_id);
        }
        response
    })
    .await
    .map_err(|_| "file-read-failed".to_string())?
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
        tauri::ipc::InvokeBody::Raw(bytes) => file_frame::decode(bytes)?,
        _ => return Err("file-binary-request-required".into()),
    };
    let name = metadata["name"]
        .as_str()
        .ok_or("file-name-invalid")?
        .to_string();
    if std::path::Path::new(&name)
        .file_name()
        .and_then(|name| name.to_str())
        != Some(name.as_str())
    {
        return Err("file-name-invalid".into());
    }
    let format = file_budget::extension(&name)?;
    let dialog_host = host.inner().clone();
    let guard = dialog_host.dialog().map_err(|e| e.code)?;
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = guard;
        let Some(path) = rfd::FileDialog::new()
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
        if file_budget::extension(selected_name)? != format {
            return Err("file-format-unsupported".into());
        }
        write_export_file(&path, &bytes)?;
        Ok(true)
    })
    .await
    .map_err(|_| "file-write-failed".to_string())?
}

#[cfg(test)]
mod tests {
    use super::{file_budget::open_import_file, write_export_file};

    #[test]
    fn native_file_io_errors_return_stable_codes_without_paths() {
        let missing = std::env::temp_dir()
            .join(format!("derate-missing-dir-{}", uuid::Uuid::new_v4()))
            .join("secret-user-bom.xlsx");
        let read_err = open_import_file(&missing).unwrap_err();
        assert_eq!(read_err, "file-read-failed");
        assert!(!read_err.contains("secret-user-bom"));

        let write_err = write_export_file(&missing, b"payload").unwrap_err();
        assert_eq!(write_err, "file-write-failed");
        assert!(!write_err.contains("secret-user-bom"));
    }
}
