#![cfg(windows)]
#![allow(unsafe_code)]

use std::ffi::{c_void, OsStr};
use std::os::windows::ffi::OsStrExt;
use std::path::{Path, PathBuf};
use std::ptr::{null, null_mut};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::Arc;
use std::thread;
use std::time::{Duration, Instant};

use tauri::AppHandle;
use windows_sys::Win32::Foundation::{
    CloseHandle, GetLastError, LocalFree, ERROR_BROKEN_PIPE, ERROR_IO_PENDING, ERROR_NO_DATA,
    ERROR_PIPE_BUSY, ERROR_PIPE_CONNECTED, GENERIC_READ, GENERIC_WRITE, HANDLE, HLOCAL,
    INVALID_HANDLE_VALUE, WAIT_OBJECT_0, WAIT_TIMEOUT,
};
use windows_sys::Win32::Security::Authorization::{
    ConvertSidToStringSidW, ConvertStringSecurityDescriptorToSecurityDescriptorW, SDDL_REVISION_1,
};
use windows_sys::Win32::Security::{
    GetTokenInformation, TokenUser, PSECURITY_DESCRIPTOR, SECURITY_ATTRIBUTES, TOKEN_QUERY,
    TOKEN_USER,
};
use windows_sys::Win32::Storage::FileSystem::{
    CreateFileW, FlushFileBuffers, ReadFile, WriteFile, FILE_ATTRIBUTE_NORMAL,
    FILE_FLAG_FIRST_PIPE_INSTANCE, FILE_FLAG_OVERLAPPED, OPEN_EXISTING, PIPE_ACCESS_DUPLEX,
};
use windows_sys::Win32::System::Pipes::{
    ConnectNamedPipe, CreateNamedPipeW, DisconnectNamedPipe, WaitNamedPipeW, PIPE_READMODE_BYTE,
    PIPE_REJECT_REMOTE_CLIENTS, PIPE_TYPE_BYTE, PIPE_WAIT,
};
use windows_sys::Win32::System::Threading::{
    CreateEventW, GetCurrentProcess, OpenProcessToken, ResetEvent, WaitForSingleObject,
};
use windows_sys::Win32::System::IO::{CancelIoEx, GetOverlappedResult, OVERLAPPED};

use super::ctl_server::{
    authenticate_ctl_token, dispatch_app_ctl, handle_ctl_payload_with_auth, CtlServerHandle,
};
use crate::error::{AppError, ErrorCode};

const PIPE_BUFFER_BYTES: u32 = 65_536;
const MAX_REQUEST_BYTES: usize = 256 * 1024;
const MAX_RESPONSE_BYTES: usize = 4 * 1024 * 1024;
const MAX_PIPE_INSTANCES: u32 = 64;
const MAX_ACTIVE_PIPE_WORKERS: usize = 63;
const PIPE_IO_TIMEOUT: Duration = Duration::from_millis(2_000);
const PIPE_WRITE_TIMEOUT: Duration = Duration::from_secs(610);
const PIPE_ACCEPT_POLL_MS: u32 = 250;
const PIPE_BUSY_WAIT_MS: u32 = 2_000;
const PIPE_SHUTDOWN_WAIT_MS: u32 = 150;

pub enum PipeRequestError {
    Connect(String),
    Io(String),
}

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

// SAFETY: Win32 named-pipe `HANDLE`s can be transferred once to a dedicated worker thread.
unsafe impl Send for OwnedHandle {}

struct OwnedLocalPtr(*mut c_void);

impl Drop for OwnedLocalPtr {
    fn drop(&mut self) {
        if !self.0.is_null() {
            // SAFETY: `self.0` was allocated by a Win32 API and must be freed via `LocalFree`.
            unsafe {
                let _ = LocalFree(self.0 as HLOCAL);
            }
        }
    }
}

struct WorkerSlotGuard(Arc<AtomicUsize>);

impl Drop for WorkerSlotGuard {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::AcqRel);
    }
}

fn to_wide_null(s: &OsStr) -> Vec<u16> {
    s.encode_wide().chain(std::iter::once(0)).collect()
}

fn current_user_sid_string() -> Result<String, AppError> {
    let mut raw_token: HANDLE = null_mut();
    // SAFETY: `GetCurrentProcess` is always valid and `raw_token` is writable out memory.
    let opened = unsafe { OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &raw mut raw_token) };
    if opened == 0 || raw_token.is_null() {
        // SAFETY: Reads last Win32 error for this thread.
        let code = unsafe { GetLastError() };
        return Err(AppError::new(
            ErrorCode::InternalError,
            format!("Failed to open process token for pipe ACL: error {code}"),
        ));
    }
    let token = OwnedHandle(raw_token);
    let mut needed: u32 = 0;
    // SAFETY: Probing required `TokenUser` buffer length.
    unsafe {
        let _ = GetTokenInformation(token.0, TokenUser, null_mut(), 0, &raw mut needed);
    }
    let buf_len = usize::try_from(needed).unwrap_or(0);
    if buf_len < std::mem::size_of::<TOKEN_USER>() {
        // SAFETY: Reads last Win32 error for this thread.
        let code = unsafe { GetLastError() };
        return Err(AppError::new(
            ErrorCode::InternalError,
            format!("Failed to size process token user: error {code}"),
        ));
    }
    let mut buf = vec![0u8; buf_len];
    // SAFETY: `buf` is allocated to `needed` bytes for `GetTokenInformation(TokenUser)`.
    let ok = unsafe {
        GetTokenInformation(
            token.0,
            TokenUser,
            buf.as_mut_ptr().cast::<c_void>(),
            needed,
            &raw mut needed,
        )
    };
    if ok == 0 {
        // SAFETY: Reads last Win32 error for this thread.
        let code = unsafe { GetLastError() };
        return Err(AppError::new(
            ErrorCode::InternalError,
            format!("Failed to read process token user: error {code}"),
        ));
    }
    // SAFETY: `buf` contains a populated `TOKEN_USER` written by `GetTokenInformation`.
    let token_user = unsafe { std::ptr::read_unaligned(buf.as_ptr().cast::<TOKEN_USER>()) };
    let mut sid_wide: *mut u16 = null_mut();
    // SAFETY: `token_user.User.Sid` points inside `buf` and `sid_wide` receives LocalAlloc UTF-16 string.
    let converted = unsafe { ConvertSidToStringSidW(token_user.User.Sid, &raw mut sid_wide) };
    if converted == 0 || sid_wide.is_null() {
        // SAFETY: Reads last Win32 error for this thread.
        let code = unsafe { GetLastError() };
        return Err(AppError::new(
            ErrorCode::InternalError,
            format!("Failed to format user SID: error {code}"),
        ));
    }
    let _sid_guard = OwnedLocalPtr(sid_wide.cast::<c_void>());
    let mut len = 0usize;
    // SAFETY: `ConvertSidToStringSidW` returns a NUL-terminated UTF-16 buffer.
    while unsafe { *sid_wide.add(len) } != 0 {
        len += 1;
    }
    // SAFETY: `sid_wide` is valid for `len` `u16` elements.
    let slice = unsafe { std::slice::from_raw_parts(sid_wide, len) };
    Ok(String::from_utf16_lossy(slice))
}

fn build_security_attributes_for_sid(
    user_sid: &str,
) -> Result<(OwnedLocalPtr, SECURITY_ATTRIBUTES), AppError> {
    let sddl = format!("D:(A;;GA;;;{user_sid})");
    let sddl_wide = to_wide_null(OsStr::new(&sddl));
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
    let guard = OwnedLocalPtr(sd);
    let attrs = SECURITY_ATTRIBUTES {
        nLength: u32::try_from(std::mem::size_of::<SECURITY_ATTRIBUTES>()).unwrap_or(0),
        lpSecurityDescriptor: sd,
        bInheritHandle: 0,
    };
    Ok((guard, attrs))
}

fn create_manual_event() -> Result<OwnedHandle, String> {
    // SAFETY: Creating an unnamed manual-reset initially non-signaled Win32 event.
    let raw = unsafe { CreateEventW(null(), 1, 0, null()) };
    if raw.is_null() || raw == INVALID_HANDLE_VALUE {
        // SAFETY: Reads last Win32 error for this thread.
        let code = unsafe { GetLastError() };
        return Err(format!(
            "Failed to create overlapped pipe event: error {code}"
        ));
    }
    Ok(OwnedHandle(raw))
}

fn remaining_timeout_ms(deadline: Instant) -> Result<u32, String> {
    let now = Instant::now();
    if now >= deadline {
        return Err("Pipe I/O timed out".to_string());
    }
    let ms = deadline.saturating_duration_since(now).as_millis();
    Ok(u32::try_from(ms).unwrap_or(u32::MAX).max(1))
}

fn wait_overlapped(handle: HANDLE, ov: &mut OVERLAPPED, timeout_ms: u32) -> Result<u32, String> {
    // SAFETY: `ov.hEvent` is a valid Win32 event handle.
    let wait_rc = unsafe { WaitForSingleObject(ov.hEvent, timeout_ms) };
    if wait_rc == WAIT_OBJECT_0 {
        let mut transferred: u32 = 0;
        // SAFETY: `handle` and `ov` are valid and I/O has signaled completion.
        let ok = unsafe { GetOverlappedResult(handle, ov, &raw mut transferred, 1) };
        if ok != 0 {
            return Ok(transferred);
        }
        // SAFETY: Reads last Win32 error for this thread.
        let code = unsafe { GetLastError() };
        if code == ERROR_BROKEN_PIPE || code == ERROR_NO_DATA {
            return Ok(0);
        }
        return Err(format!(
            "Overlapped pipe I/O failed with Win32 error {code}"
        ));
    }
    // Cancel pending I/O and wait synchronously before stack buffers or `ov` drop.
    // SAFETY: `handle` and `ov` remain valid until `GetOverlappedResult(..., 1)` completes.
    unsafe {
        let _ = CancelIoEx(handle, ov);
        let mut transferred: u32 = 0;
        let _ = GetOverlappedResult(handle, ov, &raw mut transferred, 1);
    }
    if wait_rc == WAIT_TIMEOUT {
        Err("Pipe I/O timed out".to_string())
    } else {
        Err(format!("Pipe wait failed with status {wait_rc}"))
    }
}

fn read_line_overlapped(handle: HANDLE, timeout: Duration) -> Result<String, String> {
    let deadline = Instant::now() + timeout;
    let event = create_manual_event()?;
    let mut buf = Vec::new();
    let mut chunk = [0u8; 4096];
    loop {
        if buf.len() >= MAX_REQUEST_BYTES {
            return Err("Pipe request exceeded maximum allowed size".to_string());
        }
        let wait_ms = remaining_timeout_ms(deadline)?;
        // SAFETY: `event.0` is an open manual-reset event handle.
        unsafe {
            let _ = ResetEvent(event.0);
        }
        // SAFETY: All-zero `OVERLAPPED` is valid in Win32 before populating `hEvent`.
        let mut ov: OVERLAPPED = unsafe { std::mem::zeroed() };
        ov.hEvent = event.0;
        let max_chunk = u32::try_from(chunk.len().min(MAX_REQUEST_BYTES - buf.len())).unwrap_or(0);
        // SAFETY: `handle` is an overlapped pipe handle and `chunk`/`ov` remain live across I/O.
        let ok = unsafe {
            ReadFile(
                handle,
                chunk.as_mut_ptr(),
                max_chunk,
                null_mut(),
                &raw mut ov,
            )
        };
        let read_len = if ok != 0 {
            let mut transferred: u32 = 0;
            // SAFETY: Synchronous completion still populates byte count via `GetOverlappedResult`.
            let res =
                unsafe { GetOverlappedResult(handle, &raw const ov, &raw mut transferred, 1) };
            if res == 0 {
                return Err("Failed to query synchronous pipe read result".to_string());
            }
            transferred
        } else {
            // SAFETY: Reads last Win32 error for this thread.
            let code = unsafe { GetLastError() };
            if code == ERROR_IO_PENDING {
                wait_overlapped(handle, &mut ov, wait_ms)?
            } else if code == ERROR_BROKEN_PIPE || code == ERROR_NO_DATA {
                break;
            } else {
                return Err(format!("Pipe read failed with Win32 error {code}"));
            }
        };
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

fn write_all_overlapped(handle: HANDLE, mut bytes: &[u8], timeout: Duration) -> Result<(), String> {
    let deadline = Instant::now() + timeout;
    let event = create_manual_event()?;
    while !bytes.is_empty() {
        let wait_ms = remaining_timeout_ms(deadline)?;
        // SAFETY: `event.0` is an open manual-reset event handle.
        unsafe {
            let _ = ResetEvent(event.0);
        }
        // SAFETY: All-zero `OVERLAPPED` is valid in Win32 before populating `hEvent`.
        let mut ov: OVERLAPPED = unsafe { std::mem::zeroed() };
        ov.hEvent = event.0;
        let to_write =
            u32::try_from(bytes.len().min(PIPE_BUFFER_BYTES as usize)).unwrap_or(u32::MAX);
        // SAFETY: `handle` is open for overlapped write and `bytes`/`ov` stay live across wait.
        let ok = unsafe { WriteFile(handle, bytes.as_ptr(), to_write, null_mut(), &raw mut ov) };
        let written = if ok != 0 {
            let mut transferred: u32 = 0;
            // SAFETY: Synchronous completion populates byte count via `GetOverlappedResult`.
            let res =
                unsafe { GetOverlappedResult(handle, &raw const ov, &raw mut transferred, 1) };
            if res == 0 {
                return Err("Failed to query synchronous pipe write result".to_string());
            }
            transferred
        } else {
            // SAFETY: Reads last Win32 error for this thread.
            let code = unsafe { GetLastError() };
            if code == ERROR_IO_PENDING {
                wait_overlapped(handle, &mut ov, wait_ms)?
            } else {
                return Err(format!("Pipe write failed with Win32 error {code}"));
            }
        };
        let n = usize::try_from(written).unwrap_or(0);
        if n == 0 {
            return Err("Pipe write wrote zero bytes".to_string());
        }
        bytes = &bytes[n..];
    }
    // SAFETY: `handle` is open and valid; flushing ensures client receives full response.
    unsafe {
        let _ = FlushFileBuffers(handle);
    }
    Ok(())
}

fn read_line_from_handle(handle: HANDLE, max_bytes: usize) -> Result<String, String> {
    let mut buf = Vec::new();
    let mut chunk = [0u8; 4096];
    loop {
        if buf.len() >= max_bytes {
            return Err("Pipe message exceeded maximum allowed size".to_string());
        }
        let mut read_len: u32 = 0;
        let max_chunk = u32::try_from(chunk.len().min(max_bytes - buf.len())).unwrap_or(0);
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

fn create_server_pipe_instance(
    pipe_wide: &[u16],
    pipe_name: &str,
    sa: &mut SECURITY_ATTRIBUTES,
    first_instance: bool,
) -> Result<OwnedHandle, AppError> {
    let first_flag = if first_instance {
        FILE_FLAG_FIRST_PIPE_INSTANCE
    } else {
        0
    };
    // SAFETY: `pipe_wide` is NUL-terminated UTF-16 and `sa` points to valid memory for this call.
    let raw_pipe = unsafe {
        CreateNamedPipeW(
            pipe_wide.as_ptr(),
            PIPE_ACCESS_DUPLEX | FILE_FLAG_OVERLAPPED | first_flag,
            PIPE_TYPE_BYTE | PIPE_READMODE_BYTE | PIPE_WAIT | PIPE_REJECT_REMOTE_CLIENTS,
            MAX_PIPE_INSTANCES,
            PIPE_BUFFER_BYTES,
            PIPE_BUFFER_BYTES,
            0,
            &raw mut *sa,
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
    Ok(OwnedHandle(raw_pipe))
}

fn accept_pipe_client(handle: HANDLE, accept_event: HANDLE, stop: &AtomicBool) -> bool {
    if stop.load(Ordering::Acquire) {
        return false;
    }
    // SAFETY: `accept_event` is a valid manual-reset event handle.
    unsafe {
        let _ = ResetEvent(accept_event);
    }
    // SAFETY: Zeroed `OVERLAPPED` is valid before setting `hEvent`.
    let mut ov: OVERLAPPED = unsafe { std::mem::zeroed() };
    ov.hEvent = accept_event;
    // SAFETY: `handle` is an overlapped named-pipe server handle and `ov` remains alive below.
    let connected = unsafe { ConnectNamedPipe(handle, &raw mut ov) };
    if connected != 0 {
        return !stop.load(Ordering::Acquire);
    }
    // SAFETY: Reads last Win32 error for this thread.
    let err = unsafe { GetLastError() };
    if err == ERROR_PIPE_CONNECTED {
        return !stop.load(Ordering::Acquire);
    }
    if err != ERROR_IO_PENDING {
        return false;
    }
    loop {
        // SAFETY: `accept_event` is an active Win32 event handle.
        let rc = unsafe { WaitForSingleObject(accept_event, PIPE_ACCEPT_POLL_MS) };
        if rc == WAIT_OBJECT_0 {
            let mut transferred: u32 = 0;
            // SAFETY: Overlapped `ConnectNamedPipe` signaled completion.
            let ok = unsafe { GetOverlappedResult(handle, &raw const ov, &raw mut transferred, 1) };
            return ok != 0 && !stop.load(Ordering::Acquire);
        }
        if rc != WAIT_TIMEOUT || stop.load(Ordering::Acquire) {
            // SAFETY: Cancels pending accept I/O and waits synchronously before `ov` leaves scope.
            unsafe {
                let _ = CancelIoEx(handle, &raw mut ov);
                let mut transferred: u32 = 0;
                let _ = GetOverlappedResult(handle, &raw mut ov, &raw mut transferred, 1);
            }
            return false;
        }
    }
}

fn serve_connected_client(
    app_handle: AppHandle,
    token: String,
    _slot: WorkerSlotGuard,
    pipe: OwnedHandle,
) {
    if let Ok(line) = read_line_overlapped(pipe.0, PIPE_IO_TIMEOUT) {
        if !line.is_empty() {
            let response = handle_ctl_payload_with_auth(
                &line,
                |tok| authenticate_ctl_token(&app_handle, &token, tok),
                |req, auth| dispatch_app_ctl(&app_handle, req, auth),
            );
            let payload = format!("{response}\n");
            let _ = write_all_overlapped(pipe.0, payload.as_bytes(), PIPE_WRITE_TIMEOUT);
        }
    }
    // SAFETY: Flush client response phase by disconnecting before `OwnedHandle` closes, before `_slot` drops.
    unsafe {
        let _ = DisconnectNamedPipe(pipe.0);
    }
    drop(pipe);
}

pub(super) fn start_windows_ctl_server(
    app_handle: AppHandle,
    token: String,
    stop: Arc<AtomicBool>,
) -> Result<CtlServerHandle, AppError> {
    let pipe_name = format!(r"\\.\pipe\aiter-ctl-{}", std::process::id());
    let pipe_wide = to_wide_null(OsStr::new(&pipe_name));
    let user_sid = current_user_sid_string()?;
    let (_sd_guard, mut sa) = build_security_attributes_for_sid(&user_sid)?;
    let initial_pipe = create_server_pipe_instance(&pipe_wide, &pipe_name, &mut sa, true)?;
    let pipe_path = PathBuf::from(&pipe_name);
    let thread_stop = Arc::clone(&stop);
    let thread_token = token.clone();
    let thread_pipe_name = pipe_name.clone();
    let active_workers = Arc::new(AtomicUsize::new(0));

    thread::Builder::new()
        .name("aiter-ctl-pipe".to_string())
        .spawn(move || {
            let Ok((_sd_guard, mut loop_sa)) = build_security_attributes_for_sid(&user_sid) else {
                return;
            };
            let Ok(accept_event) = create_manual_event() else {
                return;
            };
            let mut listener = initial_pipe;
            while !thread_stop.load(Ordering::Acquire) {
                if !accept_pipe_client(listener.0, accept_event.0, &thread_stop) {
                    // SAFETY: Disconnect if client raced shutdown before exiting accept loop.
                    unsafe {
                        let _ = DisconnectNamedPipe(listener.0);
                    }
                    break;
                }
                let prev_workers = active_workers.fetch_add(1, Ordering::AcqRel);
                if prev_workers >= MAX_ACTIVE_PIPE_WORKERS {
                    active_workers.fetch_sub(1, Ordering::AcqRel);
                    // SAFETY: At capacity; drop connected client and reuse existing listener handle.
                    unsafe {
                        let _ = DisconnectNamedPipe(listener.0);
                    }
                    continue;
                }
                let slot = WorkerSlotGuard(Arc::clone(&active_workers));
                let client_app = app_handle.clone();
                let client_token = thread_token.clone();
                let connected_pipe = listener;
                let spawned = thread::Builder::new()
                    .name("aiter-ctl-pipe-worker".to_string())
                    .spawn(move || {
                        serve_connected_client(client_app, client_token, slot, connected_pipe);
                    });
                if spawned.is_err() {
                    break;
                }
                let mut next_listener = None;
                for _ in 0..5 {
                    if thread_stop.load(Ordering::Acquire) {
                        break;
                    }
                    if let Ok(inst) = create_server_pipe_instance(
                        &pipe_wide,
                        &thread_pipe_name,
                        &mut loop_sa,
                        false,
                    ) {
                        next_listener = Some(inst);
                        break;
                    }
                    thread::sleep(Duration::from_millis(25));
                }
                let Some(inst) = next_listener else {
                    break;
                };
                listener = inst;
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

pub fn send_pipe_request(pipe_path: &Path, request_line: &str) -> Result<String, PipeRequestError> {
    let wide = to_wide_null(pipe_path.as_os_str());
    let handle = open_pipe_client(&wide, PIPE_BUSY_WAIT_MS).map_err(PipeRequestError::Connect)?;
    let line = format!("{request_line}\n");
    write_all_to_handle(handle.0, line.as_bytes()).map_err(PipeRequestError::Io)?;
    read_line_from_handle(handle.0, MAX_RESPONSE_BYTES).map_err(PipeRequestError::Io)
}
