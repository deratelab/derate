pub(crate) mod catalog;
mod commands;

pub(in crate::desktop) const MAIN_WINDOW: &str = "main";

pub(in crate::desktop) fn is_main_window(label: &str) -> bool {
    label == MAIN_WINDOW
}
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

#[cfg(windows)]
pub(crate) mod win32;
