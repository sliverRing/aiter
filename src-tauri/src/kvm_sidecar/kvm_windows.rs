#![allow(
    clippy::cast_possible_truncation,
    clippy::cast_possible_wrap,
    clippy::cast_precision_loss,
    clippy::cast_sign_loss,
    clippy::struct_excessive_bools,
    clippy::too_many_lines
)]

use std::collections::HashSet;
use std::ffi::c_void;
use std::io::BufReader;
use std::mem::size_of;
use std::ptr;
use std::sync::atomic::{AtomicBool, AtomicI64, AtomicPtr, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use windows_sys::Win32::Foundation::{LPARAM, LRESULT, POINT, WPARAM};
use windows_sys::Win32::UI::Input::KeyboardAndMouse::{
    GetAsyncKeyState, SendInput, INPUT, INPUT_0, INPUT_KEYBOARD, INPUT_MOUSE, KEYBDINPUT,
    KEYEVENTF_EXTENDEDKEY, KEYEVENTF_KEYUP, MOUSEEVENTF_ABSOLUTE, MOUSEEVENTF_HWHEEL,
    MOUSEEVENTF_LEFTDOWN, MOUSEEVENTF_LEFTUP, MOUSEEVENTF_MIDDLEDOWN, MOUSEEVENTF_MIDDLEUP,
    MOUSEEVENTF_MOVE, MOUSEEVENTF_RIGHTDOWN, MOUSEEVENTF_RIGHTUP, MOUSEEVENTF_VIRTUALDESK,
    MOUSEEVENTF_WHEEL, MOUSEINPUT, VK_LBUTTON, VK_LWIN, VK_MBUTTON, VK_RBUTTON, VK_RCONTROL,
    VK_RMENU, VK_RWIN,
};
use windows_sys::Win32::UI::WindowsAndMessaging::{
    CallNextHookEx, DispatchMessageW, GetCursorPos, GetMessageW, SetWindowsHookExW,
    TranslateMessage, KBDLLHOOKSTRUCT, LLKHF_EXTENDED, MSG, MSLLHOOKSTRUCT, WH_KEYBOARD_LL,
    WH_MOUSE_LL, WM_KEYDOWN, WM_KEYUP, WM_LBUTTONDOWN, WM_LBUTTONUP, WM_MBUTTONDOWN, WM_MBUTTONUP,
    WM_MOUSEHWHEEL, WM_MOUSEMOVE, WM_MOUSEWHEEL, WM_RBUTTONDOWN, WM_RBUTTONUP, WM_SYSKEYDOWN,
    WM_SYSKEYUP,
};

use aiter_lib::services::peer_link::kvm_pointer::{Capture, Motion, Point, Screen};
use aiter_lib::services::peer_link::kvm_wire::{
    read_sidecar_frame, write_sidecar_frame, KvmControlFrame, KvmEdgeTarget, PointerSample,
    SidecarIpcFrame, HELD_MODIFIERS, MOD_LEFT_ALT, MOD_LEFT_CTRL, MOD_LEFT_SHIFT,
};

use crate::kvm_keymap::{hid_to_win_vk, win_hook_key_to_hid, ModifierKeys};
use crate::kvm_windows_ffi::{
    create_cursor_hider_window, desktop_bounds, engage_hider_on_gui_thread,
    release_hider_on_gui_thread, PostMessageW, WinDesktopBounds, WM_APP_KVM_INPUT,
};

const LLMHF_INJECTED: u32 = 0x01;
const LLKHF_INJECTED: u32 = 0x10;
const SELF_EXTRA_INFO: usize = 0x4149_5452;

struct WinDaemonState {
    targets: Vec<KvmEdgeTarget>,
    cursor_locked: bool,
    active_remote: Option<Capture>,
    master_modifiers: ModifierKeys,
    screen: Screen,
    bounds: WinDesktopBounds,
    slave_pointer: Option<PointerSample>,
    slave_left_down: bool,
    slave_right_down: bool,
    slave_mid_down: bool,
    slave_held_vks: HashSet<u16>,
    cursor_hidden: bool,
}

struct WinGlobals {
    state: Mutex<WinDaemonState>,
    stdout_lock: Mutex<std::io::Stdout>,
    last_hb_ms: AtomicI64,
    last_display_check: AtomicI64,
    stdin_alive: AtomicBool,
    frames: Mutex<std::sync::mpsc::Receiver<SidecarIpcFrame>>,
    hider_hwnd: AtomicPtr<c_void>,
}

static WIN_GLOBALS: OnceLock<WinGlobals> = OnceLock::new();

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_millis() as i64)
}

pub fn dispatch_next_frame() {
    if let Some(g) = WIN_GLOBALS.get() {
        let frame = g.frames.lock().ok().and_then(|rx| rx.try_recv().ok());
        if let Some(frame) = frame {
            handle_stdin_frame(g, frame);
        }
    }
}

fn move_pointer(b: WinDesktopBounds, p: Point) -> bool {
    send_pointer_at(b, p, 0, 0)
}

fn send_pointer_at(b: WinDesktopBounds, p: Point, flags: u32, data: i32) -> bool {
    let units = |pixel: i32, span: i32| {
        i32::try_from(
            ((2 * i64::from(pixel.clamp(0, span - 1)) + 1) * 32768 / i64::from(span)).min(65535),
        )
        .unwrap_or_default()
    };
    let input = INPUT {
        r#type: INPUT_MOUSE,
        Anonymous: INPUT_0 {
            mi: MOUSEINPUT {
                dx: units(p.x, b.width()),
                dy: units(p.y, b.height()),
                mouseData: data as u32,
                dwFlags: MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK | flags,
                time: 0,
                dwExtraInfo: SELF_EXTRA_INFO,
            },
        },
    };
    unsafe { SendInput(1, &raw const input, size_of::<INPUT>() as i32) == 1 }
}
fn emit_frame(g: &WinGlobals, frame: &SidecarIpcFrame) -> bool {
    let sent = g
        .stdout_lock
        .lock()
        .is_ok_and(|mut out| write_sidecar_frame(&mut *out, frame).is_ok());
    if !sent {
        g.stdin_alive.store(false, Ordering::Release);
    }
    sent
}

fn place_entry_pointer(g: &WinGlobals, st: &mut WinDaemonState, point: Point) -> bool {
    if st.active_remote.is_some() || !st.screen.valid() {
        return false;
    }
    // A return at the same height can land inside the previous 16x16 hider.
    release_hider_on_gui_thread(g.hider_hwnd.load(Ordering::Relaxed));
    st.cursor_hidden = false;
    move_pointer(st.bounds, st.screen.clamp(point))
}

fn restore_capture(g: &WinGlobals, st: &mut WinDaemonState) -> bool {
    let capture = st.active_remote.take();
    st.cursor_hidden = false;
    release_hider_on_gui_thread(g.hider_hwnd.load(Ordering::Relaxed));
    if let Some(capture) = &capture {
        move_pointer(st.bounds, st.screen.clamp(capture.entry));
    }
    capture.is_some()
}

fn release_held_vks(st: &mut WinDaemonState) {
    if st.slave_left_down {
        st.slave_left_down = false;
        send_mouse_flag(MOUSEEVENTF_LEFTUP, 0);
    }
    if st.slave_right_down {
        st.slave_right_down = false;
        send_mouse_flag(MOUSEEVENTF_RIGHTUP, 0);
    }
    if st.slave_mid_down {
        st.slave_mid_down = false;
        send_mouse_flag(MOUSEEVENTF_MIDDLEUP, 0);
    }
    for vk in st.slave_held_vks.drain() {
        send_vk_input(vk, false);
    }
}

fn reject_slave_capture(g: &WinGlobals, st: &mut WinDaemonState, capture: u64) {
    st.slave_pointer = None;
    release_held_vks(st);
    emit_frame(
        g,
        &SidecarIpcFrame::Control(KvmControlFrame::CaptureRejected { capture }),
    );
}

fn send_vk_input(vk: u16, down: bool) {
    let mut flags = if down { 0 } else { KEYEVENTF_KEYUP };
    if matches!(vk, VK_RCONTROL | VK_RMENU | VK_LWIN | VK_RWIN) {
        flags |= KEYEVENTF_EXTENDEDKEY;
    }
    let inp = INPUT {
        r#type: INPUT_KEYBOARD,
        Anonymous: INPUT_0 {
            ki: KEYBDINPUT {
                wVk: vk,
                wScan: 0,
                dwFlags: flags,
                time: 0,
                dwExtraInfo: SELF_EXTRA_INFO,
            },
        },
    };
    unsafe {
        let _ = SendInput(1, &raw const inp, size_of::<INPUT>() as i32);
    }
}

fn send_mouse_flag(flags: u32, mouse_data: i32) {
    let inp = INPUT {
        r#type: INPUT_MOUSE,
        Anonymous: INPUT_0 {
            mi: MOUSEINPUT {
                dx: 0,
                dy: 0,
                mouseData: mouse_data as u32,
                dwFlags: flags,
                time: 0,
                dwExtraInfo: SELF_EXTRA_INFO,
            },
        },
    };
    unsafe {
        let _ = SendInput(1, &raw const inp, size_of::<INPUT>() as i32);
    }
}

pub fn run_daemon() {
    let (bounds, screen) = crate::kvm_windows_ffi::screen_layout();
    let hider_hwnd = create_cursor_hider_window();
    if hider_hwnd.is_null() {
        return;
    }
    let (tx, rx) = std::sync::mpsc::sync_channel(256);
    let globals = WIN_GLOBALS.get_or_init(|| WinGlobals {
        state: Mutex::new(WinDaemonState {
            targets: Vec::new(),
            cursor_locked: false,
            active_remote: None,
            master_modifiers: ModifierKeys::default(),
            screen: screen.clone(),
            bounds,
            slave_pointer: None,
            slave_left_down: false,
            slave_right_down: false,
            slave_mid_down: false,
            slave_held_vks: HashSet::new(),
            cursor_hidden: false,
        }),
        stdout_lock: Mutex::new(std::io::stdout()),
        last_hb_ms: AtomicI64::new(now_ms()),
        last_display_check: AtomicI64::new(now_ms()),
        stdin_alive: AtomicBool::new(true),
        frames: Mutex::new(rx),
        hider_hwnd: AtomicPtr::new(hider_hwnd),
    });

    emit_frame(
        globals,
        &SidecarIpcFrame::Control(KvmControlFrame::LocalScreenInfo {
            screen,
            accessibility_granted: true,
        }),
    );

    std::thread::spawn(|| loop {
        std::thread::sleep(Duration::from_millis(200));
        let Some(g) = WIN_GLOBALS.get() else { continue };
        let hb_expired = now_ms().saturating_sub(g.last_hb_ms.load(Ordering::Relaxed)) > 900;
        if !g.stdin_alive.load(Ordering::Relaxed) || hb_expired {
            if let Ok(mut st) = g.state.lock() {
                release_held_vks(&mut st);
            }
            std::process::exit(0);
        }
    });

    std::thread::spawn(move || {
        let mut reader = BufReader::new(std::io::stdin());
        while let Ok(frame) = read_sidecar_frame(&mut reader) {
            if tx.send(frame).is_err()
                || unsafe {
                    PostMessageW(
                        globals.hider_hwnd.load(Ordering::Relaxed),
                        WM_APP_KVM_INPUT,
                        0,
                        0,
                    )
                } == 0
            {
                break;
            }
        }
        if let Some(g) = WIN_GLOBALS.get() {
            g.stdin_alive.store(false, Ordering::SeqCst);
            if let Ok(mut st) = g.state.lock() {
                release_held_vks(&mut st);
            }
        }
        std::process::exit(0);
    });

    unsafe {
        let _m_hook = SetWindowsHookExW(WH_MOUSE_LL, Some(mouse_ll_proc), ptr::null_mut(), 0);
        let _k_hook = SetWindowsHookExW(WH_KEYBOARD_LL, Some(keyboard_ll_proc), ptr::null_mut(), 0);
        let mut msg: MSG = std::mem::zeroed();
        while GetMessageW(&raw mut msg, ptr::null_mut(), 0, 0) > 0 {
            let _ = TranslateMessage(&raw const msg);
            let _ = DispatchMessageW(&raw const msg);
        }
    }
}

fn handle_stdin_frame(g: &WinGlobals, frame: SidecarIpcFrame) {
    match frame {
        SidecarIpcFrame::Control(KvmControlFrame::Heartbeat) => {
            let now = now_ms();
            g.last_hb_ms.store(now, Ordering::Relaxed);
            if now.saturating_sub(g.last_display_check.load(Ordering::Relaxed)) >= 1000 {
                g.last_display_check.store(now, Ordering::Relaxed);
                let (bounds, mut actual) = crate::kvm_windows_ffi::screen_layout();
                if let Ok(mut st) = g.state.lock() {
                    actual.corners.clone_from(&st.screen.corners);
                    if actual.valid() && (actual != st.screen || bounds != st.bounds) {
                        st.screen = actual.clone();
                        st.bounds = bounds;
                        if st.active_remote.is_some() {
                            restore_capture(g, &mut st);
                            emit_frame(
                                g,
                                &SidecarIpcFrame::Control(KvmControlFrame::ScreenLeave {
                                    returned_capture: None,
                                }),
                            );
                        }
                        emit_frame(
                            g,
                            &SidecarIpcFrame::Control(KvmControlFrame::LocalScreenInfo {
                                screen: actual,
                                accessibility_granted: true,
                            }),
                        );
                    }
                }
            }
        }
        SidecarIpcFrame::Control(KvmControlFrame::ConfigureMaster {
            targets,
            cursor_locked,
            corners,
        }) => {
            if let Ok(mut st) = g.state.lock() {
                st.screen.corners = corners;
                if st
                    .active_remote
                    .as_ref()
                    .is_some_and(|c| cursor_locked || !c.still_configured(&targets, &st.screen))
                {
                    restore_capture(g, &mut st);
                    emit_frame(
                        g,
                        &SidecarIpcFrame::Control(KvmControlFrame::ScreenLeave {
                            returned_capture: None,
                        }),
                    );
                }
                st.targets = targets;
                st.cursor_locked = cursor_locked;
            }
        }
        SidecarIpcFrame::Control(KvmControlFrame::ForceReleaseMaster) => {
            if let Ok(mut st) = g.state.lock() {
                restore_capture(g, &mut st);
            }
        }
        SidecarIpcFrame::Control(KvmControlFrame::CaptureRejected { capture }) => {
            if let Ok(mut st) = g.state.lock() {
                if st
                    .active_remote
                    .as_ref()
                    .is_some_and(|c| c.sample().capture == capture)
                {
                    restore_capture(g, &mut st);
                }
            }
        }
        SidecarIpcFrame::Control(KvmControlFrame::ScreenEnter {
            pointer, modifiers, ..
        }) => {
            if let Ok(mut st) = g.state.lock() {
                if !place_entry_pointer(g, &mut st, pointer.point) {
                    emit_frame(
                        g,
                        &SidecarIpcFrame::Control(KvmControlFrame::CaptureRejected {
                            capture: pointer.capture,
                        }),
                    );
                    return;
                }
                release_held_vks(&mut st);
                for (flag, hid) in HELD_MODIFIERS {
                    if modifiers & flag != 0 {
                        if let Some(vk) = hid_to_win_vk(hid) {
                            send_vk_input(vk, true);
                            st.slave_held_vks.insert(vk);
                        }
                    }
                }
                st.slave_pointer = Some(pointer);
            }
        }
        SidecarIpcFrame::Control(KvmControlFrame::ScreenLeave { .. }) => {
            if let Ok(mut st) = g.state.lock() {
                if st.slave_pointer.take().is_none() {
                    return;
                }
                release_held_vks(&mut st);
                st.cursor_hidden = true;
            }
            let mut at = POINT { x: 0, y: 0 };
            if unsafe { GetCursorPos(&raw mut at) } != 0 {
                engage_hider_on_gui_thread(g.hider_hwnd.load(Ordering::Relaxed), at.x, at.y);
            }
        }
        SidecarIpcFrame::Control(KvmControlFrame::ReleaseAllKeys) => {
            if let Ok(mut st) = g.state.lock() {
                release_held_vks(&mut st);
            }
        }
        SidecarIpcFrame::Control(KvmControlFrame::MouseButton {
            button,
            down,
            pointer,
            ..
        }) => {
            let Ok(mut st) = g.state.lock() else {
                return;
            };
            let Some(action) = pointer.action_at(&mut st.slave_pointer) else {
                return;
            };
            let flag = match (button, down) {
                (0, true) => MOUSEEVENTF_LEFTDOWN,
                (0, false) => MOUSEEVENTF_LEFTUP,
                (1, true) => MOUSEEVENTF_RIGHTDOWN,
                (1, false) => MOUSEEVENTF_RIGHTUP,
                (_, true) => MOUSEEVENTF_MIDDLEDOWN,
                (_, false) => MOUSEEVENTF_MIDDLEUP,
            };
            if !send_pointer_at(st.bounds, st.screen.clamp(action.at), flag, 0) {
                reject_slave_capture(g, &mut st, pointer.capture);
                return;
            }
            match button {
                0 => st.slave_left_down = down,
                1 => st.slave_right_down = down,
                _ => st.slave_mid_down = down,
            }
            if action
                .restore
                .is_some_and(|p| !move_pointer(st.bounds, st.screen.clamp(p)))
            {
                reject_slave_capture(g, &mut st, pointer.capture);
            }
        }
        SidecarIpcFrame::Control(KvmControlFrame::KeyHid {
            hid_usage, down, ..
        }) => {
            let Some(vk) = hid_to_win_vk(hid_usage) else {
                return;
            };
            if let Ok(mut st) = g.state.lock() {
                if st.slave_pointer.is_none() {
                    return;
                }
                if down {
                    st.slave_held_vks.insert(vk);
                } else {
                    st.slave_held_vks.remove(&vk);
                }
            }
            send_vk_input(vk, down);
        }
        SidecarIpcFrame::Datagram { pointer, .. }
        | SidecarIpcFrame::Control(KvmControlFrame::Pointer { pointer }) => {
            if let Ok(mut st) = g.state.lock() {
                if !st
                    .slave_pointer
                    .is_some_and(|last| pointer.is_newer_than(last))
                {
                    return;
                }
                if move_pointer(st.bounds, st.screen.clamp(pointer.point)) {
                    st.slave_pointer = Some(pointer);
                } else {
                    reject_slave_capture(g, &mut st, pointer.capture);
                }
            }
        }
        SidecarIpcFrame::Control(KvmControlFrame::Wheel {
            pointer, dx, dy, ..
        }) => {
            if let Ok(mut st) = g.state.lock() {
                let Some(action) = pointer.action_at(&mut st.slave_pointer) else {
                    return;
                };
                let at = st.screen.clamp(action.at);
                let applied = (dy == 0
                    || send_pointer_at(st.bounds, at, MOUSEEVENTF_WHEEL, i32::from(dy) * 10))
                    && (dx == 0
                        || send_pointer_at(st.bounds, at, MOUSEEVENTF_HWHEEL, i32::from(dx) * 10))
                    && action
                        .restore
                        .is_none_or(|p| move_pointer(st.bounds, st.screen.clamp(p)));
                if !applied {
                    reject_slave_capture(g, &mut st, pointer.capture);
                }
            }
        }
        SidecarIpcFrame::Control(_) => {}
    }
}

unsafe extern "system" fn mouse_ll_proc(code: i32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
    if code < 0 || lparam == 0 {
        return unsafe { CallNextHookEx(ptr::null_mut(), code, wparam, lparam) };
    }
    let info = unsafe { &*(lparam as *const MSLLHOOKSTRUCT) };
    if (info.flags & LLMHF_INJECTED) != 0 || info.dwExtraInfo == SELF_EXTRA_INFO {
        return unsafe { CallNextHookEx(ptr::null_mut(), code, wparam, lparam) };
    }
    let Some(g) = WIN_GLOBALS.get() else {
        return unsafe { CallNextHookEx(ptr::null_mut(), code, wparam, lparam) };
    };
    let msg = wparam as u32;
    let Ok(mut st) = g.state.lock() else {
        return unsafe { CallNextHookEx(ptr::null_mut(), code, wparam, lparam) };
    };

    let mods = st.master_modifiers.flags();
    let mut cur = POINT { x: 0, y: 0 };
    if unsafe { GetCursorPos(&raw mut cur) } == 0 {
        drop(st);
        return unsafe { CallNextHookEx(ptr::null_mut(), code, wparam, lparam) };
    }
    let delta = Point::new(
        info.pt.x.saturating_sub(cur.x),
        info.pt.y.saturating_sub(cur.y),
    );
    if let Some(capture) = st.active_remote.as_mut() {
        if msg == WM_MOUSEMOVE {
            if delta != Point::default() {
                match capture.advance(delta) {
                    Motion::Remote(pointer) => {
                        let target_node_id = capture.target.clone();
                        drop(st);
                        emit_frame(
                            g,
                            &SidecarIpcFrame::Datagram {
                                target_node_id,
                                pointer,
                            },
                        );
                    }
                    Motion::Local(point) => {
                        let returned_capture = Some(capture.sample().capture);
                        st.active_remote = None;
                        st.cursor_hidden = false;
                        drop(st);
                        release_hider_on_gui_thread(g.hider_hwnd.load(Ordering::Relaxed));
                        move_pointer(desktop_bounds(), point);
                        emit_frame(
                            g,
                            &SidecarIpcFrame::Control(KvmControlFrame::ScreenLeave {
                                returned_capture,
                            }),
                        );
                    }
                }
            }
            return 1;
        }
        let pointer = capture.sample();
        let button = match msg {
            WM_LBUTTONDOWN | WM_LBUTTONUP => Some((0, msg == WM_LBUTTONDOWN)),
            WM_RBUTTONDOWN | WM_RBUTTONUP => Some((1, msg == WM_RBUTTONDOWN)),
            WM_MBUTTONDOWN | WM_MBUTTONUP => Some((2, msg == WM_MBUTTONDOWN)),
            _ => None,
        };
        if let Some((button, down)) = button {
            capture.button(button, down);
            drop(st);
            emit_frame(
                g,
                &SidecarIpcFrame::Control(KvmControlFrame::MouseButton {
                    button,
                    down,
                    pointer,
                    modifiers: mods,
                }),
            );
            return 1;
        }
        drop(st);
        match msg {
            WM_MOUSEWHEEL | WM_MOUSEHWHEEL => {
                let delta = ((info.mouseData >> 16) as i16) / 10;
                let (dx, dy) = if msg == WM_MOUSEWHEEL {
                    (0, delta)
                } else {
                    (delta, 0)
                };
                emit_frame(
                    g,
                    &SidecarIpcFrame::Control(KvmControlFrame::Wheel {
                        pointer,
                        dx,
                        dy,
                        pixel: false,
                    }),
                );
            }
            _ => {}
        }
        return 1;
    }

    if st.slave_pointer.is_none() && st.cursor_hidden {
        st.cursor_hidden = false;
        release_hider_on_gui_thread(g.hider_hwnd.load(Ordering::Relaxed));
    }
    if st.slave_pointer.is_none()
        && !st.cursor_locked
        && !st.targets.is_empty()
        && msg == WM_MOUSEMOVE
        && [VK_LBUTTON, VK_RBUTTON, VK_MBUTTON]
            .iter()
            .all(|key| unsafe { GetAsyncKeyState(i32::from(*key)) } >= 0)
    {
        let b = st.bounds;
        let at = Point::new(info.pt.x - b.min_x, info.pt.y - b.min_y);
        let previous = Point::new(cur.x - b.min_x, cur.y - b.min_y);
        if let Some(capture) = st
            .targets
            .iter()
            .find_map(|t| Capture::enter(&st.screen, t, at, delta, Some(previous)))
        {
            let held = ModifierKeys::from_pressed(|hid| {
                hid_to_win_vk(hid).is_some_and(|vk| unsafe { GetAsyncKeyState(i32::from(vk)) < 0 })
            });
            let mut entry = held.entry_frames(capture.target.clone(), capture.sample(), 0);
            st.master_modifiers = held;
            let anchor = crate::kvm_windows_ffi::capture_anchor(info.pt, b);
            st.cursor_hidden = true;
            st.active_remote = Some(capture);
            drop(st);
            let hwnd = g.hider_hwnd.load(Ordering::Relaxed);
            engage_hider_on_gui_thread(hwnd, anchor.x, anchor.y);
            if !move_pointer(b, Point::new(anchor.x - b.min_x, anchor.y - b.min_y)) {
                if let Ok(mut st) = g.state.lock() {
                    st.active_remote = None;
                    st.cursor_hidden = false;
                }
                release_hider_on_gui_thread(hwnd);
                return unsafe { CallNextHookEx(ptr::null_mut(), code, wparam, lparam) };
            }
            if entry.all(|frame| emit_frame(g, &SidecarIpcFrame::Control(frame))) {
                return 1;
            }
            if let Ok(mut st) = g.state.lock() {
                restore_capture(g, &mut st);
            }
            return unsafe { CallNextHookEx(ptr::null_mut(), code, wparam, lparam) };
        }
    }
    drop(st);

    unsafe { CallNextHookEx(ptr::null_mut(), code, wparam, lparam) }
}

unsafe extern "system" fn keyboard_ll_proc(code: i32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
    if code < 0 || lparam == 0 {
        return unsafe { CallNextHookEx(ptr::null_mut(), code, wparam, lparam) };
    }
    let info = unsafe { &*(lparam as *const KBDLLHOOKSTRUCT) };
    if (info.flags & LLKHF_INJECTED) != 0 || info.dwExtraInfo == SELF_EXTRA_INFO {
        return unsafe { CallNextHookEx(ptr::null_mut(), code, wparam, lparam) };
    }
    let Some(g) = WIN_GLOBALS.get() else {
        return unsafe { CallNextHookEx(ptr::null_mut(), code, wparam, lparam) };
    };
    let msg = wparam as u32;
    let down = msg == WM_KEYDOWN || msg == WM_SYSKEYDOWN;
    let up = msg == WM_KEYUP || msg == WM_SYSKEYUP;
    let vk = info.vkCode as u16;
    let Ok(mut st) = g.state.lock() else {
        return unsafe { CallNextHookEx(ptr::null_mut(), code, wparam, lparam) };
    };
    if st.active_remote.is_none() {
        drop(st);
        return unsafe { CallNextHookEx(ptr::null_mut(), code, wparam, lparam) };
    }
    let hid = win_hook_key_to_hid(vk, info.scanCode, info.flags & LLKHF_EXTENDED != 0);
    if let Some(hid) = hid.filter(|_| down || up) {
        // A low-level hook runs before Windows updates its asynchronous key state.
        st.master_modifiers.set(hid, down);
    }
    let mods = st.master_modifiers.flags();

    // Line 1 Hardware Escape Chord on Windows: Ctrl + Alt + Shift + Esc (0x1B)
    if down
        && vk == 0x1B
        && (mods & MOD_LEFT_CTRL) != 0
        && (mods & MOD_LEFT_ALT) != 0
        && (mods & MOD_LEFT_SHIFT) != 0
    {
        restore_capture(g, &mut st);
        drop(st);
        emit_frame(
            g,
            &SidecarIpcFrame::Control(KvmControlFrame::EscapeTriggered),
        );
        return 1;
    }

    drop(st);
    if let Some(hid_usage) = hid.filter(|_| down || up) {
        emit_frame(
            g,
            &SidecarIpcFrame::Control(KvmControlFrame::KeyHid {
                hid_usage,
                down,
                modifiers: mods,
            }),
        );
    }
    1
}
