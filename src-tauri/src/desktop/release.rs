//! Native release entry points. External windows never receive main-window authority.
#[cfg(any(test, not(feature = "workbench-validation")))]
use tauri::Url;
#[cfg(not(feature = "workbench-validation"))]
use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

#[cfg(not(feature = "workbench-validation"))]
const RELEASES_URL: &str = "https://github.com/deratelab/derate/releases";

#[cfg(feature = "workbench-validation")]
pub(crate) fn validation_identifier(config: &tauri::Config) -> Option<&str> {
    config
        .plugins
        .0
        .get("derateBuild")?
        .get("validationIdentifier")?
        .as_str()
}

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

#[cfg(any(test, not(feature = "workbench-validation")))]
fn admin_endpoint(config: &tauri::Config) -> Option<Url> {
    let text = config
        .plugins
        .0
        .get("derateBuild")?
        .get("remoteAdminUrl")?
        .as_str()?;
    let url = Url::parse(text).ok()?;
    (url.scheme() == "https"
        && url.has_host()
        && url.username().is_empty()
        && url.password().is_none()
        && url.query().is_none()
        && url.fragment().is_none())
    .then_some(url)
}

#[cfg(not(feature = "workbench-validation"))]
#[tauri::command]
pub(crate) async fn open_remote_admin(app: AppHandle, window: WebviewWindow) -> Result<(), String> {
    authorize_main(window.label())?;
    // Do not accept an IPC URL/label or grant the frontend generic window creation.
    let url = admin_endpoint(app.config()).ok_or("remote-admin-disabled")?;
    if let Some(existing) = app.get_webview_window("admin") {
        existing.show().map_err(|_| "admin-window-unavailable")?;
        return existing
            .set_focus()
            .map_err(|_| "admin-window-unavailable".into());
    }
    WebviewWindowBuilder::new(&app, "admin", WebviewUrl::External(url))
        .title("管理后台")
        .inner_size(1280.0, 800.0)
        .min_inner_size(1024.0, 680.0)
        .center()
        .build()
        .map(|_| ())
        .map_err(|_| "admin-window-unavailable".into())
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
    use serde_json::{json, Value};

    #[test]
    fn public_has_no_remote_admin_or_updater_and_does_not_authorize_remote_window() {
        let config = serde_json::from_str(include_str!(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/tauri.conf.json"
        )))
        .unwrap();
        assert!(admin_endpoint(&config).is_none());
        assert!(!updater_enabled(&config));
        assert_eq!(authorize_main("remote-admin"), Err("window-denied"));
        assert_eq!(authorize_main("admin"), Err("window-denied"));
        assert_eq!(authorize_main("main"), Ok(()));
    }

    #[test]
    fn external_admin_uses_only_an_explicit_sanitized_https_build_url() {
        let mut raw: Value = serde_json::from_str(include_str!(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/tauri.conf.json"
        )))
        .unwrap();
        for url in [
            "",
            "https://example.test/?credential=bad",
            "https://a:b@example.test/admin",
            "http://example.test/admin",
            "https://example.test/admin#fragment",
            "file:///C:/test",
        ] {
            raw["plugins"]["derateBuild"]["remoteAdminUrl"] = json!(url);
            assert!(admin_endpoint(&serde_json::from_value(raw.clone()).unwrap()).is_none());
        }
        raw["plugins"]["derateBuild"]["remoteAdminUrl"] = json!("https://example.test/admin");
        let config = serde_json::from_value(raw).unwrap();
        assert_eq!(
            admin_endpoint(&config).unwrap().as_str(),
            "https://example.test/admin"
        );
    }
}
