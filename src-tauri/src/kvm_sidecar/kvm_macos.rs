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
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

#[path = "kvm_macos_inject.rs"]
mod inject;
use inject::{crossing_step, forward_macos_wheel, handle_stdin_frame, mouse_delta_precise};

use aiter_lib::contracts::KvmCaptureIssue;
use aiter_lib::services::peer_link::kvm_pointer::{
    Capture, EdgeDwell, Motion, Point, Screen, KVM_EDGE_DWELL_MS,
};
use aiter_lib::services::peer_link::kvm_wire::{
    queue_sidecar_frame, read_sidecar_frame, write_sidecar_frame_buf, KvmControlFrame,
    KvmEdgeTarget, PointerSample, SidecarIpcFrame, SidecarOutbox, CONTROL_QUEUE_CAPACITY,
    MOD_CAPS_LOCK,
};

use crate::kvm_macos_ffi::{
    cg_flags_to_mod_bitmap, enable_background_cursor_control, event_keycode, held_modifiers,
    kCFRunLoopCommonModes, key_transition, post_tagged_key, post_tagged_mouse, AXIsProcessTrusted,
    CFMachPortCreateRunLoopSource, CFRunLoopAddSource, CFRunLoopGetCurrent, CFRunLoopRun,
    CGAssociateMouseAndMouseCursorPosition, CGDisplayHideCursor, CGDisplayShowCursor,
    CGEventGetFlags, CGEventGetIntegerValueField, CGEventGetLocation, CGEventRef, CGEventTapCreate,
    CGEventTapEnable, CGEventTapProxy, CGPoint, CGWarpMouseCursorPosition, DesktopBounds,
    IsSecureEventInputEnabled, FIELD_EVENT_SOURCE_USER_DATA, FLAG_ALT, FLAG_CAPS, FLAG_CMD,
    FLAG_CTRL, K_CG_EVENT_FLAGS_CHANGED, K_CG_EVENT_KEY_DOWN, K_CG_EVENT_KEY_UP,
    K_CG_EVENT_LEFT_MOUSE_DOWN, K_CG_EVENT_LEFT_MOUSE_DRAGGED, K_CG_EVENT_LEFT_MOUSE_UP,
    K_CG_EVENT_MOUSE_MOVED, K_CG_EVENT_OTHER_MOUSE_DOWN, K_CG_EVENT_OTHER_MOUSE_DRAGGED,
    K_CG_EVENT_OTHER_MOUSE_UP, K_CG_EVENT_RIGHT_MOUSE_DOWN, K_CG_EVENT_RIGHT_MOUSE_DRAGGED,
    K_CG_EVENT_RIGHT_MOUSE_UP, K_CG_EVENT_SCROLL_WHEEL, K_CG_EVENT_TAP_DISABLED_BY_TIMEOUT,
    K_CG_EVENT_TAP_DISABLED_BY_USER, K_CG_EVENT_TAP_OPTION_DEFAULT, K_CG_HEAD_INSERT_EVENT_TAP,
    K_CG_HID_EVENT_TAP, K_CG_NULL_DIRECT_DISPLAY, SELF_INJECTED_TAG,
};

const OUTBOUND_MOTION_COALESCE: Duration = Duration::from_millis(4);

struct DaemonState {
    targets: Vec<KvmEdgeTarget>,
    cursor_locked: bool,
    active_remote: Option<Capture>,
    last_local_point: Option<Point>,
    edge_dwell: EdgeDwell,
    master_caps_lock: bool,
    local_held_keys: HashSet<u16>,
    pre_entry_held_keys: HashSet<u16>,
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
    wheel_carry: (f64, f64),
    pixel_wheel_carry: (f64, f64),
    cursor_hidden: bool,
    cursor_detached: bool,
}

struct Globals {
    state: Mutex<DaemonState>,
    outbox: Arc<SidecarOutbox>,
    inbox: Arc<SidecarOutbox>,
    last_hb_ms: AtomicI64,
    last_display_check: AtomicI64,
    stdin_alive: AtomicBool,
    secure_input_active: AtomicBool,
    tap_port: AtomicPtr<c_void>,
    event_source: AtomicPtr<c_void>,
}

static GLOBALS: OnceLock<Globals> = OnceLock::new();

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_millis() as i64)
}

fn emit_frame(g: &Globals, frame: SidecarIpcFrame) -> bool {
    let queued = queue_sidecar_frame(&g.outbox, frame);
    if !queued && g.outbox.is_closed() {
        g.stdin_alive.store(false, Ordering::Release);
    }
    queued
}

fn update_secure_input(g: &Globals) -> bool {
    // SAFETY: IsSecureEventInputEnabled takes no parameters and reads system secure-input state.
    let active = unsafe { IsSecureEventInputEnabled() };
    let prev = g.secure_input_active.swap(active, Ordering::AcqRel);
    if active != prev {
        let issue = active.then_some(KvmCaptureIssue::SecureInputActive);
        emit_frame(
            g,
            SidecarIpcFrame::Control(KvmControlFrame::CaptureIssue { issue }),
        );
    }
    active
}

fn hide_cursor_if_needed(st: &mut DaemonState) {
    // SAFETY: CoreGraphics display cursor visibility call with null display constant.
    unsafe {
        if !st.cursor_hidden && CGDisplayHideCursor(K_CG_NULL_DIRECT_DISPLAY) == 0 {
            st.cursor_hidden = true;
        }
    }
}

fn show_cursor_if_needed(st: &mut DaemonState) {
    // SAFETY: CoreGraphics display cursor visibility call with null display constant.
    unsafe {
        if st.cursor_hidden && CGDisplayShowCursor(K_CG_NULL_DIRECT_DISPLAY) == 0 {
            st.cursor_hidden = false;
        }
    }
}

fn release_master_capture_visuals(st: &mut DaemonState) {
    // SAFETY: Re-couples mouse motion and cursor position on main thread/daemon exit.
    if st.cursor_detached && unsafe { CGAssociateMouseAndMouseCursorPosition(true) } == 0 {
        st.cursor_detached = false;
    }
    show_cursor_if_needed(st);
}

fn restore_capture(st: &mut DaemonState) -> bool {
    st.local_held_keys.extend(st.pre_entry_held_keys.drain());
    let Some(capture) = st.active_remote.take() else {
        release_master_capture_visuals(st);
        return false;
    };
    let entry = st.screen.clamp(capture.entry);
    // SAFETY: Warps cursor to valid clamped global screen coordinates.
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
        post_tagged_mouse(src, K_CG_EVENT_LEFT_MOUSE_UP, pt, 0, 1, 0, (0.0, 0.0));
    }
    if st.slave_right_down {
        st.slave_right_down = false;
        post_tagged_mouse(src, K_CG_EVENT_RIGHT_MOUSE_UP, pt, 1, 1, 0, (0.0, 0.0));
    }
    if st.slave_other_down {
        st.slave_other_down = false;
        post_tagged_mouse(src, K_CG_EVENT_OTHER_MOUSE_UP, pt, 2, 1, 0, (0.0, 0.0));
    }
    st.slave_modifiers = 0;
    for kc in st.slave_held_keys.drain() {
        post_tagged_key(src, kc, false, None, false);
    }
}

pub fn run_daemon() {
    let ev_src = enable_background_cursor_control();
    // SAFETY: AXIsProcessTrusted reads current process accessibility trust status.
    let granted = unsafe { AXIsProcessTrusted() };
    let (bounds, screen) = crate::kvm_macos_ffi::screen_layout();
    let outbox = Arc::new(SidecarOutbox::new(
        CONTROL_QUEUE_CAPACITY,
        OUTBOUND_MOTION_COALESCE,
    ));
    let inbox = Arc::new(SidecarOutbox::new(CONTROL_QUEUE_CAPACITY, Duration::ZERO));
    let globals = GLOBALS.get_or_init(|| Globals {
        state: Mutex::new(DaemonState {
            targets: Vec::new(),
            cursor_locked: false,
            active_remote: None,
            last_local_point: bounds.current_cursor_point(),
            edge_dwell: EdgeDwell::default(),
            master_caps_lock: false,
            local_held_keys: HashSet::new(),
            pre_entry_held_keys: HashSet::new(),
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
            wheel_carry: (0.0, 0.0),
            pixel_wheel_carry: (0.0, 0.0),
            cursor_hidden: false,
            cursor_detached: false,
        }),
        outbox,
        inbox,
        last_hb_ms: AtomicI64::new(now_ms()),
        last_display_check: AtomicI64::new(now_ms()),
        stdin_alive: AtomicBool::new(true),
        secure_input_active: AtomicBool::new(false),
        tap_port: AtomicPtr::new(ptr::null_mut()),
        event_source: AtomicPtr::new(ev_src),
    });

    // Dedicated stdout writer thread: callbacks never block on pipe I/O.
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
            if let Some(g) = GLOBALS.get() {
                g.stdin_alive.store(false, Ordering::Release);
            }
        });

    emit_frame(
        globals,
        SidecarIpcFrame::Control(KvmControlFrame::LocalScreenInfo {
            screen,
            accessibility_granted: granted,
        }),
    );

    // 200ms watchdog thread: guarantees local cursor restoration on crash/EOF/permission loss.
    std::thread::spawn(|| loop {
        std::thread::sleep(Duration::from_millis(200));
        let Some(g) = GLOBALS.get() else { continue };
        let hb_expired = now_ms().saturating_sub(g.last_hb_ms.load(Ordering::Relaxed)) > 900;
        // SAFETY: AXIsProcessTrusted reads current process accessibility trust status.
        let ax_ok = unsafe { AXIsProcessTrusted() };
        if !g.stdin_alive.load(Ordering::Relaxed) || hb_expired || !ax_ok {
            let src = g.event_source.load(Ordering::Relaxed).cast_const();
            if let Ok(mut st) = g.state.lock() {
                restore_capture(&mut st);
                release_slave_keys(src, &mut st);
            } else {
                // SAFETY: Fallback cleanup if state mutex cannot be acquired.
                unsafe {
                    let _ = CGAssociateMouseAndMouseCursorPosition(true);
                    let _ = CGDisplayShowCursor(K_CG_NULL_DIRECT_DISPLAY);
                }
            }
            std::process::exit(0);
        }
        let _ = update_secure_input(g);
        if let Ok(mut st) = g.state.try_lock() {
            if st.active_remote.is_none() && st.cursor_detached {
                release_master_capture_visuals(&mut st);
            }
        }
    });

    // Stdin injector thread: drains queued frames and coalesces burst pointer updates.
    let injector_inbox = Arc::clone(&globals.inbox);
    let _ = std::thread::Builder::new()
        .name("aiter-kvm-inject".into())
        .spawn(move || {
            while let Some(item) = injector_inbox.pop() {
                if let Some(g) = GLOBALS.get() {
                    handle_stdin_frame(g, SidecarIpcFrame::from(item));
                }
            }
        });

    // Stdin reader thread: receives commands & slave injection frames without blocking on CGEventPost.
    std::thread::spawn(|| {
        let mut reader = BufReader::new(std::io::stdin());
        while let Ok(frame) = read_sidecar_frame(&mut reader) {
            if let Some(g) = GLOBALS.get() {
                if matches!(frame, SidecarIpcFrame::Control(KvmControlFrame::Heartbeat)) {
                    g.last_hb_ms.store(now_ms(), Ordering::Relaxed);
                }
                let _ = queue_sidecar_frame(&g.inbox, frame);
            }
        }
        if let Some(g) = GLOBALS.get() {
            g.stdin_alive.store(false, Ordering::SeqCst);
            g.inbox.close();
            let src = g.event_source.load(Ordering::Relaxed).cast_const();
            if let Ok(mut st) = g.state.lock() {
                restore_capture(&mut st);
                release_slave_keys(src, &mut st);
            }
        }
        std::process::exit(0);
    });

    // SAFETY: Installs a process-wide HID event tap and runs the current thread's CFRunLoop.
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
            emit_frame(
                globals,
                SidecarIpcFrame::Control(KvmControlFrame::CaptureIssue {
                    issue: Some(KvmCaptureIssue::EventTapUnavailable),
                }),
            );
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
            // SAFETY: Re-enables the installed CFMachPort tap when macOS disables it on timeout.
            unsafe { CGEventTapEnable(tap, true) };
        }
        return event;
    }
    if event.is_null() {
        return event;
    }
    // SAFETY: Reading user-data tag and flags on a non-null CGEventRef provided by the tap.
    let (tag, flags) = unsafe {
        (
            CGEventGetIntegerValueField(event, FIELD_EVENT_SOURCE_USER_DATA),
            CGEventGetFlags(event),
        )
    };
    if tag == SELF_INJECTED_TAG {
        return event;
    }

    // Line 1 Hardware Escape Chord: Ctrl + Opt + Cmd + Esc (keycode 53)
    if event_type == K_CG_EVENT_KEY_DOWN {
        let kc = event_keycode(event);
        let chord = (flags & FLAG_CTRL) != 0 && (flags & FLAG_ALT) != 0 && (flags & FLAG_CMD) != 0;
        if kc == 53 && chord {
            let mut released = false;
            if let Ok(mut st) = g.state.lock() {
                released = restore_capture(&mut st);
            }
            if released {
                emit_frame(
                    g,
                    SidecarIpcFrame::Control(KvmControlFrame::EscapeTriggered),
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
            let (dx, dy) = mouse_delta_precise(event);
            if let Some(motion) = capture.advance_precise(dx, dy) {
                match motion {
                    Motion::Remote(pointer) => {
                        drop(st);
                        emit_frame(g, SidecarIpcFrame::Datagram { pointer });
                    }
                    Motion::Local(point) => {
                        let returned_capture = Some(capture.sample().capture);
                        {
                            let st = &mut *st;
                            st.active_remote = None;
                            st.local_held_keys.extend(st.pre_entry_held_keys.drain());
                            // SAFETY: Warps cursor to valid clamped global screen coordinates.
                            st.last_local_point = (unsafe {
                                CGWarpMouseCursorPosition(st.bounds.global_point(point))
                            } == 0)
                                .then_some(point);
                            release_master_capture_visuals(st);
                        }
                        drop(st);
                        emit_frame(
                            g,
                            SidecarIpcFrame::Control(KvmControlFrame::ScreenLeave {
                                returned_capture,
                            }),
                        );
                    }
                }
            }
            return ptr::null_mut();
        }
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
                SidecarIpcFrame::Control(KvmControlFrame::MouseButton {
                    button,
                    down,
                    pointer,
                    modifiers: mods,
                }),
            );
            return ptr::null_mut();
        }
        if event_type == K_CG_EVENT_SCROLL_WHEEL {
            drop(st);
            forward_macos_wheel(g, pointer, event);
            return ptr::null_mut();
        }
        if matches!(
            event_type,
            K_CG_EVENT_KEY_DOWN | K_CG_EVENT_KEY_UP | K_CG_EVENT_FLAGS_CHANGED
        ) {
            if update_secure_input(g) {
                return event;
            }
            let kc = event_keycode(event);
            if event_type == K_CG_EVENT_FLAGS_CHANGED && kc == 57 {
                let new_caps = (flags & FLAG_CAPS) != 0;
                if new_caps != st.master_caps_lock {
                    st.master_caps_lock = new_caps;
                    drop(st);
                    for down in [true, false] {
                        emit_frame(
                            g,
                            SidecarIpcFrame::Control(KvmControlFrame::KeyHid {
                                hid_usage: 0x39,
                                down,
                                modifiers: mods,
                            }),
                        );
                    }
                }
                return ptr::null_mut();
            }
            let Some((hid, down)) = key_transition(event_type, kc, flags) else {
                // Pass unmapped keys through to local macOS instead of swallowing them.
                return event;
            };
            if !down && st.pre_entry_held_keys.remove(&hid) {
                drop(st);
                if (0xE0..=0xE7).contains(&hid) {
                    emit_frame(
                        g,
                        SidecarIpcFrame::Control(KvmControlFrame::KeyHid {
                            hid_usage: hid,
                            down: false,
                            modifiers: mods,
                        }),
                    );
                }
                return event;
            }
            drop(st);
            emit_frame(
                g,
                SidecarIpcFrame::Control(KvmControlFrame::KeyHid {
                    hid_usage: hid,
                    down,
                    modifiers: mods,
                }),
            );
            return ptr::null_mut();
        }
        return ptr::null_mut();
    }

    if st.slave_pointer.is_none()
        && matches!(
            event_type,
            K_CG_EVENT_KEY_DOWN | K_CG_EVENT_KEY_UP | K_CG_EVENT_FLAGS_CHANGED
        )
    {
        st.master_caps_lock = (flags & FLAG_CAPS) != 0;
        let kc = event_keycode(event);
        if kc != 57 {
            if let Some((hid, down)) = key_transition(event_type, kc, flags) {
                if down {
                    st.local_held_keys.insert(hid);
                } else {
                    st.local_held_keys.remove(&hid);
                }
            }
        }
        return event;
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
    // SAFETY: CGEventGetLocation reads the cursor coordinate from a non-null CGEventRef.
    let point = st.bounds.local_point(unsafe { CGEventGetLocation(event) });
    let previous = st.last_local_point.replace(point);
    if !st.cursor_locked
        && !st.cursor_detached
        && !st.targets.is_empty()
        && event_type == K_CG_EVENT_MOUSE_MOVED
    {
        let (dx, dy) = mouse_delta_precise(event);
        let delta = Point::new(crossing_step(dx), crossing_step(dy));
        let candidate = st
            .targets
            .iter()
            .find_map(|target| Capture::enter(&st.screen, target, point, delta, previous));
        if st
            .edge_dwell
            .admit(now_ms(), candidate.is_some(), KVM_EDGE_DWELL_MS)
        {
            if let Some(capture) = candidate {
                // Detaching preserves the native delta without moving the cursor to a parking point.
                // SAFETY: Detaches cursor from mouse motion during active remote capture.
                if unsafe { CGAssociateMouseAndMouseCursorPosition(false) } != 0 {
                    return event;
                }
                st.cursor_detached = true;
                hide_cursor_if_needed(&mut st);
                st.master_caps_lock = (flags & FLAG_CAPS) != 0;
                {
                    let inner = &mut *st;
                    inner.pre_entry_held_keys.clone_from(&inner.local_held_keys);
                }
                let held = held_modifiers(flags);
                let mut entry = held.entry_frames(
                    capture.target.clone(),
                    capture.sample(),
                    mods & MOD_CAPS_LOCK,
                );
                st.active_remote = Some(capture);
                drop(st);
                if entry.all(|frame| emit_frame(g, SidecarIpcFrame::Control(frame))) {
                    return ptr::null_mut();
                }
                if let Ok(mut st) = g.state.lock() {
                    restore_capture(&mut st);
                }
            }
        }
    }

    event
}
