//! Windows managed console authority, deliberately separate from C4 self-managed
//! CLI and the desktop UI. No caller-selected profile, command, Node or script.
mod egress;
mod launcher;
mod runtime;
mod state;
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
