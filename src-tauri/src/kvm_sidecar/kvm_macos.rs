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
use inject::{
    crossing_step, forward_macos_wheel, handle_stdin_frame, key_owned_locally, mouse_delta_precise,
    reconcile_capture_issue, reject_active_slave_capture, release_slave_keys, update_secure_input,
};

use aiter_lib::contracts::KvmCaptureIssue;
use aiter_lib::services::peer_link::kvm_pointer::{
    is_touching_target_edge, Capture, EdgeDwell, Motion, Point, Screen, WarpDeltaFilter,
};
use aiter_lib::services::peer_link::kvm_wire::{
    queue_sidecar_frame, read_sidecar_frame, write_sidecar_frame_buf, KvmControlFrame,
    KvmEdgeTarget, PointerSample, SidecarIpcFrame, SidecarOutbox, CONTROL_QUEUE_CAPACITY,
    MOD_CAPS_LOCK,
};

use crate::kvm_macos_ffi::{
    begin_no_app_nap_activity, cg_flags_to_mod_bitmap, enable_background_cursor_control,
    event_keycode, held_modifiers, is_session_locked, kCFRunLoopCommonModes, key_transition,
    probe_permissions, CFMachPortCreateRunLoopSource, CFRelease, CFRunLoopAddSource,
    CFRunLoopGetCurrent, CFRunLoopRun, CGAssociateMouseAndMouseCursorPosition, CGDirectDisplayID,
    CGDisplayHideCursor, CGDisplayRegisterReconfigurationCallback, CGDisplayShowCursor,
    CGEventGetFlags, CGEventGetIntegerValueField, CGEventGetLocation, CGEventRef, CGEventTapCreate,
    CGEventTapEnable, CGEventTapProxy, CGWarpMouseCursorPosition, DesktopBounds,
    FIELD_EVENT_SOURCE_USER_DATA, FIELD_KEYBOARD_AUTOREPEAT, FIELD_MOUSE_EVENT_BUTTON_NUMBER,
    FLAG_ALT, FLAG_CAPS, FLAG_CMD, FLAG_CTRL, K_CG_EVENT_FLAGS_CHANGED, K_CG_EVENT_KEY_DOWN,
    K_CG_EVENT_KEY_UP, K_CG_EVENT_LEFT_MOUSE_DOWN, K_CG_EVENT_LEFT_MOUSE_DRAGGED,
    K_CG_EVENT_LEFT_MOUSE_UP, K_CG_EVENT_MOUSE_MOVED, K_CG_EVENT_OTHER_MOUSE_DOWN,
    K_CG_EVENT_OTHER_MOUSE_DRAGGED, K_CG_EVENT_OTHER_MOUSE_UP, K_CG_EVENT_RIGHT_MOUSE_DOWN,
    K_CG_EVENT_RIGHT_MOUSE_DRAGGED, K_CG_EVENT_RIGHT_MOUSE_UP, K_CG_EVENT_SCROLL_WHEEL,
    K_CG_EVENT_TAP_DISABLED_BY_TIMEOUT, K_CG_EVENT_TAP_DISABLED_BY_USER,
    K_CG_EVENT_TAP_OPTION_DEFAULT, K_CG_HEAD_INSERT_EVENT_TAP, K_CG_HID_EVENT_TAP,
    K_CG_NULL_DIRECT_DISPLAY, SELF_INJECTED_TAG,
};

const OUTBOUND_MOTION_COALESCE: Duration = Duration::from_millis(4);
const WATCHDOG_TIMEOUT_MS: i64 = 3000;

struct DaemonState {
    targets: Vec<KvmEdgeTarget>,
    cursor_locked: bool,
    active_remote: Option<Capture>,
    last_local_point: Option<Point>,
    edge_dwell: EdgeDwell,
    edge_dwell_ms: i64,
    master_caps_lock: bool,
    local_held_keys: HashSet<u16>,
    pre_entry_held_keys: HashSet<u16>,
    screen: Screen,
    bounds: DesktopBounds,
    slave_modifiers: u8,
    slave_held_modifiers: u8,
    slave_caps_lock: bool,
    slave_pointer: Option<PointerSample>,
    slave_x: f64,
    slave_y: f64,
    slave_held_buttons: u8,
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
    parked_point: Option<Point>,
    warp_filter: WarpDeltaFilter,
}

struct Globals {
    state: Mutex<DaemonState>,
    outbox: Arc<SidecarOutbox>,
    inbox: Arc<SidecarOutbox>,
    last_hb_ms: AtomicI64,
    last_display_check: AtomicI64,
    display_dirty: AtomicBool,
    stdin_alive: AtomicBool,
    secure_input_active: AtomicBool,
    tap_unavailable: AtomicBool,
    last_permissions: Mutex<(bool, bool, bool)>,
    last_issue: Mutex<Option<KvmCaptureIssue>>,
    tap_port: AtomicPtr<c_void>,
    event_source: AtomicPtr<c_void>,
}

extern "C" fn display_reconfig_callback(
    _display: CGDirectDisplayID,
    _flags: u32,
    _user_info: *mut c_void,
) {
    if let Some(g) = GLOBALS.get() {
        g.display_dirty.store(true, Ordering::Release);
    }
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

fn finish_local_return(st: &mut DaemonState, to: Point) {
    st.local_held_keys.extend(st.pre_entry_held_keys.drain());
    let to_global = st.bounds.global_point(to);
    if let Some(from) = st.parked_point.take() {
        let from_global = st.bounds.global_point(from);
        st.warp_filter.record(
            now_ms(),
            to_global.x - from_global.x,
            to_global.y - from_global.y,
        );
    }
    // SAFETY: Warps cursor to valid clamped global screen coordinates.
    st.last_local_point = (unsafe { CGWarpMouseCursorPosition(to_global) } == 0).then_some(to);
    release_master_capture_visuals(st);
}

fn restore_capture(st: &mut DaemonState) -> bool {
    let Some(capture) = st.active_remote.take() else {
        st.local_held_keys.extend(st.pre_entry_held_keys.drain());
        st.parked_point = None;
        st.warp_filter.clear();
        release_master_capture_visuals(st);
        return false;
    };
    let entry = st.screen.clamp(capture.entry);
    finish_local_return(st, entry);
    true
}

pub fn run_daemon() {
    let ev_src = enable_background_cursor_control();
    begin_no_app_nap_activity();
    let (granted, listen_granted, post_granted) = probe_permissions(false);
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
            edge_dwell_ms: 0,
            master_caps_lock: false,
            local_held_keys: HashSet::new(),
            pre_entry_held_keys: HashSet::new(),
            slave_pointer: None,
            screen: screen.clone(),
            bounds,
            slave_modifiers: 0,
            slave_held_modifiers: 0,
            slave_caps_lock: false,
            slave_x: bounds.min_x,
            slave_y: bounds.min_y,
            slave_held_buttons: 0,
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
            parked_point: None,
            warp_filter: WarpDeltaFilter::default(),
        }),
        outbox,
        inbox,
        last_hb_ms: AtomicI64::new(now_ms()),
        last_display_check: AtomicI64::new(now_ms()),
        display_dirty: AtomicBool::new(false),
        stdin_alive: AtomicBool::new(true),
        secure_input_active: AtomicBool::new(false),
        tap_unavailable: AtomicBool::new(false),
        last_permissions: Mutex::new((granted, listen_granted, post_granted)),
        last_issue: Mutex::new(None),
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
            listen_event_granted: listen_granted,
            post_event_granted: post_granted,
        }),
    );
    reconcile_capture_issue(globals);

    // SAFETY: Registers display hotplug callback driving dirty layout refresh flag.
    unsafe {
        let _ =
            CGDisplayRegisterReconfigurationCallback(display_reconfig_callback, ptr::null_mut());
    }

    // 200ms watchdog thread: guarantees local cursor restoration on crash/EOF/permission loss.
    std::thread::spawn(|| loop {
        std::thread::sleep(Duration::from_millis(200));
        let Some(g) = GLOBALS.get() else { continue };
        let hb_expired =
            now_ms().saturating_sub(g.last_hb_ms.load(Ordering::Relaxed)) > WATCHDOG_TIMEOUT_MS;
        let (ax_ok, listen_ok, post_ok) = probe_permissions(false);
        let perms_changed = g.last_permissions.lock().is_ok_and(|mut prev| {
            let next = (ax_ok, listen_ok, post_ok);
            if *prev == next {
                false
            } else {
                *prev = next;
                true
            }
        });
        if perms_changed {
            let screen = g
                .state
                .lock()
                .ok()
                .map_or_else(|| Screen::new(0, 0, vec![]), |st| st.screen.clone());
            emit_frame(
                g,
                SidecarIpcFrame::Control(KvmControlFrame::LocalScreenInfo {
                    screen,
                    accessibility_granted: ax_ok,
                    listen_event_granted: listen_ok,
                    post_event_granted: post_ok,
                }),
            );
            reconcile_capture_issue(g);
        }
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
            if perms_changed {
                std::thread::sleep(Duration::from_millis(40));
            }
            std::process::exit(0);
        }
        let locked = is_session_locked();
        let display_changed = !locked && g.display_dirty.swap(false, Ordering::AcqRel);
        if locked || !post_ok || display_changed {
            if let Ok(mut st) = g.state.lock() {
                if locked || !post_ok {
                    reject_active_slave_capture(g, &mut st);
                }
                if locked && restore_capture(&mut st) {
                    drop(st);
                    emit_frame(g, SidecarIpcFrame::Control(KvmControlFrame::ReleaseAllKeys));
                    emit_frame(
                        g,
                        SidecarIpcFrame::Control(KvmControlFrame::ScreenLeave {
                            returned_capture: None,
                        }),
                    );
                } else if display_changed {
                    inject::refresh_screen_layout_locked(g, st);
                }
            }
        }
        let secure = update_secure_input(g);
        if secure {
            if let Ok(mut st) = g.state.try_lock() {
                if st.active_remote.is_some() {
                    let _ = restore_capture(&mut st);
                    drop(st);
                    emit_frame(g, SidecarIpcFrame::Control(KvmControlFrame::ReleaseAllKeys));
                    emit_frame(
                        g,
                        SidecarIpcFrame::Control(KvmControlFrame::ScreenLeave {
                            returned_capture: None,
                        }),
                    );
                }
            }
        } else if let Ok(mut st) = g.state.try_lock() {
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

        let tap = loop {
            let tap = CGEventTapCreate(
                K_CG_HID_EVENT_TAP,
                K_CG_HEAD_INSERT_EVENT_TAP,
                K_CG_EVENT_TAP_OPTION_DEFAULT,
                mask,
                event_tap_callback,
                ptr::null_mut(),
            );
            if !tap.is_null() {
                globals.tap_unavailable.store(false, Ordering::Release);
                reconcile_capture_issue(globals);
                break tap;
            }
            globals.tap_unavailable.store(true, Ordering::Release);
            reconcile_capture_issue(globals);
            if !globals.stdin_alive.load(Ordering::Relaxed) {
                return;
            }
            std::thread::sleep(Duration::from_millis(500));
        };
        globals.tap_port.store(tap, Ordering::SeqCst);
        let src = CFMachPortCreateRunLoopSource(ptr::null(), tap, 0);
        if src.is_null() {
            CFRelease(tap.cast_const());
            globals.tap_port.store(ptr::null_mut(), Ordering::SeqCst);
            globals.tap_unavailable.store(true, Ordering::Release);
            reconcile_capture_issue(globals);
            while globals.stdin_alive.load(Ordering::Relaxed) {
                std::thread::sleep(Duration::from_millis(250));
            }
            return;
        }
        CFRunLoopAddSource(CFRunLoopGetCurrent(), src, kCFRunLoopCommonModes);
        CFRelease(src.cast_const());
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

    if st.active_remote.is_some()
        && matches!(
            event_type,
            K_CG_EVENT_MOUSE_MOVED
                | K_CG_EVENT_LEFT_MOUSE_DRAGGED
                | K_CG_EVENT_RIGHT_MOUSE_DRAGGED
                | K_CG_EVENT_OTHER_MOUSE_DRAGGED
        )
    {
        let raw = mouse_delta_precise(event);
        let Some((dx, dy)) = st.warp_filter.filter(now_ms(), raw.0, raw.1) else {
            return ptr::null_mut();
        };
        let motion = st
            .active_remote
            .as_mut()
            .and_then(|capture| capture.advance_precise(dx, dy));
        if let Some(motion) = motion {
            match motion {
                Motion::Remote(pointer) => {
                    drop(st);
                    emit_frame(g, SidecarIpcFrame::Datagram { pointer });
                }
                Motion::Local(point) => {
                    let returned_capture = st.active_remote.take().map(|c| c.sample().capture);
                    finish_local_return(&mut st, point);
                    drop(st);
                    emit_frame(
                        g,
                        SidecarIpcFrame::Control(KvmControlFrame::ScreenLeave { returned_capture }),
                    );
                }
            }
        }
        return ptr::null_mut();
    }

    if let Some(capture) = st.active_remote.as_mut() {
        let pointer = capture.sample();
        let button = match event_type {
            K_CG_EVENT_LEFT_MOUSE_DOWN | K_CG_EVENT_LEFT_MOUSE_UP => {
                Some((0, event_type == K_CG_EVENT_LEFT_MOUSE_DOWN))
            }
            K_CG_EVENT_RIGHT_MOUSE_DOWN | K_CG_EVENT_RIGHT_MOUSE_UP => {
                Some((1, event_type == K_CG_EVENT_RIGHT_MOUSE_DOWN))
            }
            K_CG_EVENT_OTHER_MOUSE_DOWN | K_CG_EVENT_OTHER_MOUSE_UP => {
                // SAFETY: Reading kCGMouseEventButtonNumber on a valid non-null CGEventRef.
                let btn_num =
                    unsafe { CGEventGetIntegerValueField(event, FIELD_MOUSE_EVENT_BUTTON_NUMBER) };
                u8::try_from(btn_num)
                    .ok()
                    .filter(|b| (2..=4).contains(b))
                    .map(|b| (b, event_type == K_CG_EVENT_OTHER_MOUSE_DOWN))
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
                let _ = restore_capture(&mut st);
                drop(st);
                emit_frame(g, SidecarIpcFrame::Control(KvmControlFrame::ReleaseAllKeys));
                emit_frame(
                    g,
                    SidecarIpcFrame::Control(KvmControlFrame::ScreenLeave {
                        returned_capture: None,
                    }),
                );
                return if event_type == K_CG_EVENT_KEY_DOWN {
                    ptr::null_mut()
                } else {
                    event
                };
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
            // SAFETY: Reads the auto-repeat flag of a valid keyboard event.
            let repeat = event_type == K_CG_EVENT_KEY_DOWN
                && unsafe { CGEventGetIntegerValueField(event, FIELD_KEYBOARD_AUTOREPEAT) } != 0;
            if key_owned_locally(&mut st.pre_entry_held_keys, hid, down, repeat) {
                if down {
                    return ptr::null_mut();
                }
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
    let event_global = unsafe { CGEventGetLocation(event) };
    let point = st.bounds.local_point(event_global);
    let previous = st.last_local_point.replace(point);
    let dwell_ms = st.edge_dwell_ms;
    if !st.cursor_locked
        && !st.cursor_detached
        && !st.targets.is_empty()
        && event_type == K_CG_EVENT_MOUSE_MOVED
        && !is_session_locked()
    {
        let raw = mouse_delta_precise(event);
        let Some((dx, dy)) = st.warp_filter.filter(now_ms(), raw.0, raw.1) else {
            return event;
        };
        let delta = Point::new(crossing_step(dx), crossing_step(dy));
        let candidate = st
            .targets
            .iter()
            .find_map(|target| Capture::enter(&st.screen, target, point, delta, previous));
        let at_edge = st
            .targets
            .iter()
            .any(|t| is_touching_target_edge(&st.screen, t, point));
        if st
            .edge_dwell
            .admit_at_edge(now_ms(), candidate.is_some(), at_edge, dwell_ms)
        {
            if let Some(capture) = candidate {
                // Detach cursor, park away from hot corners/Dock, then hide cleanly (macOS Sequoia).
                // SAFETY: Detaches cursor from mouse motion during active remote capture.
                if unsafe { CGAssociateMouseAndMouseCursorPosition(false) } != 0 {
                    return event;
                }
                let safe_park = st.screen.safe_park_point(capture.entry);
                let park_global = st.bounds.global_point(safe_park);
                st.warp_filter.record(
                    now_ms(),
                    park_global.x - event_global.x,
                    park_global.y - event_global.y,
                );
                st.parked_point = Some(safe_park);
                // SAFETY: Warps detached cursor to safe interior coordinate away from Dock/corners.
                unsafe {
                    let _ = CGWarpMouseCursorPosition(park_global);
                }
                st.cursor_detached = true;
                hide_cursor_if_needed(&mut st);
                st.master_caps_lock = (flags & FLAG_CAPS) != 0;
                {
                    let inner = &mut *st;
                    inner.pre_entry_held_keys = std::mem::take(&mut inner.local_held_keys);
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
