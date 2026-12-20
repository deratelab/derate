use serde::{Deserialize, Serialize};
use std::{
    fs,
    io::Write,
    path::PathBuf,
    sync::{Mutex, OnceLock},
    time::{SystemTime, UNIX_EPOCH},
};
use tauri::Manager;

const MAX_FILE: u64 = 2 * 1024 * 1024;
const ARCHIVES: usize = 3;
const MAX_EVENT: usize = 4096;
const MAX_SNAPSHOT_BYTES: usize = 32 * 1024;
const MAX_FEEDBACK_DESCRIPTION_BYTES: usize = 4 * 1024;
const MAX_FEEDBACK_TOTAL_BYTES: usize = 64 * 1024;
const FEEDBACK_SCHEMA_VERSION: &str = "partbench.feedback/1.0";
static LOGGER_LOCK: OnceLock<Mutex<()>> = OnceLock::new();
static SESSION_ID: OnceLock<String> = OnceLock::new();

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct DiagnosticEvent {
    #[serde(default)]
    pub operation_id: Option<String>,
    pub event: EventKind,
    pub module: Module,
    pub stage: Stage,
    pub outcome: Outcome,
    #[serde(default)]
    pub duration_ms: Option<u32>,
    #[serde(default)]
    pub count: Option<u16>,
    #[serde(default)]
    pub code: Option<ErrorCode>,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct StoredEvent {
    operation_id: Option<String>,
    event: EventKind,
    module: Module,
    stage: Stage,
    outcome: Outcome,
    duration_ms: Option<u32>,
    count: Option<u16>,
    code: Option<ErrorCode>,
    timestamp_ms: u64,
    session_id: String,
    app_version: String,
    build_version: String,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum EventKind {
    UiError,
    Catalog,
    Parse,
    Smart,
    Spec,
    Bom,
    Selection,
    Export,
}
#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Module {
    App,
    Catalog,
    Parse,
    Smart,
    Spec,
    Bom,
    Selection,
}
#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Stage {
    Setup,
    Reload,
    Refresh,
    Capture,
    Verify,
    Submit,
    Match,
    Apply,
    Add,
    Export,
}
#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Outcome {
    Ok,
    Failed,
    Cancelled,
    Unavailable,
}
#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ErrorCode {
    Unavailable,
    InvalidEvent,
    Storage,
    Ipc,
    Cancelled,
}

fn log_dir(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    app.path()
        .app_log_dir()
        .map_err(|_| "diagnostics_unavailable".to_string())
}

fn rotate(dir: &std::path::Path) -> Result<(), String> {
    fs::create_dir_all(dir).map_err(|_| "diagnostics_unavailable".to_string())?;
    let current = dir.join("partbench-diagnostics.jsonl");
    if fs::metadata(&current)
        .map(|m| m.len() >= MAX_FILE)
        .unwrap_or(false)
    {
        let oldest = dir.join(format!("partbench-diagnostics.{ARCHIVES}.jsonl"));
        let _ = fs::remove_file(oldest);
        for index in (1..ARCHIVES).rev() {
            let from = dir.join(format!("partbench-diagnostics.{index}.jsonl"));
            let to = dir.join(format!("partbench-diagnostics.{}.jsonl", index + 1));
            if from.exists() {
                fs::rename(from, to).map_err(|_| "diagnostics_unavailable".to_string())?;
            }
        }
        if current.exists() {
            fs::rename(current, dir.join("partbench-diagnostics.1.jsonl"))
                .map_err(|_| "diagnostics_unavailable".to_string())?;
        }
    }
    Ok(())
}

pub fn cleanup_log_archives(dir: &std::path::Path) -> Result<(), String> {
    let _guard = LOGGER_LOCK
        .get_or_init(|| Mutex::new(()))
        .lock()
        .map_err(|_| "diagnostics_unavailable".to_string())?;
    cleanup_log_archives_locked(dir)
}

fn cleanup_log_archives_locked(dir: &std::path::Path) -> Result<(), String> {
    let entries = match fs::read_dir(dir) {
        Ok(entries) => entries,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(_) => return Err("diagnostics_unavailable".into()),
    };
    for entry in entries {
        let entry = entry.map_err(|_| "diagnostics_unavailable".to_string())?;
        let name = entry.file_name();
        let name = name.to_string_lossy();
        if let Some(index) = name
            .strip_prefix("partbench-diagnostics.")
            .and_then(|name| name.strip_suffix(".jsonl"))
            .and_then(|index| index.parse::<usize>().ok())
        {
            if index > ARCHIVES {
                fs::remove_file(entry.path()).map_err(|_| "diagnostics_unavailable".to_string())?;
            }
        }
    }
    Ok(())
}

fn can_write_diagnostics(dir: &std::path::Path) -> bool {
    if fs::create_dir_all(dir).is_err() {
        return false;
    }
    let Ok(_guard) = LOGGER_LOCK.get_or_init(|| Mutex::new(())).lock() else {
        return false;
    };
    if cleanup_log_archives_locked(dir).is_err() {
        return false;
    }
    let probe = dir.join(format!(
        ".diagnostics-write-probe-{}.tmp",
        std::process::id()
    ));
    match fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&probe)
    {
        Ok(file) => {
            drop(file);
            fs::remove_file(probe).is_ok()
        }
        Err(_) => false,
    }
}

fn append(dir: &std::path::Path, event: &DiagnosticEvent) -> Result<(), String> {
    let _guard = LOGGER_LOCK
        .get_or_init(|| Mutex::new(()))
        .lock()
        .map_err(|_| "diagnostics_unavailable".to_string())?;
    fs::create_dir_all(dir).map_err(|_| "diagnostics_unavailable".to_string())?;
    cleanup_log_archives_locked(dir)?;
    if event.duration_ms.is_some_and(|value| value > 600_000)
        || event.count.is_some_and(|value| value > 10_000)
        || event
            .operation_id
            .as_deref()
            .is_some_and(|id| !valid_uuid_v4(id))
    {
        return Err("invalid_diagnostic_event".into());
    }
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|_| "diagnostics_unavailable".to_string())?;
    let mut value =
        serde_json::to_value(event).map_err(|_| "invalid_diagnostic_event".to_string())?;
    if let Some(obj) = value.as_object_mut() {
        let operation_id = obj
            .get("operation_id")
            .and_then(|value| value.as_str())
            .filter(|value| valid_uuid_v4(value))
            .map(|value| serde_json::Value::String(value.to_string()))
            .unwrap_or_else(|| serde_json::Value::String(uuid::Uuid::new_v4().to_string()));
        obj.insert("operation_id".into(), operation_id);
        obj.insert(
            "timestamp_ms".into(),
            serde_json::Value::from(now.as_millis() as u64),
        );
        obj.insert(
            "session_id".into(),
            serde_json::Value::String(
                SESSION_ID
                    .get_or_init(|| uuid::Uuid::new_v4().to_string())
                    .clone(),
            ),
        );
        obj.insert(
            "app_version".into(),
            serde_json::Value::String(env!("CARGO_PKG_VERSION").into()),
        );
        obj.insert(
            "build_version".into(),
            serde_json::Value::String(build_version().into()),
        );
    }
    let line = encode_json_line(&value)?;
    log::info!(target: "partbench::diagnostics", "{}", String::from_utf8_lossy(&line).trim_end());
    rotate(dir)?;
    let path = dir.join("partbench-diagnostics.jsonl");
    let current_len = fs::metadata(&path).map(|m| m.len()).unwrap_or(0);
    if current_len + line.len() as u64 > MAX_FILE {
        rotate_force(dir)?;
    }
    fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(path)
        .and_then(|mut f| f.write_all(&line))
        .map_err(|_| "diagnostics_unavailable".to_string())
}

fn valid_uuid_v4(value: &str) -> bool {
    let bytes = value.as_bytes();
    bytes.len() == 36
        && bytes.iter().enumerate().all(|(i, b)| match i {
            8 | 13 | 18 | 23 => *b == b'-',
            14 => *b == b'4',
            19 => matches!(*b, b'8' | b'9' | b'a' | b'b'),
            _ => b.is_ascii_digit() || (b'a'..=b'f').contains(b),
        })
}

fn encode_json_line(value: &serde_json::Value) -> Result<Vec<u8>, String> {
    let mut line = serde_json::to_vec(value).map_err(|_| "invalid_diagnostic_event".to_string())?;
    line.push(b'\n');
    if line.len() > MAX_EVENT {
        return Err("invalid_diagnostic_event".into());
    }
    Ok(line)
}

fn rotate_force(dir: &std::path::Path) -> Result<(), String> {
    let current = dir.join("partbench-diagnostics.jsonl");
    let oldest = dir.join(format!("partbench-diagnostics.{ARCHIVES}.jsonl"));
    let _ = fs::remove_file(oldest);
    for index in (1..ARCHIVES).rev() {
        let from = dir.join(format!("partbench-diagnostics.{index}.jsonl"));
        let to = dir.join(format!("partbench-diagnostics.{}.jsonl", index + 1));
        if from.exists() {
            fs::rename(from, to).map_err(|_| "diagnostics_unavailable".to_string())?;
        }
    }
    if current.exists() {
        fs::rename(current, dir.join("partbench-diagnostics.1.jsonl"))
            .map_err(|_| "diagnostics_unavailable".to_string())?;
    }
    Ok(())
}

async fn diagnostic_io<T: Send + 'static>(
    job: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(job)
        .await
        .map_err(|_| "diagnostics_unavailable".to_string())?
}

#[tauri::command]
pub async fn diagnostics_write(
    window: tauri::WebviewWindow,
    app: tauri::AppHandle,
    event: DiagnosticEvent,
) -> Result<(), String> {
    ensure_main(window.label())?;
    let dir = log_dir(&app)?;
    diagnostic_io(move || append(&dir, &event)).await
}

#[tauri::command]
pub async fn diagnostics_status(
    window: tauri::WebviewWindow,
    app: tauri::AppHandle,
) -> Result<bool, String> {
    ensure_main(window.label())?;
    let dir = log_dir(&app)?;
    diagnostic_io(move || Ok(can_write_diagnostics(&dir))).await
}

#[tauri::command]
pub async fn diagnostics_export(
    window: tauri::WebviewWindow,
    app: tauri::AppHandle,
) -> Result<Option<String>, String> {
    ensure_main(window.label())?;
    let dir = log_dir(&app)?;
    diagnostic_io(move || {
        let bytes = export_bytes(&dir)?;
        let path = rfd::FileDialog::new()
            .set_file_name("derate-diagnostics.json")
            .add_filter("JSON", &["json"])
            .save_file();
        Ok(save_export(path, &bytes)?.map(|_| "exported".into()))
    })
    .await
}

#[tauri::command]
pub async fn diagnostics_snapshot(
    window: tauri::WebviewWindow,
    app: tauri::AppHandle,
) -> Result<String, String> {
    ensure_main(window.label())?;
    let dir = log_dir(&app)?;
    diagnostic_io(move || snapshot_text(&dir, MAX_SNAPSHOT_BYTES)).await
}

#[tauri::command]
pub async fn feedback_export(
    window: tauri::WebviewWindow,
    payload_json: String,
) -> Result<Option<String>, String> {
    ensure_main(window.label())?;
    tauri::async_runtime::spawn_blocking(move || {
        validate_feedback_export_json(&payload_json)?;
        let path = rfd::FileDialog::new()
            .set_file_name("derate-feedback.json")
            .add_filter("JSON", &["json"])
            .save_file();
        save_export(path, payload_json.as_bytes())
            .map(|path| path.map(|_| "exported".into()))
            .map_err(|_| "feedback_export_failed".into())
    })
    .await
    .map_err(|_| "feedback_export_failed".to_string())?
}

fn ensure_main(label: &str) -> Result<(), String> {
    if label == "main" {
        Ok(())
    } else {
        Err("diagnostics_unavailable".into())
    }
}

fn export_bytes(dir: &std::path::Path) -> Result<Vec<u8>, String> {
    let _guard = LOGGER_LOCK
        .get_or_init(|| Mutex::new(()))
        .lock()
        .map_err(|_| "diagnostics_unavailable".to_string())?;
    let mut package = serde_json::json!({"format":"partbench-diagnostics-v1", "included":["脱敏诊断日志"], "excluded":["凭据、物料库、用户数据、路径"]});
    let mut logs = Vec::new();
    for index in (1..=ARCHIVES).rev() {
        let path = dir.join(format!("partbench-diagnostics.{index}.jsonl"));
        if let Some(bytes) = read_bounded_log(&path)? {
            append_valid_lines(&mut logs, &bytes);
        }
    }
    if let Some(bytes) = read_bounded_log(&dir.join("partbench-diagnostics.jsonl"))? {
        append_valid_lines(&mut logs, &bytes);
    }
    if logs.len() > (MAX_FILE as usize * (ARCHIVES + 1)) {
        return Err("diagnostics_unavailable".into());
    }
    package["logs_utf8"] = serde_json::Value::String(
        String::from_utf8(logs).map_err(|_| "diagnostics_unavailable".to_string())?,
    );
    serde_json::to_vec(&package).map_err(|_| "diagnostics_unavailable".to_string())
}

fn read_bounded_log(path: &std::path::Path) -> Result<Option<Vec<u8>>, String> {
    let metadata = match fs::metadata(path) {
        Ok(metadata) => metadata,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(_) => return Err("diagnostics_unavailable".into()),
    };
    if !metadata.is_file() || metadata.len() > MAX_FILE {
        return Err("diagnostics_unavailable".into());
    }
    fs::read(path)
        .map(Some)
        .map_err(|_| "diagnostics_unavailable".into())
}

fn append_valid_lines(output: &mut Vec<u8>, bytes: &[u8]) {
    for line in bytes
        .split(|byte| *byte == b'\n')
        .filter(|line| !line.is_empty())
    {
        if let Ok(record) = serde_json::from_slice::<StoredEvent>(line) {
            if valid_uuid_v4(&record.session_id)
                && record.app_version == env!("CARGO_PKG_VERSION")
                && record.build_version == build_version()
                && record.operation_id.as_deref().map_or(true, valid_uuid_v4)
                && record.duration_ms.map_or(true, |value| value <= 600_000)
                && record.count.map_or(true, |value| value <= 10_000)
            {
                if let Ok(mut encoded) = serde_json::to_vec(&record) {
                    encoded.push(b'\n');
                    output.extend(encoded);
                }
            }
        }
    }
}

fn build_version() -> &'static str {
    option_env!("DERATE_BUILD_ID")
        .or(option_env!("PARTBENCH_BUILD_ID"))
        .unwrap_or("local")
}

fn save_export(path: Option<PathBuf>, bytes: &[u8]) -> Result<Option<PathBuf>, String> {
    let Some(path) = path else {
        return Ok(None);
    };
    fs::write(&path, bytes).map_err(|_| "diagnostics_unavailable".to_string())?;
    Ok(Some(path))
}

fn snapshot_text(dir: &std::path::Path, max_bytes: usize) -> Result<String, String> {
    let _guard = LOGGER_LOCK
        .get_or_init(|| Mutex::new(()))
        .lock()
        .map_err(|_| "diagnostics_unavailable".to_string())?;
    let mut logs = Vec::new();
    for index in (1..=ARCHIVES).rev() {
        let path = dir.join(format!("partbench-diagnostics.{index}.jsonl"));
        if let Some(bytes) = read_bounded_log(&path)? {
            append_valid_lines(&mut logs, &bytes);
        }
    }
    if let Some(bytes) = read_bounded_log(&dir.join("partbench-diagnostics.jsonl"))? {
        append_valid_lines(&mut logs, &bytes);
    }
    let trimmed = take_tail_lines(&logs, max_bytes);
    String::from_utf8(trimmed).map_err(|_| "diagnostics_unavailable".to_string())
}

fn take_tail_lines(bytes: &[u8], max_bytes: usize) -> Vec<u8> {
    if bytes.len() <= max_bytes {
        return bytes.to_vec();
    }
    let mut lines: Vec<&[u8]> = bytes
        .split(|byte| *byte == b'\n')
        .filter(|line| !line.is_empty())
        .collect();
    let mut selected: Vec<&[u8]> = Vec::new();
    let mut total = 0usize;
    while let Some(line) = lines.pop() {
        let needed = line.len() + 1;
        if total + needed > max_bytes {
            break;
        }
        selected.push(line);
        total += needed;
    }
    selected.reverse();
    let mut out = Vec::with_capacity(total);
    for line in selected {
        out.extend_from_slice(line);
        out.push(b'\n');
    }
    out
}

fn validate_feedback_export_json(payload_json: &str) -> Result<(), String> {
    if payload_json.len() > MAX_FEEDBACK_TOTAL_BYTES {
        return Err("feedback_payload_too_large".into());
    }
    let parsed: serde_json::Value =
        serde_json::from_str(payload_json).map_err(|_| "feedback_payload_invalid".to_string())?;
    let obj = parsed
        .as_object()
        .ok_or_else(|| "feedback_payload_invalid".to_string())?;
    if obj.get("schema_version").and_then(|v| v.as_str()) != Some(FEEDBACK_SCHEMA_VERSION) {
        return Err("feedback_schema_invalid".into());
    }
    let description = obj
        .get("description")
        .and_then(|v| v.as_str())
        .ok_or_else(|| "feedback_description_invalid".to_string())?;
    if description.trim().is_empty() || description.len() > MAX_FEEDBACK_DESCRIPTION_BYTES {
        return Err("feedback_description_invalid".into());
    }
    if let Some(diag) = obj.get("diagnostics") {
        if !diag.is_null() {
            let text = diag
                .as_str()
                .ok_or_else(|| "feedback_diagnostics_invalid".to_string())?;
            if text.len() > MAX_SNAPSHOT_BYTES {
                return Err("feedback_diagnostics_too_large".into());
            }
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn event_is_fixed_schema_and_utf8_size_is_bounded() {
        let e = DiagnosticEvent {
            operation_id: None,
            event: EventKind::UiError,
            module: Module::App,
            stage: Stage::Setup,
            outcome: Outcome::Failed,
            duration_ms: Some(2),
            count: None,
            code: Some(ErrorCode::Ipc),
        };
        let dir = std::env::temp_dir().join(format!("diag-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        append(&dir, &e).unwrap();
        let content = fs::read(dir.join("partbench-diagnostics.jsonl")).unwrap();
        assert!(content.len() <= MAX_EVENT);
        assert!(String::from_utf8(content).unwrap().contains("ui_error"));
        let _ = fs::remove_dir_all(dir);
    }
    #[test]
    fn rejects_unknown_fields() {
        let bad = r#"{"event":"ui_error","module":"app","stage":"setup","outcome":"failed","message":"SECRET"}"#;
        assert!(serde_json::from_str::<DiagnosticEvent>(bad).is_err());
    }

    #[test]
    fn diagnostic_jobs_run_off_the_caller_and_preserve_storage_errors() {
        let caller = std::thread::current().id();
        let marker = tauri::async_runtime::block_on(diagnostic_io(move || {
            assert_ne!(std::thread::current().id(), caller);
            Err::<(), _>("storage error marker".to_string())
        }));
        assert_eq!(marker.unwrap_err(), "storage error marker");
        let panic = tauri::async_runtime::block_on(diagnostic_io(|| -> Result<(), String> {
            panic!("injected diagnostic worker failure");
        }));
        assert_eq!(panic.unwrap_err(), "diagnostics_unavailable");
    }

    fn event() -> DiagnosticEvent {
        DiagnosticEvent {
            operation_id: None,
            event: EventKind::Catalog,
            module: Module::Catalog,
            stage: Stage::Refresh,
            outcome: Outcome::Ok,
            duration_ms: Some(7),
            count: Some(1),
            code: None,
        }
    }

    #[test]
    fn all_diagnostics_commands_reject_non_main_window_labels() {
        assert_eq!(ensure_main("main"), Ok(()));
        assert_eq!(
            ensure_main("settings"),
            Err("diagnostics_unavailable".into())
        );
        assert_eq!(
            ensure_main("secondary"),
            Err("diagnostics_unavailable".into())
        );
    }

    #[test]
    fn rotates_by_serialized_utf8_bytes_and_keeps_three_archives() {
        let dir = std::env::temp_dir().join(format!("diag-rotate-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        for _ in 0..12_000 {
            append(&dir, &event()).unwrap();
        }
        let files: Vec<_> = fs::read_dir(&dir).unwrap().flatten().collect();
        assert!(files.len() <= ARCHIVES + 1);
        for file in files {
            let metadata = file.metadata().unwrap();
            assert!(
                metadata.len() <= MAX_FILE,
                "{} exceeded UTF-8 byte cap",
                metadata.len()
            );
        }
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn failed_storage_is_reported_without_panicking() {
        let root = std::env::temp_dir().join(format!("diag-unwritable-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&root).unwrap();
        let not_a_dir = root.join("file");
        fs::write(&not_a_dir, b"x").unwrap();
        assert!(append(&not_a_dir, &event()).is_err());
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn concurrent_writes_are_complete_lines() {
        let dir = std::env::temp_dir().join(format!("diag-concurrent-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        std::thread::scope(|scope| {
            for _ in 0..8 {
                scope.spawn(|| {
                    for _ in 0..32 {
                        append(&dir, &event()).unwrap();
                    }
                });
            }
        });
        let content = fs::read_to_string(dir.join("partbench-diagnostics.jsonl")).unwrap();
        assert_eq!(content.lines().count(), 256);
        assert!(content
            .lines()
            .all(|line| serde_json::from_str::<serde_json::Value>(line).is_ok()));
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn concurrent_rotation_and_export_produce_complete_deduplicated_snapshots() {
        let dir = std::env::temp_dir().join(format!("diag-export-race-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        let writer_dir = dir.clone();
        std::thread::scope(|scope| {
            let writer = scope.spawn(move || {
                for _ in 0..12_000 {
                    append(&writer_dir, &event()).unwrap();
                }
            });
            for _ in 0..16 {
                let bytes = export_bytes(&dir).unwrap();
                let package: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
                let logs = package["logs_utf8"].as_str().unwrap();
                let mut ids = std::collections::HashSet::new();
                for line in logs.lines() {
                    let record: StoredEvent = serde_json::from_str(line).unwrap();
                    assert!(ids.insert(record.operation_id.unwrap()));
                }
            }
            writer.join().unwrap();
        });
        let files: Vec<_> = fs::read_dir(&dir).unwrap().flatten().collect();
        assert!(files.len() <= ARCHIVES + 1);
        let final_package: serde_json::Value =
            serde_json::from_slice(&export_bytes(&dir).unwrap()).unwrap();
        let logs = final_package["logs_utf8"].as_str().unwrap();
        assert!(!logs.is_empty());
        assert!(logs.lines().all(|line| {
            serde_json::from_str::<StoredEvent>(line)
                .map(|record| record.operation_id.as_deref().map_or(false, valid_uuid_v4))
                .unwrap_or(false)
        }));
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn export_cancel_and_write_failure_are_isolated() {
        assert!(save_export(None, b"bundle").unwrap().is_none());
        let root = std::env::temp_dir().join(format!("diag-export-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&root).unwrap();
        let blocker = root.join("blocker");
        fs::write(&blocker, b"file").unwrap();
        assert!(save_export(Some(blocker.join("cannot-write.json")), b"bundle").is_err());
        let path = root.join("bundle.json");
        assert_eq!(
            save_export(Some(path.clone()), b"safe").unwrap(),
            Some(path.clone())
        );
        assert_eq!(fs::read(path).unwrap(), b"safe");
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn export_rejects_sensitive_or_unknown_file_fields() {
        let mut output = Vec::new();
        append_valid_lines(&mut output, b"{\"message\":\"SENSITIVE_SENTINEL\"}\n");
        assert!(output.is_empty());
    }

    #[test]
    fn export_rejects_valid_shape_with_tampered_version_metadata() {
        let record = serde_json::json!({
            "operation_id":"550e8400-e29b-41d4-a716-446655440000",
            "event":"catalog","module":"catalog","stage":"refresh","outcome":"ok",
            "duration_ms":1,"count":1,"code":null,"timestamp_ms":1,
            "session_id":"550e8400-e29b-41d4-a716-446655440000",
            "app_version":"SENSITIVE_SENTINEL","build_version":"token-or-path"
        });
        let mut output = Vec::new();
        let mut bytes = serde_json::to_vec(&record).unwrap();
        bytes.push(b'\n');
        append_valid_lines(&mut output, &bytes);
        assert!(output.is_empty());
    }

    #[test]
    fn bounded_export_reader_rejects_oversized_files_before_reading() {
        let path = std::env::temp_dir().join(format!("diag-large-{}.jsonl", std::process::id()));
        let _ = fs::remove_file(&path);
        let file = fs::File::create(&path).unwrap();
        file.set_len(MAX_FILE + 1).unwrap();
        assert!(read_bounded_log(&path).is_err());
        let _ = fs::remove_file(path);
    }

    #[test]
    fn final_serialized_limit_counts_multibyte_utf8() {
        let bytes = encode_json_line(&serde_json::json!({"label":"温度"})).unwrap();
        assert!(bytes.len() > String::from_utf8(bytes.clone()).unwrap().chars().count());
        let oversized = serde_json::json!({"label":"温度".repeat(1500)});
        assert_eq!(
            encode_json_line(&oversized).unwrap_err(),
            "invalid_diagnostic_event"
        );
    }

    #[test]
    fn startup_cleanup_keeps_current_and_three_archives() {
        let dir = std::env::temp_dir().join(format!("diag-cleanup-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        for suffix in [
            ".jsonl", ".1.jsonl", ".2.jsonl", ".3.jsonl", ".4.jsonl", ".9.jsonl",
        ] {
            fs::write(dir.join(format!("partbench-diagnostics{suffix}")), b"entry").unwrap();
        }
        cleanup_log_archives(&dir).unwrap();
        let files: Vec<_> = fs::read_dir(&dir).unwrap().flatten().collect();
        assert_eq!(files.len(), ARCHIVES + 1);
        assert!(!dir.join("partbench-diagnostics.4.jsonl").exists());
        let _ = fs::remove_dir_all(dir);
    }

    #[cfg(windows)]
    #[test]
    fn locked_stale_archive_disables_diagnostics_until_cleanup_recovers() {
        use std::os::windows::fs::OpenOptionsExt;

        let dir = std::env::temp_dir().join(format!("diag-locked-archive-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let stale = dir.join("partbench-diagnostics.4.jsonl");
        fs::write(&stale, b"stale").unwrap();
        let locked = fs::OpenOptions::new()
            .read(true)
            .share_mode(0)
            .open(&stale)
            .unwrap();

        assert!(cleanup_log_archives(&dir).is_err());
        assert!(!can_write_diagnostics(&dir));
        assert!(append(&dir, &event()).is_err());
        assert!(stale.exists());

        drop(locked);
        cleanup_log_archives(&dir).unwrap();
        assert!(can_write_diagnostics(&dir));
        append(&dir, &event()).unwrap();
        assert!(!stale.exists());
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn snapshot_returns_bounded_sanitized_tail_lines_only() {
        let dir = std::env::temp_dir().join(format!("diag-snapshot-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        for _ in 0..8 {
            append(&dir, &event()).unwrap();
        }
        // 注入一条含未知敏感字段的脏行，快照必须过滤掉
        fs::OpenOptions::new()
            .append(true)
            .open(dir.join("partbench-diagnostics.jsonl"))
            .unwrap()
            .write_all(br#"{"event":"catalog","secret":"LEAKED_PN"}"#)
            .unwrap();
        let full = snapshot_text(&dir, MAX_SNAPSHOT_BYTES).unwrap();
        assert!(!full.contains("LEAKED_PN"));
        assert_eq!(full.lines().count(), 8);

        // 限制极小字节上限时，仅返回尾部完整 JSONL 行且总字节严格不超限
        let capped = snapshot_text(&dir, 600).unwrap();
        assert!(capped.len() <= 600);
        assert!(capped.lines().count() >= 1 && capped.lines().count() < 8);
        for line in capped.lines() {
            assert!(serde_json::from_str::<StoredEvent>(line).is_ok());
        }
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn feedback_export_validator_enforces_schema_and_size_bounds() {
        let valid = serde_json::json!({
            "schema_version": FEEDBACK_SCHEMA_VERSION,
            "created_at": "2026-12-12T12:00:00.000Z",
            "app_version": "0.1.0",
            "install_id": null,
            "kind": "missing_spec",
            "context": { "workspace": "part-selection", "category": "inductor", "mode": "fuzzy", "candidate_count": 0 },
            "description": "缺少 10uH 车规级功率电感",
            "diagnostics": null
        });
        assert!(validate_feedback_export_json(&valid.to_string()).is_ok());

        let wrong_schema = serde_json::json!({
            "schema_version": "other/1.0",
            "description": "test"
        });
        assert_eq!(
            validate_feedback_export_json(&wrong_schema.to_string()),
            Err("feedback_schema_invalid".into())
        );

        let oversized_desc = serde_json::json!({
            "schema_version": FEEDBACK_SCHEMA_VERSION,
            "description": "x".repeat(MAX_FEEDBACK_DESCRIPTION_BYTES + 1),
            "diagnostics": null
        });
        assert_eq!(
            validate_feedback_export_json(&oversized_desc.to_string()),
            Err("feedback_description_invalid".into())
        );

        let oversized_diag = serde_json::json!({
            "schema_version": FEEDBACK_SCHEMA_VERSION,
            "description": "ok",
            "diagnostics": "d".repeat(MAX_SNAPSHOT_BYTES + 1)
        });
        assert_eq!(
            validate_feedback_export_json(&oversized_diag.to_string()),
            Err("feedback_diagnostics_too_large".into())
        );

        let oversized_total = "a".repeat(MAX_FEEDBACK_TOTAL_BYTES + 1);
        assert_eq!(
            validate_feedback_export_json(&oversized_total),
            Err("feedback_payload_too_large".into())
        );
    }
}
