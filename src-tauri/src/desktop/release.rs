//! Native commands for the public desktop release.
#[cfg(not(feature = "workbench-validation"))]
use tauri::WebviewWindow;

#[cfg(not(feature = "workbench-validation"))]
const RELEASES_URL: &str = "https://github.com/deratelab/derate/releases";

#[cfg(any(test, not(feature = "workbench-validation")))]
pub(crate) fn updater_enabled(config: &tauri::Config) -> bool {
    config
        .plugins
        .0
        .get("updater")
        .and_then(|data| data.get("endpoints"))
        .and_then(serde_json::Value::as_array)
        .is_some_and(|endpoints| !endpoints.is_empty())
}

#[cfg(any(test, not(feature = "workbench-validation")))]
fn authorize_main(label: &str) -> Result<(), &'static str> {
    if label == "main" {
        Ok(())
    } else {
        Err("window-denied")
    }
}

#[cfg(not(feature = "workbench-validation"))]
#[tauri::command]
pub(crate) fn open_derate_releases(window: WebviewWindow) -> Result<(), String> {
    authorize_main(window.label())?;
    // Invoke only the platform handler for the fixed public releases URL; no shell or user input.
    #[cfg(target_os = "windows")]
    let launched = std::process::Command::new("rundll32.exe")
        .args(["url.dll,FileProtocolHandler", RELEASES_URL])
        .spawn();
    #[cfg(target_os = "macos")]
    let launched = std::process::Command::new("open").arg(RELEASES_URL).spawn();
    #[cfg(all(unix, not(target_os = "macos")))]
    let launched = std::process::Command::new("xdg-open")
        .arg(RELEASES_URL)
        .spawn();
    launched
        .map(|_| ())
        .map_err(|_| "releases-browser-unavailable".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn public_has_manual_updates_and_only_authorizes_main() {
        let config = serde_json::from_str(include_str!(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/tauri.conf.json"
        )))
        .unwrap();
        assert!(!updater_enabled(&config));
        assert_eq!(authorize_main("other-webview"), Err("window-denied"));
        assert_eq!(authorize_main("main"), Ok(()));
    }
}
