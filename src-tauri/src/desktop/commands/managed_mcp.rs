//! Local-only Settings commands. The caller can supply no executable,
//! path, profile, command, arguments or environment.
use serde_json::Value;
use tauri::Manager;

fn allowed(window: &tauri::WebviewWindow) -> Result<(), String> {
    #[cfg(windows)]
    let ok = crate::desktop::managed_mcp::controller::managed_mcp_allowed(
        window.label(),
        &window.app_handle().config().identifier,
    );
    #[cfg(not(windows))]
    let ok = crate::desktop::is_main_window(window.label())
        && window.app_handle().config().identifier == "io.github.deratelab.derate";
    if ok {
        Ok(())
    } else {
        Err("managed-unavailable".into())
    }
}
#[cfg(windows)]
mod platform {
    use super::*;
    fn response(
        status: crate::desktop::managed_mcp::controller::ManagedStatus,
    ) -> Result<Value, String> {
        serde_json::to_value(status).map_err(|_| "managed-unavailable".into())
    }
    fn detected_store(
    ) -> &'static std::sync::Mutex<std::collections::HashMap<String, std::path::PathBuf>> {
        static DETECTED: std::sync::OnceLock<
            std::sync::Mutex<std::collections::HashMap<String, std::path::PathBuf>>,
        > = std::sync::OnceLock::new();
        DETECTED.get_or_init(|| std::sync::Mutex::new(std::collections::HashMap::new()))
    }

    fn consume_token(token: &str) -> Option<std::path::PathBuf> {
        if token.len() > 64 || uuid::Uuid::parse_str(token).is_err() {
            return None;
        }
        detected_store().lock().ok()?.remove(token)
    }
    fn catalog_host(
        window: &tauri::WebviewWindow,
    ) -> Option<std::sync::Arc<crate::desktop::catalog::host::Host>> {
        window
            .try_state::<std::sync::Arc<crate::desktop::catalog::host::Host>>()
            .map(|state| state.inner().clone())
    }
    fn enrich_status(
        controller: &crate::desktop::managed_mcp::controller::Controller,
        host: Option<&crate::desktop::catalog::host::Host>,
        status: &mut crate::desktop::managed_mcp::controller::ManagedStatus,
    ) {
        let Some(host) = host else {
            controller.apply_catalog_host(status, false, None);
            return;
        };
        let live_pipe = host.active_catalog_pipe();
        controller.apply_catalog_host(status, host.catalog_sharing_ready(), live_pipe.as_deref());
    }
    async fn selection_action(
        host: Option<std::sync::Arc<crate::desktop::catalog::host::Host>>,
        pick: impl FnOnce() -> Result<Option<std::path::PathBuf>, &'static str> + Send + 'static,
    ) -> Result<Value, String> {
        use crate::desktop::managed_mcp::controller::{Controller, ManagedStatus};
        tauri::async_runtime::spawn_blocking(move || match Controller::production() {
            Ok(controller) => {
                let mut before = controller.status();
                if !matches!(before.state, "unconfigured" | "disabled") {
                    before
                        .code
                        .get_or_insert_with(|| "managed-unavailable".into());
                    enrich_status(&controller, host.as_deref(), &mut before);
                    return response(before);
                }
                match pick() {
                    Ok(path) => {
                        let mut status = controller.choose(path);
                        enrich_status(&controller, host.as_deref(), &mut status);
                        response(status)
                    }
                    Err(code) => {
                        before.code = Some(code.into());
                        enrich_status(&controller, host.as_deref(), &mut before);
                        response(before)
                    }
                }
            }
            Err(e) if e.code == "managed-materials-unavailable" => match pick() {
                Ok(path) => response(ManagedStatus::preview(path)),
                Err(code) => response(ManagedStatus::unavailable(code.into())),
            },
            Err(e) => response(ManagedStatus::unavailable(e.code)),
        })
        .await
        .map_err(|_| "managed-unavailable".to_owned())?
    }

    async fn status_action(
        host: Option<std::sync::Arc<crate::desktop::catalog::host::Host>>,
        run: impl FnOnce(
                crate::desktop::managed_mcp::controller::Controller,
                Option<&crate::desktop::catalog::host::Host>,
            ) -> crate::desktop::managed_mcp::controller::ManagedStatus
            + Send
            + 'static,
    ) -> Result<Value, String> {
        use crate::desktop::managed_mcp::controller::{Controller, ManagedStatus};
        tauri::async_runtime::spawn_blocking(move || match Controller::production() {
            Ok(controller) => {
                let mut status = run(controller.clone(), host.as_deref());
                enrich_status(&controller, host.as_deref(), &mut status);
                response(status)
            }
            Err(e) => response(ManagedStatus::unavailable(e.code)),
        })
        .await
        .map_err(|_| "managed-unavailable".to_owned())?
    }

    pub(super) async fn managed_mcp_status(window: tauri::WebviewWindow) -> Result<Value, String> {
        let host = catalog_host(&window);
        status_action(host, |controller, host| {
            let live_pipe = host.and_then(|h| h.active_catalog_pipe());
            controller.reconcile_catalog_state(live_pipe.as_deref());
            let mut status = controller.status();
            if status.state != "enabled" || live_pipe.is_none() {
                if let Some(host) = host.filter(|h| h.sharing_pending()) {
                    if let Err(error) = host.stop_active_catalog_sharing(
                        std::time::Instant::now() + std::time::Duration::from_secs(3),
                    ) {
                        status.state = "stopping";
                        status.can_enable = false;
                        status.code = Some(error.code);
                    }
                }
            }
            status
        })
        .await
    }

    pub(super) async fn managed_mcp_choose_node(
        window: tauri::WebviewWindow,
    ) -> Result<Value, String> {
        let host = catalog_host(&window);
        selection_action(host, || {
            use std::sync::atomic::{AtomicBool, Ordering};
            static PICKING: AtomicBool = AtomicBool::new(false);
            if PICKING
                .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
                .is_err()
            {
                return Err("managed-dialog-busy");
            }
            struct Guard;
            impl Drop for Guard {
                fn drop(&mut self) {
                    PICKING.store(false, Ordering::Release);
                }
            }
            let _guard = Guard;
            let selected = rfd::FileDialog::new()
                .set_title("Node.js")
                .add_filter("Node.js executable", &["exe"])
                .pick_file();
            Ok(selected)
        })
        .await
    }

    pub(super) async fn managed_mcp_detect_nodes(
        _window: tauri::WebviewWindow,
    ) -> Result<Value, String> {
        use crate::desktop::managed_mcp::{controller::DetectedNodeItem, runtime};
        use std::time::{Duration, Instant};
        let end = Instant::now() + Duration::from_secs(8);
        tauri::async_runtime::spawn_blocking(move || {
            detected_store()
                .lock()
                .map_err(|_| "managed-unavailable".to_owned())?
                .clear();
            let detected = runtime::detect_local_nodes(end).map_err(str::to_owned)?;
            let mut items = Vec::with_capacity(detected.len());
            let mut tokens = std::collections::HashMap::new();
            for entry in detected {
                let Some(path_str) = entry.path.to_str().map(str::to_owned) else {
                    continue;
                };
                let token = if entry.eligible {
                    let id = uuid::Uuid::new_v4().to_string();
                    tokens.insert(id.clone(), entry.path);
                    Some(id)
                } else {
                    None
                };
                items.push(DetectedNodeItem {
                    token,
                    path: path_str,
                    version: entry.version,
                    architecture: entry.architecture,
                    eligible: entry.eligible,
                    code: entry.code,
                });
            }
            if let Ok(mut guard) = detected_store().lock() {
                *guard = tokens;
            }
            serde_json::to_value(items).map_err(|_| "managed-unavailable".to_owned())
        })
        .await
        .map_err(|_| "managed-unavailable".to_owned())?
    }

    pub(super) async fn managed_mcp_select_detected(
        window: tauri::WebviewWindow,
        token: String,
    ) -> Result<Value, String> {
        let host = catalog_host(&window);
        let selected = consume_token(&token);
        selection_action(host, move || {
            selected.map(Some).ok_or("runtime-node-not-selected")
        })
        .await
    }

    pub(super) async fn managed_mcp_recheck(window: tauri::WebviewWindow) -> Result<Value, String> {
        let host = catalog_host(&window);
        status_action(host, |controller, host| {
            let mut status = controller.recheck();
            if status.state != "enabled" {
                if let Some(host) = host.filter(|h| h.sharing_pending()) {
                    if let Err(error) = host.stop_active_catalog_sharing(
                        std::time::Instant::now() + std::time::Duration::from_secs(3),
                    ) {
                        status.state = "stopping";
                        status.can_enable = false;
                        status.code = Some(error.code);
                    }
                }
            }
            status
        })
        .await
    }

    pub(super) async fn managed_mcp_enable(window: tauri::WebviewWindow) -> Result<Value, String> {
        let host = catalog_host(&window);
        status_action(host, |controller, _| controller.enable()).await
    }

    pub(super) async fn managed_mcp_disable(window: tauri::WebviewWindow) -> Result<Value, String> {
        let host = catalog_host(&window);
        status_action(host, |controller, host| {
            let sharing_error =
                host.and_then(|h| h.disable_active_catalog_sharing(&controller).err());
            let mut status = controller.disable();
            if let Some(error) = sharing_error {
                status.state = "stopping";
                status.can_enable = false;
                status.code = Some(error.code);
            }
            status
        })
        .await
    }

    pub(super) async fn managed_mcp_enable_catalog(
        window: tauri::WebviewWindow,
    ) -> Result<Value, String> {
        let host = catalog_host(&window);
        status_action(host, |controller, host| {
            let result = match host {
                Some(host) => host.enable_active_catalog_sharing(&controller),
                None => Err(crate::catalog_format::CatalogError::new(
                    "query-unavailable",
                    "Local Catalog host unavailable",
                )),
            };
            let mut status = controller.status();
            if let Err(error) = result {
                status.code = Some(error.code);
            }
            status
        })
        .await
    }

    pub(super) async fn managed_mcp_disable_catalog(
        window: tauri::WebviewWindow,
    ) -> Result<Value, String> {
        let host = catalog_host(&window);
        status_action(host, |controller, host| {
            let result = match host {
                Some(host) => host.disable_active_catalog_sharing(&controller),
                None => controller
                    .revoke_active_catalog(
                        std::time::Instant::now() + std::time::Duration::from_secs(3),
                    )
                    .map_err(Into::into),
            };
            let mut status = controller.status();
            if let Err(error) = result {
                status.code = Some(error.code);
            }
            status
        })
        .await
    }

    pub(super) async fn managed_mcp_template(
        _window: tauri::WebviewWindow,
    ) -> Result<Value, String> {
        use crate::desktop::managed_mcp::controller::Controller;
        tauri::async_runtime::spawn_blocking(|| {
            let template = Controller::production()
                .and_then(|c| c.template())
                .map_err(|e| e.code)?;
            serde_json::to_value(template).map_err(|_| "managed-unavailable".into())
        })
        .await
        .map_err(|_| "managed-unavailable".to_owned())?
    }

    #[cfg(test)]
    #[test]
    fn detected_candidate_can_only_be_consumed_once() {
        let token = uuid::Uuid::new_v4().to_string();
        let path = std::path::PathBuf::from(r"C:\node.exe");
        detected_store()
            .lock()
            .unwrap()
            .insert(token.clone(), path.clone());
        assert_eq!(consume_token(&token), Some(path));
        assert_eq!(consume_token(&token), None);
    }
}

#[cfg(not(windows))]
mod platform {
    use super::*;
    fn unavailable() -> Result<Value, String> {
        Ok(
            serde_json::json!({"supported":false,"state":"unavailable","nodeSelected":false,"canEnable":false,"minNodeMajor":20,"observedSessions":0,"code":"managed-platform-unavailable","catalogAvailable":false,"catalogMode":"off","canEnableCatalog":false}),
        )
    }

    pub(super) async fn managed_mcp_status(_window: tauri::WebviewWindow) -> Result<Value, String> {
        unavailable()
    }

    pub(super) async fn managed_mcp_choose_node(
        _window: tauri::WebviewWindow,
    ) -> Result<Value, String> {
        unavailable()
    }

    pub(super) async fn managed_mcp_detect_nodes(
        _window: tauri::WebviewWindow,
    ) -> Result<Value, String> {
        Ok(serde_json::json!([]))
    }

    pub(super) async fn managed_mcp_select_detected(
        _window: tauri::WebviewWindow,
        token: String,
    ) -> Result<Value, String> {
        let _ = token;
        unavailable()
    }

    pub(super) async fn managed_mcp_recheck(
        _window: tauri::WebviewWindow,
    ) -> Result<Value, String> {
        unavailable()
    }

    pub(super) async fn managed_mcp_enable(_window: tauri::WebviewWindow) -> Result<Value, String> {
        unavailable()
    }

    pub(super) async fn managed_mcp_disable(
        _window: tauri::WebviewWindow,
    ) -> Result<Value, String> {
        unavailable()
    }

    pub(super) async fn managed_mcp_enable_catalog(
        _window: tauri::WebviewWindow,
    ) -> Result<Value, String> {
        unavailable()
    }

    pub(super) async fn managed_mcp_disable_catalog(
        _window: tauri::WebviewWindow,
    ) -> Result<Value, String> {
        unavailable()
    }

    pub(super) async fn managed_mcp_template(
        _window: tauri::WebviewWindow,
    ) -> Result<Value, String> {
        Err("managed-platform-unavailable".into())
    }
}

#[tauri::command]
pub async fn managed_mcp_status(window: tauri::WebviewWindow) -> Result<Value, String> {
    allowed(&window)?;
    platform::managed_mcp_status(window).await
}

#[tauri::command]
pub async fn managed_mcp_choose_node(window: tauri::WebviewWindow) -> Result<Value, String> {
    allowed(&window)?;
    platform::managed_mcp_choose_node(window).await
}

#[tauri::command]
pub async fn managed_mcp_detect_nodes(window: tauri::WebviewWindow) -> Result<Value, String> {
    allowed(&window)?;
    platform::managed_mcp_detect_nodes(window).await
}

#[tauri::command]
pub async fn managed_mcp_select_detected(
    window: tauri::WebviewWindow,
    token: String,
) -> Result<Value, String> {
    allowed(&window)?;
    platform::managed_mcp_select_detected(window, token).await
}

#[tauri::command]
pub async fn managed_mcp_recheck(window: tauri::WebviewWindow) -> Result<Value, String> {
    allowed(&window)?;
    platform::managed_mcp_recheck(window).await
}

#[tauri::command]
pub async fn managed_mcp_enable(window: tauri::WebviewWindow) -> Result<Value, String> {
    allowed(&window)?;
    platform::managed_mcp_enable(window).await
}

#[tauri::command]
pub async fn managed_mcp_disable(window: tauri::WebviewWindow) -> Result<Value, String> {
    allowed(&window)?;
    platform::managed_mcp_disable(window).await
}

#[tauri::command]
pub async fn managed_mcp_enable_catalog(window: tauri::WebviewWindow) -> Result<Value, String> {
    allowed(&window)?;
    platform::managed_mcp_enable_catalog(window).await
}

#[tauri::command]
pub async fn managed_mcp_disable_catalog(window: tauri::WebviewWindow) -> Result<Value, String> {
    allowed(&window)?;
    platform::managed_mcp_disable_catalog(window).await
}

#[tauri::command]
pub async fn managed_mcp_template(window: tauri::WebviewWindow) -> Result<Value, String> {
    allowed(&window)?;
    platform::managed_mcp_template(window).await
}
