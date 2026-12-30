//! Main-window Tauri boundary for Catalog 1.0.
use super::super::{
    catalog_local::{clock, HistoryPreview, ImportPreview, LocalPipeline},
    catalog_native_store::{DetailIdentity, NativeDetail, NativePage, NativeRecord, NativeSummary},
    catalog_store::{Mutation, Usage},
    error::{CatalogError, Result},
    exchange::ARCHIVE_BYTES,
};
use super::{allow_label, blocking, Host};
use serde::Deserialize;
use std::{
    fs::{File, OpenOptions},
    io::{self, Read, Seek, SeekFrom},
    path::{Path, PathBuf},
    sync::Arc,
    time::Instant,
};

fn local(window: &tauri::WebviewWindow, host: &Host) -> Result<Arc<LocalPipeline>> {
    allow_label(window.label())?;
    host.admit_local()
}

// Renderer errors expose a fixed reason, never raw IO/driver details.
fn public_catalog_error(mut error: CatalogError) -> CatalogError {
    error.message = match error.code.as_str() {
        "catalog-conflict" => "catalog state or part schema conflict",
        "catalog-local-budget" => "archive exceeds local snapshot budget",
        "catalog-version-immutable" | "catalog-version-conflict" => {
            "version identity conflicts with stored archive"
        }
        "catalog-generated-in-future" => "generatedAt is beyond the allowed 24-hour margin",
        "catalog-evidence-document-conflict" => "missing document or mismatched manufacturer",
        "json-invalid" => "invalid JSON payload",
        "package-invalid" => "incorrect Catalog package format",
        "file-unavailable" => "archive or local file unavailable",
        _ => "catalog operation rejected",
    }
    .into();
    if error.part_key.as_deref().is_some_and(|key| {
        !key.bytes()
            .all(|b| b.is_ascii_alphanumeric() || b" :._+#-".contains(&b))
    }) {
        error.package_id = None;
        error.part_key = None;
    }
    error
}

async fn blocking_local<T: Send + 'static>(
    work: impl FnOnce() -> Result<T> + Send + 'static,
) -> Result<T> {
    blocking(work).await.map_err(public_catalog_error)
}

#[tauri::command]
pub(crate) async fn catalog_local_summary(
    window: tauri::WebviewWindow,
    host: tauri::State<'_, Arc<Host>>,
) -> Result<NativeSummary> {
    let pipeline = local(&window, &host)?;
    blocking_local(move || pipeline.database.native_summary()).await
}
#[tauri::command]
pub(crate) async fn catalog_local_parts(
    window: tauri::WebviewWindow,
    host: tauri::State<'_, Arc<Host>>,
    expected_generation: u64,
    offset: u32,
    limit: u32,
) -> Result<NativePage> {
    let pipeline = local(&window, &host)?;
    blocking_local(move || {
        pipeline
            .database
            .native_page(expected_generation, offset, limit)
    })
    .await
}
// Keep the established flat IPC keys; Tauri additionally injects window and managed state.
#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub(crate) async fn catalog_local_part(
    window: tauri::WebviewWindow,
    host: tauri::State<'_, Arc<Host>>,
    expected_generation: u64,
    part_key: String,
    package_id: String,
    version: String,
    archive_sha256: String,
    snapshot_token: Option<String>,
) -> Result<Option<NativeDetail>> {
    let pipeline = local(&window, &host)?;
    blocking_local(move || {
        pipeline.detail(
            &DetailIdentity {
                expected_generation,
                part_key,
                package_id,
                version,
                archive_sha256,
            },
            snapshot_token.as_deref(),
            Instant::now(),
        )
    })
    .await
}
#[tauri::command]
pub(crate) async fn catalog_local_lookup(
    window: tauri::WebviewWindow,
    host: tauri::State<'_, Arc<Host>>,
    expected_generation: u64,
    part_key: String,
) -> Result<Option<NativeRecord>> {
    let pipeline = local(&window, &host)?;
    blocking_local(move || pipeline.lookup(expected_generation, &part_key)).await
}
#[tauri::command]
pub(crate) async fn catalog_local_hold(
    window: tauri::WebviewWindow,
    host: tauri::State<'_, Arc<Host>>,
    expected_generation: u64,
) -> Result<String> {
    let pipeline = local(&window, &host)?;
    blocking_local(move || pipeline.hold(expected_generation, Instant::now())).await
}
#[tauri::command]
pub(crate) async fn catalog_local_release(
    window: tauri::WebviewWindow,
    host: tauri::State<'_, Arc<Host>>,
    token: String,
) -> Result<()> {
    let pipeline = local(&window, &host)?;
    blocking_local(move || pipeline.release(&token)).await
}

struct SelectedArchive {
    path: PathBuf,
    file: Option<File>,
}
impl Drop for SelectedArchive {
    fn drop(&mut self) {
        // Windows requires the handle to close before removing the scratch file.
        drop(self.file.take());
        let _ = std::fs::remove_file(&self.path);
    }
}
fn snapshot_file(path: &Path, root: &Path) -> Result<SelectedArchive> {
    let mut input = File::open(path)?;
    let meta = input.metadata()?;
    if !meta.is_file() || meta.len() > ARCHIVE_BYTES {
        return Err(CatalogError::new(
            "package-limit",
            "select a regular ZIP file within 64 MiB",
        ));
    }
    let path = root.join(format!(".catalog-input-{}.tmp", uuid::Uuid::new_v4()));
    let file = OpenOptions::new()
        .create_new(true)
        .read(true)
        .write(true)
        .open(&path)?;
    let mut scratch = SelectedArchive {
        path,
        file: Some(file),
    };
    let out = scratch.file.as_mut().unwrap();
    let len = io::copy(&mut (&mut input).take(ARCHIVE_BYTES + 1), out)?;
    if len > ARCHIVE_BYTES {
        return Err(CatalogError::new(
            "package-limit",
            "selected file exceeds 64 MiB",
        ));
    }
    out.seek(SeekFrom::Start(0))?;
    Ok(scratch)
}
pub(super) fn cleanup_input_snapshots(root: &Path) -> Result<()> {
    // Local validation profile ownership is held by the parent Host lock.
    // Only names generated by snapshot_file are eligible.
    for entry in std::fs::read_dir(root)? {
        let entry = entry?;
        let name = entry.file_name();
        let owned = name
            .to_str()
            .and_then(|name| name.strip_prefix(".catalog-input-"))
            .and_then(|name| name.strip_suffix(".tmp"))
            .and_then(|id| uuid::Uuid::parse_str(id).ok())
            .is_some();
        if owned && entry.file_type()?.is_file() {
            std::fs::remove_file(entry.path())?;
        }
    }
    Ok(())
}
#[tauri::command]
pub(crate) async fn catalog_local_preview(
    window: tauri::WebviewWindow,
    host: tauri::State<'_, Arc<Host>>,
    expected_generation: u64,
) -> Result<Option<ImportPreview>> {
    let pipeline = local(&window, &host)?;
    let holder = host.inner().clone();
    let guard = holder.dialog()?;
    blocking_local(move || {
        let _guard = guard;
        let Some(selected) = rfd::FileDialog::new()
            .add_filter("Derate Catalog 1.0", &["zip"])
            .pick_file()
        else {
            return Ok(None);
        };
        let mut staged_file = snapshot_file(&selected, &holder.root)?;
        pipeline
            .preview(
                staged_file.file.as_mut().unwrap(),
                expected_generation,
                clock()?,
                Instant::now(),
            )
            .map(Some)
    })
    .await
}
#[tauri::command]
pub(crate) async fn catalog_local_confirm(
    window: tauri::WebviewWindow,
    host: tauri::State<'_, Arc<Host>>,
    token: String,
    replace_source: bool,
    use_older_version: Option<bool>,
    reauthorize_selection: Option<bool>,
) -> Result<u64> {
    let pipeline = local(&window, &host)?;
    blocking_local(move || {
        pipeline.confirm_import_with_selection(
            &token,
            replace_source,
            use_older_version.unwrap_or(false),
            reauthorize_selection.unwrap_or(false),
            clock()?,
            Instant::now(),
        )
    })
    .await
}
#[tauri::command]
pub(crate) async fn catalog_local_discard(
    window: tauri::WebviewWindow,
    host: tauri::State<'_, Arc<Host>>,
    token: String,
) -> Result<()> {
    let pipeline = local(&window, &host)?;
    blocking_local(move || pipeline.discard(&token)).await
}

#[derive(Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub(crate) enum WireChange {
    Usage {
        package_id: String,
        usage: WireUsage,
    },
    Enabled {
        package_id: String,
        enabled: bool,
    },
    Unmount {
        package_id: String,
    },
    Reorder {
        package_ids: Vec<String>,
    },
    DisableBatch {
        package_ids: Vec<String>,
    },
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum WireUsage {
    Reference,
    Selection,
}
impl From<WireChange> for Mutation {
    fn from(value: WireChange) -> Self {
        match value {
            WireChange::Usage { package_id, usage } => Self::Usage {
                package_id,
                usage: match usage {
                    WireUsage::Reference => Usage::Reference,
                    WireUsage::Selection => Usage::Selection,
                },
            },
            WireChange::Enabled {
                package_id,
                enabled,
            } => Self::Enabled {
                package_id,
                enabled,
            },
            WireChange::Unmount { package_id } => Self::Unmount(package_id),
            WireChange::Reorder { package_ids } => Self::Reorder(package_ids),
            WireChange::DisableBatch { package_ids } => Self::DisableBatch(package_ids),
        }
    }
}
#[tauri::command]
pub(crate) async fn catalog_local_change(
    window: tauri::WebviewWindow,
    host: tauri::State<'_, Arc<Host>>,
    expected_generation: u64,
    change: WireChange,
) -> Result<u64> {
    let pipeline = local(&window, &host)?;
    blocking_local(move || pipeline.change(expected_generation, change.into())).await
}
#[tauri::command]
pub(crate) async fn catalog_local_history_preview(
    window: tauri::WebviewWindow,
    host: tauri::State<'_, Arc<Host>>,
    expected_generation: u64,
    package_id: String,
) -> Result<HistoryPreview> {
    let pipeline = local(&window, &host)?;
    blocking_local(move || {
        pipeline.history_preview(expected_generation, &package_id, Instant::now())
    })
    .await
}
#[tauri::command]
pub(crate) async fn catalog_local_history_confirm(
    window: tauri::WebviewWindow,
    host: tauri::State<'_, Arc<Host>>,
    token: String,
) -> Result<u64> {
    let pipeline = local(&window, &host)?;
    blocking_local(move || pipeline.history_confirm(&token, Instant::now())).await
}

#[tauri::command]
pub(crate) async fn catalog_local_seed_restore(
    window: tauri::WebviewWindow,
    host: tauri::State<'_, Arc<Host>>,
    expected_generation: u64,
) -> Result<u64> {
    let pipeline = local(&window, &host)?;
    blocking_local(move || pipeline.restore_seed(expected_generation, clock()?)).await
}

#[cfg(test)]
mod diagnostic_tests {
    use super::*;

    #[test]
    fn catalog_renderer_error_keeps_only_safe_location_and_reason() {
        let error = CatalogError::new("catalog-conflict", "C:/diagnostics/local-only")
            .located("parts.jsonl", Some(2))
            .for_part("sample", "test:TEST-R");
        let value = serde_json::to_value(public_catalog_error(error)).unwrap();
        assert_eq!(value["member"], "parts.jsonl");
        assert_eq!(value["row"], 2);
        assert_eq!(value["partKey"], "test:TEST-R");
        assert_eq!(value["message"], "catalog state or part schema conflict");
        let unknown = CatalogError::new("unknown", "driver details")
            .for_part("sample", "test:/synthetic/invalid");
        let safe = serde_json::to_value(public_catalog_error(unknown)).unwrap();
        assert_eq!(safe["message"], "catalog operation rejected");
        assert!(safe.get("partKey").is_none());
    }
}
