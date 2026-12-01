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
use std::ptr;
use std::sync::atomic::{AtomicBool, AtomicI64, AtomicPtr, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use aiter_lib::services::peer_link::kvm_pointer::{Capture, Motion, Point, Screen};
use aiter_lib::services::peer_link::kvm_wire::{
    read_sidecar_frame, write_sidecar_frame, KvmControlFrame, KvmEdgeTarget, PointerSample,
    SidecarIpcFrame, HELD_MODIFIERS,
};

use crate::kvm_keymap::{hid_to_macos_keycode, macos_keycode_to_hid};
use crate::kvm_macos_ffi::{
    cg_flags_to_mod_bitmap, enable_background_cursor_control, kCFRunLoopCommonModes,
    mod_bitmap_to_cg_flags, post_tagged_key, post_tagged_mouse, post_tagged_wheel,
    AXIsProcessTrusted, CFMachPortCreateRunLoopSource, CFRunLoopAddSource, CFRunLoopGetCurrent,
    CFRunLoopRun, CGAssociateMouseAndMouseCursorPosition, CGDisplayHideCursor, CGDisplayShowCursor,
    CGEventGetFlags, CGEventGetIntegerValueField, CGEventGetLocation, CGEventRef, CGEventTapCreate,
    CGEventTapEnable, CGEventTapProxy, CGPoint, CGWarpMouseCursorPosition, DesktopBounds,
    FIELD_EVENT_SOURCE_USER_DATA, FIELD_KEYBOARD_KEYCODE, FIELD_MOUSE_DELTA_X, FIELD_MOUSE_DELTA_Y,
    FIELD_SCROLL_DELTA_AXIS_1, FIELD_SCROLL_DELTA_AXIS_2, FLAG_ALT, FLAG_CAPS, FLAG_CMD, FLAG_CTRL,
    FLAG_SHIFT, K_CG_EVENT_FLAGS_CHANGED, K_CG_EVENT_KEY_DOWN, K_CG_EVENT_KEY_UP,
    K_CG_EVENT_LEFT_MOUSE_DOWN, K_CG_EVENT_LEFT_MOUSE_DRAGGED, K_CG_EVENT_LEFT_MOUSE_UP,
    K_CG_EVENT_MOUSE_MOVED, K_CG_EVENT_OTHER_MOUSE_DOWN, K_CG_EVENT_OTHER_MOUSE_DRAGGED,
    K_CG_EVENT_OTHER_MOUSE_UP, K_CG_EVENT_RIGHT_MOUSE_DOWN, K_CG_EVENT_RIGHT_MOUSE_DRAGGED,
    K_CG_EVENT_RIGHT_MOUSE_UP, K_CG_EVENT_SCROLL_WHEEL, K_CG_EVENT_TAP_DISABLED_BY_TIMEOUT,
    K_CG_EVENT_TAP_DISABLED_BY_USER, K_CG_EVENT_TAP_OPTION_DEFAULT, K_CG_HEAD_INSERT_EVENT_TAP,
    K_CG_HID_EVENT_TAP, K_CG_NULL_DIRECT_DISPLAY, SELF_INJECTED_TAG,
};

struct DaemonState {
    targets: Vec<KvmEdgeTarget>,
    cursor_locked: bool,
    active_remote: Option<Capture>,
    last_local_point: Option<Point>,
    screen: Screen,
    bounds: DesktopBounds,
    slave_modifiers: u8,
    slave_pointer: Option<PointerSample>,
    slave_x: f64,
    slave_y: f64,
    slave_left_down: bool,
    slave_right_down: bool,
    slave_other_down: bool,
    click_count: i64,
    last_click_ms: i64,
    last_click_btn: u8,
    last_click_x: f64,
    last_click_y: f64,
    slave_held_keys: HashSet<u16>,
    cursor_hidden: bool,
    cursor_detached: bool,
}

struct Globals {
    state: Mutex<DaemonState>,
    stdout_lock: Mutex<std::io::Stdout>,
    last_hb_ms: AtomicI64,
    last_display_check: AtomicI64,
    stdin_alive: AtomicBool,
    tap_port: AtomicPtr<c_void>,
    event_source: AtomicPtr<c_void>,
}

static GLOBALS: OnceLock<Globals> = OnceLock::new();

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_millis() as i64)
}

fn emit_frame(g: &Globals, frame: &SidecarIpcFrame) -> bool {
    let sent = g
        .stdout_lock
        .lock()
        .is_ok_and(|mut out| write_sidecar_frame(&mut *out, frame).is_ok());
    if !sent {
        g.stdin_alive.store(false, Ordering::Release);
    }
    sent
}

fn hide_cursor_if_needed(st: &mut DaemonState) {
    unsafe {
        if !st.cursor_hidden && CGDisplayHideCursor(K_CG_NULL_DIRECT_DISPLAY) == 0 {
            st.cursor_hidden = true;
        }
    }
}

fn show_cursor_if_needed(st: &mut DaemonState) {
    unsafe {
        if st.cursor_hidden && CGDisplayShowCursor(K_CG_NULL_DIRECT_DISPLAY) == 0 {
            st.cursor_hidden = false;
        }
    }
}

fn release_master_capture_visuals(st: &mut DaemonState) {
    if st.cursor_detached && unsafe { CGAssociateMouseAndMouseCursorPosition(true) } == 0 {
        st.cursor_detached = false;
    }
    show_cursor_if_needed(st);
}

fn restore_capture(st: &mut DaemonState) -> bool {
    let Some(capture) = st.active_remote.take() else {
        release_master_capture_visuals(st);
        return false;
    };
    let entry = st.screen.clamp(capture.entry);
    st.last_local_point =
        (unsafe { CGWarpMouseCursorPosition(st.bounds.global_point(entry)) } == 0).then_some(entry);
    release_master_capture_visuals(st);
    true
}

fn release_slave_keys(src: *const c_void, st: &mut DaemonState) {
    let pt = CGPoint {
        x: st.slave_x,
        y: st.slave_y,
    };
    if st.slave_left_down {
        st.slave_left_down = false;
        post_tagged_mouse(src, K_CG_EVENT_LEFT_MOUSE_UP, pt, 0, 1, 0);
    }
    if st.slave_right_down {
        st.slave_right_down = false;
        post_tagged_mouse(src, K_CG_EVENT_RIGHT_MOUSE_UP, pt, 1, 1, 0);
    }
    if st.slave_other_down {
        st.slave_other_down = false;
        post_tagged_mouse(src, K_CG_EVENT_OTHER_MOUSE_UP, pt, 2, 1, 0);
    }
    st.slave_modifiers = 0;
    for kc in st.slave_held_keys.drain() {
        post_tagged_key(src, kc, false, None);
    }
}

pub fn run_daemon() {
    let ev_src = enable_background_cursor_control();
    let granted = unsafe { AXIsProcessTrusted() };
    let (bounds, screen) = crate::kvm_macos_ffi::screen_layout();
    let globals = GLOBALS.get_or_init(|| Globals {
        state: Mutex::new(DaemonState {
            targets: Vec::new(),
            cursor_locked: false,
            active_remote: None,
            last_local_point: bounds.current_cursor_point(),
            slave_pointer: None,
            screen: screen.clone(),
            bounds,
            slave_modifiers: 0,
            slave_x: bounds.min_x,
            slave_y: bounds.min_y,
            slave_left_down: false,
            slave_right_down: false,
            slave_other_down: false,
            click_count: 1,
            last_click_ms: 0,
            last_click_btn: 0,
            last_click_x: 0.0,
            last_click_y: 0.0,
            slave_held_keys: HashSet::new(),
            cursor_hidden: false,
            cursor_detached: false,
        }),
        stdout_lock: Mutex::new(std::io::stdout()),
        last_hb_ms: AtomicI64::new(now_ms()),
        last_display_check: AtomicI64::new(now_ms()),
        stdin_alive: AtomicBool::new(true),
        tap_port: AtomicPtr::new(ptr::null_mut()),
        event_source: AtomicPtr::new(ev_src),
    });

    emit_frame(
        globals,
        &SidecarIpcFrame::Control(KvmControlFrame::LocalScreenInfo {
            screen,
            accessibility_granted: granted,
        }),
    );

    // 200ms watchdog thread: guarantees local cursor restoration on crash/EOF/permission loss.
    std::thread::spawn(|| loop {
        std::thread::sleep(Duration::from_millis(200));
        let Some(g) = GLOBALS.get() else { continue };
        let hb_expired = now_ms().saturating_sub(g.last_hb_ms.load(Ordering::Relaxed)) > 900;
        let ax_ok = unsafe { AXIsProcessTrusted() };
        if !g.stdin_alive.load(Ordering::Relaxed) || hb_expired || !ax_ok {
            let src = g.event_source.load(Ordering::Relaxed).cast_const();
            if let Ok(mut st) = g.state.lock() {
                restore_capture(&mut st);
                release_slave_keys(src, &mut st);
            } else {
                unsafe {
                    let _ = CGAssociateMouseAndMouseCursorPosition(true);
                    let _ = CGDisplayShowCursor(K_CG_NULL_DIRECT_DISPLAY);
                }
            }
            std::process::exit(0);
        }
        if let Ok(mut st) = g.state.try_lock() {
            if st.active_remote.is_none() && st.cursor_detached {
                release_master_capture_visuals(&mut st);
            }
        }
    });

    // Stdin reader thread: receives commands & slave injection frames from Aiter.
    std::thread::spawn(|| {
        let mut reader = BufReader::new(std::io::stdin());
        while let Ok(frame) = read_sidecar_frame(&mut reader) {
            if let Some(g) = GLOBALS.get() {
                handle_stdin_frame(g, frame);
            }
        }
        if let Some(g) = GLOBALS.get() {
            g.stdin_alive.store(false, Ordering::SeqCst);
            let src = g.event_source.load(Ordering::Relaxed).cast_const();
            if let Ok(mut st) = g.state.lock() {
                restore_capture(&mut st);
                release_slave_keys(src, &mut st);
            }
        }
        std::process::exit(0);
    });

    unsafe {
        let mask: u64 = (1 << K_CG_EVENT_MOUSE_MOVED)
            | (1 << K_CG_EVENT_LEFT_MOUSE_DOWN)
            | (1 << K_CG_EVENT_LEFT_MOUSE_UP)
            | (1 << K_CG_EVENT_LEFT_MOUSE_DRAGGED)
            | (1 << K_CG_EVENT_RIGHT_MOUSE_DOWN)
            | (1 << K_CG_EVENT_RIGHT_MOUSE_UP)
            | (1 << K_CG_EVENT_RIGHT_MOUSE_DRAGGED)
            | (1 << K_CG_EVENT_OTHER_MOUSE_DOWN)
            | (1 << K_CG_EVENT_OTHER_MOUSE_UP)
            | (1 << K_CG_EVENT_OTHER_MOUSE_DRAGGED)
            | (1 << K_CG_EVENT_SCROLL_WHEEL)
            | (1 << K_CG_EVENT_KEY_DOWN)
            | (1 << K_CG_EVENT_KEY_UP)
            | (1 << K_CG_EVENT_FLAGS_CHANGED);

        let tap = CGEventTapCreate(
            K_CG_HID_EVENT_TAP,
            K_CG_HEAD_INSERT_EVENT_TAP,
            K_CG_EVENT_TAP_OPTION_DEFAULT,
            mask,
            event_tap_callback,
            ptr::null_mut(),
        );
        if tap.is_null() {
            while globals.stdin_alive.load(Ordering::Relaxed) {
                std::thread::sleep(Duration::from_millis(250));
            }
            return;
        }
        globals.tap_port.store(tap, Ordering::SeqCst);
        let src = CFMachPortCreateRunLoopSource(ptr::null(), tap, 0);
        CFRunLoopAddSource(CFRunLoopGetCurrent(), src, kCFRunLoopCommonModes);
        CGEventTapEnable(tap, true);
        CFRunLoopRun();
    }
}

fn handle_stdin_frame(g: &Globals, frame: SidecarIpcFrame) {
    match frame {
        SidecarIpcFrame::Control(KvmControlFrame::Heartbeat) => {
            let now = now_ms();
            g.last_hb_ms.store(now, Ordering::Relaxed);
            if now.saturating_sub(g.last_display_check.load(Ordering::Relaxed)) >= 1000 {
                g.last_display_check.store(now, Ordering::Relaxed);
                let (bounds, mut actual) = crate::kvm_macos_ffi::screen_layout();
                if let Ok(mut st) = g.state.lock() {
                    actual.corners.clone_from(&st.screen.corners);
                    if actual.valid() && (actual != st.screen || st.bounds != bounds) {
                        st.last_local_point = bounds.current_cursor_point();
                        st.bounds = bounds;
                        st.screen = actual.clone();
                        if st.active_remote.is_some() {
                            restore_capture(&mut st);
                            emit_frame(g, &SidecarIpcFrame::Control(KvmControlFrame::ScreenLeave));
                        }
                        emit_frame(
                            g,
                            &SidecarIpcFrame::Control(KvmControlFrame::LocalScreenInfo {
                                screen: actual,
                                accessibility_granted: unsafe { AXIsProcessTrusted() },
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
                    restore_capture(&mut st);
                    emit_frame(g, &SidecarIpcFrame::Control(KvmControlFrame::ScreenLeave));
                }
                st.targets = targets;
                st.cursor_locked = cursor_locked;
            }
        }
        SidecarIpcFrame::Control(KvmControlFrame::ForceReleaseMaster) => {
            if let Ok(mut st) = g.state.lock() {
                restore_capture(&mut st);
            }
        }
        SidecarIpcFrame::Control(KvmControlFrame::CaptureRejected { capture }) => {
            if let Ok(mut st) = g.state.lock() {
                if st
                    .active_remote
                    .as_ref()
                    .is_some_and(|c| c.sample().capture == capture)
                {
                    restore_capture(&mut st);
                }
            }
        }
        SidecarIpcFrame::Control(KvmControlFrame::ScreenEnter {
            pointer, modifiers, ..
        }) => {
            let src = g.event_source.load(Ordering::Relaxed).cast_const();
            if let Ok(mut st) = g.state.lock() {
                if st.active_remote.is_some() || !st.screen.valid() {
                    emit_frame(
                        g,
                        &SidecarIpcFrame::Control(KvmControlFrame::CaptureRejected {
                            capture: pointer.capture,
                        }),
                    );
                    return;
                }
                release_slave_keys(src, &mut st);
                st.slave_modifiers = modifiers;
                for (flag, hid) in HELD_MODIFIERS {
                    if modifiers & flag != 0 {
                        if let Some(kc) = hid_to_macos_keycode(hid) {
                            post_tagged_key(src, kc, true, Some(mod_bitmap_to_cg_flags(modifiers)));
                            st.slave_held_keys.insert(kc);
                        }
                    }
                }
                st.slave_pointer = Some(pointer);
                st.last_local_point = None;
                move_slave_pointer(src, &mut st, pointer.point);
                show_cursor_if_needed(&mut st);
            }
        }
        SidecarIpcFrame::Control(KvmControlFrame::ScreenLeave) => {
            let src = g.event_source.load(Ordering::Relaxed).cast_const();
            if let Ok(mut st) = g.state.lock() {
                if st.slave_pointer.take().is_some() {
                    release_slave_keys(src, &mut st);
                    st.last_local_point = st.bounds.current_cursor_point();
                    hide_cursor_if_needed(&mut st);
                }
            }
        }
        SidecarIpcFrame::Control(KvmControlFrame::ReleaseAllKeys) => {
            let src = g.event_source.load(Ordering::Relaxed).cast_const();
            if let Ok(mut st) = g.state.lock() {
                release_slave_keys(src, &mut st);
            }
        }
        SidecarIpcFrame::Control(KvmControlFrame::MouseButton {
            button,
            down,
            pointer,
            modifiers,
        }) => {
            let src = g.event_source.load(Ordering::Relaxed).cast_const();
            let now = now_ms();
            if let Ok(mut st) = g.state.lock() {
                let Some(action) = pointer.action_at(&mut st.slave_pointer) else {
                    return;
                };
                st.slave_modifiers = modifiers;
                move_slave_pointer(src, &mut st, action.at);
                match button {
                    0 => st.slave_left_down = down,
                    1 => st.slave_right_down = down,
                    _ => st.slave_other_down = down,
                }
                if down {
                    let close_in_time = now.saturating_sub(st.last_click_ms) <= 480;
                    let close_in_space = (st.slave_x - st.last_click_x).abs() <= 6.0
                        && (st.slave_y - st.last_click_y).abs() <= 6.0;
                    if close_in_time && close_in_space && st.last_click_btn == button {
                        st.click_count = (st.click_count % 3) + 1;
                    } else {
                        st.click_count = 1;
                    }
                    st.last_click_ms = now;
                    st.last_click_btn = button;
                    st.last_click_x = st.slave_x;
                    st.last_click_y = st.slave_y;
                }
                let pt = CGPoint {
                    x: st.slave_x,
                    y: st.slave_y,
                };
                let (ev_type, cg_btn) = match (button, down) {
                    (0, true) => (K_CG_EVENT_LEFT_MOUSE_DOWN, 0),
                    (0, false) => (K_CG_EVENT_LEFT_MOUSE_UP, 0),
                    (1, true) => (K_CG_EVENT_RIGHT_MOUSE_DOWN, 1),
                    (1, false) => (K_CG_EVENT_RIGHT_MOUSE_UP, 1),
                    (_, true) => (K_CG_EVENT_OTHER_MOUSE_DOWN, 2),
                    (_, false) => (K_CG_EVENT_OTHER_MOUSE_UP, 2),
                };
                post_tagged_mouse(
                    src,
                    ev_type,
                    pt,
                    cg_btn,
                    st.click_count.max(1),
                    mod_bitmap_to_cg_flags(modifiers),
                );
                if let Some(point) = action.restore {
                    move_slave_pointer(src, &mut st, point);
                }
            }
        }
        SidecarIpcFrame::Control(KvmControlFrame::KeyHid {
            hid_usage,
            down,
            modifiers,
        }) => {
            let Some(kc) = hid_to_macos_keycode(hid_usage) else {
                return;
            };
            let src = g.event_source.load(Ordering::Relaxed).cast_const();
            if let Ok(mut st) = g.state.lock() {
                if st.slave_pointer.is_none() {
                    return;
                }
                st.slave_modifiers = modifiers;
                if down {
                    st.slave_held_keys.insert(kc);
                } else {
                    st.slave_held_keys.remove(&kc);
                }
                post_tagged_key(src, kc, down, Some(mod_bitmap_to_cg_flags(modifiers)));
            }
        }
        SidecarIpcFrame::Datagram { pointer, .. }
        | SidecarIpcFrame::Control(KvmControlFrame::Pointer { pointer }) => {
            if let Ok(mut st) = g.state.lock() {
                if st
                    .slave_pointer
                    .is_some_and(|last| pointer.is_newer_than(last))
                {
                    st.slave_pointer = Some(pointer);
                    move_slave_pointer(
                        g.event_source.load(Ordering::Relaxed).cast_const(),
                        &mut st,
                        pointer.point,
                    );
                }
            }
        }
        SidecarIpcFrame::Control(KvmControlFrame::Wheel {
            pointer,
            dx,
            dy,
            pixel,
        }) => {
            let src = g.event_source.load(Ordering::Relaxed).cast_const();
            if let Ok(mut st) = g.state.lock() {
                let Some(action) = pointer.action_at(&mut st.slave_pointer) else {
                    return;
                };
                move_slave_pointer(src, &mut st, action.at);
                post_tagged_wheel(
                    src,
                    dx,
                    dy,
                    pixel,
                    CGPoint {
                        x: st.slave_x,
                        y: st.slave_y,
                    },
                    mod_bitmap_to_cg_flags(st.slave_modifiers),
                );
                if let Some(p) = action.restore {
                    move_slave_pointer(src, &mut st, p);
                }
            }
        }
        SidecarIpcFrame::Control(_) => {}
    }
}

fn move_slave_pointer(src: *const c_void, st: &mut DaemonState, p: Point) {
    let pt = st.bounds.global_point(st.screen.clamp(p));
    st.slave_x = pt.x;
    st.slave_y = pt.y;
    let (event, button) = if st.slave_left_down {
        (K_CG_EVENT_LEFT_MOUSE_DRAGGED, 0)
    } else if st.slave_right_down {
        (K_CG_EVENT_RIGHT_MOUSE_DRAGGED, 1)
    } else if st.slave_other_down {
        (K_CG_EVENT_OTHER_MOUSE_DRAGGED, 2)
    } else {
        (K_CG_EVENT_MOUSE_MOVED, 0)
    };
    post_tagged_mouse(
        src,
        event,
        pt,
        button,
        0,
        mod_bitmap_to_cg_flags(st.slave_modifiers),
    );
}

extern "C" fn event_tap_callback(
    _proxy: CGEventTapProxy,
    event_type: u32,
    event: CGEventRef,
    _user_info: *mut c_void,
) -> CGEventRef {
    let Some(g) = GLOBALS.get() else {
        return event;
    };
    if event_type == K_CG_EVENT_TAP_DISABLED_BY_TIMEOUT
        || event_type == K_CG_EVENT_TAP_DISABLED_BY_USER
    {
        if let Ok(mut st) = g.state.lock() {
            st.last_local_point = st.bounds.current_cursor_point();
        }
        let tap = g.tap_port.load(Ordering::Relaxed);
        if !tap.is_null() {
            unsafe { CGEventTapEnable(tap, true) };
        }
        return event;
    }
    if event.is_null() {
        return event;
    }
    let tag = unsafe { CGEventGetIntegerValueField(event, FIELD_EVENT_SOURCE_USER_DATA) };
    if tag == SELF_INJECTED_TAG {
        return event;
    }

    let flags = unsafe { CGEventGetFlags(event) };
    // Line 1 Hardware Escape Chord: Ctrl + Opt + Cmd + Esc (keycode 53)
    if event_type == K_CG_EVENT_KEY_DOWN {
        let kc = unsafe { CGEventGetIntegerValueField(event, FIELD_KEYBOARD_KEYCODE) } as u16;
        let chord = (flags & FLAG_CTRL) != 0 && (flags & FLAG_ALT) != 0 && (flags & FLAG_CMD) != 0;
        if kc == 53 && chord {
            let mut released = false;
            if let Ok(mut st) = g.state.lock() {
                released = restore_capture(&mut st);
            }
            if released {
                emit_frame(
                    g,
                    &SidecarIpcFrame::Control(KvmControlFrame::EscapeTriggered),
                );
                return ptr::null_mut();
            }
            return event;
        }
    }

    let mods = cg_flags_to_mod_bitmap(flags);
    let Ok(mut st) = g.state.lock() else {
        return event;
    };

    if let Some(capture) = st.active_remote.as_mut() {
        if matches!(
            event_type,
            K_CG_EVENT_MOUSE_MOVED
                | K_CG_EVENT_LEFT_MOUSE_DRAGGED
                | K_CG_EVENT_RIGHT_MOUSE_DRAGGED
                | K_CG_EVENT_OTHER_MOUSE_DRAGGED
        ) {
            let delta = mouse_delta(event);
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
                        st.active_remote = None;
                        st.last_local_point =
                            (unsafe { CGWarpMouseCursorPosition(st.bounds.global_point(point)) }
                                == 0)
                                .then_some(point);
                        release_master_capture_visuals(&mut st);
                        drop(st);
                        emit_frame(g, &SidecarIpcFrame::Control(KvmControlFrame::ScreenLeave));
                    }
                }
            }
        } else {
            let pointer = capture.sample();
            let button = match event_type {
                K_CG_EVENT_LEFT_MOUSE_DOWN | K_CG_EVENT_LEFT_MOUSE_UP => {
                    Some((0, event_type == K_CG_EVENT_LEFT_MOUSE_DOWN))
                }
                K_CG_EVENT_RIGHT_MOUSE_DOWN | K_CG_EVENT_RIGHT_MOUSE_UP => {
                    Some((1, event_type == K_CG_EVENT_RIGHT_MOUSE_DOWN))
                }
                K_CG_EVENT_OTHER_MOUSE_DOWN | K_CG_EVENT_OTHER_MOUSE_UP => {
                    Some((2, event_type == K_CG_EVENT_OTHER_MOUSE_DOWN))
                }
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
                return ptr::null_mut();
            }
            drop(st);
            swallow_and_forward_remote(g, pointer, event_type, event, flags, mods);
        }
        return ptr::null_mut();
    }
    let is_mouse_activity = matches!(
        event_type,
        K_CG_EVENT_MOUSE_MOVED
            | K_CG_EVENT_LEFT_MOUSE_DOWN
            | K_CG_EVENT_RIGHT_MOUSE_DOWN
            | K_CG_EVENT_OTHER_MOUSE_DOWN
            | K_CG_EVENT_LEFT_MOUSE_UP
            | K_CG_EVENT_RIGHT_MOUSE_UP
            | K_CG_EVENT_OTHER_MOUSE_UP
            | K_CG_EVENT_LEFT_MOUSE_DRAGGED
            | K_CG_EVENT_RIGHT_MOUSE_DRAGGED
            | K_CG_EVENT_OTHER_MOUSE_DRAGGED
    );
    if st.slave_pointer.is_some() || !is_mouse_activity {
        return event;
    }
    if st.cursor_hidden {
        show_cursor_if_needed(&mut st);
    }
    let point = st.bounds.local_point(unsafe { CGEventGetLocation(event) });
    let previous = st.last_local_point.replace(point);
    if !st.cursor_locked
        && !st.cursor_detached
        && !st.targets.is_empty()
        && event_type == K_CG_EVENT_MOUSE_MOVED
    {
        let delta = mouse_delta(event);
        if let Some(capture) = st
            .targets
            .iter()
            .find_map(|target| Capture::enter(&st.screen, target, point, delta, previous))
        {
            // Detaching preserves the native delta without moving the cursor to a parking point.
            if unsafe { CGAssociateMouseAndMouseCursorPosition(false) } != 0 {
                return event;
            }
            st.cursor_detached = true;
            hide_cursor_if_needed(&mut st);
            let frame = KvmControlFrame::ScreenEnter {
                target_node_id: capture.target.clone(),
                pointer: capture.sample(),
                modifiers: mods,
            };
            st.active_remote = Some(capture);
            drop(st);
            if emit_frame(g, &SidecarIpcFrame::Control(frame)) {
                return ptr::null_mut();
            }
            if let Ok(mut st) = g.state.lock() {
                restore_capture(&mut st);
            }
        }
    }

    event
}

fn swallow_and_forward_remote(
    g: &Globals,
    pointer: PointerSample,
    event_type: u32,
    event: CGEventRef,
    flags: u64,
    mods: u8,
) {
    match event_type {
        K_CG_EVENT_SCROLL_WHEEL => {
            let dy = unsafe { CGEventGetIntegerValueField(event, FIELD_SCROLL_DELTA_AXIS_1) }
                .clamp(-1000, 1000) as i16;
            let dx = unsafe { CGEventGetIntegerValueField(event, FIELD_SCROLL_DELTA_AXIS_2) }
                .clamp(-1000, 1000) as i16;
            if dx != 0 || dy != 0 {
                emit_frame(
                    g,
                    &SidecarIpcFrame::Control(KvmControlFrame::Wheel {
                        pointer,
                        dx: dx.saturating_mul(12),
                        dy: dy.saturating_mul(12),
                        pixel: true,
                    }),
                );
            }
        }
        K_CG_EVENT_KEY_DOWN | K_CG_EVENT_KEY_UP => {
            let kc = unsafe { CGEventGetIntegerValueField(event, FIELD_KEYBOARD_KEYCODE) } as u16;
            if let Some(hid) = macos_keycode_to_hid(kc) {
                emit_frame(
                    g,
                    &SidecarIpcFrame::Control(KvmControlFrame::KeyHid {
                        hid_usage: hid,
                        down: event_type == K_CG_EVENT_KEY_DOWN,
                        modifiers: mods,
                    }),
                );
            }
        }
        K_CG_EVENT_FLAGS_CHANGED => {
            let kc = unsafe { CGEventGetIntegerValueField(event, FIELD_KEYBOARD_KEYCODE) } as u16;
            if let Some(hid) = macos_keycode_to_hid(kc) {
                let mask = match kc {
                    59 | 62 => FLAG_CTRL,
                    56 | 60 => FLAG_SHIFT,
                    58 | 61 => FLAG_ALT,
                    55 | 54 => FLAG_CMD,
                    57 => FLAG_CAPS,
                    _ => 0,
                };
                let down = (flags & mask) != 0;
                emit_frame(
                    g,
                    &SidecarIpcFrame::Control(KvmControlFrame::KeyHid {
                        hid_usage: hid,
                        down,
                        modifiers: mods,
                    }),
                );
            }
        }
        _ => {}
    }
}

fn mouse_delta(event: CGEventRef) -> Point {
    let axis = |field| {
        unsafe { CGEventGetIntegerValueField(event, field) }
            .clamp(i64::from(i16::MIN), i64::from(i16::MAX)) as i32
    };
    Point::new(axis(FIELD_MOUSE_DELTA_X), axis(FIELD_MOUSE_DELTA_Y))
}
