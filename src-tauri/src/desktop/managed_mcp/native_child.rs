//! Atomic Windows launch of the one pinned managed Node process. The sole
//! job and explicit pipe handle list are both installed by CreateProcessW,
//! eliminating the spawn-before-owned-job assignment window. No PID lookup,
//! arbitrary executable, environment inheritance or external process kill.
use super::{
    runtime::VerifiedRuntime,
    runtime_error,
    state::{self, JobTicket},
};
use crate::catalog_format::Result;
use std::{
    ffi::c_void,
    fs::File,
    os::windows::{ffi::OsStrExt, io::FromRawHandle},
    path::Path,
    ptr::{null, null_mut},
    time::Duration,
};
type Raw = *mut c_void;
#[repr(C)]
struct SecurityAttributes {
    length: u32,
    descriptor: Raw,
    inherit: i32,
}
#[repr(C)]
struct StartupInfo {
    cb: u32,
    reserved: *mut u16,
    desktop: *mut u16,
    title: *mut u16,
    x: u32,
    y: u32,
    xsize: u32,
    ysize: u32,
    xcount: u32,
    ycount: u32,
    fill: u32,
    flags: u32,
    show: u16,
    reserved2: u16,
    reserved_ptr: *mut u8,
    stdin: Raw,
    stdout: Raw,
    stderr: Raw,
}
#[repr(C)]
struct StartupInfoEx {
    startup: StartupInfo,
    attributes: Raw,
}
#[repr(C)]
#[derive(Default)]
struct ProcessInfo {
    process: Raw,
    thread: Raw,
    pid: u32,
    tid: u32,
}
#[repr(C)]
#[derive(Default)]
struct BasicLimit {
    process_time: i64,
    job_time: i64,
    flags: u32,
    min_ws: usize,
    max_ws: usize,
    active_limit: u32,
    affinity: usize,
    priority: u32,
    scheduling: u32,
}
#[repr(C)]
#[derive(Default)]
struct IoCounters {
    read_ops: u64,
    write_ops: u64,
    other_ops: u64,
    read_bytes: u64,
    write_bytes: u64,
    other_bytes: u64,
}
#[repr(C)]
#[derive(Default)]
struct ExtendedLimit {
    basic: BasicLimit,
    io: IoCounters,
    process_mem: usize,
    job_mem: usize,
    peak_process_mem: usize,
    peak_job_mem: usize,
}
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
#[link(name = "kernel32")]
extern "system" {
    fn CloseHandle(handle: Raw) -> i32;
    fn CreateJobObjectW(security: *const c_void, name: *const u16) -> Raw;
    fn CreatePipe(
        read: *mut Raw,
        write: *mut Raw,
        security: *const SecurityAttributes,
        size: u32,
    ) -> i32;
    fn SetHandleInformation(handle: Raw, mask: u32, flags: u32) -> i32;
    fn InitializeProcThreadAttributeList(
        list: Raw,
        count: u32,
        flags: u32,
        size: *mut usize,
    ) -> i32;
    fn UpdateProcThreadAttribute(
        list: Raw,
        flags: u32,
        attribute: usize,
        value: Raw,
        size: usize,
        previous: Raw,
        returned: *mut usize,
    ) -> i32;
    fn DeleteProcThreadAttributeList(list: Raw);
    fn CreateProcessW(
        application: *const u16,
        command: *mut u16,
        process_security: Raw,
        thread_security: Raw,
        inherit: i32,
        flags: u32,
        environment: Raw,
        current_dir: *const u16,
        startup: *mut StartupInfo,
        info: *mut ProcessInfo,
    ) -> i32;
    fn SetInformationJobObject(job: Raw, class: u32, info: Raw, size: u32) -> i32;
    fn QueryInformationJobObject(
        job: Raw,
        class: u32,
        info: Raw,
        size: u32,
        needed: *mut u32,
    ) -> i32;
    fn TerminateJobObject(job: Raw, code: u32) -> i32;
    fn WaitForSingleObject(handle: Raw, millis: u32) -> u32;
    fn GetExitCodeProcess(process: Raw, code: *mut u32) -> i32;
}
struct Handle(Raw);
impl Handle {
    fn new(raw: Raw) -> Result<Self> {
        if raw.is_null() || raw as isize == -1 {
            Err(state::error("runtime-start-failed"))
        } else {
            Ok(Self(raw))
        }
    }
    fn into_file(self) -> File {
        let raw = self.0;
        std::mem::forget(self);
        unsafe { File::from_raw_handle(raw) }
    }
}
impl Drop for Handle {
    fn drop(&mut self) {
        unsafe {
            CloseHandle(self.0);
        }
    }
}
// SAFETY: the owned kernel handle lives until this uniquely owned wrapper is
// dropped; Windows handles can be transferred across threads.
unsafe impl Send for Handle {}
fn wide(path: &Path) -> Vec<u16> {
    path.as_os_str()
        .encode_wide()
        .chain(std::iter::once(0))
        .collect()
}
fn pipe(parent_reads: bool) -> Result<(Handle, Handle)> {
    let attrs = SecurityAttributes {
        length: size_of::<SecurityAttributes>() as u32,
        descriptor: null_mut(),
        inherit: 1,
    };
    let (mut read, mut write) = (null_mut(), null_mut());
    if unsafe { CreatePipe(&mut read, &mut write, &attrs, 0) } == 0 {
        return Err(state::error("runtime-start-failed"));
    }
    let (read, write) = (Handle::new(read)?, Handle::new(write)?);
    let (parent, child) = if parent_reads {
        (read, write)
    } else {
        (write, read)
    };
    if unsafe { SetHandleInformation(parent.0, 1, 0) } == 0 {
        return Err(state::error("runtime-start-failed"));
    }
    Ok((parent, child))
}
struct Attributes {
    _storage: Vec<usize>,
    pointer: Raw,
}
impl Attributes {
    fn new() -> Result<Self> {
        let mut bytes = 0usize;
        unsafe {
            InitializeProcThreadAttributeList(null_mut(), 2, 0, &mut bytes);
        };
        if bytes == 0 || bytes > 65536 {
            return Err(state::error("runtime-start-failed"));
        }
        let mut storage = vec![0usize; bytes.div_ceil(size_of::<usize>())];
        let pointer = storage.as_mut_ptr().cast();
        if unsafe { InitializeProcThreadAttributeList(pointer, 2, 0, &mut bytes) } == 0 {
            return Err(state::error("runtime-start-failed"));
        }
        Ok(Self {
            _storage: storage,
            pointer,
        })
    }
    fn set(&mut self, attribute: usize, handles: &mut [Raw]) -> Result<()> {
        if unsafe {
            UpdateProcThreadAttribute(
                self.pointer,
                0,
                attribute,
                handles.as_mut_ptr().cast(),
                std::mem::size_of_val(handles),
                null_mut(),
                null_mut(),
            )
        } == 0
        {
            return Err(state::error("runtime-start-failed"));
        }
        Ok(())
    }
}
impl Drop for Attributes {
    fn drop(&mut self) {
        unsafe {
            DeleteProcThreadAttributeList(self.pointer);
        }
    }
}
fn accounting(job: &Handle) -> Result<u32> {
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
    {
        return Err(state::error("managed-child-stop-incomplete"));
    }
    Ok(info.active)
}
/// Owns process and job handles, and the durable query-only receipt. Dropping
/// never silently releases the receipt until actual job active count is zero.
pub(super) struct NativeChild {
    process: Handle,
    job: Handle,
    ticket: Option<JobTicket>,
    pub(super) stdin: Option<File>,
    pub(super) stdout: Option<File>,
    pub(super) stderr: Option<File>,
    reaped: bool,
}
const VERSION_PROBE_ARGS: &str = r#"-e "process.stdout.write(JSON.stringify({version:process.version,platform:process.platform,arch:process.arch})+'\n')""#;
/// Fixed pre-enable self-check entry points; neither accepts arbitrary arguments.
pub(super) enum ProbeMode {
    Version,
    Managed,
}
impl NativeChild {
    pub(super) fn spawn(runtime: &VerifiedRuntime, ticket: JobTicket) -> Result<Self> {
        Self::spawn_inner(runtime, Some(ticket), ProbeMode::Managed)
    }
    pub(super) fn spawn_probe(runtime: &VerifiedRuntime, mode: ProbeMode) -> Result<Self> {
        Self::spawn_inner(runtime, None, mode)
    }
    pub(super) fn spawn_version_probe(exe: &Path, cwd: &Path, system_root: &Path) -> Result<Self> {
        Self::spawn_fixed(exe, cwd, system_root, VERSION_PROBE_ARGS.to_owned(), None)
    }
    fn spawn_inner(
        runtime: &VerifiedRuntime,
        ticket: Option<JobTicket>,
        mode: ProbeMode,
    ) -> Result<Self> {
        let (exe, script, cwd, system_root) = runtime.launch_parts().map_err(runtime_error)?;
        let script_text = script
            .to_str()
            .ok_or_else(|| state::error("runtime-path-invalid"))?;
        if script_text.contains('"') {
            return Err(state::error("runtime-path-invalid"));
        }
        let args = match mode {
            ProbeMode::Managed => format!(r#""{script_text}" --managed-native-transport"#),
            ProbeMode::Version => VERSION_PROBE_ARGS.to_owned(),
        };
        Self::spawn_fixed(exe, cwd, system_root, args, ticket)
    }
    #[cfg(test)]
    pub(super) fn spawn_reader(runtime: &VerifiedRuntime, ticket: JobTicket) -> Result<Self> {
        let (_, _, cwd, system_root) = runtime.launch_parts().map_err(runtime_error)?;
        let exe = std::env::current_exe()?;
        Self::spawn_fixed(
            &exe,
            cwd,
            system_root,
            "--exact desktop::catalog::managed_active::reader_child --nocapture".to_owned(),
            Some(ticket),
        )
    }
    fn spawn_fixed(
        exe: &Path,
        cwd: &Path,
        system_root: &Path,
        args: String,
        ticket: Option<JobTicket>,
    ) -> Result<Self> {
        // Receipt is already durable. Any failure before creation leaves an
        // empty job or no job; retirement proof handles this conservatively.
        let job = Handle::new(match ticket.as_ref() {
            Some(ticket) => ticket.create_handle()?,
            // No externally addressable object or durable authority grant.
            None => unsafe { CreateJobObjectW(null(), null()) },
        })?;
        let mut limit = ExtendedLimit::default();
        limit.basic.flags = 0x2000; // KILL_ON_JOB_CLOSE
        if unsafe {
            SetInformationJobObject(
                job.0,
                9,
                (&mut limit as *mut ExtendedLimit).cast(),
                size_of::<ExtendedLimit>() as u32,
            )
        } == 0
        {
            return Err(state::error("runtime-start-failed"));
        }
        let (in_parent, in_child) = pipe(false)?;
        let (out_parent, out_child) = pipe(true)?;
        let (err_parent, err_child) = pipe(true)?;
        let mut inherited = [in_child.0, out_child.0, err_child.0];
        let mut jobs = [job.0];
        let mut attrs = Attributes::new()?;
        attrs.set(0x0002_0002, &mut inherited)?; // PROC_THREAD_ATTRIBUTE_HANDLE_LIST
        attrs.set(0x0002_000d, &mut jobs)?; // PROC_THREAD_ATTRIBUTE_JOB_LIST, atomic at creation
        let exe_wide = wide(exe);
        let cwd_wide = wide(cwd);
        let exe_text = exe
            .to_str()
            .ok_or_else(|| state::error("runtime-path-invalid"))?;
        if exe_text.contains('"') {
            return Err(state::error("runtime-path-invalid"));
        }
        let mut command: Vec<u16> = format!(r#""{exe_text}" {args}"#)
            .encode_utf16()
            .chain(std::iter::once(0))
            .collect();
        let mut environment: Vec<u16> = "SystemRoot="
            .encode_utf16()
            .chain(system_root.as_os_str().encode_wide())
            .chain([0, 0])
            .collect();
        let mut startup: StartupInfoEx = unsafe { std::mem::zeroed() };
        startup.startup.cb = size_of::<StartupInfoEx>() as u32;
        startup.startup.flags = 0x100;
        startup.startup.stdin = in_child.0;
        startup.startup.stdout = out_child.0;
        startup.startup.stderr = err_child.0;
        startup.attributes = attrs.pointer;
        let mut info = ProcessInfo::default();
        // SAFETY: fixed explicit verified executable and script paths, complete
        // double-NUL environment, exact owned child pipe handles, valid job and
        // attribute buffer through CreateProcessW. No shell or inherited extras.
        let rc = unsafe {
            CreateProcessW(
                exe_wide.as_ptr(),
                command.as_mut_ptr(),
                null_mut(),
                null_mut(),
                1,
                0x0008_0000 | 0x0000_0400 | 0x0800_0000,
                environment.as_mut_ptr().cast(),
                cwd_wide.as_ptr(),
                &mut startup.startup,
                &mut info,
            )
        };
        if rc == 0 {
            return Err(state::error("runtime-start-failed"));
        }
        let process = Handle::new(info.process)?;
        let _thread = Handle::new(info.thread)?;
        drop(in_child);
        drop(out_child);
        drop(err_child);
        Ok(Self {
            process,
            job,
            ticket,
            stdin: Some(in_parent.into_file()),
            stdout: Some(out_parent.into_file()),
            stderr: Some(err_parent.into_file()),
            reaped: false,
        })
    }
    pub(super) fn terminate_owned(&self) -> Result<()> {
        if unsafe { TerminateJobObject(self.job.0, 70) } == 0 {
            return Err(state::error("managed-child-stop-incomplete"));
        }
        Ok(())
    }
    pub(super) fn try_wait(&self) -> Result<Option<u32>> {
        match unsafe { WaitForSingleObject(self.process.0, 0) } {
            0 => {
                let mut code = 0;
                if unsafe { GetExitCodeProcess(self.process.0, &mut code) } == 0 {
                    return Err(state::error("managed-child-stop-incomplete"));
                }
                if accounting(&self.job)? == 0 {
                    Ok(Some(code))
                } else {
                    Ok(None)
                }
            }
            258 => Ok(None),
            _ => Err(state::error("managed-child-stop-incomplete")),
        }
    }
    pub(super) fn finish(&mut self) -> Result<()> {
        if self.try_wait()?.is_none() {
            return Err(state::error("managed-child-stop-incomplete"));
        }
        self.reaped = true;
        if let Some(ticket) = self.ticket.take() {
            ticket.complete()?;
        }
        Ok(())
    }
}
impl Drop for NativeChild {
    fn drop(&mut self) {
        if !self.reaped {
            self.stdin.take();
            self.stdout.take();
            self.stderr.take();
            let _ = self.terminate_owned();
            let deadline = std::time::Instant::now() + Duration::from_secs(1);
            while std::time::Instant::now() < deadline {
                if self.try_wait().ok().flatten().is_some() {
                    let _ = self.finish();
                    break;
                }
                std::thread::sleep(Duration::from_millis(5));
            }
            // If status remains uncertain, the owned job's handle closes
            // fail-stop. The durable receipt remains pending, never retired by
            // TTL or a failed query, and no native egress can continue.
        }
    }
}
