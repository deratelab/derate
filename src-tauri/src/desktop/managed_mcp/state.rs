//! Single Windows managed authority. Stable OS locks are independent of the
//! atomically replaced state file. The launcher never updates authority.
use super::{ManagedMcpError, Result};
use crate::desktop::win32::pipe::CreateFileW;
use crate::desktop::win32::{
    self, LocalMemory as Local, OwnedHandle as Handle, SecurityAttributes,
};
use fs2::FileExt;
use serde::{Deserialize, Serialize};
use std::{
    ffi::c_void,
    fs::{self, File, OpenOptions},
    io::{Read, Write},
    os::windows::{
        fs::OpenOptionsExt,
        io::{AsRawHandle, FromRawHandle},
    },
    path::{Path, PathBuf},
    ptr::null_mut,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
const STATE: &str = "state.json";
const AUTHORITY: &str = "authority.lock";
const SESSIONS: &str = "sessions.lock";
const CONTROL: &str = "control.lock";
const OBS: &str = "observations";
const JOBS: &str = "jobs";
const TTL_MS: u64 = 3000;
const MAX_STATE: u64 = 16384;
const MAX_OBSERVATION: u64 = 2048;
const SYSTEM_SID: &str = "S-1-5-18";
pub(super) fn error(code: &str) -> ManagedMcpError {
    ManagedMcpError::new(code, "managed MCP authority unavailable")
}
fn expired(deadline: Instant) -> Result<()> {
    if Instant::now() >= deadline {
        Err(error("timeout"))
    } else {
        Ok(())
    }
}
fn now_ms() -> Result<u64> {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .ok()
        .and_then(|n| u64::try_from(n.as_millis()).ok())
        .ok_or_else(|| error("managed-unavailable"))
}
fn wide(text: &std::ffi::OsStr) -> Vec<u16> {
    win32::wide(text)
}
#[repr(C)]
#[derive(Default)]
struct AclInfo {
    count: u32,
    used: u32,
    free: u32,
}
#[repr(C)]
struct Guid {
    a: u32,
    b: u16,
    c: u16,
    d: [u8; 8],
}
#[link(name = "kernel32")]
extern "system" {
    fn CreateJobObjectW(security: *const c_void, name: *const u16) -> *mut c_void;
    fn OpenJobObjectW(access: u32, inherit: i32, name: *const u16) -> *mut c_void;
    fn SetLastError(code: u32);
    fn CreateDirectoryW(path: *const u16, security: *const SecurityAttributes) -> i32;
    fn MoveFileExW(src: *const u16, dst: *const u16, flags: u32) -> i32;
}
#[link(name = "advapi32")]
extern "system" {
    fn GetSecurityInfo(
        handle: *mut c_void,
        object_type: u32,
        info: u32,
        owner: *mut *mut c_void,
        group: *mut *mut c_void,
        dacl: *mut *mut c_void,
        sacl: *mut *mut c_void,
        descriptor: *mut *mut c_void,
    ) -> u32;
    fn GetAclInformation(acl: *mut c_void, info: *mut c_void, size: u32, class: u32) -> i32;
    fn GetSecurityDescriptorLength(descriptor: *mut c_void) -> u32;
    fn IsValidAcl(acl: *mut c_void) -> i32;
}
#[link(name = "shell32")]
extern "system" {
    fn SHGetKnownFolderPath(
        id: *const Guid,
        flags: u32,
        token: *mut c_void,
        path: *mut *mut u16,
    ) -> i32;
}
#[link(name = "ole32")]
extern "system" {
    fn CoTaskMemFree(memory: *mut c_void);
}
unsafe fn utf16_string(ptr: *const u16) -> Result<String> {
    if ptr.is_null() {
        return Err(error("managed-unavailable"));
    }
    for len in 0..32768 {
        if *ptr.add(len) == 0 {
            return String::from_utf16(std::slice::from_raw_parts(ptr, len))
                .map_err(|_| error("managed-unavailable"));
        }
    }
    Err(error("managed-unavailable"))
}
fn sid_string(sid: *mut c_void) -> Result<String> {
    // SAFETY: caller obtained a live SID from GetSecurityInfo or checked,
    // aligned SID storage.
    unsafe { win32::sid_string(sid) }.map_err(|_| error("managed-unavailable"))
}
pub(super) fn current_sid() -> Result<String> {
    win32::current_sid().map_err(|_| error("managed-unavailable"))
}
fn protected_descriptor(sid: &str) -> Result<Local> {
    win32::security_descriptor(std::ffi::OsStr::new(&format!(
        "O:{sid}D:P(A;;FA;;;SY)(A;;FA;;;{sid})"
    )))
    .map_err(|_| error("managed-unavailable"))
}
fn verify_acl(file: &File, sid: &str) -> Result<()> {
    // Inspect actual owner and DACL, not exact ACE counts/flags. Read-only
    // enterprise principals and inherited entries are harmless; other users
    // must not be able to modify the authority or its files.
    let (mut owner, mut acl, mut descriptor) = (null_mut(), null_mut(), null_mut());
    let rc = unsafe {
        GetSecurityInfo(
            file.as_raw_handle(),
            1,
            5,
            &mut owner,
            null_mut(),
            &mut acl,
            null_mut(),
            &mut descriptor,
        )
    };
    let _release = Local(descriptor);
    if rc != 0 || descriptor.is_null() || acl.is_null() || sid_string(owner)? != sid {
        return Err(error("managed-unavailable"));
    }
    // SAFETY: acl is a live, non-null Windows DACL returned by GetSecurityInfo.
    if unsafe { IsValidAcl(acl) } == 0 {
        return Err(error("managed-unavailable"));
    }
    let mut info = AclInfo::default();
    if unsafe {
        GetAclInformation(
            acl,
            (&mut info as *mut AclInfo).cast(),
            size_of::<AclInfo>() as u32,
            2,
        )
    } == 0
    {
        return Err(error("managed-unavailable"));
    }
    // GetSecurityInfo owns a self-relative security descriptor until LocalFree.
    // Bound the ACL to that allocation before interpreting any of its bytes.
    let descriptor_length = unsafe { GetSecurityDescriptorLength(descriptor) } as usize;
    let acl_offset = (acl as usize)
        .checked_sub(descriptor as usize)
        .ok_or_else(|| error("managed-unavailable"))?;
    let used = info.used as usize;
    let allocated = used
        .checked_add(info.free as usize)
        .ok_or_else(|| error("managed-unavailable"))?;
    if used < 8
        || used > u16::MAX as usize
        || acl_offset > descriptor_length
        || allocated > descriptor_length - acl_offset
    {
        return Err(error("managed-unavailable"));
    }
    // SAFETY: the Windows-owned DACL is live and its used byte range is
    // contained in the security descriptor. No typed ACE reference is formed.
    let bytes = unsafe { std::slice::from_raw_parts(acl.cast::<u8>(), used) };
    verify_acl_entries(bytes, info.count, sid)
}

fn verify_acl_entries(bytes: &[u8], count: u32, sid: &str) -> Result<()> {
    let unavailable = || error("managed-unavailable");
    let header = bytes.get(..8).ok_or_else(unavailable)?;
    let acl_size = usize::from(u16::from_le_bytes([header[2], header[3]]));
    let ace_count = u32::from(u16::from_le_bytes([header[4], header[5]]));
    if acl_size < bytes.len() || count != ace_count {
        return Err(unavailable());
    }
    let mut rest = &bytes[8..];
    for _ in 0..count {
        let header = rest.get(..4).ok_or_else(unavailable)?;
        let size = usize::from(u16::from_le_bytes([header[2], header[3]]));
        if size < 16 || !size.is_multiple_of(4) {
            return Err(unavailable());
        }
        let (ace, tail) = rest.split_at_checked(size).ok_or_else(unavailable)?;
        rest = tail;
        match ace[0] {
            1 => continue, // deny entries cannot grant modification rights
            0 => {
                let mask = u32::from_le_bytes([ace[4], ace[5], ace[6], ace[7]]);
                let principal = &ace[8..];
                // A SID contains an 8-byte header followed by at most 15
                // 32-bit subauthorities. Check its entire range before FFI.
                let count = usize::from(principal[1]);
                if principal[0] != 1 || count > 15 || principal.len() < 8 + 4 * count {
                    return Err(unavailable());
                }
                // Copy to aligned fixed storage before calling the existing
                // Windows SID conversion helper, including for byte fixtures.
                let mut aligned_sid = [0u32; 17];
                let (words, remainder) = principal[..8 + 4 * count].as_chunks::<4>();
                debug_assert!(remainder.is_empty());
                for (word, chunk) in aligned_sid.iter_mut().zip(words) {
                    *word = u32::from_le_bytes(*chunk);
                }
                let principal = sid_string(aligned_sid.as_mut_ptr().cast())?;
                if !acceptable_write_principal(&principal, sid, mask) {
                    return Err(unavailable());
                }
            }
            _ => return Err(unavailable()),
        }
    }
    if !rest.is_empty() {
        return Err(unavailable());
    }
    Ok(())
}
fn acceptable_write_principal(principal: &str, owner: &str, mask: u32) -> bool {
    // FILE_READ_DATA, FILE_READ_EA, FILE_EXECUTE, FILE_READ_ATTRIBUTES,
    // READ_CONTROL, SYNCHRONIZE, GENERIC_READ and GENERIC_EXECUTE.
    const READ_OR_EXECUTE: u32 = 0xA012_00A9;
    principal == owner
        || principal == SYSTEM_SID
        || principal == "S-1-5-32-544" // Builtin Administrators
        || mask & !READ_OR_EXECUTE == 0
}
fn file_id(file: &File, regular: bool) -> Result<win32::FileIdentity> {
    let info = win32::file_info(file).map_err(|_| error("managed-unavailable"))?;
    if info.reparse
        || (regular && (info.directory || info.links != 1))
        || (!regular && !info.directory)
    {
        return Err(error("managed-unavailable"));
    }
    win32::file_identity(file).map_err(|_| error("managed-unavailable"))
}
fn open_file(path: &Path, sid: &str, dir: bool) -> Result<File> {
    let mut opts = OpenOptions::new();
    opts.read(true)
        .share_mode(3)
        .custom_flags(0x00200000 | if dir { 0x02000000 } else { 0 });
    let file = opts.open(path).map_err(|_| error("managed-unavailable"))?;
    file_id(&file, !dir)?;
    verify_acl(&file, sid)?;
    Ok(file)
}
fn create_file(path: &Path, sid: &str) -> Result<File> {
    let descriptor = protected_descriptor(sid)?;
    let attrs = SecurityAttributes::new(descriptor.0, false);
    let path = wide(path.as_os_str());
    let raw = unsafe {
        CreateFileW(
            path.as_ptr(),
            0xc0000000,
            3,
            &attrs,
            1,
            0x00200000,
            null_mut(),
        )
    };
    if raw.is_null() || raw as isize == -1 {
        return Err(error("managed-unavailable"));
    }
    let file = unsafe { File::from_raw_handle(raw) };
    file_id(&file, true)?;
    verify_acl(&file, sid)?;
    Ok(file)
}
#[cfg(test)]
pub(super) fn create_private_fixture_dir(path: &Path, sid: &str) -> Result<()> {
    let descriptor = win32::security_descriptor(std::ffi::OsStr::new(&format!(
        "O:{sid}D:P(A;OICI;FA;;;SY)(A;OICI;FA;;;{sid})"
    )))
    .map_err(|_| error("managed-unavailable"))?;
    let attributes = SecurityAttributes::new(descriptor.0, false);
    let path = wide(path.as_os_str());
    if unsafe { CreateDirectoryW(path.as_ptr(), &attributes) } == 0 {
        return Err(error("managed-unavailable"));
    }
    Ok(())
}
fn create_dir(path: &Path, sid: &str) -> Result<()> {
    let descriptor = protected_descriptor(sid)?;
    let attrs = SecurityAttributes::new(descriptor.0, false);
    let path = wide(path.as_os_str());
    if unsafe { CreateDirectoryW(path.as_ptr(), &attrs) } == 0 {
        return Err(error("managed-unavailable"));
    }
    Ok(())
}
fn read_json<T: serde::de::DeserializeOwned>(path: &Path, sid: &str, limit: u64) -> Result<T> {
    let mut file = open_file(path, sid, false)?;
    let len = file.metadata()?.len();
    if len == 0 || len > limit {
        return Err(error("managed-unavailable"));
    }
    let mut contents = Vec::new();
    (&mut file).take(limit + 1).read_to_end(&mut contents)?;
    if contents.len() as u64 != len {
        return Err(error("managed-unavailable"));
    }
    serde_json::from_slice(&contents).map_err(|_| error("managed-unavailable"))
}
fn write_atomic<T: Serialize>(
    root: &Path,
    name: &str,
    value: &T,
    sid: &str,
    limit: u64,
) -> Result<()> {
    let bytes = serde_json::to_vec(value).map_err(|_| error("managed-unavailable"))?;
    if bytes.is_empty() || bytes.len() as u64 > limit {
        return Err(error("managed-unavailable"));
    }
    let dest = root.join(name);
    match fs::symlink_metadata(&dest) {
        Ok(_) => drop(open_file(&dest, sid, false)?),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
        Err(_) => return Err(error("managed-unavailable")),
    }
    let temp = root.join(format!("pending-{}.tmp", uuid::Uuid::new_v4()));
    let mut file = create_file(&temp, sid)?;
    let result = (|| {
        file.write_all(&bytes)?;
        file.sync_all()?;
        drop(file);
        let src = wide(temp.as_os_str());
        let dst = wide(dest.as_os_str());
        if unsafe { MoveFileExW(src.as_ptr(), dst.as_ptr(), 1 | 8) } == 0 {
            return Err(error("managed-unavailable"));
        }
        drop(open_file(&dest, sid, false)?);
        Ok(())
    })();
    if result.is_err() {
        let _ = fs::remove_file(&temp);
    }
    result
}
#[cfg(test)]
pub(super) fn known_home() -> Result<PathBuf> {
    let id = Guid {
        a: 0x5e6c858f,
        b: 0x0e22,
        c: 0x4760,
        d: [0x9a, 0xfe, 0xea, 0x33, 0x17, 0xb6, 0x71, 0x73],
    };
    let mut path = null_mut();
    if unsafe { SHGetKnownFolderPath(&id, 0, null_mut(), &mut path) } != 0 {
        return Err(error("managed-unavailable"));
    }
    let result = unsafe { utf16_string(path) };
    unsafe {
        CoTaskMemFree(path.cast());
    }
    Ok(PathBuf::from(result?))
}
pub(in crate::desktop) fn known_app_data_root() -> Result<PathBuf> {
    let id = Guid {
        a: 0x3eb685db,
        b: 0x65f9,
        c: 0x4cf6,
        d: [0xa0, 0x3a, 0xe3, 0xef, 0x65, 0x72, 0x9f, 0x3d],
    };
    let mut path = null_mut();
    if unsafe { SHGetKnownFolderPath(&id, 0, null_mut(), &mut path) } != 0 {
        return Err(error("managed-unavailable"));
    }
    let result = unsafe { utf16_string(path) };
    unsafe {
        CoTaskMemFree(path.cast());
    };
    Ok(PathBuf::from(result?).join("io.github.deratelab.derate"))
}
#[cfg(not(test))]
pub(in crate::desktop) fn known_catalog_profile() -> Result<PathBuf> {
    Ok(known_app_data_root()?.join("catalog"))
}
pub(super) fn known_state_root(install_id: &str) -> Result<PathBuf> {
    Ok(known_app_data_root()?.join(authority_directory(install_id, cfg!(derate_mcp_dev))))
}
fn authority_directory(install_id: &str, development: bool) -> String {
    if development {
        use sha2::{Digest, Sha256};
        // The development launcher is rebuilt in place. Never inherit a
        // different executable's authorization or touch the release state.
        format!(
            "managed-mcp-dev-{:x}",
            Sha256::digest(install_id.as_bytes())
        )
    } else {
        "managed-mcp".into()
    }
}

#[test]
fn development_authority_is_scoped_to_the_launcher() {
    assert_eq!(authority_directory("a", false), "managed-mcp");
    assert_ne!(
        authority_directory("a", true),
        authority_directory("a", false)
    );
    assert_ne!(
        authority_directory("a", true),
        authority_directory("b", true)
    );
}
/// Cheap identity observation, never a substitute for full runtime trust.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct NodeStamp {
    pub(super) volume: u32,
    pub(super) file_index: u64,
    pub(super) bytes: u64,
    pub(super) write_time: u64,
}
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(in crate::desktop) struct Snapshot {
    schema: String,
    install_id: String,
    pub(in crate::desktop) enabled: bool,
    pub(super) service_epoch: u64,
    pub(super) catalog_epoch: u64,
    pub(super) node: Option<PathBuf>,
    #[serde(default)]
    pub(super) node_verified: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) node_stamp: Option<NodeStamp>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) node_version: Option<String>,
    catalog_mode: CatalogMode,
}
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
enum CatalogMode {
    Off,
    Active { pipe: String },
}
#[derive(Debug, Clone, PartialEq, Eq)]
pub(in crate::desktop) struct Authorization {
    pub(super) service_epoch: u64,
    pub(super) catalog_epoch: Option<u64>,
}
impl Snapshot {
    pub(super) fn catalog_active_pipe(&self) -> Option<&str> {
        match &self.catalog_mode {
            CatalogMode::Active { pipe } => Some(pipe.as_str()),
            _ => None,
        }
    }
    pub(in crate::desktop) fn authorization(&self) -> Result<Authorization> {
        if !self.enabled {
            return Err(error("managed-disabled"));
        }
        Ok(Authorization {
            service_epoch: self.service_epoch,
            catalog_epoch: None,
        })
    }
}
struct Stable {
    path: PathBuf,
    id: win32::FileIdentity,
    _pin: File,
}
pub(in crate::desktop) struct StateStore {
    root: PathBuf,
    sid: String,
    install_id: String,
    _guards: Vec<File>,
    _root: File,
    _observations: File,
    _jobs: File,
    authority: Stable,
    sessions: Stable,
    _control: Stable,
}
pub(super) struct DeliveryGuard {
    _lock: File,
}
pub(super) struct SessionLease {
    _lock: File,
    observation: Observation,
    jobs: PathBuf,
    install_id: String,
}
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct JobRecord {
    schema: String,
    id: String,
    install_id: String,
    service_epoch: u64,
    pid: u32,
    session_id: u32,
    creation: u64,
}
fn local_session_id() -> Result<u32> {
    win32::process_session(std::process::id()).map_err(|_| error("managed-unavailable"))
}
fn process_creation(handle: *mut c_void) -> Result<u64> {
    win32::process_creation(handle).map_err(|_| error("managed-unavailable"))
}
fn job_name(id: uuid::Uuid) -> String {
    format!("Local\\derate-managed-mcp-{}", id.simple())
}
/// A non-TTL durable receipt written before process creation. Only the owned
/// job can be spawned against this receipt; observers never terminate it.
pub(super) struct JobTicket {
    root: PathBuf,
    sid: String,
    id: uuid::Uuid,
}
impl JobTicket {
    pub(super) fn create_handle(&self) -> Result<*mut c_void> {
        let descriptor = win32::security_descriptor(std::ffi::OsStr::new(&format!(
            "O:{}D:P(A;;GA;;;SY)(A;;GA;;;{})",
            self.sid, self.sid
        )))
        .map_err(|_| error("managed-unavailable"))?;
        let attributes = SecurityAttributes::new(descriptor.0, false);
        let name = wide(std::ffi::OsStr::new(&job_name(self.id)));
        let handle = unsafe {
            SetLastError(0);
            CreateJobObjectW(
                (&attributes as *const SecurityAttributes).cast(),
                name.as_ptr(),
            )
        };
        if handle.is_null() {
            return Err(error("managed-unavailable"));
        }
        // A colliding name is never adopted or modified.
        if std::io::Error::last_os_error().raw_os_error() == Some(183) {
            drop(Handle(handle));
            return Err(error("managed-unavailable"));
        }
        Ok(handle)
    }
    pub(super) fn complete(self) -> Result<()> {
        let path = self.root.join(format!("{}.json", self.id));
        drop(open_file(&path, &self.sid, false)?);
        fs::remove_file(path).map_err(|_| error("managed-unavailable"))
    }
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Heartbeat {
    session: String,
    service_epoch: u64,
    expires_at_ms: u64,
}
struct Observation {
    root: PathBuf,
    sid: String,
    id: uuid::Uuid,
    epoch: u64,
}
impl Observation {
    fn refresh(&self) -> Result<()> {
        let value = Heartbeat {
            session: self.id.to_string(),
            service_epoch: self.epoch,
            expires_at_ms: now_ms()?
                .checked_add(TTL_MS)
                .ok_or_else(|| error("managed-unavailable"))?,
        };
        write_atomic(
            &self.root,
            &format!("{}.json", self.id),
            &value,
            &self.sid,
            MAX_OBSERVATION,
        )
    }
}
impl Drop for Observation {
    fn drop(&mut self) {
        let path = self.root.join(format!("{}.json", self.id));
        if open_file(&path, &self.sid, false).is_ok() {
            let _ = fs::remove_file(path);
        }
    }
}
impl SessionLease {
    pub(super) fn refresh(&self) -> Result<()> {
        self.observation.refresh()
    }
    pub(super) fn prepare_job(&self) -> Result<JobTicket> {
        let id = uuid::Uuid::new_v4();
        let record = JobRecord {
            schema: "derate.mcp.job/1.0".into(),
            id: id.to_string(),
            install_id: self.install_id.clone(),
            service_epoch: self.observation.epoch,
            pid: std::process::id(),
            session_id: local_session_id()?,
            creation: process_creation(win32::current_process())?,
        };
        write_atomic(
            &self.jobs,
            &format!("{id}.json"),
            &record,
            &self.observation.sid,
            MAX_OBSERVATION,
        )?;
        Ok(JobTicket {
            root: self.jobs.clone(),
            sid: self.observation.sid.clone(),
            id,
        })
    }
}
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) enum DesktopSnapshot {
    Current(Snapshot),
    RebindRequired(Snapshot),
}
impl StateStore {
    pub(super) fn open_default(install_id: &str) -> Result<Self> {
        Self::open(&known_state_root(install_id)?, install_id)
    }
    fn open(root: &Path, install_id: &str) -> Result<Self> {
        let sid = current_sid()?;
        let _guards =
            super::super::catalog::catalog_readonly::guard_windows_parent(&root.join(STATE))
                .map_err(|_| error("managed-unavailable"))?;
        let _root = open_file(root, &sid, true)?;
        let _observations = open_file(&root.join(OBS), &sid, true)?;
        let _jobs = open_file(&root.join(JOBS), &sid, true)?;
        let stable = |name: &str| -> Result<Stable> {
            let path = root.join(name);
            let file = open_file(&path, &sid, false)?;
            if file.metadata()?.len() != 0 {
                return Err(error("managed-unavailable"));
            }
            let id = file_id(&file, true)?;
            Ok(Stable {
                path,
                id,
                _pin: file,
            })
        };
        Ok(Self {
            root: root.to_owned(),
            sid: sid.clone(),
            install_id: install_id.to_owned(),
            _guards,
            _root,
            _observations,
            _jobs,
            authority: stable(AUTHORITY)?,
            sessions: stable(SESSIONS)?,
            _control: stable(CONTROL)?,
        })
    }
    fn lock(&self, stable: &Stable, exclusive: bool, deadline: Instant) -> Result<File> {
        let file = open_file(&stable.path, &self.sid, false)?;
        if file_id(&file, true)? != stable.id {
            return Err(error("managed-unavailable"));
        }
        loop {
            expired(deadline)?;
            let r = if exclusive {
                FileExt::try_lock_exclusive(&file)
            } else {
                FileExt::try_lock_shared(&file)
            };
            match r {
                Ok(()) => return Ok(file),
                Err(e) if e.raw_os_error() == Some(33) => {
                    std::thread::sleep(Duration::from_millis(5))
                }
                Err(_) => return Err(error("managed-unavailable")),
            }
        }
    }
    fn read_raw(&self) -> Result<Snapshot> {
        let state: Snapshot = read_json(&self.root.join(STATE), &self.sid, MAX_STATE)?;
        if state.schema != "derate.mcp.state/1.0"
            || state.install_id.is_empty()
            || state.install_id.len() > 256
            || state.catalog_epoch < state.service_epoch
            || state.node.as_ref().is_some_and(|p| !p.is_absolute())
            || state.node_version.as_ref().is_some_and(|v| {
                v.is_empty() || v.len() > 32 || !v.bytes().all(|b| b.is_ascii_digit() || b == b'.')
            })
            || (state.node_verified && state.node.is_none())
            || (state.enabled
                && (state.node.as_ref().is_none_or(|n| !n.is_absolute())
                    || !state.node_verified
                    || state.service_epoch == 0))
            || match &state.catalog_mode {
                CatalogMode::Off => false,
                CatalogMode::Active { pipe } => {
                    !state.enabled
                        || !super::super::catalog::catalog_permit_transport::is_valid_pipe_name(
                            pipe,
                        )
                }
            }
        {
            return Err(error("managed-unavailable"));
        }
        Ok(state)
    }
    fn read(&self) -> Result<Snapshot> {
        let state = self.read_raw()?;
        if state.install_id != self.install_id {
            return Err(error("managed-unavailable"));
        }
        Ok(state)
    }
    pub(super) fn desktop_snapshot(&self, deadline: Instant) -> Result<DesktopSnapshot> {
        let _lock = self.lock(&self.authority, false, deadline)?;
        let state = self.read_raw()?;
        if state.install_id == self.install_id {
            Ok(DesktopSnapshot::Current(state))
        } else {
            Ok(DesktopSnapshot::RebindRequired(state))
        }
    }
    pub(in crate::desktop) fn snapshot(&self, deadline: Instant) -> Result<Snapshot> {
        let _lock = self.lock(&self.authority, false, deadline)?;
        self.read()
    }
    fn match_state(state: &Snapshot, expected: &Authorization) -> Result<()> {
        if !state.enabled {
            return Err(error("managed-disabled"));
        }
        if state.service_epoch != expected.service_epoch
            || expected
                .catalog_epoch
                .is_some_and(|e| e != state.catalog_epoch)
        {
            return Err(error("managed-stale"));
        }
        if expected.catalog_epoch.is_some() {
            if matches!(state.catalog_mode, CatalogMode::Active { .. }) {
                return Ok(());
            }
            return Err(error("query-unavailable"));
        }
        Ok(())
    }
    pub(super) fn authority_root(&self) -> &Path {
        &self.root
    }
    pub(super) fn delivery_snapshot(
        &self,
        expected: &Authorization,
        deadline: Instant,
    ) -> Result<DeliveryGuard> {
        let lock = self.lock(&self.authority, false, deadline)?;
        Self::match_state(&self.read()?, expected)?;
        expired(deadline)?;
        Ok(DeliveryGuard { _lock: lock })
    }
    pub(super) fn admit(
        &self,
        expected: &Authorization,
        deadline: Instant,
    ) -> Result<SessionLease> {
        let _authority = self.lock(&self.authority, false, deadline)?;
        Self::match_state(&self.read()?, expected)?;
        let lock = self.lock(&self.sessions, false, deadline)?;
        let observation = Observation {
            root: self.root.join(OBS),
            sid: self.sid.clone(),
            id: uuid::Uuid::new_v4(),
            epoch: expected.service_epoch,
        };
        observation.refresh()?;
        Ok(SessionLease {
            _lock: lock,
            observation,
            jobs: self.root.join(JOBS),
            install_id: self.install_id.clone(),
        })
    }
}
impl StateStore {
    #[cfg(test)]
    pub(in crate::desktop) fn test_initialize(parent: &Path, install_id: &str) -> Result<Self> {
        Self::initialize_at(&parent.join("managed-mcp-state"), install_id)
    }
    pub(super) fn find_at(root: &Path, install_id: &str) -> Result<Option<Self>> {
        match fs::symlink_metadata(root) {
            Ok(_) => Self::open(root, install_id).map(Some),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
            Err(_) => Err(error("managed-unavailable")),
        }
    }
    pub(super) fn initialize_at(root: &Path, install_id: &str) -> Result<Self> {
        if let Some(existing) = Self::find_at(root, install_id)? {
            existing.desktop_snapshot(Instant::now() + Duration::from_secs(1))?;
            return Ok(existing);
        }
        let sid = current_sid()?;
        let parent = root.parent().ok_or_else(|| error("managed-unavailable"))?;
        let _parent = super::super::catalog::catalog_readonly::guard_windows_parent(root)
            .map_err(|_| error("managed-unavailable"))?;
        // Never publish a partial authority directory, and never replace an
        // existing root (including a corrupted or another-install state).
        let stage = parent.join(format!("managed-mcp-init-{}", uuid::Uuid::new_v4()));
        create_dir(&stage, &sid)?;
        let result = (|| {
            create_dir(&stage.join(OBS), &sid)?;
            create_dir(&stage.join(JOBS), &sid)?;
            for name in [AUTHORITY, SESSIONS, CONTROL] {
                create_file(&stage.join(name), &sid)?;
            }
            let state = Snapshot {
                schema: "derate.mcp.state/1.0".into(),
                install_id: install_id.into(),
                enabled: false,
                service_epoch: 0,
                catalog_epoch: 0,
                node: None,
                node_verified: false,
                node_stamp: None,
                node_version: None,
                catalog_mode: CatalogMode::Off,
            };
            write_atomic(&stage, STATE, &state, &sid, MAX_STATE)?;
            // Verify all protected objects before atomic publication.
            let check = Self::open(&stage, install_id)?;
            check.snapshot(Instant::now() + Duration::from_secs(1))?;
            drop(check);
            let src = wide(stage.as_os_str());
            let dst = wide(root.as_os_str());
            if unsafe { MoveFileExW(src.as_ptr(), dst.as_ptr(), 8) } == 0 {
                if let Some(existing) = Self::find_at(root, install_id)? {
                    existing.desktop_snapshot(Instant::now() + Duration::from_secs(1))?;
                    return Ok(existing);
                }
                return Err(error("managed-unavailable"));
            }
            Self::open(root, install_id)
        })();
        // Only exact files/directories created by this attempt; no recursion,
        // no deletion of any existing authority root or unknown content.
        if open_file(&stage, &sid, true).is_ok() {
            for name in [STATE, AUTHORITY, SESSIONS, CONTROL] {
                let path = stage.join(name);
                if open_file(&path, &sid, false).is_ok() {
                    let _ = fs::remove_file(path);
                }
            }
            for name in [OBS, JOBS] {
                let path = stage.join(name);
                if open_file(&path, &sid, true).is_ok() {
                    let _ = fs::remove_dir(path);
                }
            }
            let _ = fs::remove_dir(&stage);
        }
        result
    }
    #[cfg(test)]
    pub(in crate::desktop) fn test_open(parent: &Path, install_id: &str) -> Result<Self> {
        Self::open(&parent.join("managed-mcp-state"), install_id)
    }
    #[cfg(test)]
    pub(in crate::desktop) fn test_enable(
        &self,
        node: &Path,
        deadline: Instant,
    ) -> Result<Authorization> {
        self.enable_checked(node, deadline, || Ok(()))
    }
    #[cfg(test)]
    pub(in crate::desktop) fn enable_checked(
        &self,
        node: &Path,
        deadline: Instant,
        check: impl FnOnce() -> Result<()>,
    ) -> Result<Authorization> {
        self.enable_inner(node, false, deadline, || check().map(|_| (None, None, ())))
    }
    pub(super) fn enable_selected<T>(
        &self,
        deadline: Instant,
        check: impl FnOnce(&Path) -> Result<(NodeStamp, String, T)>,
    ) -> Result<Authorization> {
        let node = match self.desktop_snapshot(deadline)? {
            DesktopSnapshot::Current(snapshot) => snapshot
                .node
                .ok_or_else(|| error("runtime-node-not-selected"))?,
            DesktopSnapshot::RebindRequired(_) => {
                return Err(error("runtime-recheck-required"));
            }
        };
        self.enable_inner(&node, true, deadline, || {
            check(&node).map(|(stamp, version, pin)| (Some(stamp), Some(version), pin))
        })
    }
    fn enable_inner<T>(
        &self,
        node: &Path,
        require_selected: bool,
        deadline: Instant,
        check: impl FnOnce() -> Result<(Option<NodeStamp>, Option<String>, T)>,
    ) -> Result<Authorization> {
        let _control = self.lock(&self._control, true, deadline)?;
        let before = self.snapshot(deadline)?;
        if before.enabled
            || !node.is_absolute()
            || (require_selected && (!before.node_verified || before.node.as_deref() != Some(node)))
        {
            return Err(error("managed-unavailable"));
        }
        let _sessions = self.lock(&self.sessions, true, deadline)?;
        if !self.jobs_drained(deadline)? {
            return Err(error("managed-child-stop-incomplete"));
        }
        let (stamp, version, _verified_pin) = match check() {
            Ok(value) => value,
            Err(cause) => {
                if require_selected {
                    let _authority = self.lock(
                        &self.authority,
                        true,
                        Instant::now() + Duration::from_secs(1),
                    )?;
                    let mut state = self.read()?;
                    state.node_verified = false;
                    state.node_stamp = None;
                    state.node_version = None;
                    write_atomic(&self.root, STATE, &state, &self.sid, MAX_STATE)?;
                }
                return Err(cause);
            }
        };
        expired(deadline)?;
        let _authority = self.lock(&self.authority, true, deadline)?;
        let mut state = self.read()?;
        if state != before {
            return Err(error("managed-stale"));
        }
        // Keep the exact verified runtime pin alive through this write. A
        // changed stamp is a new selection, not an implicit re-enable.
        if require_selected && (stamp.is_none() || stamp != before.node_stamp) {
            state.node_verified = false;
            state.node_stamp = None;
            state.node_version = None;
            write_atomic(&self.root, STATE, &state, &self.sid, MAX_STATE)?;
            return Err(error("runtime-recheck-required"));
        }
        state.service_epoch = state
            .service_epoch
            .checked_add(1)
            .ok_or_else(|| error("managed-unavailable"))?;
        state.catalog_epoch = state
            .catalog_epoch
            .checked_add(1)
            .ok_or_else(|| error("managed-unavailable"))?;
        state.enabled = true;
        state.node = Some(node.to_owned());
        state.node_verified = true;
        state.node_stamp = stamp;
        state.node_version = version;
        state.catalog_mode = CatalogMode::Off;
        write_atomic(&self.root, STATE, &state, &self.sid, MAX_STATE)?;
        state.authorization()
    }
    pub(super) fn select_verified(
        &self,
        node: &Path,
        stamp: NodeStamp,
        version: String,
        deadline: Instant,
    ) -> Result<()> {
        let _control = self.lock(&self._control, true, deadline)?;
        let before = match self.desktop_snapshot(deadline)? {
            DesktopSnapshot::Current(state) => {
                if state.enabled {
                    return Err(error("managed-unavailable"));
                }
                state
            }
            DesktopSnapshot::RebindRequired(state) => state,
        };
        if !node.is_absolute() {
            return Err(error("managed-unavailable"));
        }
        let rebinding = before.install_id != self.install_id;
        let drain_end = if rebinding {
            deadline.min(Instant::now() + Duration::from_millis(100))
        } else {
            deadline
        };
        let _sessions = self.lock(&self.sessions, true, drain_end).map_err(|e| {
            if e.code == "timeout" {
                error("managed-child-stop-incomplete")
            } else {
                e
            }
        })?;
        if !self.jobs_drained_for(&before.install_id, drain_end)? {
            return Err(error("managed-child-stop-incomplete"));
        }
        let _authority = self.lock(&self.authority, true, deadline)?;
        let mut state = self.read_raw()?;
        if state != before {
            return Err(error("managed-stale"));
        }
        if rebinding {
            state.install_id = self.install_id.clone();
            state.enabled = false;
            state.service_epoch = state
                .service_epoch
                .checked_add(1)
                .ok_or_else(|| error("managed-unavailable"))?;
            state.catalog_epoch = state
                .catalog_epoch
                .checked_add(1)
                .ok_or_else(|| error("managed-unavailable"))?;
        }
        state.node = Some(node.to_owned());
        state.node_verified = true;
        state.node_stamp = Some(stamp);
        state.node_version = Some(version);
        state.catalog_mode = CatalogMode::Off;
        write_atomic(&self.root, STATE, &state, &self.sid, MAX_STATE)
    }
    pub(super) fn recheck_selected<T>(
        &self,
        deadline: Instant,
        check: impl FnOnce(&Path) -> Result<(NodeStamp, String, T)>,
    ) -> Result<()> {
        let _control = self.lock(&self._control, true, deadline)?;
        let before = match self.desktop_snapshot(deadline)? {
            DesktopSnapshot::Current(state) | DesktopSnapshot::RebindRequired(state) => state,
        };
        let rebinding = before.install_id != self.install_id;
        let node = before
            .node
            .as_deref()
            .ok_or_else(|| error("runtime-node-not-selected"))?;
        if rebinding {
            let drain_end = deadline.min(Instant::now() + Duration::from_millis(100));
            let _sessions = self.lock(&self.sessions, true, drain_end).map_err(|e| {
                if e.code == "timeout" {
                    error("managed-child-stop-incomplete")
                } else {
                    e
                }
            })?;
            if !self.jobs_drained_for(&before.install_id, drain_end)? {
                return Err(error("managed-child-stop-incomplete"));
            }
        }
        let result = check(node);
        let retire_end = Instant::now() + Duration::from_secs(3);
        {
            let _authority = self.lock(&self.authority, true, retire_end)?;
            let mut state = self.read_raw()?;
            if state != before {
                return Err(error("managed-stale"));
            }
            if rebinding {
                if let Ok((stamp, version, _)) = &result {
                    state.install_id = self.install_id.clone();
                    state.enabled = false;
                    state.catalog_mode = CatalogMode::Off;
                    state.service_epoch = state
                        .service_epoch
                        .checked_add(1)
                        .ok_or_else(|| error("managed-unavailable"))?;
                    state.catalog_epoch = state
                        .catalog_epoch
                        .checked_add(1)
                        .ok_or_else(|| error("managed-unavailable"))?;
                    state.node_verified = true;
                    state.node_stamp = Some(stamp.clone());
                    state.node_version = Some(version.clone());
                    write_atomic(&self.root, STATE, &state, &self.sid, MAX_STATE)?;
                } else if state.enabled {
                    state.enabled = false;
                    state.catalog_mode = CatalogMode::Off;
                    state.service_epoch = state
                        .service_epoch
                        .checked_add(1)
                        .ok_or_else(|| error("managed-unavailable"))?;
                    state.catalog_epoch = state
                        .catalog_epoch
                        .checked_add(1)
                        .ok_or_else(|| error("managed-unavailable"))?;
                    write_atomic(&self.root, STATE, &state, &self.sid, MAX_STATE)?;
                }
            } else {
                let stamp = result.as_ref().ok().map(|(stamp, _, _)| stamp.clone());
                let version = result.as_ref().ok().map(|(_, version, _)| version.clone());
                let changed = stamp != before.node_stamp;
                state.node_verified = result.is_ok();
                state.node_stamp = stamp;
                state.node_version = version;
                if (result.is_err() || changed) && state.enabled {
                    state.enabled = false;
                    state.catalog_mode = CatalogMode::Off;
                    state.service_epoch = state
                        .service_epoch
                        .checked_add(1)
                        .ok_or_else(|| error("managed-unavailable"))?;
                    state.catalog_epoch = state
                        .catalog_epoch
                        .checked_add(1)
                        .ok_or_else(|| error("managed-unavailable"))?;
                }
                write_atomic(&self.root, STATE, &state, &self.sid, MAX_STATE)?;
            }
        }
        if !rebinding
            && (result.is_err()
                || result.as_ref().ok().map(|(stamp, _, _)| stamp) != before.node_stamp.as_ref())
        {
            if let Ok(_sessions) = self.lock(&self.sessions, true, retire_end) {
                let _ = self.jobs_drained(retire_end);
            }
        }
        result.map(|_| ())
    }
    /// Explicit desktop status may withdraw a verified selection on observed
    /// material/identity drift, only if the captured authority is still current.
    /// No probe launches, and no grant or automatic reenable.
    pub(super) fn invalidate_observed(&self, before: &Snapshot, deadline: Instant) -> Result<()> {
        let _control = self.lock(&self._control, true, deadline)?;
        let _authority = self.lock(&self.authority, true, deadline)?;
        let mut state = self.read()?;
        if &state != before {
            return Err(error("managed-stale"));
        }
        if !state.node_verified {
            return Ok(());
        }
        state.node_verified = false;
        state.node_stamp = None;
        state.node_version = None;
        if state.enabled {
            state.enabled = false;
            state.catalog_mode = CatalogMode::Off;
            state.service_epoch = state
                .service_epoch
                .checked_add(1)
                .ok_or_else(|| error("managed-unavailable"))?;
            state.catalog_epoch = state
                .catalog_epoch
                .checked_add(1)
                .ok_or_else(|| error("managed-unavailable"))?;
        }
        write_atomic(&self.root, STATE, &state, &self.sid, MAX_STATE)
    }
    /// Read-only controller display: require a real exclusive sessions lock
    /// and no outstanding durable job receipts; observation TTL is irrelevant.
    pub(super) fn drained_status(&self, deadline: Instant) -> Result<bool> {
        match self.lock(&self.sessions, true, deadline) {
            Ok(_sessions) => Ok(fs::read_dir(self.root.join(JOBS))?.next().is_none()),
            Err(e) if e.code == "timeout" => Ok(false),
            Err(e) => Err(e),
        }
    }
    pub(in crate::desktop) fn grant_active(&self, pipe: String, deadline: Instant) -> Result<()> {
        if !super::super::catalog::catalog_permit_transport::is_valid_pipe_name(&pipe) {
            return Err(error("query-unavailable"));
        }
        let _control = self.lock(&self._control, true, deadline)?;
        let _authority = self.lock(&self.authority, true, deadline)?;
        let mut state = self.read()?;
        if !state.enabled {
            return Err(error("managed-disabled"));
        }
        state.catalog_epoch = state
            .catalog_epoch
            .checked_add(1)
            .ok_or_else(|| error("managed-unavailable"))?;
        state.catalog_mode = CatalogMode::Active { pipe };
        write_atomic(&self.root, STATE, &state, &self.sid, MAX_STATE)
    }
    pub(in crate::desktop) fn revoke_catalog(&self, deadline: Instant) -> Result<()> {
        let _control = self.lock(&self._control, true, deadline)?;
        let _authority = self.lock(&self.authority, true, deadline)?;
        let mut state = self.read()?;
        state.catalog_epoch = state
            .catalog_epoch
            .checked_add(1)
            .ok_or_else(|| error("managed-unavailable"))?;
        state.catalog_mode = CatalogMode::Off;
        write_atomic(&self.root, STATE, &state, &self.sid, MAX_STATE)
    }
    pub(in crate::desktop) fn revoke_stale_active_if_needed(
        &self,
        active_pipe: Option<&str>,
        deadline: Instant,
    ) -> Result<bool> {
        let _control = self.lock(&self._control, true, deadline)?;
        let _authority = self.lock(&self.authority, true, deadline)?;
        let mut state = match self.read() {
            Ok(state) => state,
            Err(_) => return Ok(false),
        };
        let stale = match &state.catalog_mode {
            CatalogMode::Active { pipe } => active_pipe != Some(pipe.as_str()),
            _ => false,
        };
        if !stale {
            return Ok(false);
        }
        state.catalog_epoch = state
            .catalog_epoch
            .checked_add(1)
            .ok_or_else(|| error("managed-unavailable"))?;
        state.catalog_mode = CatalogMode::Off;
        write_atomic(&self.root, STATE, &state, &self.sid, MAX_STATE)?;
        Ok(true)
    }
    #[cfg(test)]
    pub(in crate::desktop) fn test_revoke_catalog(&self, deadline: Instant) -> Result<()> {
        self.revoke_catalog(deadline)
    }
    #[cfg(test)]
    pub(super) fn test_catalog_profile(&self) -> PathBuf {
        self.root.parent().unwrap().join("catalog")
    }
    pub(super) fn capture_active(
        &self,
        service: &Authorization,
        deadline: Instant,
    ) -> Result<(Authorization, String)> {
        let _authority = self.delivery_snapshot(service, deadline)?;
        let state = self.read()?;
        let pipe = match state.catalog_mode {
            CatalogMode::Active { pipe } => pipe,
            CatalogMode::Off => return Err(error("catalog-not-configured")),
        };
        Ok((
            Authorization {
                service_epoch: state.service_epoch,
                catalog_epoch: Some(state.catalog_epoch),
            },
            pipe,
        ))
    }
    pub(in crate::desktop) fn disable(&self, deadline: Instant) -> Result<bool> {
        let _control = self.lock(&self._control, true, deadline)?;
        let expected_install_id = {
            let _authority = self.lock(&self.authority, true, deadline)?;
            let mut state = self.read_raw()?;
            let owner_id = state.install_id.clone();
            if state.enabled {
                state.enabled = false;
                state.catalog_mode = CatalogMode::Off;
                state.service_epoch = state
                    .service_epoch
                    .checked_add(1)
                    .ok_or_else(|| error("managed-unavailable"))?;
                state.catalog_epoch = state
                    .catalog_epoch
                    .checked_add(1)
                    .ok_or_else(|| error("managed-unavailable"))?;
                write_atomic(&self.root, STATE, &state, &self.sid, MAX_STATE)?;
            }
            owner_id
        };
        match self.lock(&self.sessions, true, deadline) {
            Ok(_sessions) => self.jobs_drained_for(&expected_install_id, deadline),
            Err(e) if e.code == "timeout" => Ok(false),
            Err(e) => Err(e),
        }
    }
    fn jobs_drained(&self, deadline: Instant) -> Result<bool> {
        self.jobs_drained_for(&self.install_id, deadline)
    }
    fn jobs_drained_for(&self, allowed_install_id: &str, deadline: Instant) -> Result<bool> {
        loop {
            if Instant::now() >= deadline {
                return Ok(false);
            }
            let mut pending = false;
            let session = local_session_id()?;
            let mut count = 0;
            for entry in fs::read_dir(self.root.join(JOBS))? {
                let path = entry?.path();
                count += 1;
                if count > 256 {
                    return Ok(false);
                }
                // Exclusive sessions lock proves no publisher is still active.
                // The only temporary name is generated before receipt publication;
                // no child may launch from an unpublished temporary receipt.
                if let Some(name) = path.file_name().and_then(|n| n.to_str()) {
                    if let Some(raw) = name
                        .strip_prefix("pending-")
                        .and_then(|n| n.strip_suffix(".tmp"))
                    {
                        if uuid::Uuid::parse_str(raw).is_ok_and(|id| id.to_string() == raw) {
                            drop(open_file(&path, &self.sid, false)?);
                            fs::remove_file(&path)?;
                            continue;
                        }
                    }
                }
                let Some(id) = path
                    .file_stem()
                    .and_then(|s| s.to_str())
                    .and_then(|s| uuid::Uuid::parse_str(s).ok())
                else {
                    return Ok(false);
                };
                if path.extension().and_then(|s| s.to_str()) != Some("json") {
                    return Ok(false);
                }
                let record: JobRecord = read_json(&path, &self.sid, MAX_OBSERVATION)?;
                if record.schema != "derate.mcp.job/1.0"
                    || record.id != id.to_string()
                    || (record.install_id != self.install_id
                        && record.install_id != allowed_install_id)
                    || record.session_id != session
                {
                    return Ok(false);
                }
                // Observe only the exact recorded launcher identity (PID and
                // kernel creation time); never terminate or modify another process.
                match win32::open_query_process(record.pid) {
                    Ok(process) => {
                        let same = process_creation(process.0)? == record.creation;
                        if same && !matches!(win32::process_signaled(&process), Ok(true)) {
                            pending = true;
                            continue;
                        }
                    }
                    Err(error) if error.raw_os_error() == Some(87) => {}
                    Err(_) => {
                        pending = true;
                        continue;
                    }
                }
                // Launcher is retired before opening a query handle: an
                // observer must not delay the launcher's KILL_ON_JOB_CLOSE.
                let name = wide(std::ffi::OsStr::new(&job_name(id)));
                let job = unsafe { OpenJobObjectW(4, 0, name.as_ptr()) };
                if job.is_null() {
                    if std::io::Error::last_os_error().raw_os_error() != Some(2) {
                        pending = true;
                        continue;
                    }
                } else {
                    let job = Handle(job);
                    if win32::job_active_processes(job.0).map_or(true, |active| active != 0) {
                        pending = true;
                        continue;
                    }
                }
                drop(open_file(&path, &self.sid, false)?);
                fs::remove_file(path)?;
            }
            if !pending {
                return Ok(true);
            }
            std::thread::sleep(Duration::from_millis(5));
        }
    }
    pub(in crate::desktop) fn observed_count(&self, deadline: Instant) -> Result<usize> {
        let state = self.snapshot(deadline)?;
        if !state.enabled {
            return Ok(0);
        }
        let now = now_ms()?;
        let mut count = 0;
        for entry in fs::read_dir(self.root.join(OBS))?.take(256) {
            let entry = entry?;
            let path = entry.path();
            let Some(id) = path
                .file_stem()
                .and_then(|s| s.to_str())
                .and_then(|s| uuid::Uuid::parse_str(s).ok())
            else {
                continue;
            };
            if path.extension().and_then(|s| s.to_str()) != Some("json") {
                continue;
            }
            if let Ok(v) = read_json::<Heartbeat>(&path, &self.sid, MAX_OBSERVATION) {
                if v.session == id.to_string()
                    && v.service_epoch == state.service_epoch
                    && v.expires_at_ms > now
                    && v.expires_at_ms <= now.saturating_add(TTL_MS)
                {
                    count += 1;
                }
            }
        }
        Ok(count)
    }
}

#[cfg(test)]
mod job_receipt_tests {
    use super::*;

    #[test]
    fn acl_accepts_read_only_enterprise_principals_but_not_broad_writes() {
        let owner = "S-1-5-21-1-2-3-1000";
        assert!(acceptable_write_principal(owner, owner, 0x1f01ff));
        assert!(acceptable_write_principal(SYSTEM_SID, owner, 0x1f01ff));
        assert!(acceptable_write_principal("S-1-5-32-544", owner, 0x1f01ff));
        assert!(acceptable_write_principal("S-1-5-11", owner, 0x8000_0000));
        assert!(acceptable_write_principal(
            "S-1-5-21-1-2-3-1001",
            owner,
            0x0012_0089
        ));
        assert!(!acceptable_write_principal("S-1-1-0", owner, 0x1000_0000));
        assert!(!acceptable_write_principal("S-1-5-11", owner, 0x4000_0000));
        assert!(!acceptable_write_principal(
            "S-1-5-21-1-2-3-1001",
            owner,
            0x0004_0000
        ));
    }

    #[test]
    fn acl_entries_reject_inconsistent_lengths_and_truncated_sid() {
        // ACL header + one ACCESS_ALLOWED_ACE for S-1-5-18.
        let valid = [
            2, 0, 28, 0, 1, 0, 0, 0, // ACL
            0, 0, 20, 0, 255, 1, 31, 0, // ACE header and mask
            1, 1, 0, 0, 0, 0, 0, 5, 18, 0, 0, 0, // SID
        ];
        assert!(verify_acl_entries(&valid, 1, "S-1-5-21-1-2-3-1000").is_ok());
        assert!(verify_acl_entries(&valid[..27], 1, SYSTEM_SID).is_err());
        assert!(verify_acl_entries(&valid, 2, SYSTEM_SID).is_err());
        for (index, value) in [(2, 27), (10, 24), (17, 2), (16, 2), (8, 2)] {
            let mut invalid = valid;
            invalid[index] = value;
            assert!(verify_acl_entries(&invalid, 1, SYSTEM_SID).is_err());
        }
    }

    #[test]
    fn actual_acl_accepts_read_only_enterprise_entries_and_rejects_global_write() {
        let root =
            super::super::runtime::create_private_fixture_root("derate-managed-acl-test").unwrap();
        let sid = current_sid().unwrap();
        let good = root.join("read-only-enterprise");
        let bad = root.join("broad-write");
        for (path, extra) in [
            (&good, "(A;OICI;FR;;;AU)(A;OICI;FA;;;BA)"),
            (&bad, "(A;OICI;FW;;;WD)"),
        ] {
            let descriptor = win32::security_descriptor(std::ffi::OsStr::new(&format!(
                "O:{sid}D:P(A;OICI;FA;;;SY)(A;OICI;FA;;;{sid}){extra}"
            )))
            .unwrap();
            let attrs = SecurityAttributes::new(descriptor.0, false);
            // SAFETY: unique synthetic fixture path, live descriptor and attrs.
            assert_ne!(
                unsafe { CreateDirectoryW(wide(path.as_os_str()).as_ptr(), &attrs) },
                0
            );
        }
        assert!(open_file(&good, &sid, true).is_ok());
        assert!(open_file(&bad, &sid, true).is_err());
        // Delete only the two known empty synthetic fixture children.
        fs::remove_dir(&bad).unwrap();
        fs::remove_dir(&good).unwrap();
        fs::remove_dir(&root).unwrap();
    }

    #[test]
    fn cross_session_receipt_is_pending_and_only_exact_unpublished_temp_is_retired() {
        let root =
            super::super::runtime::create_private_fixture_root("derate-job-receipt-test").unwrap();
        let store = StateStore::test_initialize(&root, "synthetic-install").unwrap();
        let deadline = || Instant::now() + Duration::from_secs(1);
        let jobs = store.root.join(JOBS);
        let temporary = jobs.join(format!("pending-{}.tmp", uuid::Uuid::new_v4()));
        drop(create_file(&temporary, &store.sid).unwrap());
        assert!(store.disable(deadline()).unwrap());
        assert!(!temporary.exists());

        let id = uuid::Uuid::new_v4();
        let filename = format!("{id}.json");
        let receipt = JobRecord {
            schema: "derate.mcp.job/1.0".into(),
            id: id.to_string(),
            install_id: "synthetic-install".into(),
            service_epoch: 1,
            pid: std::process::id(),
            session_id: local_session_id().unwrap() ^ 1,
            creation: process_creation(win32::current_process()).unwrap(),
        };
        write_atomic(&jobs, &filename, &receipt, &store.sid, MAX_OBSERVATION).unwrap();
        assert!(!store.disable(deadline()).unwrap());
        assert!(jobs.join(&filename).exists());
        // Synthetic file removal only by this fixture owner.
        fs::remove_file(jobs.join(filename)).unwrap();
        let unknown = jobs.join("unexpected.tmp");
        drop(create_file(&unknown, &store.sid).unwrap());
        assert!(!store.disable(deadline()).unwrap());
        assert!(unknown.exists());
        drop(store);
        super::super::runtime::validate_private_fixture_root(&root).unwrap();
        assert!(root
            .file_name()
            .unwrap()
            .to_str()
            .unwrap()
            .starts_with("derate-job-receipt-test-"));
        fs::remove_dir_all(root.canonicalize().unwrap()).unwrap();
    }
}
