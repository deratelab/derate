//! Derate Catalog exchange library and optional native desktop host.
pub mod catalog_format;

#[cfg(feature = "desktop")]
mod desktop;

#[cfg(feature = "desktop")]
#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    desktop::run();
}
