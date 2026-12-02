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
use std::sync::atomic::{AtomicBool, AtomicI32, AtomicI64, AtomicPtr, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

#[path = "kvm_windows_hooks.rs"]
mod hooks;
use hooks::{keyboard_ll_proc, mouse_ll_proc};

use windows_sys::Win32::Foundation::POINT;
use windows_sys::Win32::UI::Input::KeyboardAndMouse::{
    GetKeyState, SendInput, INPUT, INPUT_0, INPUT_KEYBOARD, INPUT_MOUSE, KEYBDINPUT,
    KEYEVENTF_EXTENDEDKEY, KEYEVENTF_KEYUP, KEYEVENTF_SCANCODE, MOUSEEVENTF_ABSOLUTE,
    MOUSEEVENTF_HWHEEL, MOUSEEVENTF_LEFTDOWN, MOUSEEVENTF_LEFTUP, MOUSEEVENTF_MIDDLEDOWN,
    MOUSEEVENTF_MIDDLEUP, MOUSEEVENTF_MOVE, MOUSEEVENTF_RIGHTDOWN, MOUSEEVENTF_RIGHTUP,
    MOUSEEVENTF_VIRTUALDESK, MOUSEEVENTF_WHEEL, MOUSEINPUT, VK_CAPITAL,
};
use windows_sys::Win32::UI::WindowsAndMessaging::{
    DispatchMessageW, GetCursorPos, GetMessageW, SetTimer, SetWindowsHookExW, TranslateMessage,
    UnhookWindowsHookEx, MSG, WH_KEYBOARD_LL, WH_MOUSE_LL,
};

use aiter_lib::contracts::KvmCaptureIssue;
use aiter_lib::services::peer_link::kvm_pointer::{Capture, EdgeDwell, Point, Screen};
use aiter_lib::services::peer_link::kvm_wire::{
    queue_sidecar_frame, read_sidecar_frame, write_sidecar_frame_buf, KvmControlFrame,
    KvmEdgeTarget, PointerSample, SidecarIpcFrame, SidecarOutbox, CONTROL_QUEUE_CAPACITY,
    HELD_MODIFIERS, MOD_CAPS_LOCK,
};

use crate::kvm_keymap::{hid_to_win_key_spec, ModifierKeys};
use crate::kvm_windows_ffi::{
    create_cursor_hider_window, desktop_bounds, disable_eco_qos_and_boost_hook_thread,
    engage_hider_on_gui_thread, hide_hider_window_any_thread, release_hider_on_gui_thread,
    PostMessageW, WinDesktopBounds, WM_APP_KVM_INPUT,
};

const LLMHF_INJECTED: u32 = 0x01;
const LLKHF_INJECTED: u32 = 0x10;
const SELF_EXTRA_INFO: usize = 0x4149_5452;
const OUTBOUND_MOTION_COALESCE: Duration = Duration::from_millis(4);
const HOOK_CHECK_TIMER_ID: usize = 1;
const HOOK_CHECK_INTERVAL_MS: u32 = 2000;

struct WinDaemonState {
    targets: Vec<KvmEdgeTarget>,
    cursor_locked: bool,
    active_remote: Option<Capture>,
    capture_anchor: Option<POINT>,
    master_modifiers: ModifierKeys,
    edge_dwell: EdgeDwell,
    local_held_hids: HashSet<u16>,
    pre_entry_held_hids: HashSet<u16>,
    caps_key_down: bool,
    screen: Screen,
    bounds: WinDesktopBounds,
    slave_pointer: Option<PointerSample>,
    slave_left_down: bool,
    slave_right_down: bool,
    slave_mid_down: bool,
    slave_held_hids: HashSet<u16>,
    cursor_hidden: bool,
}

struct WinGlobals {
    state: Mutex<WinDaemonState>,
    outbox: Arc<SidecarOutbox>,
    inbox: Arc<SidecarOutbox>,
    last_hb_ms: AtomicI64,
    last_display_check: AtomicI64,
    last_mouse_hook_ms: AtomicI64,
    raw_delta_x: AtomicI32,
    raw_delta_y: AtomicI32,
    raw_delta_ms: AtomicI64,
    caps_lock_on: AtomicBool,
    stdin_alive: AtomicBool,
    hook_issue_active: AtomicBool,
    mouse_hook: AtomicPtr<c_void>,
    key_hook: AtomicPtr<c_void>,
    hider_hwnd: AtomicPtr<c_void>,
}

static WIN_GLOBALS: OnceLock<WinGlobals> = OnceLock::new();

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_millis() as i64)
}

pub fn on_raw_mouse_delta(dx: i32, dy: i32) {
    if let Some(g) = WIN_GLOBALS.get() {
        g.raw_delta_x.fetch_add(dx, Ordering::AcqRel);
        g.raw_delta_y.fetch_add(dy, Ordering::AcqRel);
        let now = now_ms();
        g.raw_delta_ms.store(now, Ordering::Release);
        if now.saturating_sub(g.last_mouse_hook_ms.load(Ordering::Relaxed)) > 12 {
            hooks::try_raw_edge_entry(g);
        }
    }
}

pub fn dispatch_next_frame() {
    if let Some(g) = WIN_GLOBALS.get() {
        while let Some(item) = g.inbox.try_pop() {
            handle_stdin_frame(g, SidecarIpcFrame::from(item));
        }
    }
}

pub fn check_hooks_timer() {
    if let Some(g) = WIN_GLOBALS.get() {
        ensure_hooks_installed(g);
    }
}

fn ensure_hooks_installed(g: &WinGlobals) {
    // Reinstall hooks if an initial SetWindowsHookExW failed or if the mouse hook appears lost
    // while capturing (cursor drifted away from screen center without any hook callback).
    let mut mouse = g.mouse_hook.load(Ordering::Acquire);
    let mut key = g.key_hook.load(Ordering::Acquire);
    let should_reinstall_mouse = if !mouse.is_null() {
        if let Ok(st) = g.state.try_lock() {
            if let Some(anchor) = st.capture_anchor.filter(|_| {
                st.active_remote.is_some()
                    && now_ms().saturating_sub(g.last_mouse_hook_ms.load(Ordering::Relaxed)) > 500
            }) {
                let mut cur = POINT { x: 0, y: 0 };
                // SAFETY: GetCursorPos reads current desktop cursor position.
                let has_cursor = unsafe { GetCursorPos(&raw mut cur) != 0 };
                has_cursor && (cur.x.abs_diff(anchor.x) > 32 || cur.y.abs_diff(anchor.y) > 32)
            } else {
                false
            }
        } else {
            false
        }
    } else {
        false
    };

    if should_reinstall_mouse {
        // SAFETY: Unhooks the previously installed low-level mouse hook on the GUI thread.
        unsafe {
            let _ = UnhookWindowsHookEx(mouse);
        }
        mouse = ptr::null_mut();
        g.mouse_hook.store(ptr::null_mut(), Ordering::Release);
    }
    if mouse.is_null() {
        // SAFETY: Installs WH_MOUSE_LL on the GUI thread message loop.
        mouse = unsafe { SetWindowsHookExW(WH_MOUSE_LL, Some(mouse_ll_proc), ptr::null_mut(), 0) };
        g.mouse_hook.store(mouse, Ordering::Release);
    }
    if key.is_null() {
        // SAFETY: Installs WH_KEYBOARD_LL on the GUI thread message loop.
        key = unsafe {
            SetWindowsHookExW(WH_KEYBOARD_LL, Some(keyboard_ll_proc), ptr::null_mut(), 0)
        };
        g.key_hook.store(key, Ordering::Release);
    }

    let unavailable = mouse.is_null() || key.is_null();
    if should_reinstall_mouse || unavailable {
        let detached = g.state.lock().ok().and_then(|mut st| {
            let capture_id = st.active_remote.as_ref().map(|c| c.sample().capture)?;
            let target = take_restore_capture(&mut st);
            Some((capture_id, target))
        });
        if let Some((capture_id, target)) = detached {
            apply_restore_capture(g, target, true);
            emit_frame(
                g,
                SidecarIpcFrame::Control(KvmControlFrame::ScreenLeave {
                    returned_capture: Some(capture_id),
                }),
            );
        }
    }
    let prev = g.hook_issue_active.swap(unavailable, Ordering::AcqRel);
    if unavailable != prev {
        emit_frame(
            g,
            SidecarIpcFrame::Control(KvmControlFrame::CaptureIssue {
                issue: unavailable.then_some(KvmCaptureIssue::InputHookUnavailable),
            }),
        );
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
fn emit_frame(g: &WinGlobals, frame: SidecarIpcFrame) -> bool {
    let queued = queue_sidecar_frame(&g.outbox, frame);
    if !queued && g.outbox.is_closed() {
        g.stdin_alive.store(false, Ordering::Release);
    }
    queued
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

fn take_restore_capture(st: &mut WinDaemonState) -> Option<(WinDesktopBounds, Point)> {
    st.local_held_hids.extend(st.pre_entry_held_hids.drain());
    let capture = st.active_remote.take();
    st.capture_anchor = None;
    st.cursor_hidden = false;
    capture.map(|c| (st.bounds, st.screen.clamp(c.entry)))
}

fn apply_restore_capture(
    g: &WinGlobals,
    target: Option<(WinDesktopBounds, Point)>,
    on_gui_thread: bool,
) {
    let hwnd = g.hider_hwnd.load(Ordering::Relaxed);
    if on_gui_thread {
        release_hider_on_gui_thread(hwnd);
    } else {
        hide_hider_window_any_thread(hwnd);
    }
    if let Some((bounds, point)) = target {
        move_pointer(bounds, point);
    }
}

fn take_held_inputs(st: &mut WinDaemonState) -> (bool, bool, bool, Vec<u16>) {
    let left = std::mem::take(&mut st.slave_left_down);
    let right = std::mem::take(&mut st.slave_right_down);
    let mid = std::mem::take(&mut st.slave_mid_down);
    let hids: Vec<u16> = st.slave_held_hids.drain().collect();
    (left, right, mid, hids)
}

fn flush_released_inputs((left, right, mid, hids): (bool, bool, bool, Vec<u16>)) {
    if left {
        send_mouse_flag(MOUSEEVENTF_LEFTUP, 0);
    }
    if right {
        send_mouse_flag(MOUSEEVENTF_RIGHTUP, 0);
    }
    if mid {
        send_mouse_flag(MOUSEEVENTF_MIDDLEUP, 0);
    }
    for hid in hids {
        send_hid_input(hid, false);
    }
}

fn release_held_inputs(st: &mut WinDaemonState) {
    flush_released_inputs(take_held_inputs(st));
}

fn reject_slave_capture(g: &WinGlobals, st: &mut WinDaemonState, capture: u64) {
    st.slave_pointer = None;
    release_held_inputs(st);
    emit_frame(
        g,
        SidecarIpcFrame::Control(KvmControlFrame::CaptureRejected { capture }),
    );
}

fn send_hid_input(hid_usage: u16, down: bool) -> bool {
    let Some(spec) = hid_to_win_key_spec(hid_usage) else {
        return true;
    };
    let mut flags = if down { 0 } else { KEYEVENTF_KEYUP };
    if spec.extended {
        flags |= KEYEVENTF_EXTENDEDKEY;
    }
    let w_vk = if spec.use_scancode {
        flags |= KEYEVENTF_SCANCODE;
        0
    } else {
        spec.vk
    };
    let inp = INPUT {
        r#type: INPUT_KEYBOARD,
        Anonymous: INPUT_0 {
            ki: KEYBDINPUT {
                wVk: w_vk,
                wScan: spec.scan,
                dwFlags: flags,
                time: 0,
                dwExtraInfo: SELF_EXTRA_INFO,
            },
        },
    };
    // SAFETY: Passes a single stack-allocated INPUT struct of exact size to SendInput.
    unsafe { SendInput(1, &raw const inp, size_of::<INPUT>() as i32) == 1 }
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
    disable_eco_qos_and_boost_hook_thread();
    let (bounds, screen) = crate::kvm_windows_ffi::screen_layout();
    let hider_hwnd = create_cursor_hider_window();
    if hider_hwnd.is_null() {
        return;
    }
    let outbox = Arc::new(SidecarOutbox::new(
        CONTROL_QUEUE_CAPACITY,
        OUTBOUND_MOTION_COALESCE,
    ));
    let inbox = Arc::new(SidecarOutbox::new(CONTROL_QUEUE_CAPACITY, Duration::ZERO));
    let initial_caps = (unsafe { GetKeyState(i32::from(VK_CAPITAL)) } & 1) != 0;
    let globals = WIN_GLOBALS.get_or_init(|| WinGlobals {
        state: Mutex::new(WinDaemonState {
            targets: Vec::new(),
            cursor_locked: false,
            active_remote: None,
            capture_anchor: None,
            master_modifiers: ModifierKeys::default(),
            edge_dwell: EdgeDwell::default(),
            local_held_hids: HashSet::new(),
            pre_entry_held_hids: HashSet::new(),
            caps_key_down: false,
            screen: screen.clone(),
            bounds,
            slave_pointer: None,
            slave_left_down: false,
            slave_right_down: false,
            slave_mid_down: false,
            slave_held_hids: HashSet::new(),
            cursor_hidden: false,
        }),
        outbox,
        inbox,
        last_hb_ms: AtomicI64::new(now_ms()),
        last_display_check: AtomicI64::new(now_ms()),
        last_mouse_hook_ms: AtomicI64::new(now_ms()),
        raw_delta_x: AtomicI32::new(0),
        raw_delta_y: AtomicI32::new(0),
        raw_delta_ms: AtomicI64::new(0),
        caps_lock_on: AtomicBool::new(initial_caps),
        stdin_alive: AtomicBool::new(true),
        hook_issue_active: AtomicBool::new(false),
        mouse_hook: AtomicPtr::new(ptr::null_mut()),
        key_hook: AtomicPtr::new(ptr::null_mut()),
        hider_hwnd: AtomicPtr::new(hider_hwnd),
    });

    // Dedicated stdout writer thread: hook callbacks never block on pipe I/O.
    let writer_outbox = Arc::clone(&globals.outbox);
    let _ = std::thread::Builder::new()
        .name("aiter-kvm-stdout".into())
        .spawn(move || {
            let stdout = std::io::stdout();
            let mut out = stdout.lock();
            let mut buf = Vec::with_capacity(64);
            while let Some(item) = writer_outbox.pop() {
                let frame = SidecarIpcFrame::from(item);
                if write_sidecar_frame_buf(&mut out, &frame, &mut buf).is_err() {
                    break;
                }
            }
            writer_outbox.close();
            if let Some(g) = WIN_GLOBALS.get() {
                g.stdin_alive.store(false, Ordering::Release);
            }
        });

    emit_frame(
        globals,
        SidecarIpcFrame::Control(KvmControlFrame::LocalScreenInfo {
            screen,
            accessibility_granted: true,
        }),
    );

    std::thread::spawn(|| loop {
        std::thread::sleep(Duration::from_millis(200));
        let Some(g) = WIN_GLOBALS.get() else { continue };
        let hb_expired = now_ms().saturating_sub(g.last_hb_ms.load(Ordering::Relaxed)) > 900;
        if !g.stdin_alive.load(Ordering::Relaxed) || hb_expired {
            let extracted = g
                .state
                .lock()
                .ok()
                .map(|mut st| (take_restore_capture(&mut st), take_held_inputs(&mut st)));
            if let Some((target, held)) = extracted {
                apply_restore_capture(g, target, false);
                flush_released_inputs(held);
            } else {
                apply_restore_capture(g, None, false);
            }
            std::process::exit(0);
        }
    });

    std::thread::spawn(move || {
        let mut reader = BufReader::new(std::io::stdin());
        while let Ok(frame) = read_sidecar_frame(&mut reader) {
            if matches!(frame, SidecarIpcFrame::Control(KvmControlFrame::Heartbeat)) {
                globals.last_hb_ms.store(now_ms(), Ordering::Relaxed);
            }
            if !queue_sidecar_frame(&globals.inbox, frame) && globals.inbox.is_closed() {
                break;
            }
            // SAFETY: Posts a wake-up message to our own hider HWND on the GUI thread.
            if unsafe {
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
            g.inbox.close();
            let extracted = g
                .state
                .lock()
                .ok()
                .map(|mut st| (take_restore_capture(&mut st), take_held_inputs(&mut st)));
            if let Some((target, held)) = extracted {
                apply_restore_capture(g, target, false);
                flush_released_inputs(held);
            } else {
                apply_restore_capture(g, None, false);
            }
        }
        std::process::exit(0);
    });

    ensure_hooks_installed(globals);
    // SAFETY: Installs a periodic timer on our HWND and runs the GUI thread message loop.
    unsafe {
        let _ = SetTimer(
            hider_hwnd,
            HOOK_CHECK_TIMER_ID,
            HOOK_CHECK_INTERVAL_MS,
            None,
        );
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
                        let target = take_restore_capture(&mut st);
                        let was_active = target.is_some();
                        drop(st);
                        if was_active {
                            apply_restore_capture(g, target, true);
                            emit_frame(
                                g,
                                SidecarIpcFrame::Control(KvmControlFrame::ScreenLeave {
                                    returned_capture: None,
                                }),
                            );
                        }
                        emit_frame(
                            g,
                            SidecarIpcFrame::Control(KvmControlFrame::LocalScreenInfo {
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
                let should_release = st
                    .active_remote
                    .as_ref()
                    .is_some_and(|c| cursor_locked || !c.still_configured(&targets, &st.screen));
                let target = should_release
                    .then(|| take_restore_capture(&mut st))
                    .flatten();
                st.targets = targets;
                st.cursor_locked = cursor_locked;
                drop(st);
                if should_release {
                    apply_restore_capture(g, target, true);
                    emit_frame(
                        g,
                        SidecarIpcFrame::Control(KvmControlFrame::ScreenLeave {
                            returned_capture: None,
                        }),
                    );
                }
            }
        }
        SidecarIpcFrame::Control(KvmControlFrame::ForceReleaseMaster) => {
            let target = g
                .state
                .lock()
                .ok()
                .and_then(|mut st| take_restore_capture(&mut st));
            apply_restore_capture(g, target, true);
        }
        SidecarIpcFrame::Control(KvmControlFrame::CaptureRejected { capture }) => {
            let matched = g.state.lock().ok().and_then(|mut st| {
                st.active_remote
                    .as_ref()
                    .is_some_and(|c| c.sample().capture == capture)
                    .then(|| take_restore_capture(&mut st))
            });
            if let Some(target) = matched {
                apply_restore_capture(g, target, true);
            }
        }
        SidecarIpcFrame::Control(KvmControlFrame::ScreenEnter {
            pointer, modifiers, ..
        }) => {
            if let Ok(mut st) = g.state.lock() {
                if !place_entry_pointer(g, &mut st, pointer.point) {
                    emit_frame(
                        g,
                        SidecarIpcFrame::Control(KvmControlFrame::CaptureRejected {
                            capture: pointer.capture,
                        }),
                    );
                    return;
                }
                release_held_inputs(&mut st);
                for (flag, hid) in HELD_MODIFIERS {
                    if modifiers & flag != 0 {
                        send_hid_input(hid, true);
                        st.slave_held_hids.insert(hid);
                    }
                }
                let local_caps = g.caps_lock_on.load(Ordering::Acquire);
                let remote_caps = (modifiers & MOD_CAPS_LOCK) != 0;
                if local_caps != remote_caps {
                    let toggled = send_hid_input(0x39, true) && send_hid_input(0x39, false);
                    if toggled {
                        g.caps_lock_on.store(remote_caps, Ordering::Release);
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
                release_held_inputs(&mut st);
                st.cursor_hidden = true;
            }
            let mut at = POINT { x: 0, y: 0 };
            // SAFETY: GetCursorPos reads current desktop cursor coordinate.
            if unsafe { GetCursorPos(&raw mut at) } != 0 {
                engage_hider_on_gui_thread(g.hider_hwnd.load(Ordering::Relaxed), at.x, at.y);
            }
        }
        SidecarIpcFrame::Control(KvmControlFrame::ReleaseAllKeys) => {
            if let Ok(mut st) = g.state.lock() {
                release_held_inputs(&mut st);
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
            if hid_to_win_key_spec(hid_usage).is_none() {
                return;
            }
            let Some(capture_id) = g.state.lock().ok().and_then(|mut st| {
                let id = st.slave_pointer.map(|p| p.capture)?;
                if down {
                    st.slave_held_hids.insert(hid_usage);
                } else {
                    st.slave_held_hids.remove(&hid_usage);
                }
                Some(id)
            }) else {
                return;
            };
            if !send_hid_input(hid_usage, down) {
                if let Ok(mut st) = g.state.lock() {
                    if st.slave_pointer.is_some_and(|p| p.capture == capture_id) {
                        reject_slave_capture(g, &mut st, capture_id);
                    }
                }
            }
        }
        SidecarIpcFrame::Datagram { pointer }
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
                let applied = (dy == 0 || send_pointer_at(st.bounds, at, MOUSEEVENTF_WHEEL, dy))
                    && (dx == 0 || send_pointer_at(st.bounds, at, MOUSEEVENTF_HWHEEL, dx))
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
