//! Local-only Settings commands. The caller can supply no executable,
//! path, profile, command, arguments or environment.
use serde_json::Value;
use tauri::Manager;

fn allowed(window: &tauri::WebviewWindow) -> Result<(), String> {
    #[cfg(windows)]
    let ok = super::super::managed_mcp::controller::managed_mcp_allowed(
        window.label(),
        &window.app_handle().config().identifier,
    );
    #[cfg(not(windows))]
    let ok = window.label() == "main"
        && window.app_handle().config().identifier == "io.github.deratelab.derate";
    if ok {
        Ok(())
    } else {
        Err("managed-unavailable".into())
    }
}
#[cfg(windows)]
fn response(status: super::super::managed_mcp::controller::ManagedStatus) -> Result<Value, String> {
    serde_json::to_value(status).map_err(|_| "managed-unavailable".into())
}
#[cfg(not(windows))]
fn unavailable() -> Result<Value, String> {
    Ok(
        serde_json::json!({"supported":false,"state":"unavailable","nodeSelected":false,"canEnable":false,"observedSessions":0,"code":"managed-platform-unavailable","catalogAvailable":false}),
    )
}

#[cfg(windows)]
async fn status_action(
    run: impl FnOnce(
            super::super::managed_mcp::controller::Controller,
        ) -> super::super::managed_mcp::controller::ManagedStatus
        + Send
        + 'static,
) -> Result<Value, String> {
    use super::super::managed_mcp::controller::{Controller, ManagedStatus};
    tauri::async_runtime::spawn_blocking(move || match Controller::production() {
        Ok(controller) => response(run(controller)),
        Err(e) => response(ManagedStatus::unavailable(e.code)),
    })
    .await
    .map_err(|_| "managed-unavailable".to_owned())?
}
#[tauri::command]
pub async fn managed_mcp_status(window: tauri::WebviewWindow) -> Result<Value, String> {
    allowed(&window)?;
    #[cfg(windows)]
    {
        status_action(|controller| controller.status()).await
    }
    #[cfg(not(windows))]
    {
        unavailable()
    }
}
#[tauri::command]
pub async fn managed_mcp_choose_node(window: tauri::WebviewWindow) -> Result<Value, String> {
    allowed(&window)?;
    #[cfg(windows)]
    {
        status_action(|controller| {
            use std::sync::atomic::{AtomicBool, Ordering};
            static PICKING: AtomicBool = AtomicBool::new(false);
            let mut before = controller.status();
            if !matches!(before.state, "unconfigured" | "disabled") {
                if before.code.is_none() {
                    before.code = Some("managed-unavailable".into());
                }
                return before;
            }
            if PICKING
                .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
                .is_err()
            {
                before.code = Some("managed-dialog-busy".into());
                return before;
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
            controller.choose(selected)
        })
        .await
    }
    #[cfg(not(windows))]
    {
        unavailable()
    }
}
#[tauri::command]
pub async fn managed_mcp_recheck(window: tauri::WebviewWindow) -> Result<Value, String> {
    allowed(&window)?;
    #[cfg(windows)]
    {
        status_action(|controller| controller.recheck()).await
    }
    #[cfg(not(windows))]
    {
        unavailable()
    }
}
#[tauri::command]
pub async fn managed_mcp_enable(window: tauri::WebviewWindow) -> Result<Value, String> {
    allowed(&window)?;
    #[cfg(windows)]
    {
        status_action(|controller| controller.enable()).await
    }
    #[cfg(not(windows))]
    {
        unavailable()
    }
}
#[tauri::command]
pub async fn managed_mcp_disable(window: tauri::WebviewWindow) -> Result<Value, String> {
    allowed(&window)?;
    #[cfg(windows)]
    {
        status_action(|controller| controller.disable()).await
    }
    #[cfg(not(windows))]
    {
        unavailable()
    }
}
#[tauri::command]
pub async fn managed_mcp_template(window: tauri::WebviewWindow) -> Result<Value, String> {
    allowed(&window)?;
    #[cfg(windows)]
    {
        use super::super::managed_mcp::controller::Controller;
        tauri::async_runtime::spawn_blocking(|| {
            let template = Controller::production()
                .and_then(|c| c.template())
                .map_err(|e| e.code)?;
            serde_json::to_value(template).map_err(|_| "managed-unavailable".into())
        })
        .await
        .map_err(|_| "managed-unavailable".to_owned())?
    }
    #[cfg(not(windows))]
    {
        Err("managed-platform-unavailable".into())
    }
}
