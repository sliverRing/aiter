#![cfg(windows)]
#![allow(unsafe_code)]

use std::ffi::OsStr;
use std::os::windows::ffi::OsStrExt;
use std::path::{Path, PathBuf};
use std::ptr::{null, null_mut};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::thread;

use tauri::AppHandle;
use windows_sys::Win32::Foundation::{
    CloseHandle, GetLastError, LocalFree, ERROR_BROKEN_PIPE, ERROR_NO_DATA, ERROR_PIPE_BUSY,
    ERROR_PIPE_CONNECTED, GENERIC_READ, GENERIC_WRITE, HANDLE, HLOCAL, INVALID_HANDLE_VALUE,
};
use windows_sys::Win32::Security::Authorization::{
    ConvertStringSecurityDescriptorToSecurityDescriptorW, SDDL_REVISION_1,
};
use windows_sys::Win32::Security::{PSECURITY_DESCRIPTOR, SECURITY_ATTRIBUTES};
use windows_sys::Win32::Storage::FileSystem::{
    CreateFileW, FlushFileBuffers, ReadFile, WriteFile, FILE_ATTRIBUTE_NORMAL,
    FILE_FLAG_FIRST_PIPE_INSTANCE, OPEN_EXISTING, PIPE_ACCESS_DUPLEX,
};
use windows_sys::Win32::System::Pipes::{
    ConnectNamedPipe, CreateNamedPipeW, DisconnectNamedPipe, WaitNamedPipeW, PIPE_READMODE_BYTE,
    PIPE_TYPE_BYTE, PIPE_WAIT,
};

use super::ctl_server::{dispatch_app_ctl, handle_ctl_payload, CtlServerHandle};
use crate::error::{AppError, ErrorCode};

const PIPE_BUFFER_BYTES: u32 = 65_536;
const MAX_REQUEST_BYTES: usize = 65_536;
const PIPE_BUSY_WAIT_MS: u32 = 2_000;
const PIPE_SHUTDOWN_WAIT_MS: u32 = 150;
// Restrict Named Pipe access solely to the owning SID.
const OWNER_ONLY_SDDL: &str = "D:(A;;GA;;;OW)";

struct OwnedHandle(HANDLE);

impl Drop for OwnedHandle {
    fn drop(&mut self) {
        if !self.0.is_null() && self.0 != INVALID_HANDLE_VALUE {
            // SAFETY: `self.0` is an open Win32 kernel handle owned exclusively by this wrapper.
            unsafe {
                let _ = CloseHandle(self.0);
            }
        }
    }
}

// SAFETY: Win32 named-pipe `HANDLE`s can be transferred once to the dedicated listener thread.
unsafe impl Send for OwnedHandle {}

struct OwnedSecurityDescriptor(PSECURITY_DESCRIPTOR);

impl Drop for OwnedSecurityDescriptor {
    fn drop(&mut self) {
        if !self.0.is_null() {
            // SAFETY: `self.0` was allocated by `ConvertStringSecurityDescriptorToSecurityDescriptorW`.
            unsafe {
                let _ = LocalFree(self.0.cast::<std::ffi::c_void>() as HLOCAL);
            }
        }
    }
}

fn to_wide_null(s: &OsStr) -> Vec<u16> {
    s.encode_wide().chain(std::iter::once(0)).collect()
}

fn build_owner_security_attributes(
) -> Result<(OwnedSecurityDescriptor, SECURITY_ATTRIBUTES), AppError> {
    let sddl_wide = to_wide_null(OsStr::new(OWNER_ONLY_SDDL));
    let mut sd: PSECURITY_DESCRIPTOR = null_mut();
    // SAFETY: `sddl_wide` is NUL-terminated UTF-16 and `sd` is valid writable out-pointer.
    let ok = unsafe {
        ConvertStringSecurityDescriptorToSecurityDescriptorW(
            sddl_wide.as_ptr(),
            SDDL_REVISION_1,
            &raw mut sd,
            null_mut(),
        )
    };
    if ok == 0 || sd.is_null() {
        // SAFETY: `GetLastError` reads the calling thread's last Win32 error code.
        let code = unsafe { GetLastError() };
        return Err(AppError::new(
            ErrorCode::InternalError,
            format!("Failed to build pipe security descriptor: error {code}"),
        ));
    }
    let guard = OwnedSecurityDescriptor(sd);
    let attrs = SECURITY_ATTRIBUTES {
        nLength: u32::try_from(std::mem::size_of::<SECURITY_ATTRIBUTES>()).unwrap_or(0),
        lpSecurityDescriptor: sd,
        bInheritHandle: 0,
    };
    Ok((guard, attrs))
}

fn read_line_from_handle(handle: HANDLE) -> Result<String, String> {
    let mut buf = Vec::new();
    let mut chunk = [0u8; 4096];
    loop {
        if buf.len() >= MAX_REQUEST_BYTES {
            break;
        }
        let mut read_len: u32 = 0;
        let max_chunk = u32::try_from(chunk.len().min(MAX_REQUEST_BYTES - buf.len())).unwrap_or(0);
        // SAFETY: `handle` is an open pipe handle and `chunk` is valid for `max_chunk` bytes.
        let ok = unsafe {
            ReadFile(
                handle,
                chunk.as_mut_ptr(),
                max_chunk,
                &raw mut read_len,
                null_mut(),
            )
        };
        if ok == 0 {
            // SAFETY: `GetLastError` reads the calling thread's last Win32 error code.
            let code = unsafe { GetLastError() };
            if code == ERROR_BROKEN_PIPE || code == ERROR_NO_DATA {
                break;
            }
            return Err(format!("Pipe read failed with Win32 error {code}"));
        }
        if read_len == 0 {
            break;
        }
        let n = usize::try_from(read_len).unwrap_or(0);
        if let Some(pos) = chunk[..n].iter().position(|b| *b == b'\n') {
            buf.extend_from_slice(&chunk[..pos]);
            break;
        }
        buf.extend_from_slice(&chunk[..n]);
    }
    Ok(String::from_utf8_lossy(&buf).trim().to_string())
}

fn write_all_to_handle(handle: HANDLE, mut bytes: &[u8]) -> Result<(), String> {
    while !bytes.is_empty() {
        let mut written: u32 = 0;
        let to_write =
            u32::try_from(bytes.len().min(PIPE_BUFFER_BYTES as usize)).unwrap_or(u32::MAX);
        // SAFETY: `handle` is open for write and `bytes` is valid for `to_write` bytes.
        let ok = unsafe {
            WriteFile(
                handle,
                bytes.as_ptr(),
                to_write,
                &raw mut written,
                null_mut(),
            )
        };
        if ok == 0 {
            // SAFETY: `GetLastError` reads the calling thread's last Win32 error code.
            let code = unsafe { GetLastError() };
            return Err(format!("Pipe write failed with Win32 error {code}"));
        }
        let n = usize::try_from(written).unwrap_or(0);
        if n == 0 {
            return Err("Pipe write wrote zero bytes".to_string());
        }
        bytes = &bytes[n..];
    }
    // SAFETY: `handle` is open and valid; flushing ensures client receives full response before disconnect.
    unsafe {
        let _ = FlushFileBuffers(handle);
    }
    Ok(())
}

pub(super) fn start_windows_ctl_server(
    app_handle: AppHandle,
    token: String,
    stop: Arc<AtomicBool>,
) -> Result<CtlServerHandle, AppError> {
    let pipe_name = format!(r"\\.\pipe\aiter-ctl-{}", std::process::id());
    let pipe_wide = to_wide_null(OsStr::new(&pipe_name));
    let (_sd_guard, mut sa) = build_owner_security_attributes()?;

    // SAFETY: `pipe_wide` is NUL-terminated UTF-16 and `sa` points to valid memory for this call.
    let raw_pipe = unsafe {
        CreateNamedPipeW(
            pipe_wide.as_ptr(),
            PIPE_ACCESS_DUPLEX | FILE_FLAG_FIRST_PIPE_INSTANCE,
            PIPE_TYPE_BYTE | PIPE_READMODE_BYTE | PIPE_WAIT,
            1,
            PIPE_BUFFER_BYTES,
            PIPE_BUFFER_BYTES,
            0,
            &raw mut sa,
        )
    };
    if raw_pipe.is_null() || raw_pipe == INVALID_HANDLE_VALUE {
        // SAFETY: `GetLastError` reads the calling thread's last Win32 error code.
        let code = unsafe { GetLastError() };
        return Err(AppError::new(
            ErrorCode::InternalError,
            format!("Failed to create control pipe {pipe_name}: error {code}"),
        ));
    }
    let pipe = OwnedHandle(raw_pipe);
    let pipe_path = PathBuf::from(&pipe_name);
    let thread_stop = Arc::clone(&stop);
    let thread_token = token.clone();

    thread::Builder::new()
        .name("aiter-ctl-pipe".to_string())
        .spawn(move || {
            let pipe = pipe;
            while !thread_stop.load(Ordering::Acquire) {
                // SAFETY: `pipe.0` is a valid blocking server named-pipe handle.
                let connected = unsafe { ConnectNamedPipe(pipe.0, null_mut()) };
                if connected == 0 {
                    // SAFETY: `GetLastError` reads the calling thread's last Win32 error code.
                    let err = unsafe { GetLastError() };
                    if err != ERROR_PIPE_CONNECTED {
                        if thread_stop.load(Ordering::Acquire) {
                            break;
                        }
                        continue;
                    }
                }
                if thread_stop.load(Ordering::Acquire) {
                    // SAFETY: `pipe.0` is connected; disconnect before exiting loop.
                    unsafe {
                        let _ = DisconnectNamedPipe(pipe.0);
                    }
                    break;
                }
                if let Ok(line) = read_line_from_handle(pipe.0) {
                    if !line.is_empty() {
                        let response = handle_ctl_payload(&line, &thread_token, |req| {
                            dispatch_app_ctl(&app_handle, req)
                        });
                        let payload = format!("{response}\n");
                        let _ = write_all_to_handle(pipe.0, payload.as_bytes());
                    }
                }
                // SAFETY: `pipe.0` finished serving one request; reset for the next client.
                unsafe {
                    let _ = DisconnectNamedPipe(pipe.0);
                }
            }
        })
        .map_err(|err| {
            AppError::new(
                ErrorCode::InternalError,
                format!("Failed to spawn control pipe server: {err}"),
            )
        })?;

    Ok(CtlServerHandle::active(pipe_path, token, stop))
}

pub(super) fn wake_pipe(pipe_path: &Path) {
    let wide = to_wide_null(pipe_path.as_os_str());
    let mut handle = open_pipe_client(&wide, PIPE_SHUTDOWN_WAIT_MS).ok();
    if handle.is_none() {
        // SAFETY: `wide` is NUL-terminated UTF-16 pipe path.
        unsafe {
            let _ = WaitNamedPipeW(wide.as_ptr(), PIPE_SHUTDOWN_WAIT_MS);
        }
        handle = open_pipe_client(&wide, 0).ok();
    }
    drop(handle);
}

fn open_pipe_client(wide: &[u16], busy_wait_ms: u32) -> Result<OwnedHandle, String> {
    loop {
        // SAFETY: `wide` is NUL-terminated UTF-16 pipe name with standard Win32 client flags.
        let handle = unsafe {
            CreateFileW(
                wide.as_ptr(),
                GENERIC_READ | GENERIC_WRITE,
                0,
                null(),
                OPEN_EXISTING,
                FILE_ATTRIBUTE_NORMAL,
                null_mut(),
            )
        };
        if !handle.is_null() && handle != INVALID_HANDLE_VALUE {
            return Ok(OwnedHandle(handle));
        }
        // SAFETY: `GetLastError` reads the calling thread's last Win32 error code.
        let code = unsafe { GetLastError() };
        if code == ERROR_PIPE_BUSY && busy_wait_ms > 0 {
            // SAFETY: `wide` is NUL-terminated UTF-16 pipe path.
            let waited = unsafe { WaitNamedPipeW(wide.as_ptr(), busy_wait_ms) };
            if waited != 0 {
                continue;
            }
        }
        return Err(format!(
            "Failed to connect to Aiter control pipe (error {code})"
        ));
    }
}

pub fn send_pipe_request(pipe_path: &Path, request_line: &str) -> Result<String, String> {
    let wide = to_wide_null(pipe_path.as_os_str());
    let handle = open_pipe_client(&wide, PIPE_BUSY_WAIT_MS)?;
    let line = format!("{request_line}\n");
    write_all_to_handle(handle.0, line.as_bytes())?;
    read_line_from_handle(handle.0)
}
