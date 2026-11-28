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
use crate::kvm_macos_ffi::{
    cg_flags_to_mod_bitmap, kAXTrustedCheckOptionPrompt, kCFBooleanTrue, kCFRunLoopCommonModes,
    mod_bitmap_to_cg_flags, AXIsProcessTrusted, AXIsProcessTrustedWithOptions, CFDictionaryCreate,
    CFMachPortCreateRunLoopSource, CFRelease, CFRunLoopAddSource, CFRunLoopGetCurrent,
    CFRunLoopRun, CFTypeRef, CGAssociateMouseAndMouseCursorPosition, CGDisplayHideCursor,
    CGDisplayPixelsHigh, CGDisplayPixelsWide, CGDisplayShowCursor, CGEventCreateKeyboardEvent,
    CGEventCreateMouseEvent, CGEventCreateScrollWheelEvent, CGEventGetFlags,
    CGEventGetIntegerValueField, CGEventGetLocation, CGEventPost, CGEventRef, CGEventSetFlags,
    CGEventSetIntegerValueField, CGEventTapCreate, CGEventTapEnable, CGEventTapProxy,
    CGMainDisplayID, CGPoint, CGWarpMouseCursorPosition, CORNER_DEAD_ZONE_PX,
    FIELD_EVENT_SOURCE_USER_DATA, FIELD_KEYBOARD_KEYCODE, FIELD_MOUSE_DELTA_X, FIELD_MOUSE_DELTA_Y,
    FIELD_SCROLL_DELTA_AXIS_1, FIELD_SCROLL_DELTA_AXIS_2, FLAG_ALT, FLAG_CAPS, FLAG_CMD, FLAG_CTRL,
    FLAG_SHIFT, K_CG_EVENT_FLAGS_CHANGED, K_CG_EVENT_KEY_DOWN, K_CG_EVENT_KEY_UP,
    K_CG_EVENT_LEFT_MOUSE_DOWN, K_CG_EVENT_LEFT_MOUSE_DRAGGED, K_CG_EVENT_LEFT_MOUSE_UP,
    K_CG_EVENT_MOUSE_MOVED, K_CG_EVENT_OTHER_MOUSE_DOWN, K_CG_EVENT_OTHER_MOUSE_DRAGGED,
    K_CG_EVENT_OTHER_MOUSE_UP, K_CG_EVENT_RIGHT_MOUSE_DOWN, K_CG_EVENT_RIGHT_MOUSE_DRAGGED,
    K_CG_EVENT_RIGHT_MOUSE_UP, K_CG_EVENT_SCROLL_WHEEL, K_CG_EVENT_TAP_DISABLED_BY_TIMEOUT,
    K_CG_EVENT_TAP_DISABLED_BY_USER, K_CG_EVENT_TAP_OPTION_DEFAULT, K_CG_HEAD_INSERT_EVENT_TAP,
    K_CG_HID_EVENT_TAP, SELF_INJECTED_TAG,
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
}

static GLOBALS: OnceLock<Globals> = OnceLock::new();

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_millis() as i64)
}

pub fn probe_accessibility(prompt: bool) -> (bool, u32, u32) {
    let granted = unsafe {
        if prompt {
            let keys = [kAXTrustedCheckOptionPrompt as CFTypeRef];
            let vals = [kCFBooleanTrue];
            let dict = CFDictionaryCreate(
                ptr::null(),
                keys.as_ptr(),
                vals.as_ptr(),
                1,
                ptr::null(),
                ptr::null(),
            );
            let ok = AXIsProcessTrustedWithOptions(dict);
            if !dict.is_null() {
                CFRelease(dict as CFTypeRef);
            }
            ok
        } else {
            AXIsProcessTrusted()
        }
    };
    let (w, h) = screen_bounds();
    (granted, w, h)
}

fn screen_bounds() -> (u32, u32) {
    unsafe {
        let id = CGMainDisplayID();
        let w = CGDisplayPixelsWide(id).max(640) as u32;
        let h = CGDisplayPixelsHigh(id).max(480) as u32;
        (w, h)
    }
}

fn emit_frame(g: &Globals, frame: &SidecarIpcFrame) {
    if let Ok(mut out) = g.stdout_lock.lock() {
        let _ = write_sidecar_frame(&mut *out, frame);
    }
}

fn release_master_capture_visuals(st: &mut DaemonState) {
    unsafe {
        let _ = CGAssociateMouseAndMouseCursorPosition(true);
        if st.cursor_hidden {
            let _ = CGDisplayShowCursor(CGMainDisplayID());
            st.cursor_hidden = false;
        }
    }
}

fn release_slave_keys(st: &mut DaemonState) {
    for kc in st.slave_held_keys.drain() {
        unsafe {
            let ev = CGEventCreateKeyboardEvent(ptr::null(), kc, false);
            if !ev.is_null() {
                CGEventSetIntegerValueField(ev, FIELD_EVENT_SOURCE_USER_DATA, SELF_INJECTED_TAG);
                CGEventPost(K_CG_HID_EVENT_TAP, ev);
                CFRelease(ev.cast_const());
            }
        }
    }
    st.slave_left_down = false;
}

pub fn run_daemon() {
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
            slave_held_keys: HashSet::new(),
            cursor_hidden: false,
        }),
        stdout_lock: Mutex::new(std::io::stdout()),
        last_hb_ms: AtomicI64::new(now_ms()),
        stdin_alive: AtomicBool::new(true),
        seq: AtomicU32::new(1),
        tap_port: AtomicPtr::new(ptr::null_mut()),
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
            if let Ok(mut st) = g.state.lock() {
                release_master_capture_visuals(&mut st);
                release_slave_keys(&mut st);
            } else {
                unsafe {
                    let _ = CGAssociateMouseAndMouseCursorPosition(true);
                    let _ = CGDisplayShowCursor(CGMainDisplayID());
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
            if let Ok(mut st) = g.state.lock() {
                release_master_capture_visuals(&mut st);
                release_slave_keys(&mut st);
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
            let (w, h) = screen_bounds();
            let fw = f64::from(w);
            let fh = f64::from(h);
            let ratio = f64::from(norm_pos) / 65535.0;
            let pt = match return_edge {
                KvmEdgeSide::Left => CGPoint {
                    x: 6.0,
                    y: (ratio * fh).clamp(8.0, fh - 8.0),
                },
                KvmEdgeSide::Right => CGPoint {
                    x: (fw - 6.0).max(6.0),
                    y: (ratio * fh).clamp(8.0, fh - 8.0),
                },
                KvmEdgeSide::Top => CGPoint {
                    x: (ratio * fw).clamp(8.0, fw - 8.0),
                    y: 6.0,
                },
                KvmEdgeSide::Bottom => CGPoint {
                    x: (ratio * fw).clamp(8.0, fw - 8.0),
                    y: (fh - 6.0).max(6.0),
                },
            };
            if let Ok(mut st) = g.state.lock() {
                st.active_remote = None;
                unsafe {
                    let _ = CGWarpMouseCursorPosition(pt);
                }
                release_master_capture_visuals(&mut st);
            }
        }
        SidecarIpcFrame::Control(KvmControlFrame::ScreenEnter {
            entry_edge,
            norm_pos,
            ..
        }) => {
            let (w, h) = screen_bounds();
            let fw = f64::from(w);
            let fh = f64::from(h);
            let ratio = f64::from(norm_pos) / 65535.0;
            if let Ok(mut st) = g.state.lock() {
                st.slave_active = true;
                st.slave_entry_edge = entry_edge;
                match entry_edge {
                    KvmEdgeSide::Left => {
                        st.slave_x = 4.0;
                        st.slave_y = (ratio * fh).clamp(4.0, fh - 4.0);
                    }
                    KvmEdgeSide::Right => {
                        st.slave_x = fw - 4.0;
                        st.slave_y = (ratio * fh).clamp(4.0, fh - 4.0);
                    }
                    KvmEdgeSide::Top => {
                        st.slave_x = (ratio * fw).clamp(4.0, fw - 4.0);
                        st.slave_y = 4.0;
                    }
                    KvmEdgeSide::Bottom => {
                        st.slave_x = (ratio * fw).clamp(4.0, fw - 4.0);
                        st.slave_y = fh - 4.0;
                    }
                }
                let pt = CGPoint {
                    x: st.slave_x,
                    y: st.slave_y,
                };
                unsafe {
                    let _ = CGWarpMouseCursorPosition(pt);
                }
            }
        }
        SidecarIpcFrame::Control(KvmControlFrame::ScreenLeave) => {
            if let Ok(mut st) = g.state.lock() {
                st.slave_active = false;
                release_slave_keys(&mut st);
            }
        }
        SidecarIpcFrame::Control(KvmControlFrame::ReleaseAllKeys) => {
            if let Ok(mut st) = g.state.lock() {
                release_slave_keys(&mut st);
            }
        }
        SidecarIpcFrame::Control(KvmControlFrame::MouseButton { button, down, .. }) => {
            if let Ok(mut st) = g.state.lock() {
                if !st.slave_active {
                    return;
                }
                if button == 0 {
                    st.slave_left_down = down;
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
                unsafe {
                    let ev = CGEventCreateMouseEvent(ptr::null(), ev_type, pt, cg_btn);
                    if !ev.is_null() {
                        CGEventSetIntegerValueField(
                            ev,
                            FIELD_EVENT_SOURCE_USER_DATA,
                            SELF_INJECTED_TAG,
                        );
                        CGEventPost(K_CG_HID_EVENT_TAP, ev);
                        CFRelease(ev.cast_const());
                    }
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
            if let Ok(mut st) = g.state.lock() {
                if !st.slave_active {
                    return;
                }
                if down {
                    st.slave_held_keys.insert(kc);
                } else {
                    st.slave_held_keys.remove(&kc);
                }
                unsafe {
                    let ev = CGEventCreateKeyboardEvent(ptr::null(), kc, down);
                    if !ev.is_null() {
                        CGEventSetFlags(ev, mod_bitmap_to_cg_flags(modifiers));
                        CGEventSetIntegerValueField(
                            ev,
                            FIELD_EVENT_SOURCE_USER_DATA,
                            SELF_INJECTED_TAG,
                        );
                        CGEventPost(K_CG_HID_EVENT_TAP, ev);
                        CFRelease(ev.cast_const());
                    }
                }
            }
        }
        SidecarIpcFrame::Datagram { raw, .. } => {
            let Some(dgram) = KvmDatagram::decode(&raw) else {
                return;
            };
            match dgram {
                KvmDatagram::MouseDelta { dx, dy, .. } => handle_slave_mouse_delta(g, dx, dy),
                KvmDatagram::Wheel { dx, dy, pixel } => unsafe {
                    let units = u32::from(!pixel);
                    let ev = CGEventCreateScrollWheelEvent(
                        ptr::null(),
                        units,
                        2,
                        i32::from(dy),
                        i32::from(dx),
                    );
                    if !ev.is_null() {
                        CGEventSetIntegerValueField(
                            ev,
                            FIELD_EVENT_SOURCE_USER_DATA,
                            SELF_INJECTED_TAG,
                        );
                        CGEventPost(K_CG_HID_EVENT_TAP, ev);
                        CFRelease(ev.cast_const());
                    }
                },
            }
        }
        SidecarIpcFrame::Control(_) => {}
    }
}

fn handle_slave_mouse_delta(g: &Globals, dx: i16, dy: i16) {
    let (w, h) = screen_bounds();
    let fw = f64::from(w);
    let fh = f64::from(h);
    let mut return_msg: Option<(KvmEdgeSide, u16)> = None;

    if let Ok(mut st) = g.state.lock() {
        if !st.slave_active {
            return;
        }
        let nx = st.slave_x + f64::from(dx);
        let ny = st.slave_y + f64::from(dy);
        let in_corner = (nx < CORNER_DEAD_ZONE_PX || nx > fw - CORNER_DEAD_ZONE_PX)
            && (ny < CORNER_DEAD_ZONE_PX || ny > fh - CORNER_DEAD_ZONE_PX);

        if !in_corner {
            match st.slave_entry_edge {
                KvmEdgeSide::Left if nx <= 0.0 && dx < 0 => {
                    return_msg = Some((KvmEdgeSide::Left, norm_ratio(ny, fh)));
                }
                KvmEdgeSide::Right if nx >= fw - 1.0 && dx > 0 => {
                    return_msg = Some((KvmEdgeSide::Right, norm_ratio(ny, fh)));
                }
                KvmEdgeSide::Top if ny <= 0.0 && dy < 0 => {
                    return_msg = Some((KvmEdgeSide::Top, norm_ratio(nx, fw)));
                }
                KvmEdgeSide::Bottom if ny >= fh - 1.0 && dy > 0 => {
                    return_msg = Some((KvmEdgeSide::Bottom, norm_ratio(nx, fw)));
                }
                _ => {}
            }
        }

        if return_msg.is_some() {
            st.slave_active = false;
            release_slave_keys(&mut st);
        } else {
            st.slave_x = nx.clamp(0.0, fw - 1.0);
            st.slave_y = ny.clamp(0.0, fh - 1.0);
            let pt = CGPoint {
                x: st.slave_x,
                y: st.slave_y,
            };
            let ev_type = if st.slave_left_down {
                K_CG_EVENT_LEFT_MOUSE_DRAGGED
            } else {
                K_CG_EVENT_MOUSE_MOVED
            };
            unsafe {
                let _ = CGWarpMouseCursorPosition(pt);
                let ev = CGEventCreateMouseEvent(ptr::null(), ev_type, pt, 0);
                if !ev.is_null() {
                    CGEventSetIntegerValueField(
                        ev,
                        FIELD_EVENT_SOURCE_USER_DATA,
                        SELF_INJECTED_TAG,
                    );
                    CGEventPost(K_CG_HID_EVENT_TAP, ev);
                    CFRelease(ev.cast_const());
                }
            }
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
        let (w, h) = screen_bounds();
        let fw = f64::from(w);
        let fh = f64::from(h);
        let in_corner = (loc.x < CORNER_DEAD_ZONE_PX || loc.x > fw - CORNER_DEAD_ZONE_PX)
            && (loc.y < CORNER_DEAD_ZONE_PX || loc.y > fh - CORNER_DEAD_ZONE_PX);

        if !in_corner {
            let crossed = st.targets.iter().find_map(|t| match t.edge {
                KvmEdgeSide::Left if loc.x <= 1.0 && dx < 0 => {
                    Some((t.node_id.clone(), KvmEdgeSide::Left, norm_ratio(loc.y, fh)))
                }
                KvmEdgeSide::Right if loc.x >= fw - 2.0 && dx > 0 => {
                    Some((t.node_id.clone(), KvmEdgeSide::Right, norm_ratio(loc.y, fh)))
                }
                KvmEdgeSide::Top if loc.y <= 1.0 && dy < 0 => {
                    Some((t.node_id.clone(), KvmEdgeSide::Top, norm_ratio(loc.x, fw)))
                }
                KvmEdgeSide::Bottom if loc.y >= fh - 2.0 && dy > 0 => Some((
                    t.node_id.clone(),
                    KvmEdgeSide::Bottom,
                    norm_ratio(loc.x, fw),
                )),
                _ => None,
            });
            if let Some((target_id, edge, norm_pos)) = crossed {
                st.active_remote = Some((target_id.clone(), edge));
                unsafe {
                    let _ = CGAssociateMouseAndMouseCursorPosition(false);
                    if !st.cursor_hidden {
                        let _ = CGDisplayHideCursor(CGMainDisplayID());
                        st.cursor_hidden = true;
                    }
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
