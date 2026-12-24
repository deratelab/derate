pub(crate) mod catalog;
#[cfg(not(feature = "workbench-validation"))]
mod commands;
#[cfg(not(feature = "workbench-validation"))]
mod production;
mod release;
#[cfg(feature = "workbench-validation")]
mod validation;

pub(super) fn run() {
    #[cfg(feature = "workbench-validation")]
    validation::run();
    #[cfg(not(feature = "workbench-validation"))]
    production::run();
}

#[cfg(all(windows, not(feature = "workbench-validation")))]
pub(crate) mod managed_mcp;
