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
#[path = "kvm_windows_inject.rs"]
mod inject;
use hooks::{keyboard_ll_proc, mouse_ll_proc};
use inject::handle_stdin_frame;

use windows_sys::Win32::Foundation::POINT;
use windows_sys::Win32::UI::Input::KeyboardAndMouse::{
    SendInput, INPUT, INPUT_0, INPUT_KEYBOARD, INPUT_MOUSE, KEYBDINPUT, KEYEVENTF_EXTENDEDKEY,
    KEYEVENTF_KEYUP, KEYEVENTF_SCANCODE, MOUSEEVENTF_ABSOLUTE, MOUSEEVENTF_LEFTUP,
    MOUSEEVENTF_MIDDLEUP, MOUSEEVENTF_MOVE, MOUSEEVENTF_RIGHTUP, MOUSEEVENTF_VIRTUALDESK,
    MOUSEEVENTF_XUP, MOUSEINPUT,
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
};

use crate::kvm_keymap::{hid_to_win_key_spec, normalize_win_absolute_coord, ModifierKeys};
use crate::kvm_windows_ffi::{
    create_cursor_hider_window, disable_eco_qos_and_boost_hook_thread, engage_hider_on_gui_thread,
    hide_hider_window_any_thread, release_hider_on_gui_thread, reregister_raw_input, screen_layout,
    PostMessageW, WinDesktopBounds, WM_APP_KVM_INPUT,
};

const SELF_EXTRA_INFO: usize = 0x4149_5452;
const OUTBOUND_MOTION_COALESCE: Duration = Duration::from_millis(4);
const HOOK_CHECK_TIMER_ID: usize = 1;
const HOOK_CHECK_INTERVAL_MS: u32 = 500;
const WATCHDOG_TIMEOUT_MS: i64 = 3000;
pub(super) const XBUTTON1_DATA: i32 = 1;
pub(super) const XBUTTON2_DATA: i32 = 2;

struct WinDaemonState {
    targets: Vec<KvmEdgeTarget>,
    cursor_locked: bool,
    session_locked: bool,
    active_remote: Option<Capture>,
    capture_anchor: Option<POINT>,
    pending_anchor_warp: bool,
    master_modifiers: ModifierKeys,
    edge_dwell: EdgeDwell,
    edge_dwell_ms: i64,
    local_held_hids: HashSet<u16>,
    pre_entry_held_hids: HashSet<u16>,
    screen: Screen,
    bounds: WinDesktopBounds,
    slave_pointer: Option<PointerSample>,
    slave_held_buttons: u8,
    slave_held_hids: HashSet<u16>,
    wheel_carry: (f64, f64),
    uipi_blocked_reported: bool,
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
    stdin_alive: AtomicBool,
    hook_issue_active: AtomicBool,
    mouse_hook: AtomicPtr<c_void>,
    key_hook: AtomicPtr<c_void>,
    hider_hwnd: AtomicPtr<c_void>,
}

static WIN_GLOBALS: OnceLock<WinGlobals> = OnceLock::new();

pub(super) fn now_ms() -> i64 {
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

pub fn engage_anchor_on_gui_thread(hwnd: *mut c_void) {
    let Some(g) = WIN_GLOBALS.get() else {
        return;
    };
    let anchor_info = g.state.lock().ok().and_then(|st| {
        st.active_remote
            .as_ref()
            .and(st.capture_anchor)
            .map(|anchor| (anchor, st.bounds))
    });
    let Some((anchor, bounds)) = anchor_info else {
        return;
    };
    engage_hider_on_gui_thread(hwnd, anchor.x, anchor.y);
    let _ = move_pointer(
        bounds,
        Point::new(anchor.x - bounds.min_x, anchor.y - bounds.min_y),
    );
    if let Ok(mut st) = g.state.lock() {
        st.pending_anchor_warp = false;
    }
}

pub fn on_session_locked() {
    let Some(g) = WIN_GLOBALS.get() else {
        return;
    };
    let extracted = g.state.lock().ok().map(|mut st| {
        st.session_locked = true;
        let target = take_restore_capture(&mut st);
        st.local_held_hids.clear();
        st.pre_entry_held_hids.clear();
        st.master_modifiers = ModifierKeys::default();
        let receiving = st.slave_pointer.take();
        st.wheel_carry = (0.0, 0.0);
        st.uipi_blocked_reported = false;
        let held = take_held_inputs(&mut st);
        (target, receiving, held)
    });
    if let Some((target, receiving, held)) = extracted {
        let was_sending = target.is_some();
        apply_restore_capture(g, target, true);
        flush_released_inputs(held);
        if let Some(pointer) = receiving {
            emit_frame(
                g,
                SidecarIpcFrame::Control(KvmControlFrame::CaptureRejected {
                    capture: pointer.capture,
                }),
            );
        }
        if was_sending {
            emit_frame(g, SidecarIpcFrame::Control(KvmControlFrame::ReleaseAllKeys));
            emit_frame(
                g,
                SidecarIpcFrame::Control(KvmControlFrame::ScreenLeave {
                    returned_capture: None,
                }),
            );
        }
    }
}

pub fn on_session_unlocked(hwnd: *mut c_void) {
    let Some(g) = WIN_GLOBALS.get() else {
        return;
    };
    let mouse = g.mouse_hook.swap(ptr::null_mut(), Ordering::AcqRel);
    if !mouse.is_null() {
        // SAFETY: Tears down possibly stale LL hook after secure-desktop session transition.
        unsafe {
            let _ = UnhookWindowsHookEx(mouse);
        }
    }
    let key = g.key_hook.swap(ptr::null_mut(), Ordering::AcqRel);
    if !key.is_null() {
        // SAFETY: Tears down possibly stale LL hook after secure-desktop session transition.
        unsafe {
            let _ = UnhookWindowsHookEx(key);
        }
    }
    ensure_hooks_installed(g);
    reregister_raw_input(hwnd);
    if let Ok(mut st) = g.state.lock() {
        st.session_locked = false;
    }
}

pub(super) fn on_display_or_power_event() {
    if let Some(g) = WIN_GLOBALS.get() {
        inject::refresh_screen_layout(g);
    }
}

fn ensure_hooks_installed(g: &WinGlobals) {
    // Reinstall hooks if an initial SetWindowsHookExW failed or if the mouse hook appears lost
    // while capturing (cursor drifted away from screen center without any hook callback).
    let mut mouse = g.mouse_hook.load(Ordering::Acquire);
    let mut key = g.key_hook.load(Ordering::Acquire);
    let should_reinstall_mouse = if mouse.is_null() {
        false
    } else if let Ok(st) = g.state.try_lock() {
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
    };

    if should_reinstall_mouse {
        // SAFETY: Unhooks the previously installed low-level mouse/keyboard hooks on the GUI thread.
        unsafe {
            let _ = UnhookWindowsHookEx(mouse);
            if !key.is_null() {
                let _ = UnhookWindowsHookEx(key);
            }
        }
        mouse = ptr::null_mut();
        g.mouse_hook.store(ptr::null_mut(), Ordering::Release);
        key = ptr::null_mut();
        g.key_hook.store(ptr::null_mut(), Ordering::Release);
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

pub(super) fn move_pointer(b: WinDesktopBounds, p: Point) -> bool {
    send_pointer_at(b, p, 0, 0)
}

pub(super) fn send_pointer_at(b: WinDesktopBounds, p: Point, flags: u32, data: i32) -> bool {
    let dx = normalize_win_absolute_coord(p.x, 0, b.width());
    let dy = normalize_win_absolute_coord(p.y, 0, b.height());
    let move_input = INPUT {
        r#type: INPUT_MOUSE,
        Anonymous: INPUT_0 {
            mi: MOUSEINPUT {
                dx,
                dy,
                mouseData: 0,
                dwFlags: MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK,
                time: 0,
                dwExtraInfo: SELF_EXTRA_INFO,
            },
        },
    };
    if flags == 0 {
        // SAFETY: Passes single stack-allocated INPUT struct to SendInput.
        return unsafe { SendInput(1, &raw const move_input, size_of::<INPUT>() as i32) == 1 };
    }
    let action_input = INPUT {
        r#type: INPUT_MOUSE,
        Anonymous: INPUT_0 {
            mi: MOUSEINPUT {
                dx: 0,
                dy: 0,
                mouseData: data as u32,
                dwFlags: flags,
                time: 0,
                dwExtraInfo: SELF_EXTRA_INFO,
            },
        },
    };
    let inputs = [move_input, action_input];
    // SAFETY: Passes fixed [INPUT; 2] array to SendInput so position and action are atomic.
    unsafe { SendInput(2, inputs.as_ptr(), size_of::<INPUT>() as i32) == 2 }
}

fn emit_uipi_issue(g: &WinGlobals, st: &mut WinDaemonState, blocked: bool) {
    if st.uipi_blocked_reported != blocked {
        st.uipi_blocked_reported = blocked;
        emit_frame(
            g,
            SidecarIpcFrame::Control(KvmControlFrame::CaptureIssue {
                issue: blocked.then_some(KvmCaptureIssue::ElevatedWindowBlocked),
            }),
        );
    }
}
fn emit_frame(g: &WinGlobals, frame: SidecarIpcFrame) -> bool {
    let queued = queue_sidecar_frame(&g.outbox, frame);
    if !queued && g.outbox.is_closed() {
        g.stdin_alive.store(false, Ordering::Release);
    }
    queued
}

fn place_entry_pointer(g: &WinGlobals, st: &mut WinDaemonState, point: Point) -> bool {
    if st.session_locked || st.active_remote.is_some() || !st.screen.valid() {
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
    st.pending_anchor_warp = false;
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

fn take_held_inputs(st: &mut WinDaemonState) -> (u8, Vec<u16>) {
    let buttons = std::mem::take(&mut st.slave_held_buttons);
    let hids: Vec<u16> = st.slave_held_hids.drain().collect();
    (buttons, hids)
}

fn flush_released_inputs((buttons, hids): (u8, Vec<u16>)) {
    for button in 0..5_u8 {
        if (buttons & (1_u8 << button)) == 0 {
            continue;
        }
        let (flag, data) = match button {
            0 => (MOUSEEVENTF_LEFTUP, 0),
            1 => (MOUSEEVENTF_RIGHTUP, 0),
            2 => (MOUSEEVENTF_MIDDLEUP, 0),
            3 => (MOUSEEVENTF_XUP, XBUTTON1_DATA),
            _ => (MOUSEEVENTF_XUP, XBUTTON2_DATA),
        };
        send_mouse_flag(flag, data);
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

pub(super) fn send_hid_input(hid_usage: u16, down: bool) -> bool {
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
    let (bounds, screen) = screen_layout();
    let hider_hwnd = create_cursor_hider_window();
    if hider_hwnd.is_null() {
        return;
    }
    let outbox = Arc::new(SidecarOutbox::new(
        CONTROL_QUEUE_CAPACITY,
        OUTBOUND_MOTION_COALESCE,
    ));
    let inbox = Arc::new(SidecarOutbox::new(CONTROL_QUEUE_CAPACITY, Duration::ZERO));
    let globals = WIN_GLOBALS.get_or_init(|| WinGlobals {
        state: Mutex::new(WinDaemonState {
            targets: Vec::new(),
            cursor_locked: false,
            session_locked: false,
            active_remote: None,
            capture_anchor: None,
            pending_anchor_warp: false,
            master_modifiers: ModifierKeys::default(),
            edge_dwell: EdgeDwell::default(),
            edge_dwell_ms: 0,
            local_held_hids: HashSet::new(),
            pre_entry_held_hids: HashSet::new(),
            screen: screen.clone(),
            bounds,
            slave_pointer: None,
            slave_held_buttons: 0,
            slave_held_hids: HashSet::new(),
            wheel_carry: (0.0, 0.0),
            uipi_blocked_reported: false,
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
            listen_event_granted: true,
            post_event_granted: true,
        }),
    );

    std::thread::spawn(|| loop {
        std::thread::sleep(Duration::from_millis(200));
        let Some(g) = WIN_GLOBALS.get() else { continue };
        let hb_expired =
            now_ms().saturating_sub(g.last_hb_ms.load(Ordering::Relaxed)) > WATCHDOG_TIMEOUT_MS;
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
