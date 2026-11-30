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
use std::sync::atomic::{AtomicBool, AtomicI64, AtomicPtr, AtomicU32, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use aiter_lib::contracts::KvmEdgeSide;
use aiter_lib::services::peer_link::kvm_wire::{
    opposite_edge, read_sidecar_frame, write_sidecar_frame, KvmControlFrame, KvmDatagram,
    KvmEdgeTarget, SidecarIpcFrame,
};

use crate::kvm_keymap::{hid_to_macos_keycode, macos_keycode_to_hid};
pub use crate::kvm_macos_ffi::probe_accessibility;
use crate::kvm_macos_ffi::{
    cg_flags_to_mod_bitmap, desktop_bounds, enable_background_cursor_control,
    kCFRunLoopCommonModes, mod_bitmap_to_cg_flags, post_tagged_key, post_tagged_mouse,
    post_tagged_wheel, AXIsProcessTrusted, CFMachPortCreateRunLoopSource, CFRunLoopAddSource,
    CFRunLoopGetCurrent, CFRunLoopRun, CGAssociateMouseAndMouseCursorPosition, CGDisplayHideCursor,
    CGDisplayShowCursor, CGEventGetFlags, CGEventGetIntegerValueField, CGEventGetLocation,
    CGEventRef, CGEventTapCreate, CGEventTapEnable, CGEventTapProxy, CGPoint,
    CGWarpMouseCursorPosition, DesktopBounds, CORNER_DEAD_ZONE_PX, FIELD_EVENT_SOURCE_USER_DATA,
    FIELD_KEYBOARD_KEYCODE, FIELD_MOUSE_DELTA_X, FIELD_MOUSE_DELTA_Y, FIELD_SCROLL_DELTA_AXIS_1,
    FIELD_SCROLL_DELTA_AXIS_2, FLAG_ALT, FLAG_CAPS, FLAG_CMD, FLAG_CTRL, FLAG_SHIFT,
    K_CG_EVENT_FLAGS_CHANGED, K_CG_EVENT_KEY_DOWN, K_CG_EVENT_KEY_UP, K_CG_EVENT_LEFT_MOUSE_DOWN,
    K_CG_EVENT_LEFT_MOUSE_DRAGGED, K_CG_EVENT_LEFT_MOUSE_UP, K_CG_EVENT_MOUSE_MOVED,
    K_CG_EVENT_OTHER_MOUSE_DOWN, K_CG_EVENT_OTHER_MOUSE_DRAGGED, K_CG_EVENT_OTHER_MOUSE_UP,
    K_CG_EVENT_RIGHT_MOUSE_DOWN, K_CG_EVENT_RIGHT_MOUSE_DRAGGED, K_CG_EVENT_RIGHT_MOUSE_UP,
    K_CG_EVENT_SCROLL_WHEEL, K_CG_EVENT_TAP_DISABLED_BY_TIMEOUT, K_CG_EVENT_TAP_DISABLED_BY_USER,
    K_CG_EVENT_TAP_OPTION_DEFAULT, K_CG_HEAD_INSERT_EVENT_TAP, K_CG_HID_EVENT_TAP,
    K_CG_NULL_DIRECT_DISPLAY, SELF_INJECTED_TAG,
};

struct DaemonState {
    targets: Vec<KvmEdgeTarget>,
    cursor_locked: bool,
    active_remote: Option<(String, KvmEdgeSide)>,
    prev_mod_flags: u64,
    slave_active: bool,
    slave_entry_edge: KvmEdgeSide,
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
}

struct Globals {
    state: Mutex<DaemonState>,
    stdout_lock: Mutex<std::io::Stdout>,
    last_hb_ms: AtomicI64,
    stdin_alive: AtomicBool,
    seq: AtomicU32,
    tap_port: AtomicPtr<c_void>,
    event_source: AtomicPtr<c_void>,
}

static GLOBALS: OnceLock<Globals> = OnceLock::new();

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_millis() as i64)
}

fn emit_frame(g: &Globals, frame: &SidecarIpcFrame) {
    if let Ok(mut out) = g.stdout_lock.lock() {
        let _ = write_sidecar_frame(&mut *out, frame);
    }
}

fn hide_cursor_if_needed(st: &mut DaemonState, b: DesktopBounds) {
    unsafe {
        let park = CGPoint {
            x: (b.max_x - 2.0).max(b.min_x),
            y: (b.max_y - 2.0).max(b.min_y),
        };
        let _ = CGWarpMouseCursorPosition(park);
        if !st.cursor_hidden {
            let _ = CGDisplayHideCursor(K_CG_NULL_DIRECT_DISPLAY);
            st.cursor_hidden = true;
        }
    }
}

fn show_cursor_if_needed(st: &mut DaemonState) {
    unsafe {
        if st.cursor_hidden {
            let _ = CGDisplayShowCursor(K_CG_NULL_DIRECT_DISPLAY);
            st.cursor_hidden = false;
        }
    }
}

fn release_master_capture_visuals(st: &mut DaemonState) {
    unsafe {
        let _ = CGAssociateMouseAndMouseCursorPosition(true);
    }
    show_cursor_if_needed(st);
}

fn release_slave_keys(src: *const c_void, st: &mut DaemonState) {
    let pt = CGPoint {
        x: st.slave_x,
        y: st.slave_y,
    };
    if st.slave_left_down {
        st.slave_left_down = false;
        post_tagged_mouse(src, K_CG_EVENT_LEFT_MOUSE_UP, pt, 0, 1);
    }
    if st.slave_right_down {
        st.slave_right_down = false;
        post_tagged_mouse(src, K_CG_EVENT_RIGHT_MOUSE_UP, pt, 1, 1);
    }
    if st.slave_other_down {
        st.slave_other_down = false;
        post_tagged_mouse(src, K_CG_EVENT_OTHER_MOUSE_UP, pt, 2, 1);
    }
    for kc in st.slave_held_keys.drain() {
        post_tagged_key(src, kc, false, None);
    }
}

pub fn run_daemon() {
    let ev_src = enable_background_cursor_control();
    let (granted, w, h) = probe_accessibility(false);
    let globals = GLOBALS.get_or_init(|| Globals {
        state: Mutex::new(DaemonState {
            targets: Vec::new(),
            cursor_locked: false,
            active_remote: None,
            prev_mod_flags: 0,
            slave_active: false,
            slave_entry_edge: KvmEdgeSide::Left,
            slave_x: f64::from(w) / 2.0,
            slave_y: f64::from(h) / 2.0,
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
        }),
        stdout_lock: Mutex::new(std::io::stdout()),
        last_hb_ms: AtomicI64::new(now_ms()),
        stdin_alive: AtomicBool::new(true),
        seq: AtomicU32::new(1),
        tap_port: AtomicPtr::new(ptr::null_mut()),
        event_source: AtomicPtr::new(ev_src),
    });

    emit_frame(
        globals,
        &SidecarIpcFrame::Control(KvmControlFrame::LocalScreenInfo {
            width: w,
            height: h,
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
                release_master_capture_visuals(&mut st);
                release_slave_keys(src, &mut st);
            } else {
                unsafe {
                    let _ = CGAssociateMouseAndMouseCursorPosition(true);
                    let _ = CGDisplayShowCursor(K_CG_NULL_DIRECT_DISPLAY);
                }
            }
            std::process::exit(0);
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
                release_master_capture_visuals(&mut st);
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
            g.last_hb_ms.store(now_ms(), Ordering::Relaxed);
        }
        SidecarIpcFrame::Control(KvmControlFrame::ConfigureMaster {
            targets,
            cursor_locked,
        }) => {
            if let Ok(mut st) = g.state.lock() {
                if let Some((ref act_id, _)) = st.active_remote {
                    if !targets.iter().any(|t| t.node_id == *act_id) {
                        st.active_remote = None;
                        release_master_capture_visuals(&mut st);
                    }
                }
                st.targets = targets;
                st.cursor_locked = cursor_locked;
            }
        }
        SidecarIpcFrame::Control(KvmControlFrame::ForceReleaseMaster) => {
            if let Ok(mut st) = g.state.lock() {
                st.active_remote = None;
                release_master_capture_visuals(&mut st);
            }
        }
        SidecarIpcFrame::Control(KvmControlFrame::EdgeReturn {
            return_edge,
            norm_pos,
        }) => {
            let b = desktop_bounds();
            let fw = b.width();
            let fh = b.height();
            let ratio = f64::from(norm_pos) / 65535.0;
            let pt = match return_edge {
                KvmEdgeSide::Left => CGPoint {
                    x: b.min_x + 6.0,
                    y: b.min_y + (ratio * fh).clamp(8.0, fh - 8.0),
                },
                KvmEdgeSide::Right => CGPoint {
                    x: (b.max_x - 6.0).max(b.min_x + 6.0),
                    y: b.min_y + (ratio * fh).clamp(8.0, fh - 8.0),
                },
                KvmEdgeSide::Top => CGPoint {
                    x: b.min_x + (ratio * fw).clamp(8.0, fw - 8.0),
                    y: b.min_y + 6.0,
                },
                KvmEdgeSide::Bottom => CGPoint {
                    x: b.min_x + (ratio * fw).clamp(8.0, fw - 8.0),
                    y: (b.max_y - 6.0).max(b.min_y + 6.0),
                },
            };
            if let Ok(mut st) = g.state.lock() {
                st.active_remote = None;
                unsafe {
                    let _ = CGAssociateMouseAndMouseCursorPosition(true);
                    let _ = CGWarpMouseCursorPosition(pt);
                }
                show_cursor_if_needed(&mut st);
            }
        }
        SidecarIpcFrame::Control(KvmControlFrame::ScreenEnter {
            entry_edge,
            norm_pos,
            ..
        }) => {
            let b = desktop_bounds();
            let fw = b.width();
            let fh = b.height();
            let ratio = f64::from(norm_pos) / 65535.0;
            let src = g.event_source.load(Ordering::Relaxed).cast_const();
            if let Ok(mut st) = g.state.lock() {
                st.slave_active = true;
                st.slave_entry_edge = entry_edge;
                match entry_edge {
                    KvmEdgeSide::Left => {
                        st.slave_x = b.min_x + 4.0;
                        st.slave_y = b.min_y + (ratio * fh).clamp(4.0, fh - 4.0);
                    }
                    KvmEdgeSide::Right => {
                        st.slave_x = b.max_x - 4.0;
                        st.slave_y = b.min_y + (ratio * fh).clamp(4.0, fh - 4.0);
                    }
                    KvmEdgeSide::Top => {
                        st.slave_x = b.min_x + (ratio * fw).clamp(4.0, fw - 4.0);
                        st.slave_y = b.min_y + 4.0;
                    }
                    KvmEdgeSide::Bottom => {
                        st.slave_x = b.min_x + (ratio * fw).clamp(4.0, fw - 4.0);
                        st.slave_y = b.max_y - 4.0;
                    }
                }
                let pt = CGPoint {
                    x: st.slave_x,
                    y: st.slave_y,
                };
                show_cursor_if_needed(&mut st);
                unsafe {
                    let _ = CGWarpMouseCursorPosition(pt);
                }
                post_tagged_mouse(src, K_CG_EVENT_MOUSE_MOVED, pt, 0, 0);
            }
        }
        SidecarIpcFrame::Control(KvmControlFrame::ScreenLeave) => {
            let b = desktop_bounds();
            let src = g.event_source.load(Ordering::Relaxed).cast_const();
            if let Ok(mut st) = g.state.lock() {
                st.slave_active = false;
                release_slave_keys(src, &mut st);
                hide_cursor_if_needed(&mut st, b);
            }
        }
        SidecarIpcFrame::Control(KvmControlFrame::ReleaseAllKeys) => {
            let src = g.event_source.load(Ordering::Relaxed).cast_const();
            if let Ok(mut st) = g.state.lock() {
                release_slave_keys(src, &mut st);
            }
        }
        SidecarIpcFrame::Control(KvmControlFrame::MouseButton { button, down, .. }) => {
            let src = g.event_source.load(Ordering::Relaxed).cast_const();
            let now = now_ms();
            if let Ok(mut st) = g.state.lock() {
                if !st.slave_active {
                    return;
                }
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
                post_tagged_mouse(src, ev_type, pt, cg_btn, st.click_count.max(1));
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
                if !st.slave_active {
                    return;
                }
                if down {
                    st.slave_held_keys.insert(kc);
                } else {
                    st.slave_held_keys.remove(&kc);
                }
                post_tagged_key(src, kc, down, Some(mod_bitmap_to_cg_flags(modifiers)));
            }
        }
        SidecarIpcFrame::Datagram { raw, .. } => {
            let Some(dgram) = KvmDatagram::decode(&raw) else {
                return;
            };
            let src = g.event_source.load(Ordering::Relaxed).cast_const();
            match dgram {
                KvmDatagram::MouseDelta { dx, dy, .. } => handle_slave_mouse_delta(g, dx, dy),
                KvmDatagram::Wheel { dx, dy, pixel } => post_tagged_wheel(src, dx, dy, pixel),
            }
        }
        SidecarIpcFrame::Control(_) => {}
    }
}

fn handle_slave_mouse_delta(g: &Globals, dx: i16, dy: i16) {
    let b = desktop_bounds();
    let fw = b.width();
    let fh = b.height();
    let src = g.event_source.load(Ordering::Relaxed).cast_const();
    let mut return_msg: Option<(KvmEdgeSide, u16)> = None;

    if let Ok(mut st) = g.state.lock() {
        if !st.slave_active {
            return;
        }
        let nx = st.slave_x + f64::from(dx);
        let ny = st.slave_y + f64::from(dy);
        let in_corner = (nx < b.min_x + CORNER_DEAD_ZONE_PX || nx > b.max_x - CORNER_DEAD_ZONE_PX)
            && (ny < b.min_y + CORNER_DEAD_ZONE_PX || ny > b.max_y - CORNER_DEAD_ZONE_PX);

        if !in_corner {
            match st.slave_entry_edge {
                KvmEdgeSide::Left if nx <= b.min_x && dx < 0 => {
                    return_msg = Some((KvmEdgeSide::Left, norm_ratio(ny - b.min_y, fh)));
                }
                KvmEdgeSide::Right if nx >= b.max_x - 1.0 && dx > 0 => {
                    return_msg = Some((KvmEdgeSide::Right, norm_ratio(ny - b.min_y, fh)));
                }
                KvmEdgeSide::Top if ny <= b.min_y && dy < 0 => {
                    return_msg = Some((KvmEdgeSide::Top, norm_ratio(nx - b.min_x, fw)));
                }
                KvmEdgeSide::Bottom if ny >= b.max_y - 1.0 && dy > 0 => {
                    return_msg = Some((KvmEdgeSide::Bottom, norm_ratio(nx - b.min_x, fw)));
                }
                _ => {}
            }
        }

        if return_msg.is_some() {
            st.slave_active = false;
            release_slave_keys(src, &mut st);
            hide_cursor_if_needed(&mut st, b);
        } else {
            st.slave_x = nx.clamp(b.min_x, b.max_x - 1.0);
            st.slave_y = ny.clamp(b.min_y, b.max_y - 1.0);
            let pt = CGPoint {
                x: st.slave_x,
                y: st.slave_y,
            };
            let (ev_type, btn) = if st.slave_left_down {
                (K_CG_EVENT_LEFT_MOUSE_DRAGGED, 0)
            } else if st.slave_right_down {
                (K_CG_EVENT_RIGHT_MOUSE_DRAGGED, 1)
            } else if st.slave_other_down {
                (K_CG_EVENT_OTHER_MOUSE_DRAGGED, 2)
            } else {
                (K_CG_EVENT_MOUSE_MOVED, 0)
            };
            unsafe {
                let _ = CGWarpMouseCursorPosition(pt);
            }
            post_tagged_mouse(src, ev_type, pt, btn, 0);
        }
    }

    if let Some((return_edge, norm_pos)) = return_msg {
        emit_frame(
            g,
            &SidecarIpcFrame::Control(KvmControlFrame::EdgeReturn {
                return_edge,
                norm_pos,
            }),
        );
    }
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
                if st.active_remote.take().is_some() {
                    released = true;
                }
                release_master_capture_visuals(&mut st);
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

    if let Some((target_id, _)) = st.active_remote.clone() {
        drop(st);
        swallow_and_forward_remote(g, &target_id, event_type, event, flags, mods);
        return ptr::null_mut();
    }

    let is_mouse_activity = matches!(
        event_type,
        K_CG_EVENT_MOUSE_MOVED
            | K_CG_EVENT_LEFT_MOUSE_DOWN
            | K_CG_EVENT_RIGHT_MOUSE_DOWN
            | K_CG_EVENT_OTHER_MOUSE_DOWN
            | K_CG_EVENT_LEFT_MOUSE_DRAGGED
            | K_CG_EVENT_RIGHT_MOUSE_DRAGGED
    );
    if !st.slave_active && st.cursor_hidden && is_mouse_activity {
        show_cursor_if_needed(&mut st);
    }

    // Local Master mode: check edge hit on mouse move when unlocked.
    if !st.cursor_locked
        && !st.targets.is_empty()
        && matches!(
            event_type,
            K_CG_EVENT_MOUSE_MOVED | K_CG_EVENT_LEFT_MOUSE_DRAGGED | K_CG_EVENT_RIGHT_MOUSE_DRAGGED
        )
    {
        let loc = unsafe { CGEventGetLocation(event) };
        let dx = unsafe { CGEventGetIntegerValueField(event, FIELD_MOUSE_DELTA_X) };
        let dy = unsafe { CGEventGetIntegerValueField(event, FIELD_MOUSE_DELTA_Y) };
        let b = desktop_bounds();
        let fw = b.width();
        let fh = b.height();
        let in_corner = (loc.x < b.min_x + CORNER_DEAD_ZONE_PX
            || loc.x > b.max_x - CORNER_DEAD_ZONE_PX)
            && (loc.y < b.min_y + CORNER_DEAD_ZONE_PX || loc.y > b.max_y - CORNER_DEAD_ZONE_PX);

        if !in_corner {
            let crossed = st.targets.iter().find_map(|t| match t.edge {
                KvmEdgeSide::Left if loc.x <= b.min_x + 1.0 && dx < 0 => Some((
                    t.node_id.clone(),
                    KvmEdgeSide::Left,
                    norm_ratio(loc.y - b.min_y, fh),
                )),
                KvmEdgeSide::Right if loc.x >= b.max_x - 2.0 && dx > 0 => Some((
                    t.node_id.clone(),
                    KvmEdgeSide::Right,
                    norm_ratio(loc.y - b.min_y, fh),
                )),
                KvmEdgeSide::Top if loc.y <= b.min_y + 1.0 && dy < 0 => Some((
                    t.node_id.clone(),
                    KvmEdgeSide::Top,
                    norm_ratio(loc.x - b.min_x, fw),
                )),
                KvmEdgeSide::Bottom if loc.y >= b.max_y - 2.0 && dy > 0 => Some((
                    t.node_id.clone(),
                    KvmEdgeSide::Bottom,
                    norm_ratio(loc.x - b.min_x, fw),
                )),
                _ => None,
            });
            if let Some((target_id, edge, norm_pos)) = crossed {
                st.active_remote = Some((target_id.clone(), edge));
                hide_cursor_if_needed(&mut st, b);
                unsafe {
                    let _ = CGAssociateMouseAndMouseCursorPosition(false);
                }
                drop(st);
                emit_frame(
                    g,
                    &SidecarIpcFrame::Control(KvmControlFrame::ScreenEnter {
                        target_node_id: target_id,
                        entry_edge: opposite_edge(edge),
                        norm_pos,
                        modifiers: mods,
                    }),
                );
                return ptr::null_mut();
            }
        }
    }

    event
}

fn swallow_and_forward_remote(
    g: &Globals,
    target_id: &str,
    event_type: u32,
    event: CGEventRef,
    flags: u64,
    mods: u8,
) {
    match event_type {
        K_CG_EVENT_MOUSE_MOVED
        | K_CG_EVENT_LEFT_MOUSE_DRAGGED
        | K_CG_EVENT_RIGHT_MOUSE_DRAGGED
        | K_CG_EVENT_OTHER_MOUSE_DRAGGED => {
            let dx = unsafe { CGEventGetIntegerValueField(event, FIELD_MOUSE_DELTA_X) }
                .clamp(i64::from(i16::MIN), i64::from(i16::MAX)) as i16;
            let dy = unsafe { CGEventGetIntegerValueField(event, FIELD_MOUSE_DELTA_Y) }
                .clamp(i64::from(i16::MIN), i64::from(i16::MAX)) as i16;
            if dx != 0 || dy != 0 {
                let seq = g.seq.fetch_add(1, Ordering::Relaxed);
                let raw = KvmDatagram::MouseDelta { seq, dx, dy }.encode();
                emit_frame(
                    g,
                    &SidecarIpcFrame::Datagram {
                        target_node_id: target_id.to_string(),
                        raw,
                    },
                );
            }
        }
        K_CG_EVENT_SCROLL_WHEEL => {
            let dy = unsafe { CGEventGetIntegerValueField(event, FIELD_SCROLL_DELTA_AXIS_1) }
                .clamp(-1000, 1000) as i16;
            let dx = unsafe { CGEventGetIntegerValueField(event, FIELD_SCROLL_DELTA_AXIS_2) }
                .clamp(-1000, 1000) as i16;
            if dx != 0 || dy != 0 {
                let raw = KvmDatagram::Wheel {
                    dx: dx.saturating_mul(12),
                    dy: dy.saturating_mul(12),
                    pixel: true,
                }
                .encode();
                emit_frame(
                    g,
                    &SidecarIpcFrame::Datagram {
                        target_node_id: target_id.to_string(),
                        raw,
                    },
                );
            }
        }
        K_CG_EVENT_LEFT_MOUSE_DOWN | K_CG_EVENT_LEFT_MOUSE_UP => {
            emit_frame(
                g,
                &SidecarIpcFrame::Control(KvmControlFrame::MouseButton {
                    button: 0,
                    down: event_type == K_CG_EVENT_LEFT_MOUSE_DOWN,
                    modifiers: mods,
                }),
            );
        }
        K_CG_EVENT_RIGHT_MOUSE_DOWN | K_CG_EVENT_RIGHT_MOUSE_UP => {
            emit_frame(
                g,
                &SidecarIpcFrame::Control(KvmControlFrame::MouseButton {
                    button: 1,
                    down: event_type == K_CG_EVENT_RIGHT_MOUSE_DOWN,
                    modifiers: mods,
                }),
            );
        }
        K_CG_EVENT_OTHER_MOUSE_DOWN | K_CG_EVENT_OTHER_MOUSE_UP => {
            emit_frame(
                g,
                &SidecarIpcFrame::Control(KvmControlFrame::MouseButton {
                    button: 2,
                    down: event_type == K_CG_EVENT_OTHER_MOUSE_DOWN,
                    modifiers: mods,
                }),
            );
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
                let down = if let Ok(mut st) = g.state.lock() {
                    let mask = match kc {
                        59 | 62 => FLAG_CTRL,
                        56 | 60 => FLAG_SHIFT,
                        58 | 61 => FLAG_ALT,
                        55 | 54 => FLAG_CMD,
                        57 => FLAG_CAPS,
                        _ => 0,
                    };
                    st.prev_mod_flags = flags;
                    (flags & mask) != 0
                } else {
                    false
                };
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

fn norm_ratio(val: f64, span: f64) -> u16 {
    if span <= 1.0 {
        return 32768;
    }
    ((val / span).clamp(0.0, 1.0) * 65535.0) as u16
}
