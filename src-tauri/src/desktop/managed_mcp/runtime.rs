//! Windows-only packaged MCP executable/material and explicitly selected Node boundary.
//! A verified digest grants no service or Catalog permission; launcher owns admission.
use base64::{engine::general_purpose::STANDARD, Engine};
use serde::Deserialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    ffi::c_void,
    fs::{File, OpenOptions},
    io::Read,
    os::windows::{
        ffi::OsStrExt,
        fs::{MetadataExt, OpenOptionsExt},
        io::AsRawHandle,
    },
    path::{Component, Path, PathBuf, Prefix},
};

use std::{
    io::{BufRead, BufReader, Write},
    sync::mpsc,
    time::{Duration, Instant},
};

pub(super) type RuntimeResult<T> = std::result::Result<T, &'static str>;
const ANCHOR: &[u8] = include_bytes!(concat!(env!("OUT_DIR"), "/derate-managed-mcp-anchor.json"));
pub(super) const MIN_NODE_MAJOR: u64 = 20;
const MAX_NODE_BYTES: u64 = 256 * 1024 * 1024;
const FRAME_BYTES: usize = 256 * 1024;
const SCRIPT_LIMIT: u64 = 4 * 1024 * 1024;
// Safe non-child-deleting rights that Windows assigns to Authenticated Users
// on system (AD=0x4) and secondary (Modify=0x1301bf) NTFS volume roots.
// FILE_DELETE_CHILD (0x40), WRITE_DAC, WRITE_OWNER, GENERIC_WRITE/ALL remain forbidden.
const VOLUME_ROOT_ALLOWED_MUTATING: u32 = 0x0001_0116;

const SYSTEM_SID: &str = "S-1-5-18";
const ADMIN_SID: &str = "S-1-5-32-544";
const INSTALLER_SID: &str = "S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464";
const MUTATING_ACCESS: u32 = 0x520d_0156; // write/append/EA/delete-child/attrs, delete/DAC/owner, generic write/all, maximum allowed
#[repr(C)]
#[derive(Default)]
struct AclInfo {
    count: u32,
    used: u32,
    free: u32,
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
    fn GetAce(acl: *mut c_void, index: u32, ace: *mut *mut c_void) -> i32;
}
#[link(name = "kernel32")]
extern "system" {
    fn LocalFree(memory: *mut c_void) -> *mut c_void;
}
struct LocalDescriptor(*mut c_void);
impl Drop for LocalDescriptor {
    fn drop(&mut self) {
        if !self.0.is_null() {
            unsafe {
                LocalFree(self.0);
            }
        }
    }
}
fn trusted_sid(sid: &str, current: &str, ancestor: bool) -> bool {
    sid == current || sid == SYSTEM_SID || sid == ADMIN_SID || (ancestor && sid == INSTALLER_SID)
}
fn verify_acl(file: &File, current: &str, strict: bool, volume_root: bool) -> RuntimeResult<()> {
    let (mut owner, mut acl, mut descriptor) = (
        std::ptr::null_mut(),
        std::ptr::null_mut(),
        std::ptr::null_mut(),
    );
    // SAFETY: retained handle and initialized pointers. Query only owner/DACL.
    let status = unsafe {
        GetSecurityInfo(
            file.as_raw_handle(),
            1,
            5,
            &mut owner,
            std::ptr::null_mut(),
            &mut acl,
            std::ptr::null_mut(),
            &mut descriptor,
        )
    };
    let _owned = LocalDescriptor(descriptor);
    if status != 0 || descriptor.is_null() || acl.is_null() || owner.is_null() {
        return Err("runtime-acl-untrusted");
    }
    let owner = super::state::sid_string(owner).map_err(|_| "runtime-acl-untrusted")?;
    if !trusted_sid(&owner, current, !strict) {
        return Err("runtime-acl-untrusted");
    }
    let mut info = AclInfo::default();
    // SAFETY: validated OS DACL pointer and bounded fixed output structure.
    if unsafe {
        GetAclInformation(
            acl,
            (&mut info as *mut AclInfo).cast(),
            std::mem::size_of::<AclInfo>() as u32,
            2,
        )
    } == 0
        || info.count == 0
        || info.count > 1024
    {
        return Err("runtime-acl-untrusted");
    }
    for i in 0..info.count {
        let mut ace = std::ptr::null_mut();
        if unsafe { GetAce(acl, i, &mut ace) } == 0 || ace.is_null() {
            return Err("runtime-acl-untrusted");
        }
        let p = ace.cast::<u8>();
        // SAFETY: the kernel supplied an ACE within the DACL.
        let (kind, flags, bytes) = unsafe {
            (
                *p,
                *p.add(1),
                p.add(2).cast::<u16>().read_unaligned() as usize,
            )
        };
        if bytes < 8 {
            return Err("runtime-acl-untrusted");
        }
        // Inherit-only entries on ancestors do not apply to the existing,
        // separately pinned and independently validated child path.
        if !strict && flags & 8 != 0 {
            continue;
        }
        if kind == 1 {
            continue;
        } // a deny ACE grants no authority
        if kind != 0 || bytes < 16 {
            return Err("runtime-acl-untrusted");
        } // unknown/callback/object ACE cannot be proven safe
        let mask = unsafe { p.add(4).cast::<u32>().read_unaligned() };
        let count = unsafe { *p.add(9) } as usize;
        if count > 15 || 8 + 8 + 4 * count > bytes {
            return Err("runtime-acl-untrusted");
        }
        let sid = super::state::sid_string(unsafe { p.add(8).cast() })
            .map_err(|_| "runtime-acl-untrusted")?;
        let mutating = mask & MUTATING_ACCESS;
        if mutating == 0 || trusted_sid(&sid, current, !strict) {
            continue;
        }
        // A conventional Windows NTFS volume root (C:\ or a secondary data drive
        // such as D:\) may permit adding new entries without FILE_DELETE_CHILD,
        // WRITE_DAC, WRITE_OWNER, or generic write/all. Existing protected child
        // directories and every direct parent directory remain strictly checked.
        if volume_root && !strict && (mutating & !VOLUME_ROOT_ALLOWED_MUTATING) == 0 {
            continue;
        }
        return Err("runtime-acl-untrusted");
    }
    Ok(())
}

fn ntfs_ancestors(path: &Path, current: &str) -> RuntimeResult<Vec<File>> {
    let mut components = path.components();
    if !matches!(components.next(), Some(Component::Prefix(p)) if matches!(p.kind(), Prefix::Disk(_)))
        || !path.is_absolute()
        || components.any(|c| match c {
            Component::RootDir => false,
            Component::Normal(name) => name
                .to_str()
                .is_none_or(|s| s.contains(':') || s.ends_with('.') || s.ends_with(' ')),
            _ => true,
        })
    {
        return Err("runtime-path-invalid");
    }
    let root = path.ancestors().last().ok_or("runtime-path-invalid")?;
    let root_wide = wide(root);
    #[link(name = "kernel32")]
    extern "system" {
        fn GetDriveTypeW(root: *const u16) -> u32;
        fn GetVolumeInformationW(
            root: *const u16,
            name: *mut u16,
            name_len: u32,
            serial: *mut u32,
            max_component: *mut u32,
            flags: *mut u32,
            fs: *mut u16,
            fs_len: u32,
        ) -> i32;
    }
    let mut filesystem = [0u16; 32];
    // SAFETY: NUL-terminated root and fixed initialized output buffer.
    if unsafe { GetDriveTypeW(root_wide.as_ptr()) } != 3
        || unsafe {
            GetVolumeInformationW(
                root_wide.as_ptr(),
                std::ptr::null_mut(),
                0,
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                filesystem.as_mut_ptr(),
                filesystem.len() as u32,
            )
        } == 0
        || String::from_utf16_lossy(&filesystem).trim_end_matches('\0') != "NTFS"
    {
        return Err("runtime-path-invalid");
    }
    let mut ancestors: Vec<_> = path
        .parent()
        .ok_or("runtime-path-invalid")?
        .ancestors()
        .collect();
    ancestors.reverse();
    let mut guards = Vec::with_capacity(ancestors.len());
    let count = ancestors.len();
    for (index, ancestor) in ancestors.into_iter().enumerate() {
        let handle = OpenOptions::new()
            .read(true)
            .share_mode(3)
            .custom_flags(0x0200_0000 | 0x0020_0000)
            .open(ancestor)
            .map_err(|_| "runtime-path-invalid")?;
        let metadata = handle.metadata().map_err(|_| "runtime-path-invalid")?;
        if !metadata.is_dir() || metadata.file_attributes() & 0x400 != 0 {
            return Err("runtime-path-invalid");
        }
        verify_acl(&handle, current, index + 1 == count, index == 0)?;
        guards.push(handle);
    }
    Ok(guards)
}
fn wide(path: &Path) -> Vec<u16> {
    path.as_os_str()
        .encode_wide()
        .chain(std::iter::once(0))
        .collect()
}

#[repr(C)]
#[derive(Default)]
struct FileInfo {
    attributes: u32,
    times: [u32; 6],
    volume: u32,
    size: [u32; 2],
    links: u32,
    index: [u32; 2],
}
fn identity_of(file: &File, directory: bool) -> RuntimeResult<(u32, u64)> {
    #[link(name = "kernel32")]
    extern "system" {
        fn GetFileInformationByHandle(handle: *mut c_void, info: *mut c_void) -> i32;
    }
    let mut info = FileInfo::default();
    // SAFETY: retained owned Win32 handle and correctly sized output.
    if unsafe {
        GetFileInformationByHandle(file.as_raw_handle(), (&mut info as *mut FileInfo).cast())
    } == 0
        || info.attributes & 0x400 != 0
        || (info.attributes & 0x10 != 0) != directory
        || (!directory && info.links != 1)
    {
        return Err("runtime-path-invalid");
    }
    Ok((
        info.volume,
        (u64::from(info.index[0]) << 32) | u64::from(info.index[1]),
    ))
}
fn file_identity(file: &File) -> RuntimeResult<(u32, u64)> {
    identity_of(file, false)
}
struct PinnedFile {
    path: PathBuf,
    file: File,
    identity: (u32, u64),
    current_sid: String,
    _ancestors: Vec<File>,
}
impl PinnedFile {
    fn open(path: &Path) -> RuntimeResult<Self> {
        let current_sid = super::state::current_sid().map_err(|_| "runtime-acl-untrusted")?;
        let ancestors = ntfs_ancestors(path, &current_sid)?;
        // Deny write and delete while used; OPEN_EXISTING and OPEN_REPARSE_POINT.
        let file = OpenOptions::new()
            .read(true)
            .share_mode(1)
            .custom_flags(0x0020_0000)
            .open(path)
            .map_err(|_| "runtime-file-unavailable")?;
        let identity = file_identity(&file)?;
        verify_acl(&file, &current_sid, true, false)?;
        Ok(Self {
            path: path.to_owned(),
            file,
            identity,
            current_sid,
            _ancestors: ancestors,
        })
    }
    fn verify(&self) -> RuntimeResult<()> {
        let count = self._ancestors.len();
        for (index, parent) in self._ancestors.iter().enumerate() {
            verify_acl(parent, &self.current_sid, index + 1 == count, index == 0)?;
        }
        verify_acl(&self.file, &self.current_sid, true, false)?;
        if file_identity(&self.file)? != self.identity {
            return Err("runtime-path-invalid");
        }
        let check = OpenOptions::new()
            .read(true)
            .share_mode(1)
            .custom_flags(0x0020_0000)
            .open(&self.path)
            .map_err(|_| "runtime-file-unavailable")?;
        if file_identity(&check)? != self.identity {
            return Err("runtime-path-invalid");
        }
        Ok(())
    }
    fn length(&self) -> RuntimeResult<u64> {
        Ok(self
            .file
            .metadata()
            .map_err(|_| "runtime-file-unavailable")?
            .len())
    }
    fn bytes(&self, limit: u64) -> RuntimeResult<Vec<u8>> {
        use std::io::{Seek, SeekFrom};
        let len = self.length()?;
        if len == 0 || len > limit {
            return Err("runtime-integrity-invalid");
        }
        let mut file = self
            .file
            .try_clone()
            .map_err(|_| "runtime-file-unavailable")?;
        file.seek(SeekFrom::Start(0))
            .map_err(|_| "runtime-file-unavailable")?;
        let mut bytes = Vec::with_capacity(len as usize);
        file.take(limit + 1)
            .read_to_end(&mut bytes)
            .map_err(|_| "runtime-file-unavailable")?;
        if bytes.len() as u64 != len {
            return Err("runtime-integrity-invalid");
        }
        Ok(bytes)
    }
}
fn hash(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Manifest {
    schema_version: String,
    application_version: String,
    script: Script,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Script {
    path: String,
    bytes: u64,
    sha256: String,
}
fn parse_anchor(bytes: &[u8]) -> RuntimeResult<Manifest> {
    let value: Manifest =
        serde_json::from_slice(bytes).map_err(|_| "managed-materials-unavailable")?;
    if value.schema_version != "derate.mcp.materials/1.0"
        || value.application_version != env!("CARGO_PKG_VERSION")
        || value.script.path != "mcp/derate-mcp.cjs"
        || !(1..=SCRIPT_LIMIT).contains(&value.script.bytes)
        || value.script.sha256.len() != 64
        || !value
            .script
            .sha256
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
    {
        return Err("managed-materials-unavailable");
    }
    Ok(value)
}

// The official Windows x64 image is pinned by exact approved digest. WinVerifyTrust
// independently checks its Authenticode chain with offline cache-only retrieval.
// No mutable local signature metadata is trusted as authorization.
fn authentic(file: &PinnedFile) -> RuntimeResult<()> {
    #[repr(C)]
    struct Guid {
        a: u32,
        b: u16,
        c: u16,
        d: [u8; 8],
    }
    #[repr(C)]
    struct TrustFile {
        size: u32,
        path: *const u16,
        handle: *mut c_void,
        subject: *const Guid,
    }
    #[repr(C)]
    struct TrustData {
        size: u32,
        policy: *mut c_void,
        sip: *mut c_void,
        ui: u32,
        revocation: u32,
        choice: u32,
        file: *mut TrustFile,
        action: u32,
        state: *mut c_void,
        url: *const u16,
        flags: u32,
        context: u32,
        settings: *mut c_void,
    }
    #[link(name = "wintrust")]
    extern "system" {
        fn WinVerifyTrust(hwnd: *mut c_void, action: *const Guid, data: *mut TrustData) -> i32;
    }
    let path = wide(&file.path);
    let action = Guid {
        a: 0xaac56b,
        b: 0xcd44,
        c: 0x11d0,
        d: [0x8c, 0xc2, 0x00, 0xc0, 0x4f, 0xc2, 0x95, 0xee],
    };
    let mut info = TrustFile {
        size: std::mem::size_of::<TrustFile>() as u32,
        path: path.as_ptr(),
        handle: file.file.as_raw_handle(),
        subject: std::ptr::null(),
    };
    let mut data = TrustData {
        size: std::mem::size_of::<TrustData>() as u32,
        policy: std::ptr::null_mut(),
        sip: std::ptr::null_mut(),
        ui: 2,
        revocation: 0,
        choice: 1,
        file: &mut info,
        action: 1,
        state: std::ptr::null_mut(),
        url: std::ptr::null(),
        flags: 0x1000 | 0x10,
        context: 0,
        settings: std::ptr::null_mut(),
    };
    // SAFETY: all pointers and the verified file handle remain alive; no UI or network retrieval.
    let result = unsafe { WinVerifyTrust(std::ptr::null_mut(), &action, &mut data) };
    data.action = 2;
    unsafe {
        WinVerifyTrust(std::ptr::null_mut(), &action, &mut data);
    }
    if result != 0 {
        return Err("runtime-signature-invalid");
    }
    file.verify()
}
pub(super) fn parse_node_version(raw: &str) -> Option<(u64, u64, u64)> {
    let trimmed = raw.strip_prefix('v')?;
    if trimmed.is_empty() || trimmed.len() > 32 {
        return None;
    }
    let mut parts = trimmed.split('.');
    let major = parts.next()?.parse::<u64>().ok()?;
    let minor = parts.next()?.parse::<u64>().ok()?;
    let patch = parts.next()?.parse::<u64>().ok()?;
    if parts.next().is_some() {
        return None;
    }
    Some((major, minor, patch))
}
fn parse_probe_version(value: &Value) -> RuntimeResult<String> {
    if value.as_object().is_none_or(|v| v.len() != 3) {
        return Err("runtime-version-invalid");
    }
    if value["platform"].as_str() != Some("win32") || value["arch"].as_str() != Some("x64") {
        return Err("runtime-architecture-invalid");
    }
    let raw = value["version"].as_str().ok_or("runtime-version-invalid")?;
    let (major, minor, patch) = parse_node_version(raw).ok_or("runtime-version-invalid")?;
    if major < MIN_NODE_MAJOR {
        return Err("runtime-version-invalid");
    }
    Ok(format!("{major}.{minor}.{patch}"))
}
fn verify_node(file: &PinnedFile) -> RuntimeResult<()> {
    use std::io::{Seek, SeekFrom};
    let length = file.length()?;
    if !(64..=MAX_NODE_BYTES).contains(&length) {
        return Err("runtime-integrity-invalid");
    }
    let mut reader = file
        .file
        .try_clone()
        .map_err(|_| "runtime-file-unavailable")?;
    // Independently check the PE32+ AMD64 machine type from the pinned file.
    reader
        .seek(SeekFrom::Start(0))
        .map_err(|_| "runtime-file-unavailable")?;
    let mut dos = [0u8; 64];
    reader
        .read_exact(&mut dos)
        .map_err(|_| "runtime-architecture-invalid")?;
    let offset = u32::from_le_bytes([dos[60], dos[61], dos[62], dos[63]]) as u64;
    if &dos[..2] != b"MZ" || offset.checked_add(26).is_none_or(|n| n > length) {
        return Err("runtime-architecture-invalid");
    }
    reader
        .seek(SeekFrom::Start(offset))
        .map_err(|_| "runtime-file-unavailable")?;
    let mut pe = [0u8; 26];
    reader
        .read_exact(&mut pe)
        .map_err(|_| "runtime-architecture-invalid")?;
    if &pe[..6] != b"PE\0\0\x64\x86" || pe[24..26] != [0x0b, 0x02] {
        return Err("runtime-architecture-invalid");
    }
    authentic(file)
}
#[derive(Debug, Clone)]
pub(in crate::desktop) struct DetectedNode {
    pub(in crate::desktop) path: PathBuf,
    pub(in crate::desktop) version: Option<String>,
    pub(in crate::desktop) architecture: Option<&'static str>,
    pub(in crate::desktop) eligible: bool,
    pub(in crate::desktop) code: Option<&'static str>,
}
fn collect_candidate_paths() -> Vec<PathBuf> {
    let mut candidates = Vec::new();
    let mut seen = std::collections::HashSet::new();
    let mut push = |candidate: PathBuf| {
        if candidates.len() >= 8 || !candidate.is_absolute() {
            return;
        }
        let Ok(meta) = std::fs::symlink_metadata(&candidate) else {
            return;
        };
        if !meta.is_file() {
            return;
        }
        let key = std::fs::canonicalize(&candidate)
            .unwrap_or_else(|_| candidate.clone())
            .to_string_lossy()
            .to_ascii_lowercase();
        if seen.insert(key) {
            candidates.push(candidate);
        }
    };
    for var in ["ProgramFiles", "ProgramW6432", "ProgramFiles(x86)"] {
        if let Some(dir) = std::env::var_os(var) {
            push(PathBuf::from(dir).join("nodejs").join("node.exe"));
        }
    }
    if let Some(local) = std::env::var_os("LOCALAPPDATA") {
        push(
            PathBuf::from(local)
                .join("Programs")
                .join("nodejs")
                .join("node.exe"),
        );
    }
    if let Some(path_var) = std::env::var_os("PATH") {
        for dir in std::env::split_paths(&path_var).take(16) {
            if dir.is_absolute() {
                push(dir.join("node.exe"));
            }
        }
    }
    candidates
}
/// Explicit user-triggered local Node.js discovery. Never runs on app startup,
/// never invokes a shell, never inspects CWD or `.cmd`/`.bat` shims, and never
/// mutates managed state.
pub(in crate::desktop) fn detect_local_nodes(deadline: Instant) -> Vec<DetectedNode> {
    let Ok(sys_root) = system_root() else {
        return Vec::new();
    };
    let mut results = Vec::new();
    for candidate in collect_candidate_paths() {
        if Instant::now() >= deadline {
            break;
        }
        let pin = match PinnedFile::open(&candidate) {
            Ok(pin) => pin,
            Err(code) => {
                results.push(DetectedNode {
                    path: candidate,
                    version: None,
                    architecture: None,
                    eligible: false,
                    code: Some(code),
                });
                continue;
            }
        };
        if let Err(code) = verify_node(&pin) {
            results.push(DetectedNode {
                path: pin.path,
                version: None,
                architecture: None,
                eligible: false,
                code: Some(code),
            });
            continue;
        }
        let Some(parent) = pin.path.parent() else {
            continue;
        };
        let probe_end = std::cmp::min(deadline, Instant::now() + Duration::from_millis(1500));
        let mut child = match super::native_child::NativeChild::spawn_version_probe(
            &pin.path, parent, &sys_root,
        ) {
            Ok(child) => child,
            Err(_) => {
                results.push(DetectedNode {
                    path: pin.path,
                    version: None,
                    architecture: Some("x64"),
                    eligible: false,
                    code: Some("runtime-start-failed"),
                });
                continue;
            }
        };
        let mut detected_version: Option<String> = None;
        let check = check_child(&mut child, probe_end, |channel, _| {
            let value = channel.next(probe_end)?;
            if let Some(raw) = value["version"].as_str() {
                if let Some((maj, min, pat)) = parse_node_version(raw) {
                    detected_version = Some(format!("{maj}.{min}.{pat}"));
                }
            }
            let valid = parse_probe_version(&value)?;
            detected_version = Some(valid);
            Ok(())
        });
        match check {
            Ok(()) => results.push(DetectedNode {
                path: pin.path,
                version: detected_version,
                architecture: Some("x64"),
                eligible: true,
                code: None,
            }),
            Err(code) => results.push(DetectedNode {
                path: pin.path,
                version: detected_version,
                architecture: Some("x64"),
                eligible: false,
                code: Some(code),
            }),
        }
    }
    results
}
pub(super) fn system_root() -> RuntimeResult<PathBuf> {
    #[link(name = "kernel32")]
    extern "system" {
        fn GetWindowsDirectoryW(buffer: *mut u16, size: u32) -> u32;
    }
    let mut buffer = vec![0u16; 32768];
    // SAFETY: writable buffer contains the OS-assigned directory, not caller environment.
    let count = unsafe { GetWindowsDirectoryW(buffer.as_mut_ptr(), buffer.len() as u32) } as usize;
    if count == 0 || count >= buffer.len() {
        return Err("runtime-environment-invalid");
    }
    let path = PathBuf::from(
        String::from_utf16(&buffer[..count]).map_err(|_| "runtime-environment-invalid")?,
    );
    if !path.is_absolute() {
        return Err("runtime-environment-invalid");
    }
    Ok(path)
}

fn entry_name(entry: &Path) -> RuntimeResult<()> {
    if !entry.file_name().and_then(|n| n.to_str()).is_some_and(|n| {
        n.eq_ignore_ascii_case("derate-catalog.exe") || n.eq_ignore_ascii_case("derate.exe")
    }) {
        return Err("managed-materials-unavailable");
    }
    Ok(())
}
fn bound_identity(
    entry: &PinnedFile,
    launcher: &PinnedFile,
    anchor: &[u8],
) -> RuntimeResult<String> {
    let parent = entry._ancestors.last().ok_or("runtime-path-invalid")?;
    let (volume, index) = identity_of(parent, true)?;
    let (launcher_volume, launcher_index) = launcher.identity;
    let digest = launcher_digest(launcher)?;
    Ok(format!(
        "{volume:08x}:{index:016x}:{launcher_volume:08x}:{launcher_index:016x}:{digest}:{}",
        hash(anchor)
    ))
}
fn launcher_digest(launcher: &PinnedFile) -> RuntimeResult<String> {
    use std::io::{Seek, SeekFrom};
    let length = launcher.length()?;
    if !(1..=64 * 1024 * 1024).contains(&length) {
        return Err("managed-materials-integrity-invalid");
    }
    let mut file = launcher
        .file
        .try_clone()
        .map_err(|_| "runtime-file-unavailable")?;
    file.seek(SeekFrom::Start(0))
        .map_err(|_| "runtime-file-unavailable")?;
    let mut buffer = vec![0u8; 128 * 1024];
    let mut total = 0u64;
    let mut digest = Sha256::new();
    loop {
        let n = file
            .read(&mut buffer)
            .map_err(|_| "runtime-file-unavailable")?;
        if n == 0 {
            break;
        }
        total += n as u64;
        if total > length {
            return Err("managed-materials-integrity-invalid");
        }
        digest.update(&buffer[..n]);
    }
    if total != length {
        return Err("managed-materials-integrity-invalid");
    }
    Ok(format!("{:x}", digest.finalize()))
}
pub(super) fn install_identity() -> RuntimeResult<String> {
    let entry = std::env::current_exe().map_err(|_| "managed-materials-unavailable")?;
    entry_name(&entry)?;
    parse_anchor(ANCHOR)?;
    let launcher = PinnedFile::open(
        &entry
            .parent()
            .ok_or("runtime-path-invalid")?
            .join("derate-catalog.exe"),
    )?;
    bound_identity(&PinnedFile::open(&entry)?, &launcher, ANCHOR)
}
#[cfg(test)]
pub(in crate::desktop) fn test_install_identity(
    root: &Path,
    anchor: &[u8],
) -> RuntimeResult<String> {
    parse_anchor(anchor)?;
    let launcher = PinnedFile::open(&root.join("derate-catalog.exe"))?;
    bound_identity(&launcher, &launcher, anchor)
}

fn stamp(file: &PinnedFile) -> RuntimeResult<super::state::NodeStamp> {
    file.verify()?;
    let metadata = file
        .file
        .metadata()
        .map_err(|_| "runtime-file-unavailable")?;
    Ok(super::state::NodeStamp {
        volume: file.identity.0,
        file_index: file.identity.1,
        bytes: metadata.len(),
        write_time: metadata.last_write_time(),
    })
}
/// A small fixed-material check and a file-identity observation only. It
/// never executes or hashes the external Node binary. Full resolve and
/// managed self-check remain mandatory before authorization.
fn observe_at(entry: &Path, node: &Path, anchor: &[u8]) -> RuntimeResult<super::state::NodeStamp> {
    entry_name(entry)?;
    let expected = parse_anchor(anchor)?;
    let entry = PinnedFile::open(entry)?;
    let root = entry.path.parent().ok_or("runtime-path-invalid")?;
    let _launcher = PinnedFile::open(&root.join("derate-catalog.exe"))?;
    let manifest = PinnedFile::open(&root.join("mcp/manifest.json"))?;
    if manifest.bytes(4096)? != anchor {
        return Err("managed-materials-integrity-invalid");
    }
    let script = PinnedFile::open(&root.join("mcp/derate-mcp.cjs"))?;
    let bytes = script.bytes(SCRIPT_LIMIT)?;
    if bytes.len() as u64 != expected.script.bytes || hash(&bytes) != expected.script.sha256 {
        return Err("managed-materials-integrity-invalid");
    }
    stamp(&PinnedFile::open(node)?)
}
pub(super) fn observe_selected(node: &Path) -> RuntimeResult<super::state::NodeStamp> {
    let entry = std::env::current_exe().map_err(|_| "managed-materials-unavailable")?;
    observe_at(&entry, node, ANCHOR)
}
#[cfg(test)]
pub(super) fn test_observe_selected(
    root: &Path,
    node: &Path,
    anchor: &[u8],
) -> RuntimeResult<super::state::NodeStamp> {
    observe_at(&root.join("derate-catalog.exe"), node, anchor)
}
pub(in crate::desktop) struct VerifiedRuntime {
    identity: String,
    root: PathBuf,
    _entry: PinnedFile,
    launcher: PinnedFile,
    manifest: PinnedFile,
    script: PinnedFile,
    node: PinnedFile,
    system_root: PathBuf,
}
impl VerifiedRuntime {
    pub(super) fn resolve(node_path: &Path) -> RuntimeResult<Self> {
        let entry = std::env::current_exe().map_err(|_| "managed-materials-unavailable")?;
        Self::resolve_with_anchor(&entry, node_path, ANCHOR)
    }
    #[cfg(test)]
    pub(in crate::desktop) fn test_resolve(
        root: &Path,
        node_path: &Path,
        anchor: &[u8],
    ) -> RuntimeResult<Self> {
        Self::resolve_with_anchor(&root.join("derate-catalog.exe"), node_path, anchor)
    }
    pub(super) fn node_stamp(&self) -> RuntimeResult<super::state::NodeStamp> {
        self.check()?;
        stamp(&self.node)
    }
    pub(super) fn launcher_path(&self) -> RuntimeResult<PathBuf> {
        self.check()?;
        Ok(self.launcher.path.clone())
    }
    pub(in crate::desktop) fn identity(&self) -> &str {
        &self.identity
    }
    fn resolve_with_anchor(entry: &Path, node_path: &Path, anchor: &[u8]) -> RuntimeResult<Self> {
        entry_name(entry)?;
        let expected = parse_anchor(anchor)?;
        let entry = PinnedFile::open(entry)?;
        let root = entry
            .path
            .parent()
            .ok_or("runtime-path-invalid")?
            .to_owned();
        let launcher = PinnedFile::open(&root.join("derate-catalog.exe"))?;
        if entry
            .path
            .file_name()
            .and_then(|n| n.to_str())
            .is_some_and(|n| n.eq_ignore_ascii_case("derate-catalog.exe"))
            && launcher.identity != entry.identity
        {
            return Err("managed-materials-integrity-invalid");
        }
        let identity = bound_identity(&entry, &launcher, anchor)?;
        let manifest = PinnedFile::open(&root.join("mcp/manifest.json"))?;
        if manifest.bytes(4096)? != anchor {
            return Err("managed-materials-integrity-invalid");
        }
        let script = PinnedFile::open(&root.join("mcp/derate-mcp.cjs"))?;
        let bytes = script.bytes(SCRIPT_LIMIT)?;
        if bytes.len() as u64 != expected.script.bytes || hash(&bytes) != expected.script.sha256 {
            return Err("managed-materials-integrity-invalid");
        }
        let node = PinnedFile::open(node_path)?;
        verify_node(&node)?;
        Ok(Self {
            identity,
            root,
            _entry: entry,
            launcher,
            manifest,
            script,
            node,
            system_root: system_root()?,
        })
    }
    fn check(&self) -> RuntimeResult<()> {
        self._entry.verify()?;
        self.launcher.verify()?;
        self.manifest.verify()?;
        self.script.verify()?;
        self.node.verify()?;
        Ok(())
    }
    pub(super) fn launch_parts(&self) -> RuntimeResult<(&Path, &Path, &Path, &Path)> {
        self.check()?;
        Ok((
            &self.node.path,
            &self.script.path,
            &self.root,
            &self.system_root,
        ))
    }
    pub(in crate::desktop) fn self_check(&self, deadline: Instant) -> RuntimeResult<String> {
        if Instant::now() >= deadline {
            return Err("runtime-self-check-timeout");
        }
        use super::native_child::{NativeChild, ProbeMode};
        let mut probe = NativeChild::spawn_probe(self, ProbeMode::Version)
            .map_err(|_| "runtime-start-failed")?;
        let mut verified_version = String::new();
        let result = check_child(&mut probe, deadline, |channel, _| {
            let value = channel.next(deadline)?;
            verified_version = parse_probe_version(&value)?;
            Ok(())
        });
        result?;
        let mut child = NativeChild::spawn_probe(self, ProbeMode::Managed)
            .map_err(|_| "runtime-start-failed")?;
        check_child(&mut child, deadline, |channel, input| {
            fn send(input: &mut impl Write, value: Value) -> RuntimeResult<()> {
                let bytes = serde_json::to_vec(&value).map_err(|_| "runtime-self-check-failed")?;
                if bytes.len() > FRAME_BYTES * 2 {
                    return Err("runtime-self-check-failed");
                }
                input
                    .write_all(&bytes)
                    .and_then(|_| input.write_all(b"\n"))
                    .and_then(|_| input.flush())
                    .map_err(|_| "runtime-self-check-failed")
            }
            fn public(input: &mut impl Write, token: u32, value: Value) -> RuntimeResult<()> {
                let mut bytes =
                    serde_json::to_vec(&value).map_err(|_| "runtime-self-check-failed")?;
                bytes.push(b'\n');
                send(
                    input,
                    json!({"kind":"client-rpc","operationToken":token,"frame":STANDARD.encode(bytes)}),
                )
            }
            fn request(
                input: &mut impl Write,
                token: u32,
                id: u32,
                method: &str,
                params: Value,
            ) -> RuntimeResult<()> {
                public(
                    input,
                    token,
                    json!({"jsonrpc":"2.0","id":id,"method":method,"params":params}),
                )
            }
            fn response(
                channel: &Lines,
                deadline: Instant,
                token: u32,
                id: u32,
            ) -> RuntimeResult<Value> {
                let envelope = channel.next(deadline)?;
                if envelope["kind"] != "client-rpc"
                    || envelope["operationToken"] != token
                    || envelope.as_object().is_none_or(|v| v.len() != 3)
                {
                    return Err("runtime-self-check-failed");
                }
                let encoded = envelope["frame"]
                    .as_str()
                    .ok_or("runtime-self-check-failed")?;
                if encoded.len() > (FRAME_BYTES + 1).div_ceil(3) * 4 {
                    return Err("runtime-self-check-failed");
                }
                let bytes = STANDARD
                    .decode(encoded)
                    .map_err(|_| "runtime-self-check-failed")?;
                if bytes.len() > FRAME_BYTES + 1
                    || bytes.last() != Some(&b'\n')
                    || bytes[..bytes.len() - 1].contains(&b'\n')
                    || STANDARD.encode(&bytes) != encoded
                {
                    return Err("runtime-self-check-failed");
                }
                let value: Value =
                    serde_json::from_slice(&bytes).map_err(|_| "runtime-self-check-failed")?;
                if value["id"] != id
                    || value["jsonrpc"] != "2.0"
                    || value.get("error").is_some()
                    || value.get("result").is_none()
                {
                    return Err("runtime-self-check-failed");
                }
                Ok(value["result"].clone())
            }
            request(
                input,
                1,
                1,
                "initialize",
                json!({"protocolVersion":"2025-11-25","capabilities":{},"clientInfo":{"name":"derate-managed-check","version":"1"}}),
            )?;
            if response(channel, deadline, 1, 1)?["protocolVersion"] != "2025-11-25" {
                return Err("runtime-self-check-failed");
            }
            public(
                input,
                2,
                json!({"jsonrpc":"2.0","method":"notifications/initialized"}),
            )?;
            if channel.next(deadline)?
                != json!({"kind":"request-settled","operationToken":2,"rpcId":null})
            {
                return Err("runtime-self-check-failed");
            }
            request(input, 3, 2, "tools/list", json!({}))?;
            let list = response(channel, deadline, 3, 2)?;
            let mut names = list["tools"]
                .as_array()
                .ok_or("runtime-self-check-failed")?
                .iter()
                .map(|v| v["name"].as_str().ok_or("runtime-self-check-failed"))
                .collect::<RuntimeResult<Vec<_>>>()?;
            names.sort_unstable();
            if names
                != [
                    "bom_precheck",
                    "calculate_circuit",
                    "catalog_overview",
                    "catalog_query",
                    "parse_part_number",
                ]
            {
                return Err("runtime-self-check-failed");
            }
            request(
                input,
                4,
                3,
                "tools/call",
                json!({"name":"calculate_circuit","arguments":{"calculator":"buck","input":{"vin":12,"vout":5,"iout":1,"fsw":100000,"deltaIl":0.3,"deltaVout":0.05,"deltaVin":0.1,"vref":0.6}}}),
            )?;
            let calc = response(channel, deadline, 4, 3)?;
            if calc["isError"] == true
                || calc["structuredContent"]["result"]["dutyCycle"].as_f64() != Some(5.0 / 12.0)
                || calc["structuredContent"]["grantsLocalTrust"] != false
            {
                return Err("runtime-self-check-failed");
            }
            request(
                input,
                5,
                4,
                "tools/call",
                json!({"name":"catalog_overview","arguments":{}}),
            )?;
            let read = channel.next(deadline)?;
            if read["kind"] != "catalog-read"
                || read["operationToken"] != 5
                || read["rpcId"] != 4
                || read["requestId"] != 1
                || read["request"] != json!({"mode":"summary"})
                || read.as_object().is_none_or(|v| v.len() != 6)
                || !read["remainingMs"]
                    .as_u64()
                    .is_some_and(|n| (1..=10000).contains(&n))
            {
                return Err("runtime-self-check-failed");
            }
            send(
                input,
                json!({"kind":"catalog-error","operationToken":5,"requestId":1,"rpcId":4,"code":"catalog-not-configured"}),
            )?;
            if response(channel, deadline, 5, 4)?["structuredContent"]["error"]["code"]
                != "catalog-not-configured"
            {
                return Err("runtime-self-check-failed");
            }
            Ok(())
        })?;
        Ok(verified_version)
    }
}

struct Lines(mpsc::Receiver<RuntimeResult<Value>>, std::cell::Cell<usize>);
impl Lines {
    fn next(&self, deadline: Instant) -> RuntimeResult<Value> {
        let value = self
            .0
            .recv_timeout(deadline.saturating_duration_since(Instant::now()))
            .map_err(|_| "runtime-self-check-timeout")?;
        self.1.set(self.1.get() + 1);
        value
    }
}
fn check_child(
    child: &mut super::native_child::NativeChild,
    deadline: Instant,
    check: impl FnOnce(&Lines, &mut File) -> RuntimeResult<()>,
) -> RuntimeResult<()> {
    let mut input = child.stdin.take().ok_or("runtime-self-check-failed")?;
    let stdout = child.stdout.take().ok_or("runtime-self-check-failed")?;
    let stderr = child.stderr.take().ok_or("runtime-self-check-failed")?;
    let (send, receive) = mpsc::sync_channel::<RuntimeResult<Value>>(1);
    let reader = std::thread::spawn(move || {
        let mut reader = BufReader::new(stdout);
        let mut count = 0;
        loop {
            let mut frame = Vec::new();
            let result = (&mut reader)
                .take((FRAME_BYTES * 2 + 3) as u64)
                .read_until(b'\n', &mut frame);
            let value = match result {
                Ok(0) => break,
                Ok(_) if frame.last() == Some(&b'\n') => {
                    frame.pop();
                    if frame.last() == Some(&b'\r') {
                        frame.pop();
                    }
                    if frame.len() > FRAME_BYTES * 2 {
                        Err("runtime-self-check-failed")
                    } else {
                        serde_json::from_slice(&frame).map_err(|_| "runtime-self-check-failed")
                    }
                }
                _ => Err("runtime-self-check-failed"),
            };
            count += 1;
            let failed = value.is_err();
            if send.send(value).is_err() || failed {
                break;
            }
        }
        count
    });
    let errors = std::thread::spawn(move || {
        let mut bytes = Vec::new();
        stderr
            .take(16 * 1024 + 1)
            .read_to_end(&mut bytes)
            .map(|_| bytes.is_empty())
            .unwrap_or(false)
    });
    let channel = Lines(receive, std::cell::Cell::new(0));
    let mut result = check(&channel, &mut input);
    drop(input);
    let consumed = channel.1.get();
    drop(channel);
    if result.is_ok() {
        loop {
            match child.try_wait() {
                Ok(Some(status)) => {
                    if status != 0 {
                        result = Err("runtime-self-check-failed");
                    }
                    break;
                }
                Ok(None) if Instant::now() < deadline => {
                    std::thread::sleep(Duration::from_millis(10))
                }
                _ => {
                    result = Err("runtime-self-check-timeout");
                    break;
                }
            }
        }
    }
    if result.is_err() {
        child
            .terminate_owned()
            .map_err(|_| "runtime-self-check-failed")?;
    }
    // The atomically assigned job must have zero active processes before
    // reaping; NativeChild's Drop retains fail-closed ownership if needed.
    loop {
        match child.try_wait() {
            Ok(Some(_)) => break,
            Ok(None) if Instant::now() < deadline => std::thread::sleep(Duration::from_millis(5)),
            _ => return Err("runtime-self-check-timeout"),
        }
    }
    child.finish().map_err(|_| "runtime-self-check-failed")?;
    let exact = reader.join().is_ok_and(|count| count == consumed);
    let quiet = errors.join().unwrap_or(false);
    result.and({
        if exact && quiet {
            Ok(())
        } else {
            Err("runtime-self-check-failed")
        }
    })
}

#[cfg(test)]
#[path = "runtime_tests.rs"]
mod tests;

#[cfg(test)]
pub(in crate::desktop) fn validate_private_fixture_root(root: &Path) -> RuntimeResult<()> {
    let home = super::state::known_home().map_err(|_| "runtime-path-invalid")?;
    let name = root
        .file_name()
        .and_then(|n| n.to_str())
        .ok_or("runtime-path-invalid")?;
    if root.parent() != Some(home.as_path())
        || !name.starts_with("derate-")
        || name
            .get(name.len().saturating_sub(36)..)
            .and_then(|tail| uuid::Uuid::parse_str(tail).ok())
            .is_none()
    {
        return Err("runtime-path-invalid");
    }
    let canonical = std::fs::canonicalize(root).map_err(|_| "runtime-path-invalid")?;
    if canonical.parent()
        != Some(
            std::fs::canonicalize(&home)
                .map_err(|_| "runtime-path-invalid")?
                .as_path(),
        )
    {
        return Err("runtime-path-invalid");
    }
    let sid = super::state::current_sid().map_err(|_| "runtime-acl-untrusted")?;
    ntfs_ancestors(&root.join("fixture-probe"), &sid)?;
    Ok(())
}
#[cfg(test)]
pub(in crate::desktop) fn create_private_fixture_root(prefix: &str) -> RuntimeResult<PathBuf> {
    if !prefix.starts_with("derate-")
        || prefix.len() > 80
        || !prefix
            .chars()
            .all(|c| c.is_alphanumeric() || c == '-' || c == ' ')
    {
        return Err("runtime-path-invalid");
    }
    let home = super::state::known_home().map_err(|_| "runtime-path-invalid")?;
    let root = home.join(format!("{prefix}-{}", uuid::Uuid::new_v4()));
    let sid = super::state::current_sid().map_err(|_| "runtime-acl-untrusted")?;
    let _parents = ntfs_ancestors(&root, &sid)?;
    super::state::create_private_fixture_dir(&root, &sid).map_err(|_| "runtime-acl-untrusted")?;
    validate_private_fixture_root(&root)?;
    Ok(root)
}
#[cfg(test)]
pub(in crate::desktop) fn test_copy_verified_node(
    source: &Path,
    destination: &Path,
) -> RuntimeResult<()> {
    validate_private_fixture_root(destination.parent().ok_or("runtime-path-invalid")?)?;
    if destination.file_name() != Some(std::ffi::OsStr::new("node.exe")) || !source.is_absolute() {
        return Err("runtime-path-invalid");
    }
    let mut input = File::open(source).map_err(|_| "runtime-file-unavailable")?;
    let expected_len = input
        .metadata()
        .map_err(|_| "runtime-file-unavailable")?
        .len();
    if !(64..=MAX_NODE_BYTES).contains(&expected_len) {
        return Err("runtime-integrity-invalid");
    }
    let mut output = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(destination)
        .map_err(|_| "runtime-file-unavailable")?;
    let result = (|| {
        let mut buffer = vec![0u8; 128 * 1024];
        let mut total = 0u64;
        loop {
            let n = input
                .read(&mut buffer)
                .map_err(|_| "runtime-file-unavailable")?;
            if n == 0 {
                break;
            }
            total = total
                .checked_add(n as u64)
                .ok_or("runtime-integrity-invalid")?;
            if total > expected_len {
                return Err("runtime-integrity-invalid");
            }
            output
                .write_all(&buffer[..n])
                .map_err(|_| "runtime-file-unavailable")?;
        }
        if total != expected_len {
            return Err("runtime-integrity-invalid");
        }
        output.sync_all().map_err(|_| "runtime-file-unavailable")
    })();
    drop(output);
    let result = result.and_then(|_| verify_node(&PinnedFile::open(destination)?));
    if result.is_err() {
        let _ = std::fs::remove_file(destination);
    }
    result
}
