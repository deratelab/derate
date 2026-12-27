//! Deliberately limited shell for isolated Workbench validation.
use super::catalog::host::{self, attach, local_commands};
use tauri::Manager;

pub(super) fn run() {
    tauri::Builder::default()
        .setup(|app| {
            if app.config().identifier != "io.github.deratelab.derate.validation" {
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
            super::commands::material_files::material_file_choose,
            super::commands::material_files::material_file_consume,
            super::commands::material_files::material_file_cancel,
            super::commands::material_files::material_file_export
        ])
        .build(tauri::generate_context!())
        .expect("error while building validation application")
        .run(|app, event| {
            if let tauri::RunEvent::ExitRequested { api, code, .. } = event {
                if !host::exit_ready(app) {
                    api.prevent_exit();
                    host::request_exit(app, code.unwrap_or(0));
                }
            }
        });
}
