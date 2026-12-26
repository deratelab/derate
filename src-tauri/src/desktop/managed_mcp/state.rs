//! Single Windows managed authority. Stable OS locks are independent of the
//! atomically replaced state file. The launcher never updates authority.
use crate::catalog_format::{CatalogError, Result};
use fs2::FileExt;
use serde::{Deserialize, Serialize};
use std::{
    ffi::c_void,
    fs::{self, File, OpenOptions},
    io::{Read, Write},
    os::windows::{
        ffi::OsStrExt,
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
pub(super) fn error(code: &str) -> CatalogError {
    CatalogError::new(code, "managed MCP authority unavailable")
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
    text.encode_wide().chain(std::iter::once(0)).collect()
}
#[repr(C)]
struct SecurityAttributes {
    length: u32,
    descriptor: *mut c_void,
    inherit: i32,
}
#[repr(C)]
#[derive(Default)]
struct FileInfo {
    attrs: u32,
    times: [u32; 6],
    volume: u32,
    size: [u32; 2],
    links: u32,
    high: u32,
    low: u32,
}
#[repr(C)]
#[derive(Default)]
struct AclInfo {
    count: u32,
    used: u32,
    free: u32,
}
#[repr(C)]
#[derive(Default)]
struct FileTime {
    low: u32,
    high: u32,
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
    fn GetCurrentProcess() -> *mut c_void;
    fn ProcessIdToSessionId(pid: u32, session: *mut u32) -> i32;
    fn GetProcessTimes(
        process: *mut c_void,
        creation: *mut FileTime,
        exit: *mut FileTime,
        kernel: *mut FileTime,
        user: *mut FileTime,
    ) -> i32;
    fn CreateJobObjectW(security: *const c_void, name: *const u16) -> *mut c_void;
    fn OpenProcess(access: u32, inherit: i32, pid: u32) -> *mut c_void;
    fn WaitForSingleObject(handle: *mut c_void, millis: u32) -> u32;
    fn OpenJobObjectW(access: u32, inherit: i32, name: *const u16) -> *mut c_void;
    fn QueryInformationJobObject(
        job: *mut c_void,
        class: u32,
        info: *mut c_void,
        size: u32,
        needed: *mut u32,
    ) -> i32;
    fn CloseHandle(handle: *mut c_void) -> i32;
    fn SetLastError(code: u32);
    fn LocalFree(memory: *mut c_void) -> *mut c_void;
    fn GetFileInformationByHandle(handle: *mut c_void, info: *mut c_void) -> i32;
    fn CreateDirectoryW(path: *const u16, security: *const SecurityAttributes) -> i32;
    fn CreateFileW(
        path: *const u16,
        access: u32,
        share: u32,
        security: *const SecurityAttributes,
        creation: u32,
        flags: u32,
        template: *mut c_void,
    ) -> *mut c_void;
    fn MoveFileExW(src: *const u16, dst: *const u16, flags: u32) -> i32;
}
#[link(name = "advapi32")]
extern "system" {
    fn OpenProcessToken(process: *mut c_void, access: u32, token: *mut *mut c_void) -> i32;
    fn GetTokenInformation(
        token: *mut c_void,
        class: u32,
        buffer: *mut c_void,
        bytes: u32,
        needed: *mut u32,
    ) -> i32;
    fn ConvertSidToStringSidW(sid: *mut c_void, string: *mut *mut u16) -> i32;
    fn ConvertStringSecurityDescriptorToSecurityDescriptorW(
        string: *const u16,
        revision: u32,
        descriptor: *mut *mut c_void,
        size: *mut u32,
    ) -> i32;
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
    fn GetSecurityDescriptorControl(
        descriptor: *mut c_void,
        control: *mut u16,
        revision: *mut u32,
    ) -> i32;
    fn GetAclInformation(acl: *mut c_void, info: *mut c_void, size: u32, class: u32) -> i32;
    fn GetAce(acl: *mut c_void, index: u32, ace: *mut *mut c_void) -> i32;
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
struct Local(*mut c_void);
impl Drop for Local {
    fn drop(&mut self) {
        if !self.0.is_null() {
            unsafe {
                LocalFree(self.0);
            }
        }
    }
}
struct Handle(*mut c_void);
impl Drop for Handle {
    fn drop(&mut self) {
        if !self.0.is_null() {
            unsafe {
                CloseHandle(self.0);
            }
        }
    }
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
pub(super) fn sid_string(sid: *mut c_void) -> Result<String> {
    let mut text = null_mut();
    if sid.is_null() || unsafe { ConvertSidToStringSidW(sid, &mut text) } == 0 {
        return Err(error("managed-unavailable"));
    }
    let _release = Local(text.cast());
    unsafe { utf16_string(text) }
}
pub(super) fn current_sid() -> Result<String> {
    let mut token = null_mut();
    if unsafe { OpenProcessToken(GetCurrentProcess(), 8, &mut token) } == 0 {
        return Err(error("managed-unavailable"));
    }
    let token = Handle(token);
    let mut needed = 0;
    unsafe {
        GetTokenInformation(token.0, 1, null_mut(), 0, &mut needed);
    };
    if needed == 0 || needed > 65536 {
        return Err(error("managed-unavailable"));
    }
    let mut buffer = vec![0usize; (needed as usize).div_ceil(size_of::<usize>())];
    if unsafe { GetTokenInformation(token.0, 1, buffer.as_mut_ptr().cast(), needed, &mut needed) }
        == 0
    {
        return Err(error("managed-unavailable"));
    }
    let sid = unsafe { buffer.as_ptr().cast::<*mut c_void>().read() };
    sid_string(sid)
}
fn protected_descriptor(sid: &str) -> Result<Local> {
    let sddl = wide(std::ffi::OsStr::new(&format!(
        "O:{sid}D:P(A;;FA;;;SY)(A;;FA;;;{sid})"
    )));
    let mut out = null_mut();
    if unsafe {
        ConvertStringSecurityDescriptorToSecurityDescriptorW(sddl.as_ptr(), 1, &mut out, null_mut())
    } == 0
    {
        return Err(error("managed-unavailable"));
    }
    Ok(Local(out))
}
fn verify_acl(file: &File, sid: &str) -> Result<()> {
    // Inspect only owner and DACL of the actual owned file handle, no SACL or
    // credential access. Require an explicitly protected exact two-principal ACL.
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
    let (mut control, mut revision) = (0, 0);
    if unsafe { GetSecurityDescriptorControl(descriptor, &mut control, &mut revision) } == 0
        || control & 0x1000 == 0
    {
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
        || info.count != 2
    {
        return Err(error("managed-unavailable"));
    }
    let (mut self_seen, mut system_seen) = (false, false);
    for i in 0..info.count {
        let mut ace = null_mut();
        if unsafe { GetAce(acl, i, &mut ace) } == 0 || ace.is_null() {
            return Err(error("managed-unavailable"));
        }
        let p = ace.cast::<u8>();
        let typ = unsafe { *p };
        let flags = unsafe { *p.add(1) };
        let len = unsafe { p.add(2).cast::<u16>().read_unaligned() };
        let mask = unsafe { p.add(4).cast::<u32>().read_unaligned() };
        if typ != 0 || flags != 0 || len < 16 || mask != 0x1f01ff {
            return Err(error("managed-unavailable"));
        }
        match sid_string(unsafe { p.add(8).cast() })?.as_str() {
            v if v == sid && !self_seen => self_seen = true,
            SYSTEM_SID if !system_seen => system_seen = true,
            _ => return Err(error("managed-unavailable")),
        }
    }
    if !self_seen || !system_seen {
        return Err(error("managed-unavailable"));
    }
    Ok(())
}
fn file_id(file: &File, regular: bool) -> Result<(u32, u64)> {
    let mut info = FileInfo::default();
    if unsafe {
        GetFileInformationByHandle(file.as_raw_handle(), (&mut info as *mut FileInfo).cast())
    } == 0
        || info.attrs & 0x400 != 0
        || (regular && (info.attrs & 0x10 != 0 || info.links != 1))
        || (!regular && info.attrs & 0x10 == 0)
    {
        return Err(error("managed-unavailable"));
    }
    Ok((
        info.volume,
        (u64::from(info.high) << 32) | u64::from(info.low),
    ))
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
    let attrs = SecurityAttributes {
        length: size_of::<SecurityAttributes>() as u32,
        descriptor: descriptor.0,
        inherit: 0,
    };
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
    let sddl = wide(std::ffi::OsStr::new(&format!(
        "O:{sid}D:P(A;OICI;FA;;;SY)(A;OICI;FA;;;{sid})"
    )));
    let mut descriptor = null_mut();
    if unsafe {
        ConvertStringSecurityDescriptorToSecurityDescriptorW(
            sddl.as_ptr(),
            1,
            &mut descriptor,
            null_mut(),
        )
    } == 0
    {
        return Err(error("managed-unavailable"));
    }
    let _release = Local(descriptor);
    let attributes = SecurityAttributes {
        length: size_of::<SecurityAttributes>() as u32,
        descriptor,
        inherit: 0,
    };
    let path = wide(path.as_os_str());
    if unsafe { CreateDirectoryW(path.as_ptr(), &attributes) } == 0 {
        return Err(error("managed-unavailable"));
    }
    Ok(())
}
fn create_dir(path: &Path, sid: &str) -> Result<()> {
    let descriptor = protected_descriptor(sid)?;
    let attrs = SecurityAttributes {
        length: size_of::<SecurityAttributes>() as u32,
        descriptor: descriptor.0,
        inherit: 0,
    };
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
    Active {
        pipe: String,
    },
    #[cfg(test)]
    ActiveTest {
        pipes: Vec<String>,
    },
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
    id: (u32, u64),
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
    let mut session = 0;
    if unsafe { ProcessIdToSessionId(std::process::id(), &mut session) } == 0 {
        return Err(error("managed-unavailable"));
    }
    Ok(session)
}
fn process_creation(handle: *mut c_void) -> Result<u64> {
    let (mut created, mut exited, mut kernel, mut user) = (
        FileTime::default(),
        FileTime::default(),
        FileTime::default(),
        FileTime::default(),
    );
    if unsafe { GetProcessTimes(handle, &mut created, &mut exited, &mut kernel, &mut user) } == 0 {
        return Err(error("managed-unavailable"));
    }
    Ok((u64::from(created.high) << 32) | u64::from(created.low))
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
        let sddl = wide(std::ffi::OsStr::new(&format!(
            "O:{}D:P(A;;GA;;;SY)(A;;GA;;;{})",
            self.sid, self.sid
        )));
        let mut descriptor = null_mut();
        if unsafe {
            ConvertStringSecurityDescriptorToSecurityDescriptorW(
                sddl.as_ptr(),
                1,
                &mut descriptor,
                null_mut(),
            )
        } == 0
        {
            return Err(error("managed-unavailable"));
        }
        let _release = Local(descriptor);
        let attributes = SecurityAttributes {
            length: size_of::<SecurityAttributes>() as u32,
            descriptor,
            inherit: 0,
        };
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
            unsafe {
                CloseHandle(handle);
            };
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
            creation: process_creation(unsafe { GetCurrentProcess() })?,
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
                #[cfg(test)]
                CatalogMode::ActiveTest { .. } => !state.enabled,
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
            #[cfg(test)]
            if matches!(state.catalog_mode, CatalogMode::ActiveTest { .. }) {
                return Ok(());
            }
            return Err(error("query-unavailable"));
        }
        Ok(())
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
    pub(in crate::desktop) fn test_grant_active(
        &self,
        pipe: String,
        deadline: Instant,
    ) -> Result<()> {
        self.test_grant_active_many(vec![pipe], deadline)
    }
    #[cfg(test)]
    pub(in crate::desktop) fn test_grant_active_many(
        &self,
        pipes: Vec<String>,
        deadline: Instant,
    ) -> Result<()> {
        let parent = self
            .root
            .parent()
            .ok_or_else(|| error("query-unavailable"))?;
        super::runtime::validate_private_fixture_root(parent).map_err(super::runtime_error)?;
        if pipes.is_empty()
            || pipes.len() > 4
            || pipes.iter().any(|p| p.len() > 128)
            || pipes
                .iter()
                .enumerate()
                .any(|(i, p)| pipes[..i].contains(p))
            || !parent.join("catalog").is_dir()
        {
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
        state.catalog_mode = CatalogMode::ActiveTest { pipes };
        write_atomic(&self.root, STATE, &state, &self.sid, MAX_STATE)
    }
    #[cfg(test)]
    pub(in crate::desktop) fn test_revoke_catalog(&self, deadline: Instant) -> Result<()> {
        self.revoke_catalog(deadline)
    }
    pub(super) fn capture_active(
        &self,
        service: &Authorization,
        slot: usize,
        deadline: Instant,
    ) -> Result<(Authorization, PathBuf, String)> {
        let _authority = self.delivery_snapshot(service, deadline)?;
        let state = self.read()?;
        match state.catalog_mode {
            CatalogMode::Active { pipe } => {
                #[cfg(test)]
                let profile = {
                    let parent = self.root.parent();
                    if let Some(parent) = parent.filter(|p| {
                        super::runtime::validate_private_fixture_root(p).is_ok()
                            && p.join("catalog").is_dir()
                    }) {
                        parent.join("catalog")
                    } else {
                        known_catalog_profile()?
                    }
                };
                #[cfg(not(test))]
                let profile = known_catalog_profile()?;
                Ok((
                    Authorization {
                        service_epoch: state.service_epoch,
                        catalog_epoch: Some(state.catalog_epoch),
                    },
                    profile,
                    pipe,
                ))
            }
            #[cfg(test)]
            CatalogMode::ActiveTest { pipes } => {
                let parent = self
                    .root
                    .parent()
                    .ok_or_else(|| error("query-unavailable"))?;
                super::runtime::validate_private_fixture_root(parent)
                    .map_err(super::runtime_error)?;
                Ok((
                    Authorization {
                        service_epoch: state.service_epoch,
                        catalog_epoch: Some(state.catalog_epoch),
                    },
                    parent.join("catalog"),
                    pipes
                        .get(slot)
                        .cloned()
                        .ok_or_else(|| error("query-unavailable"))?,
                ))
            }
            CatalogMode::Off => {
                let _ = slot;
                Err(error("catalog-not-configured"))
            }
        }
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
        #[repr(C)]
        #[derive(Default)]
        struct Accounting {
            total_user: i64,
            total_kernel: i64,
            period_user: i64,
            period_kernel: i64,
            faults: u32,
            total: u32,
            active: u32,
            terminated: u32,
        }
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
                let process = unsafe { OpenProcess(0x00101000, 0, record.pid) };
                if process.is_null() {
                    if std::io::Error::last_os_error().raw_os_error() != Some(87) {
                        pending = true;
                        continue;
                    }
                } else {
                    let process = Handle(process);
                    let same = process_creation(process.0)? == record.creation;
                    if same && unsafe { WaitForSingleObject(process.0, 0) } != 0 {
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
                    let mut info = Accounting::default();
                    if unsafe {
                        QueryInformationJobObject(
                            job.0,
                            1,
                            (&mut info as *mut Accounting).cast(),
                            size_of::<Accounting>() as u32,
                            null_mut(),
                        )
                    } == 0
                        || info.active != 0
                    {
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
            creation: process_creation(unsafe { GetCurrentProcess() }).unwrap(),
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
