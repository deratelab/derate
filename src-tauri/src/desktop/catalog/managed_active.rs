//! Managed Windows host control and isolated active reader. The live host
//! channel is separate from the transaction lease and retained through egress.
use super::{
    catalog_active_read::active_batch_with_hook,
    catalog_lifecycle::ReadLease,
    catalog_permit_transport::{Channel, VerifiedImage},
};
use crate::catalog_format::{CatalogError, Result};
#[cfg(test)]
use crate::desktop::managed_mcp::runtime::validate_private_fixture_root;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{
    io::{BufRead, Read, Write},
    path::{Path, PathBuf},
    sync::atomic::AtomicBool,
    time::{Duration, Instant},
};
const MAX_REQUEST: u64 = 512 * 1024;
const MAX_OUTPUT: usize = 40 * 1024 * 1024;
fn denied() -> CatalogError {
    CatalogError::new("query-unavailable", "active Catalog unavailable")
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(in crate::desktop) struct ControlRequest {
    pub(in crate::desktop) request_id: u64,
}
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(in crate::desktop) struct ControlOffer {
    pub(in crate::desktop) request_id: u64,
    pub(in crate::desktop) pipe: String,
}
pub(in crate::desktop) struct HostControl {
    channel: Channel,
    _image: VerifiedImage,
    profile: PathBuf,
    pipe: String,
}
fn check_known_profile(profile: &Path, expected: &Path) -> Result<()> {
    let expected_canonical = std::fs::canonicalize(expected).map_err(|_| denied())?;
    let actual_canonical = std::fs::canonicalize(profile).map_err(|_| denied())?;
    if actual_canonical != expected_canonical {
        return Err(denied());
    }
    super::catalog_readonly::guard_windows_parent(&profile.join("catalog.sqlite3"))
        .map_err(|_| denied())?;
    Ok(())
}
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
#[cfg(not(test))]
fn check_profile(profile: &Path) -> Result<()> {
    let expected =
        crate::desktop::managed_mcp::state::known_catalog_profile().map_err(|_| denied())?;
    check_known_profile(profile, &expected)
}
fn expected_host_image() -> Result<VerifiedImage> {
    #[cfg(test)]
    let exe = std::env::current_exe()?;
    #[cfg(not(test))]
    let exe = super::catalog_permit_transport::sibling_exe("derate.exe")?;
    VerifiedImage::pin(&exe)
}
impl HostControl {
    pub(in crate::desktop) fn connect(
        profile: &Path,
        pipe: &str,
        deadline: Instant,
    ) -> Result<Self> {
        check_profile(profile)?;
        let image = expected_host_image()?;
        let channel = Channel::connect(pipe, &image, deadline)?;
        if !channel.is_live() || channel.peer().process_identity().0 == std::process::id() {
            return Err(denied());
        }
        Ok(Self {
            channel,
            _image: image,
            profile: profile.to_owned(),
            pipe: pipe.to_owned(),
        })
    }
    pub(in crate::desktop) fn matches(&self, profile: &Path, pipe: &str) -> bool {
        self.profile == profile && self.pipe == pipe && self.is_live()
    }
    pub(in crate::desktop) fn is_live(&self) -> bool {
        self.channel.is_live()
    }
    pub(in crate::desktop) fn offer(
        &mut self,
        request_id: u64,
        deadline: Instant,
    ) -> Result<String> {
        if request_id == 0 || !self.is_live() {
            return Err(denied());
        }
        self.channel
            .send(&ControlRequest { request_id }, deadline)?;
        let offer: ControlOffer = self.channel.receive(deadline)?;
        if offer.request_id != request_id || !self.is_live() {
            return Err(denied());
        }
        Ok(offer.pipe)
    }
}
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(in crate::desktop) struct ReaderInput {
    pub(in crate::desktop) profile: PathBuf,
    pub(in crate::desktop) pipe: String,
    pub(in crate::desktop) request: Value,
    pub(in crate::desktop) remaining_ms: u64,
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
fn run_reader(input: ReaderInput) -> Result<Vec<u8>> {
    check_profile(&input.profile)?;
    if !(1..=2000).contains(&input.remaining_ms) {
        return Err(denied());
    }
    let deadline = Instant::now() + Duration::from_millis(input.remaining_ms);
    let request = serde_json::to_vec(&input.request)?;
    if request.len() > MAX_REQUEST as usize {
        return Err(denied());
    }
    let image = expected_host_image()?;
    let channel = Channel::connect(&input.pipe, &image, deadline)?;
    let lease = ReadLease::acquire(&input.profile, channel, deadline)?;
    let result = active_batch_with_hook(
        lease,
        input.profile.parent().ok_or_else(denied)?,
        &request,
        deadline,
        &AtomicBool::new(false),
        || {
            #[cfg(test)]
            let _ = pause(&input.profile, "snapshot", deadline);
        },
    )?;
    #[cfg(test)]
    pause(&input.profile, "read-closed", deadline)?;
    if result.len() > MAX_OUTPUT {
        return Err(denied());
    }
    Ok(result)
}
pub(crate) fn run_reader_cli() -> Result<()> {
    let result = (|| {
        let mut request = Vec::new();
        let stdin = std::io::stdin();
        let n = stdin
            .lock()
            .take(MAX_REQUEST + 4097)
            .read_until(b'\n', &mut request)?;
        if n < 2 || n > MAX_REQUEST as usize + 4096 || request.last() != Some(&b'\n') {
            return Err(denied());
        }
        let input: ReaderInput = serde_json::from_slice(&request).map_err(|_| denied())?;
        run_reader(input)
    })();
    let mut output = std::io::stdout().lock();
    let code = match result {
        Ok(bytes) => {
            if output
                .write_all(&bytes)
                .and_then(|_| output.flush())
                .is_ok()
            {
                0
            } else {
                1
            }
        }
        Err(e) => {
            let _ = serde_json::to_writer(
                &mut output,
                &serde_json::json!({"type":"error","errorCode":e.code}),
            );
            let _ = output.write_all(b"\n");
            let _ = output.flush();
            1
        }
    };
    std::process::exit(code)
}
#[test]
fn reader_child() {
    // Full suite collection must not launch a reader or consume test stdin.
    if !std::env::args().any(|arg| arg == "--exact") {
        return;
    }
    let result = (|| {
        let mut request = Vec::new();
        let stdin = std::io::stdin();
        let n = stdin
            .lock()
            .take(MAX_REQUEST + 4097)
            .read_until(b'\n', &mut request)?;
        if n < 2 || n > MAX_REQUEST as usize + 4096 || request.last() != Some(&b'\n') {
            return Err(denied());
        }
        let input: ReaderInput = serde_json::from_slice(&request).map_err(|_| denied())?;
        run_reader(input)
    })();
    let mut output = std::io::stdout().lock();
    let code = match result {
        Ok(bytes) => {
            if output
                .write_all(&bytes)
                .and_then(|_| output.flush())
                .is_ok()
            {
                0
            } else {
                1
            }
        }
        Err(e) => {
            let _ = serde_json::to_writer(
                &mut output,
                &serde_json::json!({"type":"error","errorCode":e.code}),
            );
            let _ = output.write_all(b"\n");
            let _ = output.flush();
            1
        }
    };
    std::process::exit(code)
}

#[cfg(test)]
mod profile_guard_tests {
    use super::*;

    #[test]
    fn production_profile_check_accepts_non_verbatim_matching_profile_and_rejects_mismatch() {
        let base = std::env::temp_dir().join(format!(
            "derate-managed-profile-check-{}",
            uuid::Uuid::new_v4()
        ));
        let catalog = base.join("catalog");
        let other = base.join("other");
        std::fs::create_dir_all(&catalog).unwrap();
        std::fs::create_dir_all(&other).unwrap();
        assert!(check_known_profile(&catalog, &catalog).is_ok());
        assert_eq!(
            check_known_profile(&other, &catalog).unwrap_err().code,
            "query-unavailable"
        );
        let verbatim = std::fs::canonicalize(&catalog).unwrap();
        assert_eq!(
            check_known_profile(&verbatim, &catalog).unwrap_err().code,
            "query-unavailable"
        );
        std::fs::remove_dir_all(&base).unwrap();
    }
}
