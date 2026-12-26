//! Local desktop controller. The production constructor accepts no paths:
//! only the OS-known authority root and compiled installation binding.
use super::{
    runtime::{self, VerifiedRuntime},
    runtime_error,
    state::{self, StateStore},
};
use crate::catalog_format::Result;
use serde::Serialize;
use std::{
    path::{Path, PathBuf},
    time::{Duration, Instant},
};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(in crate::desktop) struct ManagedStatus {
    pub(super) supported: bool,
    pub(in crate::desktop) state: &'static str,
    pub(super) node_selected: bool,
    pub(super) can_enable: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) node_path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) version: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) architecture: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) source: Option<&'static str>,
    pub(super) min_node_major: u64,
    pub(super) observed_sessions: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(in crate::desktop) code: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) cancelled: Option<bool>,
    pub(super) catalog_available: bool,
}
impl ManagedStatus {
    fn new(value: &'static str) -> Self {
        Self {
            supported: true,
            state: value,
            node_selected: false,
            can_enable: false,
            node_path: None,
            version: None,
            architecture: None,
            source: None,
            min_node_major: runtime::MIN_NODE_MAJOR,
            observed_sessions: 0,
            code: None,
            cancelled: None,
            catalog_available: false,
        }
    }
    pub(in crate::desktop) fn unavailable(code: String) -> Self {
        let mut status = Self::new("unavailable");
        status.code = Some(code);
        status
    }
}
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(in crate::desktop) struct DetectedNodeItem {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(in crate::desktop) token: Option<String>,
    pub(in crate::desktop) path: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(in crate::desktop) version: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(in crate::desktop) architecture: Option<&'static str>,
    pub(in crate::desktop) eligible: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(in crate::desktop) code: Option<&'static str>,
}
#[derive(Debug, Serialize)]
pub(in crate::desktop) struct ManagedTemplate {
    pub(super) command: String,
    pub(super) args: [&'static str; 1],
}
pub(in crate::desktop) fn managed_mcp_allowed(label: &str, identifier: &str) -> bool {
    label == "main" && identifier == "io.github.deratelab.derate"
}
pub(in crate::desktop) struct Controller {
    root: PathBuf,
    install_id: String,
    #[cfg(test)]
    fixture: Option<(PathBuf, Vec<u8>)>,
}
fn deadline() -> Instant {
    Instant::now() + Duration::from_secs(10)
}
impl Controller {
    pub(in crate::desktop) fn production() -> Result<Self> {
        Ok(Self {
            root: state::known_state_root()?,
            install_id: runtime::install_identity().map_err(runtime_error)?,
            #[cfg(test)]
            fixture: None,
        })
    }
    #[cfg(test)]
    pub(super) fn test_fixture(parent: &Path, install_root: &Path, anchor: &[u8]) -> Result<Self> {
        runtime::validate_private_fixture_root(parent).map_err(runtime_error)?;
        if install_root.parent() != Some(parent)
            || !matches!(
                install_root.file_name().and_then(|v| v.to_str()),
                Some("install" | "install with spaces")
            )
        {
            return Err(state::error("managed-unavailable"));
        }
        Ok(Self {
            root: parent.join("managed-mcp-state"),
            install_id: runtime::test_install_identity(install_root, anchor)
                .map_err(runtime_error)?,
            fixture: Some((install_root.to_owned(), anchor.to_vec())),
        })
    }
    #[cfg(test)]
    pub(super) fn install_id(&self) -> &str {
        &self.install_id
    }
    fn store(&self) -> Result<Option<StateStore>> {
        StateStore::find_at(&self.root, &self.install_id)
    }
    fn resolve(&self, node: &Path) -> Result<VerifiedRuntime> {
        #[cfg(test)]
        let resolved = match &self.fixture {
            Some((root, anchor)) => VerifiedRuntime::test_resolve(root, node, anchor),
            None => VerifiedRuntime::resolve(node),
        };
        #[cfg(not(test))]
        let resolved = VerifiedRuntime::resolve(node);
        let runtime = resolved.map_err(runtime_error)?;
        if runtime.identity() != self.install_id {
            return Err(state::error("managed-unavailable"));
        }
        Ok(runtime)
    }
    fn observe(&self, node: &Path) -> Result<state::NodeStamp> {
        #[cfg(test)]
        let observed = match &self.fixture {
            Some((root, anchor)) => runtime::test_observe_selected(root, node, anchor),
            None => runtime::observe_selected(node),
        };
        #[cfg(not(test))]
        let observed = runtime::observe_selected(node);
        observed.map_err(runtime_error)
    }
    fn verified_stamp(
        &self,
        node: &Path,
        end: Instant,
    ) -> Result<(state::NodeStamp, String, VerifiedRuntime)> {
        let runtime = self.resolve(node)?;
        let version = runtime.self_check(end).map_err(runtime_error)?;
        let stamp = runtime.node_stamp().map_err(runtime_error)?;
        Ok((stamp, version, runtime))
    }
    pub(in crate::desktop) fn status(&self) -> ManagedStatus {
        self.read_status()
            .unwrap_or_else(|e| ManagedStatus::unavailable(e.code))
    }
    fn read_status(&self) -> Result<ManagedStatus> {
        let Some(store) = self.store()? else {
            return Ok(ManagedStatus::new("unconfigured"));
        };
        let mut current = store.snapshot(Instant::now() + Duration::from_secs(1))?;
        let mut drift_code = None;
        if current.node_verified {
            // No default/unconfigured probe; configured status observes only
            // the fixed script/manifest and pinned Node metadata, not its hash
            // or executable. Full checks are still mandatory for enable.
            let observed = current
                .node
                .as_deref()
                .ok_or_else(|| state::error("runtime-node-not-selected"))
                .and_then(|node| self.observe(node));
            match observed {
                Ok(stamp) if current.node_stamp.as_ref() == Some(&stamp) => {}
                result => {
                    let code = result
                        .err()
                        .map(|e| e.code)
                        .unwrap_or_else(|| "runtime-recheck-required".into());
                    store.invalidate_observed(&current, Instant::now() + Duration::from_secs(1))?;
                    current = store.snapshot(Instant::now() + Duration::from_secs(1))?;
                    drift_code = Some(code);
                }
            }
        }
        let mut status = ManagedStatus::new(if current.enabled {
            "enabled"
        } else if !store.drained_status(Instant::now() + Duration::from_millis(50))? {
            "stopping"
        } else if current.node.is_none() {
            "unconfigured"
        } else {
            "disabled"
        });
        status.node_selected = current.node.is_some();
        status.node_path = current
            .node
            .as_ref()
            .and_then(|path| path.to_str())
            .map(str::to_owned);
        status.can_enable = status.state == "disabled" && current.node_verified;
        if current.node_verified {
            status.version = current.node_version.clone();
            status.architecture = Some("x64");
            status.source = Some("official-node");
        }
        if current.enabled {
            match store.observed_count(Instant::now() + Duration::from_millis(100)) {
                Ok(n) => status.observed_sessions = n,
                Err(_) => status.code = Some("managed-observation-unavailable".into()),
            }
        } else if status.state == "stopping" {
            status.code = Some("managed-child-stop-incomplete".into());
        } else if status.node_selected && !current.node_verified {
            status.code = Some("runtime-recheck-required".into());
        }
        if drift_code.is_some() {
            status.code = drift_code;
        }
        Ok(status)
    }
    fn result_status(&self, result: Result<()>) -> ManagedStatus {
        let mut status = self.status();
        if let Err(e) = result {
            status.code = Some(e.code);
        }
        status
    }
    pub(in crate::desktop) fn choose(&self, selected: Option<PathBuf>) -> ManagedStatus {
        let Some(node) = selected else {
            let mut status = self.status();
            status.cancelled = Some(true);
            return status;
        };
        self.result_status((|| {
            let status = self.read_status()?;
            if !matches!(status.state, "unconfigured" | "disabled") {
                return Err(state::error("managed-unavailable"));
            }
            if !node.is_absolute() {
                return Err(state::error("runtime-path-invalid"));
            }
            // No authority directory or selected node is persisted until the
            // actual selected runtime has completed its bounded managed probe.
            let verified = self.resolve(&node)?;
            let version = verified.self_check(deadline()).map_err(runtime_error)?;
            let stamp = verified.node_stamp().map_err(runtime_error)?;
            let store = StateStore::initialize_at(&self.root, &self.install_id)?;
            store.select_verified(
                &node,
                stamp,
                version,
                Instant::now() + Duration::from_secs(3),
            )
        })())
    }
    pub(in crate::desktop) fn recheck(&self) -> ManagedStatus {
        self.result_status((|| {
            let store = self
                .store()?
                .ok_or_else(|| state::error("runtime-node-not-selected"))?;
            let end = deadline();
            store.recheck_selected(end, |node| self.verified_stamp(node, end))
        })())
    }
    pub(in crate::desktop) fn enable(&self) -> ManagedStatus {
        self.result_status((|| {
            let store = self
                .store()?
                .ok_or_else(|| state::error("runtime-node-not-selected"))?;
            let end = deadline();
            store
                .enable_selected(end, |node| self.verified_stamp(node, end))
                .map(|_| ())
        })())
    }
    pub(in crate::desktop) fn disable(&self) -> ManagedStatus {
        self.result_status((|| {
            let Some(store) = self.store()? else {
                return Ok(());
            };
            if store.disable(Instant::now() + Duration::from_secs(3))? {
                Ok(())
            } else {
                Err(state::error("managed-child-stop-incomplete"))
            }
        })())
    }
    pub(in crate::desktop) fn template(&self) -> Result<ManagedTemplate> {
        let store = self
            .store()?
            .ok_or_else(|| state::error("runtime-node-not-selected"))?;
        let snapshot = store.snapshot(Instant::now() + Duration::from_secs(1))?;
        if !snapshot.node_verified {
            return Err(state::error("runtime-recheck-required"));
        }
        let node = snapshot
            .node
            .as_deref()
            .ok_or_else(|| state::error("runtime-node-not-selected"))?;
        let runtime = self.resolve(node)?;
        super::launcher::check_selected_stamp(&snapshot, &runtime)?;
        let launcher = runtime.launcher_path().map_err(runtime_error)?;
        let command = launcher
            .to_str()
            .ok_or_else(|| state::error("runtime-path-invalid"))?
            .to_owned();
        Ok(ManagedTemplate {
            command,
            args: ["managed-mcp"],
        })
    }
}
