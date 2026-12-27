//! Standard desktop assembly, including full application command registration.
use super::{catalog, commands, release};
use tauri::Manager;

pub(super) fn run() {
    tauri::Builder::default()
        .manage(commands::serial::SerialState::default())
        .on_window_event(|window, event| {
            if matches!(event, tauri::WindowEvent::Destroyed) {
                window
                    .state::<commands::serial::SerialState>()
                    .on_window_destroyed(window.label());
            }
        })
        .invoke_handler(tauri::generate_handler![
            release::open_derate_releases,
            commands::serial::scan_serial_ports,
            commands::serial::open_serial_port,
            commands::serial::close_serial_port,
            commands::serial::send_serial_data,
            commands::serial::read_serial_data,
            commands::serial::save_serial_log,
            commands::diagnostics::diagnostics_write,
            commands::diagnostics::diagnostics_status,
            commands::diagnostics::diagnostics_export,
            commands::diagnostics::diagnostics_snapshot,
            commands::diagnostics::feedback_export,
            commands::managed_mcp::managed_mcp_status,
            commands::managed_mcp::managed_mcp_choose_node,
            commands::managed_mcp::managed_mcp_detect_nodes,
            commands::managed_mcp::managed_mcp_select_detected,
            commands::managed_mcp::managed_mcp_recheck,
            commands::managed_mcp::managed_mcp_enable,
            commands::managed_mcp::managed_mcp_disable,
            commands::managed_mcp::managed_mcp_enable_catalog,
            commands::managed_mcp::managed_mcp_disable_catalog,
            commands::managed_mcp::managed_mcp_template,
            commands::material_files::material_file_choose,
            commands::material_files::material_file_consume,
            commands::material_files::material_file_cancel,
            commands::material_files::material_file_export,
            catalog::host::local_commands::catalog_local_summary,
            catalog::host::local_commands::catalog_local_parts,
            catalog::host::local_commands::catalog_local_part,
            catalog::host::local_commands::catalog_local_lookup,
            catalog::host::local_commands::catalog_local_hold,
            catalog::host::local_commands::catalog_local_release,
            catalog::host::local_commands::catalog_local_preview,
            catalog::host::local_commands::catalog_local_confirm,
            catalog::host::local_commands::catalog_local_discard,
            catalog::host::local_commands::catalog_local_change,
            catalog::host::local_commands::catalog_local_history_preview,
            catalog::host::local_commands::catalog_local_history_confirm,
            catalog::host::local_commands::catalog_local_seed_restore,
        ])
        .setup(|app| {
            if let Ok(path) = app.path().app_log_dir() {
                tauri::async_runtime::spawn_blocking(move || {
                    let _ = std::fs::create_dir_all(&path);
                    let _ = commands::diagnostics::cleanup_log_archives(&path);
                });
                let target = tauri_plugin_log::Target::new(tauri_plugin_log::TargetKind::Stderr)
                    .filter(|metadata| metadata.target() == "partbench::diagnostics")
                    .format(|out, message, _record| out.finish(format_args!("{message}")));
                let plugin = tauri_plugin_log::Builder::new()
                    .targets([target])
                    .level(log::LevelFilter::Info)
                    .build();
                let _ = app.handle().plugin(plugin);
            }
            let host = catalog::host::attach(app.handle())?;
            app.manage(host);
            #[cfg(windows)]
            if let Ok(controller) = super::managed_mcp::controller::Controller::production() {
                controller.reconcile_catalog_state(None);
            }
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|app, event| {
            if let tauri::RunEvent::ExitRequested { api, code, .. } = event {
                if !catalog::host::exit_ready(app) {
                    api.prevent_exit();
                    catalog::host::request_exit(app, code.unwrap_or(0));
                }
            }
        });
}
