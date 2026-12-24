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
