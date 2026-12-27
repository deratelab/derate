//! Windows managed console authority, deliberately separate from standalone self-managed
//! CLI and the desktop UI. No caller-selected profile, command, Node or script.
mod egress;
pub(in crate::desktop) mod launcher;
pub(in crate::desktop) mod runtime;
pub(in crate::desktop) mod state;
#[cfg(test)]
mod tests;
pub(super) const TOOL_NAMES: [&str; 5] = [
    "bom_precheck",
    "calculate_circuit",
    "catalog_overview",
    "catalog_query",
    "parse_part_number",
];
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct ManagedMcpError {
    pub(crate) code: String,
    pub(crate) message: String,
}
pub(crate) type Result<T> = std::result::Result<T, ManagedMcpError>;
impl ManagedMcpError {
    pub(crate) fn new(code: &str, message: impl Into<String>) -> Self {
        Self {
            code: code.into(),
            message: message.into(),
        }
    }
}
impl std::fmt::Display for ManagedMcpError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}: {}", self.code, self.message)
    }
}
impl std::error::Error for ManagedMcpError {}
impl From<std::io::Error> for ManagedMcpError {
    fn from(e: std::io::Error) -> Self {
        Self::new("file-unavailable", e.to_string())
    }
}
impl From<serde_json::Error> for ManagedMcpError {
    fn from(e: serde_json::Error) -> Self {
        Self::new("json-invalid", e.to_string())
    }
}
impl From<crate::catalog_format::CatalogError> for ManagedMcpError {
    fn from(e: crate::catalog_format::CatalogError) -> Self {
        Self::new(&e.code, "active Catalog request unavailable")
    }
}
impl From<ManagedMcpError> for crate::catalog_format::CatalogError {
    fn from(e: ManagedMcpError) -> Self {
        Self::new(&e.code, e.message)
    }
}
pub(crate) fn run() -> Result<()> {
    launcher::run()
}
fn runtime_error(code: &'static str) -> ManagedMcpError {
    ManagedMcpError::new(code, "managed MCP unavailable")
}

mod native_child;

mod active;

pub(in crate::desktop) mod controller;
#[cfg(test)]
mod controller_tests;
