//! Desktop Catalog: SQLite persistence, isolated staging, and IPC adapters.
use crate::catalog_format::{error, exchange, package, zip_safety};

#[cfg(test)]
#[path = "../../../tests/support/catalog_archives.rs"]
pub(crate) mod archive_test_fixtures;
mod catalog_local;
mod catalog_native_store;
mod catalog_schema;
mod catalog_store;
#[cfg(test)]
mod catalog_store_tests;
mod file_budget;
mod file_frame;
pub(crate) mod host;

pub(crate) mod catalog_readonly;

pub(crate) mod catalog_batch;

#[cfg(windows)]
mod catalog_lifecycle;
#[cfg(all(windows, any(test, not(feature = "workbench-validation"))))]
pub(in crate::desktop) mod catalog_permit_transport;

#[cfg(all(windows, any(test, not(feature = "workbench-validation"))))]
mod catalog_active_read;
#[cfg(all(windows, test))]
mod catalog_active_tests;

#[cfg(all(windows, any(test, not(feature = "workbench-validation"))))]
mod catalog_active_vfs;

#[cfg(all(windows, not(feature = "workbench-validation")))]
mod catalog_active_bridge;
#[cfg(all(windows, test, not(feature = "workbench-validation")))]
mod catalog_managed_tests;
#[cfg(all(windows, not(feature = "workbench-validation")))]
pub(crate) mod managed_active;
