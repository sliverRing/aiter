#![allow(unsafe_code)]

use std::collections::HashMap;
use std::ffi::c_void;
use std::ptr;

use windows_sys::Win32::Foundation::{
    CloseHandle, GetLastError, ERROR_ACCESS_DENIED, HANDLE, INVALID_HANDLE_VALUE, STILL_ACTIVE,
};
use windows_sys::Win32::System::Diagnostics::ToolHelp::{
    CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W, TH32CS_SNAPPROCESS,
};
use windows_sys::Win32::System::JobObjects::{
    AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation,
    SetInformationJobObject, TerminateJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
    JOB_OBJECT_LIMIT_BREAKAWAY_OK, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
};
use windows_sys::Win32::System::Threading::{
    GetExitCodeProcess, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_SET_QUOTA,
    PROCESS_TERMINATE,
};

pub struct WindowsJobObject {
    handle: HANDLE,
}

// SAFETY: Win32 Job Object kernel handles are process-global and safe to assign, terminate, and close across threads.
unsafe impl Send for WindowsJobObject {}
// SAFETY: Win32 Job Object kernel handles synchronize internally in the Windows kernel.
unsafe impl Sync for WindowsJobObject {}

pub fn create_kill_on_close_for_pid(pid: u32) -> Option<WindowsJobObject> {
    if pid == 0 {
        return None;
    }

    // SAFETY: Passing null security attributes and null name creates an anonymous kernel Job Object.
    let job = unsafe { CreateJobObjectW(ptr::null(), ptr::null()) };
    if job.is_null() {
        return None;
    }

    // SAFETY: `JOBOBJECT_EXTENDED_LIMIT_INFORMATION` is a plain C struct where zero-initialization is valid.
    let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = unsafe { std::mem::zeroed() };
    info.BasicLimitInformation.LimitFlags =
        JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE | JOB_OBJECT_LIMIT_BREAKAWAY_OK;
    let info_len =
        u32::try_from(std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>()).ok()?;

    // SAFETY: `job` is a valid handle and `info` points to `info_len` readable bytes of the expected struct.
    let configured = unsafe {
        SetInformationJobObject(
            job,
            JobObjectExtendedLimitInformation,
            (&raw const info).cast::<c_void>(),
            info_len,
        )
    };
    if configured == 0 {
        // SAFETY: `job` is a live handle owned locally before transfer to `WindowsJobObject`.
        unsafe {
            CloseHandle(job);
        }
        return None;
    }

    // SAFETY: Standard Win32 call requesting quota/terminate rights on target child PID.
    let proc_handle = unsafe { OpenProcess(PROCESS_SET_QUOTA | PROCESS_TERMINATE, 0, pid) };
    if proc_handle.is_null() {
        // SAFETY: `job` is a live handle owned locally before transfer to `WindowsJobObject`.
        unsafe {
            CloseHandle(job);
        }
        return None;
    }

    // SAFETY: Both `job` and `proc_handle` are valid Win32 kernel handles.
    let assigned = unsafe { AssignProcessToJobObject(job, proc_handle) };
    // SAFETY: Done with the temporary process handle regardless of assignment outcome.
    unsafe {
        CloseHandle(proc_handle);
    }
    if assigned == 0 {
        // SAFETY: `job` is a live handle that will not be wrapped into `WindowsJobObject`.
        unsafe {
            CloseHandle(job);
        }
        return None;
    }

    Some(WindowsJobObject { handle: job })
}

pub fn is_process_alive(pid: u32) -> bool {
    if pid == 0 {
        return false;
    }
    // SAFETY: Query-limited handle read-only checks process liveness without mutating target process.
    let handle = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid) };
    if handle.is_null() {
        // SAFETY: `GetLastError` reads thread-local last Win32 error immediately after `OpenProcess`.
        return unsafe { GetLastError() } == ERROR_ACCESS_DENIED;
    }
    let mut exit_code: u32 = 0;
    // SAFETY: `handle` is valid and `exit_code` points to a writable `u32`.
    let ok = unsafe { GetExitCodeProcess(handle, &raw mut exit_code) };
    // SAFETY: `handle` was opened locally and is no longer needed.
    unsafe {
        CloseHandle(handle);
    }
    ok != 0 && exit_code == u32::from_ne_bytes(STILL_ACTIVE.to_ne_bytes())
}

pub fn collect_windows_ppid_table() -> HashMap<u32, u32> {
    let mut table = HashMap::new();
    // SAFETY: `TH32CS_SNAPPROCESS` with `pid = 0` captures a read-only snapshot of active processes.
    let snapshot = unsafe { CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) };
    if snapshot.is_null() || snapshot == INVALID_HANDLE_VALUE {
        return table;
    }

    // SAFETY: `PROCESSENTRY32W` is a plain Win32 C struct; zero-initialization before setting `dwSize` is required.
    let mut entry: PROCESSENTRY32W = unsafe { std::mem::zeroed() };
    entry.dwSize = u32::try_from(std::mem::size_of::<PROCESSENTRY32W>()).unwrap_or(0);
    // SAFETY: `snapshot` is a valid ToolHelp handle and `entry.dwSize` is initialized.
    let mut has_entry = unsafe { Process32FirstW(snapshot, &raw mut entry) } != 0;
    while has_entry {
        table.insert(entry.th32ProcessID, entry.th32ParentProcessID);
        // SAFETY: `snapshot` and `entry` remain valid for iterating subsequent entries.
        has_entry = unsafe { Process32NextW(snapshot, &raw mut entry) } != 0;
    }

    // SAFETY: `snapshot` is an open Win32 kernel handle owned locally by this function.
    unsafe {
        let _ = CloseHandle(snapshot);
    }
    table
}

impl WindowsJobObject {
    pub fn terminate(&self) {
        if !self.handle.is_null() {
            // SAFETY: `self.handle` remains valid until `Drop` closes it.
            unsafe {
                TerminateJobObject(self.handle, 1);
            }
        }
    }
}

impl Drop for WindowsJobObject {
    fn drop(&mut self) {
        if !self.handle.is_null() {
            // SAFETY: `WindowsJobObject` owns this unique handle until dropped.
            unsafe {
                CloseHandle(self.handle);
            }
        }
    }
}

#[cfg(test)]
pub(super) fn console_process_ids() -> std::io::Result<Vec<u32>> {
    use windows_sys::Win32::System::Console::GetConsoleProcessList;
    let mut ids = [0; 16];
    // SAFETY: ids is writable for all 16 PID slots for the duration of the call.
    let count = unsafe { GetConsoleProcessList(ids.as_mut_ptr(), 16) } as usize;
    if count == 0 {
        let error = std::io::Error::last_os_error();
        if error.raw_os_error() == Some(6) {
            // ERROR_INVALID_HANDLE: the process has no console.
            return Ok(Vec::new());
        }
        return Err(error);
    }
    Ok(ids
        .get(..count)
        .ok_or_else(|| std::io::Error::other("unexpected console process count"))?
        .to_vec())
}
