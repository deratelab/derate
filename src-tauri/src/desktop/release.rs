//! Native commands for the public desktop release.
#[cfg(not(feature = "workbench-validation"))]
use tauri::WebviewWindow;

#[cfg(not(feature = "workbench-validation"))]
const RELEASES_URL: &str = "https://github.com/deratelab/derate/releases";

#[cfg(any(test, not(feature = "workbench-validation")))]
fn authorize_main(label: &str) -> Result<(), &'static str> {
    if super::is_main_window(label) {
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
    fn manual_releases_only_authorizes_main() {
        assert_eq!(authorize_main("other-webview"), Err("window-denied"));
        assert_eq!(authorize_main("main"), Ok(()));
    }
}
