//! Derate Catalog exchange library and optional native desktop host.
pub mod catalog_format;

#[cfg(feature = "desktop")]
mod desktop;

#[cfg(feature = "desktop")]
pub fn run() {
    desktop::run();
}

#[cfg(feature = "desktop")]
pub use desktop::catalog::catalog_readonly::{lookup_profile, query_profile, summary_profile};

#[cfg(feature = "desktop")]
pub use desktop::catalog::catalog_batch::batch_profile;

/// Fixed managed console entry; no caller-provided authority.
#[cfg(all(feature = "desktop", windows, not(feature = "workbench-validation")))]
pub fn managed_mcp() -> catalog_format::Result<()> {
    desktop::managed_mcp::run()
}

/// Fixed isolated active-Catalog reader subprocess entry; no caller-provided authority.
#[cfg(all(feature = "desktop", windows, not(feature = "workbench-validation")))]
pub fn managed_mcp_reader() -> catalog_format::Result<()> {
    desktop::catalog::managed_active::run_reader_cli()
}
