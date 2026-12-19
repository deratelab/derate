//! Catalog 1.0 exchange and SQLite v6 storage.
#[cfg(test)]
pub(crate) mod archive_test_fixtures;
mod catalog_local;
mod catalog_native_store;
mod catalog_schema;
mod catalog_store;
#[cfg(test)]
mod catalog_store_tests;
pub mod error;
// Shared with the standalone headless `derate-catalog` CLI binary (`pack` is CLI/test-only).
#[allow(dead_code)]
mod exchange;
pub mod file_budget;
pub mod file_frame;
pub mod host;
pub mod package;
pub mod zip_safety;
