#![cfg(feature = "desktop")]

#[path = "../catalog/mod.rs"]
mod catalog;
#[cfg(not(feature = "workbench-validation"))]
#[path = "../commands/mod.rs"]
mod commands;
mod release;

#[cfg(not(feature = "workbench-validation"))]
use tauri::Manager;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    #[cfg(feature = "workbench-validation")]
    return catalog::host::run();

    #[cfg(not(feature = "workbench-validation"))]
    tauri::Builder::default()
        .manage(commands::serial::SerialState::default())
        .on_window_event(|window, event| {
            if matches!(event, tauri::WindowEvent::Destroyed) {
                window
                    .state::<commands::serial::SerialState>()
                    .on_window_destroyed(window.label());
            }
        })
        // 应用内在线更新：updater 负责检查/下载/安装（配置见 tauri.conf.json plugins.updater），
        // process 负责安装完成后 relaunch 重启
        .plugin(tauri_plugin_process::init())
        .invoke_handler(tauri::generate_handler![
            release::open_derate_releases,
            release::open_remote_admin,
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
            catalog::host::material_file_choose,
            catalog::host::material_file_consume,
            catalog::host::material_file_cancel,
            catalog::host::material_file_export,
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
            if release::updater_enabled(app.config()) {
                app.handle()
                    .plugin(tauri_plugin_updater::Builder::new().build())?;
            }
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
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
