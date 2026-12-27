//! One authenticated host control connection, no file path or reader process.
use super::catalog_permit_transport::{Channel, VerifiedImage};
use crate::catalog_format::{CatalogError, Result};
use serde::{Deserialize, Serialize};
use std::time::Instant;
pub(super) const MAX_REQUEST: usize = 512 * 1024;
pub(super) const MAX_OUTPUT: usize = 40 * 1024 * 1024;
fn denied() -> CatalogError {
    CatalogError::new("query-unavailable", "active Catalog unavailable")
}
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct ControlRequest {
    pub(super) request_id: u64,
    pub(super) remaining_ms: u64,
    pub(super) body_len: usize,
}
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct ControlResponse {
    pub(super) request_id: u64,
    pub(super) body_len: usize,
    pub(super) error_code: Option<String>,
}
pub(in crate::desktop) struct HostControl {
    channel: Option<Channel>,
    _image: VerifiedImage,
    pipe: String,
}
impl HostControl {
    pub(in crate::desktop) fn connect(pipe: &str, deadline: Instant) -> Result<Self> {
        #[cfg(test)]
        let exe = std::env::current_exe()?;
        #[cfg(not(test))]
        let exe = super::catalog_permit_transport::sibling_exe("derate.exe")?;
        let image = VerifiedImage::pin(&exe)?;
        let channel = Channel::connect(pipe, &image, deadline)?;
        if channel.peer().process_identity().0 == std::process::id() {
            return Err(denied());
        }
        Ok(Self {
            channel: Some(channel),
            _image: image,
            pipe: pipe.to_owned(),
        })
    }
    pub(in crate::desktop) fn matches(&self, pipe: &str) -> bool {
        self.pipe == pipe && self.is_live()
    }
    pub(in crate::desktop) fn is_live(&self) -> bool {
        self.channel.as_ref().is_some_and(Channel::is_live)
    }
    pub(in crate::desktop) fn read(
        &mut self,
        request_id: u64,
        request: &serde_json::Value,
        deadline: Instant,
        cancelled: impl Fn() -> bool,
    ) -> Result<Vec<serde_json::Value>> {
        let mut channel = self.channel.take().ok_or_else(denied)?;
        let body = serde_json::to_vec(request)?;
        let remaining = deadline
            .saturating_duration_since(Instant::now())
            .as_millis()
            .min(2000) as u64;
        if request_id == 0 || remaining == 0 || body.len() > MAX_REQUEST || cancelled() {
            return Err(denied());
        }
        channel.send(
            &ControlRequest {
                request_id,
                remaining_ms: remaining,
                body_len: body.len(),
            },
            deadline,
        )?;
        channel.send_blob(&body, MAX_REQUEST, deadline, &cancelled)?;
        let response: ControlResponse = channel.receive_if(deadline, &cancelled)?;
        if response.request_id != request_id || cancelled() {
            return Err(denied());
        }
        if let Some(code) = response.error_code {
            if response.body_len != 0 {
                return Err(denied());
            }
            let code = match code.as_str() {
                "stale-generation" => "stale-generation",
                "query-budget" => "query-budget",
                "timeout" => "timeout",
                "cancelled" => "cancelled",
                "query-invalid" => "query-invalid",
                "package-limit" => "package-limit",
                "database-recovery-required" => "database-recovery-required",
                "catalog-profile-in-use" => "catalog-profile-in-use",
                _ => "query-unavailable",
            };
            self.channel = Some(channel);
            return Ok(vec![serde_json::json!({"type":"error","errorCode":code})]);
        }
        let data = channel.receive_blob(response.body_len, MAX_OUTPUT, deadline, &cancelled)?;
        if data.last() != Some(&b'\n') || cancelled() {
            return Err(denied());
        }
        let mut frames = Vec::new();
        for frame in data[..data.len() - 1].split(|b| *b == b'\n') {
            if frame.is_empty() || frame.len() > 4 * 1024 * 1024 {
                return Err(denied());
            }
            frames.push(serde_json::from_slice::<serde_json::Value>(frame).map_err(|_| denied())?);
        }
        if frames.last().and_then(|v| v["type"].as_str()) != Some("complete")
            || frames[..frames.len() - 1]
                .iter()
                .any(|v| v["type"] == "complete" || v["type"] == "error")
        {
            return Err(denied());
        }
        if cancelled() || !channel.is_live() {
            return Err(denied());
        }
        self.channel = Some(channel);
        Ok(frames)
    }
}

#[cfg(test)]
use crate::desktop::managed_mcp::runtime::validate_private_fixture_root;
#[cfg(test)]
use std::{io::Write, path::Path, time::Duration};
#[cfg(test)]
fn check_profile(profile: &Path) -> Result<()> {
    let parent = profile.parent().ok_or_else(denied)?;
    if profile.file_name().and_then(|n| n.to_str()) != Some("catalog")
        || !parent
            .file_name()
            .and_then(|n| n.to_str())
            .is_some_and(|n| n.starts_with("derate-managed-catalog-test-"))
    {
        return Err(denied());
    }
    validate_private_fixture_root(parent).map_err(|_| denied())?;
    Ok(())
}
/// Fixed, validation-only observability points for deterministic withdrawal
/// tests. Only our verified private synthetic root can contain these markers.
#[cfg(test)]
pub(in crate::desktop) fn pause(profile: &Path, phase: &str, deadline: Instant) -> Result<()> {
    check_profile(profile)?;
    if ![
        "snapshot",
        "read-closed",
        "broker-queued",
        "rpc-serialized",
        "post-read-done",
    ]
    .contains(&phase)
    {
        return Err(denied());
    }
    let root = profile.parent().ok_or_else(denied)?;
    let trigger = root.join(format!("pause-{phase}"));
    let plain = |path: &Path| {
        std::fs::symlink_metadata(path)
            .is_ok_and(|m| m.is_file() && !super::catalog_schema::reparse(&m))
    };
    if !plain(&trigger) {
        return Ok(());
    }
    let reached = root.join(format!("reached-{phase}"));
    let mut receipt = std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(reached)?;
    receipt.write_all(b"reached")?;
    receipt.sync_all()?;
    let resume = root.join(format!("continue-{phase}"));
    while !plain(&resume) {
        if Instant::now() >= deadline {
            return Err(CatalogError::new(
                "timeout",
                "synthetic observation timeout",
            ));
        }
        std::thread::sleep(Duration::from_millis(5));
    }
    Ok(())
}
/// A marker in the explicitly armed synthetic fixture records that the
/// exact operation-specific revoke control was written to the owned pipe; it is not a grant.
#[cfg(test)]
pub(in crate::desktop) fn revoke_sent(profile: &Path, token: u64) -> Result<()> {
    check_profile(profile)?;
    let parent = profile.parent().ok_or_else(denied)?;
    let trigger = parent.join("pause-post-read-done");
    if !std::fs::symlink_metadata(&trigger)
        .is_ok_and(|m| m.is_file() && !super::catalog_schema::reparse(&m))
    {
        return Ok(());
    }
    let mut receipt = std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(parent.join("revoke-sent"))?;
    write!(receipt, "{token}")?;
    receipt.sync_all()?;
    Ok(())
}
