#![allow(
    clippy::cast_possible_truncation,
    clippy::cast_possible_wrap,
    clippy::cast_sign_loss
)]

use std::cell::Cell;
use std::ffi::c_void;
use std::mem::size_of;
use std::ptr;

use windows_sys::Win32::Foundation::POINT;
use windows_sys::Win32::UI::Input::{
    GetRawInputData, RegisterRawInputDevices, HRAWINPUT, MOUSE_MOVE_ABSOLUTE, RAWINPUT,
    RAWINPUTDEVICE, RAWINPUTHEADER, RIDEV_INPUTSINK, RID_INPUT, RIM_TYPEMOUSE,
};
use windows_sys::Win32::UI::WindowsAndMessaging::{
    GetCursor, GetCursorInfo, GetSystemMetrics, LoadCursorW, CURSORINFO, HCURSOR, IDC_ARROW,
    SM_CXSCREEN, SM_CYSCREEN,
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
pub const WM_APP_KVM_INPUT: u32 = 0x8000 + 1;
pub const WM_APP_KVM_RELEASE_HIDER: u32 = 0x8000 + 2;

// Only the GUI thread owns the hider. Some Windows hosts have no physical mouse to refresh it.
thread_local! {
    static CURSOR_BEFORE_HIDE: Cell<Option<HCURSOR>> = const { Cell::new(None) };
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
    unsafe extern "system" fn collect(_: HMONITOR, _: HDC, rect: *mut RECT, data: isize) -> i32 {
        // SAFETY: EnumDisplayMonitors invokes `collect` synchronously with valid RECT and Vec pointer.
        let rect = unsafe { *rect };
        let list = unsafe { &mut *(data as *mut Vec<DisplayRect>) };
        list.push(DisplayRect {
            left: rect.left,
            top: rect.top,
            right: rect.right,
            bottom: rect.bottom,
        });
        1
    }
    let b = desktop_bounds();
    let mut screen = Screen::new(b.width(), b.height(), vec![]);
    // SAFETY: EnumDisplayMonitors receives valid stack pointer to `screen.displays`.
    unsafe {
        let _ = EnumDisplayMonitors(
            ptr::null_mut(),
            ptr::null(),
            Some(collect),
            &raw mut screen.displays as isize,
        );
    }
    let dpi = unsafe {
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
    if dpi > 0 {
        screen.scale_milli = (dpi.saturating_mul(1000) / 96).clamp(100, 16_000);
    }
    if screen.displays.len() <= 1 {
        screen.displays.clear();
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
        GetCurrentProcess, GetCurrentThread, ProcessPowerThrottling, SetPriorityClass,
        SetProcessInformation, SetThreadPriority, HIGH_PRIORITY_CLASS,
        PROCESS_POWER_THROTTLING_CURRENT_VERSION, PROCESS_POWER_THROTTLING_EXECUTION_SPEED,
        PROCESS_POWER_THROTTLING_IGNORE_TIMER_RESOLUTION, PROCESS_POWER_THROTTLING_STATE,
        THREAD_PRIORITY_HIGHEST,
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
    if (mouse.usFlags & MOUSE_MOVE_ABSOLUTE as u16) != 0 {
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
            let rid = RAWINPUTDEVICE {
                usUsagePage: 0x01,
                usUsage: 0x02,
                dwFlags: RIDEV_INPUTSINK,
                hwndTarget: hwnd,
            };
            let _ = RegisterRawInputDevices(&raw const rid, 1, size_of::<RAWINPUTDEVICE>() as u32);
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
    use windows_sys::Win32::System::StationsAndDesktops::{
        CloseDesktop, CreateDesktopW, GetThreadDesktop, SetThreadDesktop, DESKTOP_CREATEWINDOW,
        DESKTOP_READOBJECTS, DESKTOP_WRITEOBJECTS,
    };
    use windows_sys::Win32::System::Threading::GetCurrentThreadId;
    use windows_sys::Win32::UI::WindowsAndMessaging::{DestroyWindow, IsWindowVisible};

    #[test]
    fn stationary_reentry_restores_the_native_cursor() -> std::io::Result<()> {
        // Exercise User32 without switching the user's input desktop or moving their mouse.
        let name: Vec<u16> = format!("AiterCursorTest-{}\0", std::process::id())
            .encode_utf16()
            .collect();
        unsafe {
            let original = GetThreadDesktop(GetCurrentThreadId());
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
            if SetThreadDesktop(desktop) == 0 {
                let error = std::io::Error::last_os_error();
                CloseDesktop(desktop);
                return Err(error);
            }
            let hwnd = create_cursor_hider_window();
            let mut restored = !hwnd.is_null();
            if restored {
                for _ in 0..2 {
                    engage_hider_on_gui_thread(hwnd, 8, 540);
                    restored &= IsWindowVisible(hwnd) != 0 && GetCursor().is_null();
                    release_hider_on_gui_thread(hwnd);
                    restored &= IsWindowVisible(hwnd) == 0 && !GetCursor().is_null();
                }
                DestroyWindow(hwnd);
            }
            let switched_back = SetThreadDesktop(original);
            CloseDesktop(desktop);
            assert!(
                switched_back != 0 && restored,
                "hider must restore the cursor without another mouse event"
            );
        }
        Ok(())
    }
}
