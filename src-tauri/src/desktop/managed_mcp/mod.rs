//! Windows managed console authority, deliberately separate from standalone self-managed
//! CLI and the desktop UI. No caller-selected profile, command, Node or script.
mod egress;
pub(in crate::desktop) mod launcher;
pub(in crate::desktop) mod runtime;
pub(in crate::desktop) mod state;
#[cfg(test)]
mod tests;
use crate::catalog_format::{CatalogError, Result};
pub(crate) fn run() -> Result<()> {
    launcher::run()
}
fn runtime_error(code: &'static str) -> CatalogError {
    CatalogError::new(code, "managed MCP unavailable")
}

mod native_child;

#[cfg(test)]
mod active;

pub(in crate::desktop) mod controller;
#[cfg(test)]
mod controller_tests;
