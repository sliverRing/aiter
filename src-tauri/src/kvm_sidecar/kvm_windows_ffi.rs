#![allow(
    clippy::cast_possible_truncation,
    clippy::cast_possible_wrap,
    clippy::cast_sign_loss
)]

use std::cell::{Cell, RefCell};
use std::ffi::c_void;
use std::mem::size_of;
use std::ptr;
use std::time::{Duration, Instant};

use windows_sys::Win32::Foundation::{
    CloseHandle, GetLastError, ERROR_ACCESS_DENIED, HANDLE, HWND, POINT,
};
use windows_sys::Win32::Security::{
    GetSidSubAuthority, GetSidSubAuthorityCount, GetTokenInformation, TokenIntegrityLevel,
    TOKEN_MANDATORY_LABEL, TOKEN_QUERY,
};
use windows_sys::Win32::System::RemoteDesktop::{
    WTSRegisterSessionNotification, NOTIFY_FOR_THIS_SESSION,
};
use windows_sys::Win32::System::StationsAndDesktops::{
    GetThreadDesktop, GetUserObjectInformationW, UOI_IO,
};
use windows_sys::Win32::System::Threading::{
    GetCurrentProcess, GetCurrentThreadId, OpenProcess, OpenProcessToken,
    PROCESS_QUERY_LIMITED_INFORMATION,
};
use windows_sys::Win32::UI::Input::KeyboardAndMouse::{GetKeyState, VK_CAPITAL};
use windows_sys::Win32::UI::Input::{
    GetRawInputData, RegisterRawInputDevices, HRAWINPUT, MOUSE_MOVE_ABSOLUTE, RAWINPUT,
    RAWINPUTDEVICE, RAWINPUTHEADER, RIDEV_INPUTSINK, RID_INPUT, RIM_TYPEMOUSE,
};
use windows_sys::Win32::UI::WindowsAndMessaging::{
    GetCursor, GetCursorInfo, GetForegroundWindow, GetSystemMetrics, GetWindowThreadProcessId,
    LoadCursorW, SystemParametersInfoW, CURSORINFO, HCURSOR, IDC_ARROW, SM_CXSCREEN, SM_CYSCREEN,
    SPI_GETMOUSESPEED,
};

const SM_XVIRTUALSCREEN_ID: i32 = 76;
const SM_YVIRTUALSCREEN_ID: i32 = 77;
const SM_CXVIRTUALSCREEN_ID: i32 = 78;
const SM_CYVIRTUALSCREEN_ID: i32 = 79;

const WS_POPUP_FLAG: u32 = 0x8000_0000;
const WS_EX_TOPMOST_FLAG: u32 = 0x0000_0008;
const WS_EX_TOOLWINDOW_FLAG: u32 = 0x0000_0080;
const WS_EX_LAYERED_FLAG: u32 = 0x0008_0000;
const WS_EX_NOACTIVATE_FLAG: u32 = 0x0800_0000;
const LWA_ALPHA_FLAG: u32 = 0x0000_0002;
const SW_HIDE_CMD: i32 = 0;
const SW_SHOWNOACTIVATE_CMD: i32 = 4;
const SWP_NOACTIVATE_FLAG: u32 = 0x0010;
const HWND_TOPMOST_PTR: *mut c_void = -1_isize as *mut c_void;
const WM_SETCURSOR_MSG: u32 = 0x0020;
const WM_MOUSEACTIVATE_MSG: u32 = 0x0021;
const MA_NOACTIVATE_RET: isize = 3;
const WM_INPUT_MSG: u32 = 0x00FF;
const WM_DISPLAYCHANGE_MSG: u32 = 0x007E;
const WM_POWERBROADCAST_MSG: u32 = 0x0218;
const WM_WTSSESSION_CHANGE_MSG: u32 = 0x02B1;
const WM_DPICHANGED_MSG: u32 = 0x02E0;
const WTS_SESSION_LOCK_PARAM: usize = 0x7;
const WTS_SESSION_UNLOCK_PARAM: usize = 0x8;
const ELEVATION_CACHE_TTL: Duration = Duration::from_millis(200);
pub const WM_APP_KVM_INPUT: u32 = 0x8000 + 1;
pub const WM_APP_KVM_RELEASE_HIDER: u32 = 0x8000 + 2;
pub const WM_APP_KVM_ENGAGE_ANCHOR: u32 = 0x8000 + 3;

// Only the GUI thread owns the hider. Some Windows hosts have no physical mouse to refresh it.
thread_local! {
    static CURSOR_BEFORE_HIDE: Cell<Option<HCURSOR>> = const { Cell::new(None) };
    static ELEVATION_CACHE: RefCell<Option<(HWND, Instant, bool)>> = const { RefCell::new(None) };
}

#[repr(C)]
struct RawWndClassExW {
    cb_size: u32,
    style: u32,
    lpfn_wnd_proc: Option<unsafe extern "system" fn(*mut c_void, u32, usize, isize) -> isize>,
    cb_cls_extra: i32,
    cb_wnd_extra: i32,
    h_instance: *mut c_void,
    h_icon: *mut c_void,
    h_cursor: *mut c_void,
    hbr_background: *mut c_void,
    lpsz_menu_name: *const u16,
    lpsz_class_name: *const u16,
    h_icon_sm: *mut c_void,
}

#[link(name = "user32")]
extern "system" {
    fn RegisterClassExW(wc: *const RawWndClassExW) -> u16;
    fn CreateWindowExW(
        ex_style: u32,
        class_name: *const u16,
        window_name: *const u16,
        style: u32,
        x: i32,
        y: i32,
        width: i32,
        height: i32,
        parent: *mut c_void,
        menu: *mut c_void,
        instance: *mut c_void,
        param: *mut c_void,
    ) -> *mut c_void;
    fn DefWindowProcW(hwnd: *mut c_void, msg: u32, wparam: usize, lparam: isize) -> isize;
    fn SetLayeredWindowAttributes(hwnd: *mut c_void, cr_key: u32, alpha: u8, flags: u32) -> i32;
    fn SetWindowPos(
        hwnd: *mut c_void,
        insert_after: *mut c_void,
        x: i32,
        y: i32,
        cx: i32,
        cy: i32,
        flags: u32,
    ) -> i32;
    fn ShowWindow(hwnd: *mut c_void, cmd_show: i32) -> i32;
    fn ShowWindowAsync(hwnd: *mut c_void, cmd_show: i32) -> i32;
    fn SetCursor(cursor: *mut c_void) -> *mut c_void;
    pub fn PostMessageW(hwnd: *mut c_void, msg: u32, wparam: usize, lparam: isize) -> i32;
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub struct WinDesktopBounds {
    pub min_x: i32,
    pub min_y: i32,
    pub max_x: i32,
    pub max_y: i32,
}

impl WinDesktopBounds {
    pub fn width(self) -> i32 {
        (self.max_x - self.min_x).max(1)
    }

    pub fn height(self) -> i32 {
        (self.max_y - self.min_y).max(1)
    }

    pub fn center(self) -> POINT {
        POINT {
            x: self.min_x + self.width() / 2,
            y: self.min_y + self.height() / 2,
        }
    }
}

pub fn capture_anchor(at: POINT, bounds: WinDesktopBounds) -> POINT {
    use windows_sys::Win32::Graphics::Gdi::{
        GetMonitorInfoW, MonitorFromPoint, MONITORINFO, MONITOR_DEFAULTTONEAREST,
    };
    unsafe {
        let mut info: MONITORINFO = std::mem::zeroed();
        info.cbSize = std::mem::size_of::<MONITORINFO>() as u32;
        if GetMonitorInfoW(
            MonitorFromPoint(at, MONITOR_DEFAULTTONEAREST),
            &raw mut info,
        ) != 0
        {
            let r = info.rcMonitor;
            return POINT {
                x: r.left + (r.right - r.left) / 2,
                y: r.top + (r.bottom - r.top) / 2,
            };
        }
    }
    bounds.center()
}

pub fn screen_layout() -> (
    WinDesktopBounds,
    aiter_lib::services::peer_link::kvm_pointer::Screen,
) {
    use aiter_lib::services::peer_link::kvm_pointer::{DisplayRect, Screen};
    use windows_sys::Win32::Foundation::RECT;
    use windows_sys::Win32::Graphics::Gdi::{
        EnumDisplayMonitors, MonitorFromPoint, HDC, HMONITOR, MONITOR_DEFAULTTOPRIMARY,
    };
    use windows_sys::Win32::UI::HiDpi::{GetDpiForMonitor, GetDpiForSystem, MDT_EFFECTIVE_DPI};
    unsafe extern "system" fn collect(mon: HMONITOR, _: HDC, rect: *mut RECT, data: isize) -> i32 {
        // SAFETY: EnumDisplayMonitors invokes `collect` synchronously with valid RECT and Vec pointer.
        let rect = unsafe { *rect };
        let (mut dx, mut dy) = (0_u32, 0_u32);
        let dpi = if !mon.is_null()
            && unsafe { GetDpiForMonitor(mon, MDT_EFFECTIVE_DPI, &raw mut dx, &raw mut dy) } == 0
            && dx > 0
        {
            dx
        } else {
            unsafe { GetDpiForSystem() }
        };
        let scale_milli = if dpi > 0 {
            (dpi.saturating_mul(1000) / 96).clamp(100, 16_000)
        } else {
            1000
        };
        let list = unsafe { &mut *(data as *mut Vec<DisplayRect>) };
        list.push(DisplayRect::with_scale(
            rect.left,
            rect.top,
            rect.right,
            rect.bottom,
            scale_milli,
        ));
        1
    }
    let mut displays: Vec<DisplayRect> = Vec::new();
    // SAFETY: EnumDisplayMonitors receives valid stack pointer to `displays`.
    unsafe {
        let _ = EnumDisplayMonitors(
            ptr::null_mut(),
            ptr::null(),
            Some(collect),
            &raw mut displays as isize,
        );
    }
    let b = if displays.is_empty() {
        desktop_bounds()
    } else {
        WinDesktopBounds {
            min_x: displays.iter().map(|r| r.left).min().unwrap_or(0),
            min_y: displays.iter().map(|r| r.top).min().unwrap_or(0),
            max_x: displays.iter().map(|r| r.right).max().unwrap_or(640),
            max_y: displays.iter().map(|r| r.bottom).max().unwrap_or(480),
        }
    };
    let mut screen = Screen::new(b.width(), b.height(), vec![]);
    screen.displays = displays;
    let primary_dpi = unsafe {
        // SAFETY: Queries effective DPI of primary monitor, falling back to system DPI.
        let mon = MonitorFromPoint(POINT { x: 0, y: 0 }, MONITOR_DEFAULTTOPRIMARY);
        let (mut dx, mut dy) = (0_u32, 0_u32);
        if !mon.is_null()
            && GetDpiForMonitor(mon, MDT_EFFECTIVE_DPI, &raw mut dx, &raw mut dy) == 0
            && dx > 0
        {
            dx
        } else {
            GetDpiForSystem()
        }
    };
    if primary_dpi > 0 {
        screen.scale_milli = (primary_dpi.saturating_mul(1000) / 96).clamp(100, 16_000);
    }
    if screen.displays.is_empty() {
        let fallback_scale = if screen.scale_milli > 0 {
            screen.scale_milli.clamp(100, 16_000)
        } else {
            1000
        };
        screen.displays.push(DisplayRect::with_scale(
            0,
            0,
            b.width().max(1),
            b.height().max(1),
            fallback_scale,
        ));
    } else {
        for r in &mut screen.displays {
            r.left -= b.min_x;
            r.right -= b.min_x;
            r.top -= b.min_y;
            r.bottom -= b.min_y;
        }
        screen.displays.sort_unstable();
        screen.displays.dedup();
    }
    (b, screen)
}

pub fn desktop_bounds() -> WinDesktopBounds {
    unsafe {
        let vw = GetSystemMetrics(SM_CXVIRTUALSCREEN_ID);
        let vh = GetSystemMetrics(SM_CYVIRTUALSCREEN_ID);
        if vw > 0 && vh > 0 {
            let vx = GetSystemMetrics(SM_XVIRTUALSCREEN_ID);
            let vy = GetSystemMetrics(SM_YVIRTUALSCREEN_ID);
            return WinDesktopBounds {
                min_x: vx,
                min_y: vy,
                max_x: vx + vw,
                max_y: vy + vh,
            };
        }
        let w = GetSystemMetrics(SM_CXSCREEN).max(640);
        let h = GetSystemMetrics(SM_CYSCREEN).max(480);
        WinDesktopBounds {
            min_x: 0,
            min_y: 0,
            max_x: w,
            max_y: h,
        }
    }
}

pub fn disable_eco_qos_and_boost_hook_thread() {
    use windows_sys::Win32::System::Threading::{
        GetCurrentThread, ProcessPowerThrottling, SetPriorityClass, SetProcessInformation,
        SetThreadPriority, HIGH_PRIORITY_CLASS, PROCESS_POWER_THROTTLING_CURRENT_VERSION,
        PROCESS_POWER_THROTTLING_EXECUTION_SPEED, PROCESS_POWER_THROTTLING_IGNORE_TIMER_RESOLUTION,
        PROCESS_POWER_THROTTLING_STATE, THREAD_PRIORITY_HIGHEST,
    };
    // SAFETY: Configures priority and power throttling on the current process and hook thread.
    unsafe {
        let proc_handle = GetCurrentProcess();
        let _ = SetPriorityClass(proc_handle, HIGH_PRIORITY_CLASS);
        let state = PROCESS_POWER_THROTTLING_STATE {
            Version: PROCESS_POWER_THROTTLING_CURRENT_VERSION,
            ControlMask: PROCESS_POWER_THROTTLING_EXECUTION_SPEED
                | PROCESS_POWER_THROTTLING_IGNORE_TIMER_RESOLUTION,
            StateMask: 0,
        };
        let _ = SetProcessInformation(
            proc_handle,
            ProcessPowerThrottling,
            (&raw const state).cast::<c_void>(),
            size_of::<PROCESS_POWER_THROTTLING_STATE>() as u32,
        );
        let _ = SetThreadPriority(GetCurrentThread(), THREAD_PRIORITY_HIGHEST);
    }
}

pub fn query_mouse_speed_factor() -> f64 {
    let mut speed: u32 = 10;
    // SAFETY: Queries Windows pointer sensitivity setting (1..=20, default 10).
    let ok = unsafe {
        SystemParametersInfoW(SPI_GETMOUSESPEED, 0, (&raw mut speed).cast::<c_void>(), 0)
    };
    if ok == 0 {
        return 1.0;
    }
    match speed.clamp(1, 20) {
        1 => 0.0625,
        2 => 0.125,
        3 => 0.25,
        4 => 0.375,
        5 => 0.5,
        6 => 0.625,
        7 => 0.75,
        8 => 0.875,
        9 => 0.9375,
        10 => 1.0,
        n => 1.0 + f64::from(n - 10) * 0.25,
    }
}

pub fn live_caps_lock_on() -> bool {
    // SAFETY: Queries toggle bit of VK_CAPITAL on the current thread/system input state.
    unsafe { (GetKeyState(i32::from(VK_CAPITAL)) & 1) != 0 }
}

pub fn gui_desktop_has_input() -> bool {
    let mut active = 0_i32;
    // SAFETY: The GUI thread borrows its own desktop handle. UOI_IO writes one BOOL.
    unsafe {
        let desk = GetThreadDesktop(GetCurrentThreadId());
        !desk.is_null()
            && GetUserObjectInformationW(
                desk,
                UOI_IO,
                (&raw mut active).cast(),
                size_of::<i32>() as u32,
                ptr::null_mut(),
            ) != 0
            && active != 0
    }
}

pub fn foreground_input_blocked(force_refresh: bool) -> bool {
    // SAFETY: Checks input desktop accessibility and queries token integrity level of foreground HWND.
    unsafe {
        let fg = GetForegroundWindow();
        let now = Instant::now();
        if !force_refresh {
            let cached = ELEVATION_CACHE.with(|cell| {
                cell.borrow()
                    .filter(|(cached_hwnd, ts, _)| {
                        *cached_hwnd == fg
                            && now.saturating_duration_since(*ts) < ELEVATION_CACHE_TTL
                    })
                    .map(|(_, _, elevated)| elevated)
            });
            if let Some(elevated) = cached {
                return elevated;
            }
        }
        let elevated =
            !gui_desktop_has_input() || (!fg.is_null() && foreground_exceeds_integrity(fg));
        ELEVATION_CACHE.with(|cell| {
            *cell.borrow_mut() = Some((fg, now, elevated));
        });
        elevated
    }
}

unsafe fn foreground_exceeds_integrity(hwnd: HWND) -> bool {
    let mut pid: u32 = 0;
    let _ = unsafe { GetWindowThreadProcessId(hwnd, &raw mut pid) };
    if pid == 0 {
        return false;
    }
    let proc_handle: HANDLE = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid) };
    if proc_handle.is_null() {
        return unsafe { GetLastError() } == ERROR_ACCESS_DENIED;
    }
    // Compare actual integrity levels. Two already-equal processes are not a UIPI mismatch.
    let target = unsafe { process_integrity(proc_handle) };
    let _ = unsafe { CloseHandle(proc_handle) };
    let own = unsafe { process_integrity(GetCurrentProcess()) };
    match (target, own) {
        (Some(foreground), Some(current)) => foreground > current,
        _ => true,
    }
}

unsafe fn process_integrity(process: HANDLE) -> Option<u32> {
    let mut token: HANDLE = ptr::null_mut();
    if unsafe { OpenProcessToken(process, TOKEN_QUERY, &raw mut token) } == 0 {
        return None;
    }
    let level = unsafe { token_integrity(token) };
    let _ = unsafe { CloseHandle(token) };
    level
}

unsafe fn token_integrity(token: HANDLE) -> Option<u32> {
    let mut needed: u32 = 0;
    let _ = unsafe {
        GetTokenInformation(
            token,
            TokenIntegrityLevel,
            ptr::null_mut(),
            0,
            &raw mut needed,
        )
    };
    if (needed as usize) < size_of::<TOKEN_MANDATORY_LABEL>() || needed > 1024 {
        return None;
    }
    let mut buf = vec![0_u8; needed as usize];
    if unsafe {
        GetTokenInformation(
            token,
            TokenIntegrityLevel,
            buf.as_mut_ptr().cast(),
            needed,
            &raw mut needed,
        )
    } == 0
    {
        return None;
    }
    // SAFETY: The successful token query provides a label and SID backed by buf.
    unsafe {
        let sid = ptr::read_unaligned(buf.as_ptr().cast::<TOKEN_MANDATORY_LABEL>())
            .Label
            .Sid;
        if sid.is_null() {
            return None;
        }
        let count = *GetSidSubAuthorityCount(sid).as_ref()?;
        GetSidSubAuthority(sid, u32::from(count.checked_sub(1)?))
            .as_ref()
            .copied()
    }
}

pub fn reregister_raw_input(hwnd: *mut c_void) -> bool {
    if hwnd.is_null() {
        return false;
    }
    let rid = RAWINPUTDEVICE {
        usUsagePage: 0x01,
        usUsage: 0x02,
        dwFlags: RIDEV_INPUTSINK,
        hwndTarget: hwnd,
    };
    // SAFETY: Registers mouse raw input sink on the hider window after session unlock or init.
    unsafe { RegisterRawInputDevices(&raw const rid, 1, size_of::<RAWINPUTDEVICE>() as u32) != 0 }
}

pub fn hide_hider_window_any_thread(hwnd: *mut c_void) {
    if !hwnd.is_null() {
        // SAFETY: Posts async cursor release + non-blocking hide to avoid GUI/lock ABBA deadlocks.
        unsafe {
            let _ = PostMessageW(hwnd, WM_APP_KVM_RELEASE_HIDER, 0, 0);
            let _ = ShowWindowAsync(hwnd, SW_HIDE_CMD);
        }
    }
}

unsafe fn read_raw_mouse_delta(lparam: isize) -> Option<(i32, i32)> {
    let mut size: u32 = 0;
    let header_size = size_of::<RAWINPUTHEADER>() as u32;
    let hraw = lparam as HRAWINPUT;
    if unsafe { GetRawInputData(hraw, RID_INPUT, ptr::null_mut(), &raw mut size, header_size) } != 0
        || size == 0
        || size as usize > size_of::<RAWINPUT>()
    {
        return None;
    }
    let mut raw: RAWINPUT = unsafe { std::mem::zeroed() };
    let copied = unsafe {
        GetRawInputData(
            hraw,
            RID_INPUT,
            (&raw mut raw).cast::<c_void>(),
            &raw mut size,
            header_size,
        )
    };
    if copied == u32::MAX || raw.header.dwType != RIM_TYPEMOUSE {
        return None;
    }
    let mouse = unsafe { raw.data.mouse };
    if (mouse.usFlags & MOUSE_MOVE_ABSOLUTE) != 0 {
        return None;
    }
    if mouse.lLastX == 0 && mouse.lLastY == 0 {
        return None;
    }
    Some((mouse.lLastX, mouse.lLastY))
}

unsafe extern "system" fn hider_wnd_proc(
    hwnd: *mut c_void,
    msg: u32,
    wparam: usize,
    lparam: isize,
) -> isize {
    use windows_sys::Win32::UI::WindowsAndMessaging::WM_TIMER;
    match msg {
        WM_SETCURSOR_MSG if CURSOR_BEFORE_HIDE.get().is_some() => {
            // SAFETY: Clears cursor while hidden over the hider window.
            unsafe {
                let _ = SetCursor(ptr::null_mut());
            }
            1
        }
        WM_MOUSEACTIVATE_MSG => MA_NOACTIVATE_RET,
        WM_INPUT_MSG => {
            if let Some((dx, dy)) = unsafe { read_raw_mouse_delta(lparam) } {
                crate::kvm_windows::on_raw_mouse_delta(dx, dy);
            }
            unsafe { DefWindowProcW(hwnd, msg, wparam, lparam) }
        }
        WM_APP_KVM_INPUT => {
            crate::kvm_windows::dispatch_next_frame();
            0
        }
        WM_APP_KVM_RELEASE_HIDER => {
            release_hider_on_gui_thread(hwnd);
            0
        }
        WM_APP_KVM_ENGAGE_ANCHOR => {
            crate::kvm_windows::engage_anchor_on_gui_thread(hwnd);
            0
        }
        crate::kvm_windows::WM_DESKTOP_CHANGED => {
            crate::kvm_windows::desktop_changed(true);
            0
        }
        WM_WTSSESSION_CHANGE_MSG => {
            match wparam {
                WTS_SESSION_LOCK_PARAM => crate::kvm_windows::desktop_changed(false),
                WTS_SESSION_UNLOCK_PARAM => crate::kvm_windows::desktop_changed(true),
                _ => {}
            }
            0
        }
        WM_DISPLAYCHANGE_MSG | WM_DPICHANGED_MSG | WM_POWERBROADCAST_MSG => {
            crate::kvm_windows::on_display_or_power_event();
            unsafe { DefWindowProcW(hwnd, msg, wparam, lparam) }
        }
        WM_TIMER => {
            crate::kvm_windows::check_hooks_timer();
            0
        }
        _ => unsafe { DefWindowProcW(hwnd, msg, wparam, lparam) },
    }
}

pub fn create_cursor_hider_window() -> *mut c_void {
    static CLASS_NAME: [u16; 16] = [
        b'A' as u16,
        b'i' as u16,
        b't' as u16,
        b'e' as u16,
        b'r' as u16,
        b'K' as u16,
        b'v' as u16,
        b'm' as u16,
        b'C' as u16,
        b'u' as u16,
        b'r' as u16,
        b'H' as u16,
        b'i' as u16,
        b'd' as u16,
        b'e' as u16,
        0,
    ];
    let wc = RawWndClassExW {
        cb_size: size_of::<RawWndClassExW>() as u32,
        style: 0,
        lpfn_wnd_proc: Some(hider_wnd_proc),
        cb_cls_extra: 0,
        cb_wnd_extra: 0,
        h_instance: ptr::null_mut(),
        h_icon: ptr::null_mut(),
        h_cursor: ptr::null_mut(),
        hbr_background: ptr::null_mut(),
        lpsz_menu_name: ptr::null(),
        lpsz_class_name: CLASS_NAME.as_ptr(),
        h_icon_sm: ptr::null_mut(),
    };
    unsafe {
        let _ = RegisterClassExW(&raw const wc);
        let hwnd = CreateWindowExW(
            WS_EX_TOPMOST_FLAG | WS_EX_TOOLWINDOW_FLAG | WS_EX_LAYERED_FLAG | WS_EX_NOACTIVATE_FLAG,
            CLASS_NAME.as_ptr(),
            CLASS_NAME.as_ptr(),
            WS_POPUP_FLAG,
            0,
            0,
            16,
            16,
            ptr::null_mut(),
            ptr::null_mut(),
            ptr::null_mut(),
            ptr::null_mut(),
        );
        if !hwnd.is_null() {
            let _ = SetLayeredWindowAttributes(hwnd, 0, 1, LWA_ALPHA_FLAG);
            let _ = WTSRegisterSessionNotification(hwnd, NOTIFY_FOR_THIS_SESSION);
        }
        hwnd
    }
}

pub fn engage_hider_on_gui_thread(hwnd: *mut c_void, cx: i32, cy: i32) {
    if hwnd.is_null() {
        return;
    }
    unsafe {
        if CURSOR_BEFORE_HIDE.get().is_none() {
            let mut info: CURSORINFO = std::mem::zeroed();
            info.cbSize = size_of::<CURSORINFO>() as u32;
            let previous = if GetCursorInfo(&raw mut info) == 0 {
                GetCursor()
            } else {
                info.hCursor
            };
            CURSOR_BEFORE_HIDE.set(Some(previous));
        }
        let _ = SetWindowPos(
            hwnd,
            HWND_TOPMOST_PTR,
            cx - 8,
            cy - 8,
            16,
            16,
            SWP_NOACTIVATE_FLAG,
        );
        let _ = ShowWindow(hwnd, SW_SHOWNOACTIVATE_CMD);
        let _ = SetCursor(ptr::null_mut());
    }
}

pub fn release_hider_on_gui_thread(hwnd: *mut c_void) {
    if hwnd.is_null() {
        return;
    }
    if let Some(previous) = CURSOR_BEFORE_HIDE.take() {
        unsafe {
            // Balance our SetCursor(NULL) while we still own the window under the pointer.
            if GetCursor().is_null() {
                if !previous.is_null() {
                    let _ = SetCursor(previous);
                }
                if GetCursor().is_null() {
                    let _ = SetCursor(LoadCursorW(ptr::null_mut(), IDC_ARROW));
                }
            }
            let _ = ShowWindow(hwnd, SW_HIDE_CMD);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn current_process_integrity_can_be_read() {
        // SAFETY: The pseudo handle belongs to this process and must not be closed.
        assert!(unsafe { process_integrity(GetCurrentProcess()) }.is_some());
    }

    use windows_sys::Win32::System::StationsAndDesktops::{
        CloseDesktop, CreateDesktopW, SetThreadDesktop, DESKTOP_CREATEWINDOW, DESKTOP_READOBJECTS,
        DESKTOP_WRITEOBJECTS,
    };
    use windows_sys::Win32::UI::WindowsAndMessaging::{DestroyWindow, IsWindowVisible};

    #[test]
    fn stationary_reentry_restores_the_native_cursor() -> std::io::Result<()> {
        // Exercise User32 without switching the user's input desktop or moving their mouse.
        let name: Vec<u16> = format!("AiterCursorTest-{}\0", std::process::id())
            .encode_utf16()
            .collect();
        unsafe {
            let desktop = CreateDesktopW(
                name.as_ptr(),
                ptr::null(),
                ptr::null(),
                0,
                DESKTOP_CREATEWINDOW | DESKTOP_READOBJECTS | DESKTOP_WRITEOBJECTS,
                ptr::null(),
            );
            if desktop.is_null() {
                return Err(std::io::Error::last_os_error());
            }
            // User32 can create helper windows on the GUI thread. End the thread
            // before closing its desktop instead of trying to rebind a live GUI thread.
            let handle = desktop as usize;
            let result = std::thread::spawn(move || -> std::io::Result<()> {
                if SetThreadDesktop(handle as *mut c_void) == 0 {
                    return Err(std::io::Error::last_os_error());
                }
                assert!(
                    !gui_desktop_has_input(),
                    "inactive desktop must never accept remote input"
                );
                assert!(foreground_input_blocked(true));
                let hwnd = create_cursor_hider_window();
                if hwnd.is_null() {
                    return Err(std::io::Error::last_os_error());
                }
                let arrow = LoadCursorW(ptr::null_mut(), IDC_ARROW);
                assert!(!arrow.is_null());
                SetCursor(arrow);
                for _ in 0..2 {
                    engage_hider_on_gui_thread(hwnd, 8, 540);
                    assert_ne!(IsWindowVisible(hwnd), 0, "hider must be visible");
                    assert!(GetCursor().is_null(), "cursor must be hidden");
                    release_hider_on_gui_thread(hwnd);
                    assert_eq!(IsWindowVisible(hwnd), 0, "hider must be dismissed");
                    assert!(
                        !GetCursor().is_null(),
                        "cursor must return without mouse movement"
                    );
                }
                assert_ne!(DestroyWindow(hwnd), 0);
                Ok(())
            })
            .join();
            let closed = CloseDesktop(desktop);
            result.unwrap_or_else(|err| std::panic::resume_unwind(err))?;
            if closed == 0 {
                return Err(std::io::Error::last_os_error());
            }
        }
        Ok(())
    }
}
