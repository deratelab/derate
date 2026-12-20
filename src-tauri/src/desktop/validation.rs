//! Deliberately limited shell for isolated Workbench validation.
use super::catalog::host::{self, attach, local_commands};
use tauri::Manager;

pub(super) fn run() {
    tauri::Builder::default()
        .setup(|app| {
            if super::release::validation_identifier(app.config())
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
            host::material_file_choose,
            host::material_file_consume,
            host::material_file_cancel,
            host::material_file_export
        ])
        .run(tauri::generate_context!())
        .expect("error while running validation application");
}
