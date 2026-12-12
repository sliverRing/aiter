use std::collections::HashSet;
use std::ffi::c_void;
use std::sync::atomic::Ordering;
use std::sync::MutexGuard;

use aiter_lib::contracts::KvmCaptureIssue;
use aiter_lib::services::peer_link::kvm_pointer::Point;
use aiter_lib::services::peer_link::kvm_wire::{
    accumulate_steps, KvmControlFrame, PointerSample, SidecarIpcFrame, HELD_MODIFIERS,
    MOD_CAPS_LOCK,
};

use super::{
    emit_frame, now_ms, release_master_capture_visuals, restore_capture, show_cursor_if_needed,
    DaemonState, Globals,
};
use crate::kvm_keymap::hid_to_macos_keycode;
use crate::kvm_macos_ffi::{
    compute_slave_cg_flags, is_modifier_keycode, is_secure_input_active, is_session_locked,
    post_tagged_key, post_tagged_mouse, post_tagged_wheel, probe_permissions,
    query_macos_caps_lock, set_macos_caps_lock, CGEventGetDoubleValueField,
    CGEventGetIntegerValueField, CGEventRef, CGPoint, CGWarpMouseCursorPosition,
    FIELD_MOUSE_DELTA_X, FIELD_MOUSE_DELTA_Y, FIELD_SCROLL_DELTA_AXIS_1, FIELD_SCROLL_DELTA_AXIS_2,
    FIELD_SCROLL_IS_CONTINUOUS, FIELD_SCROLL_MOMENTUM_PHASE, FIELD_SCROLL_PHASE,
    FIELD_SCROLL_POINT_DELTA_AXIS_1, FIELD_SCROLL_POINT_DELTA_AXIS_2, K_CG_EVENT_LEFT_MOUSE_DOWN,
    K_CG_EVENT_LEFT_MOUSE_DRAGGED, K_CG_EVENT_LEFT_MOUSE_UP, K_CG_EVENT_MOUSE_MOVED,
    K_CG_EVENT_OTHER_MOUSE_DOWN, K_CG_EVENT_OTHER_MOUSE_DRAGGED, K_CG_EVENT_OTHER_MOUSE_UP,
    K_CG_EVENT_RIGHT_MOUSE_DOWN, K_CG_EVENT_RIGHT_MOUSE_DRAGGED, K_CG_EVENT_RIGHT_MOUSE_UP,
};

pub(super) fn reconcile_capture_issue(g: &Globals) {
    let next = if g.secure_input_active.load(Ordering::Acquire) {
        Some(KvmCaptureIssue::SecureInputActive)
    } else if let Ok(perms) = g.last_permissions.lock() {
        if !perms.1 {
            Some(KvmCaptureIssue::InputMonitoringMissing)
        } else if !perms.2 {
            Some(KvmCaptureIssue::PostEventMissing)
        } else if g.tap_unavailable.load(Ordering::Acquire) {
            Some(KvmCaptureIssue::EventTapUnavailable)
        } else {
            None
        }
    } else {
        None
    };
    let changed = g.last_issue.lock().is_ok_and(|mut prev| {
        if *prev == next {
            false
        } else {
            *prev = next;
            true
        }
    });
    if changed {
        emit_frame(
            g,
            SidecarIpcFrame::Control(KvmControlFrame::CaptureIssue { issue: next }),
        );
    }
}

pub(super) fn update_secure_input(g: &Globals) -> bool {
    let active = is_secure_input_active();
    if active != g.secure_input_active.swap(active, Ordering::AcqRel) {
        reconcile_capture_issue(g);
    }
    active
}

pub(super) fn key_owned_locally(
    held: &mut HashSet<u16>,
    hid: u16,
    down: bool,
    repeat: bool,
) -> bool {
    if down && repeat {
        return held.contains(&hid);
    }
    let was_held = held.remove(&hid);
    !down && was_held
}

pub(super) fn reject_active_slave_capture(g: &Globals, st: &mut DaemonState) {
    if let Some(pointer) = st.slave_pointer.take() {
        let src = g.event_source.load(Ordering::Relaxed).cast_const();
        release_slave_keys(src, st);
        emit_frame(
            g,
            SidecarIpcFrame::Control(KvmControlFrame::CaptureRejected {
                capture: pointer.capture,
            }),
        );
    }
}

fn place_entry_pointer(src: *const c_void, st: &mut DaemonState, point: Point) -> Option<CGPoint> {
    let (ax_ok, _, post_ok) = probe_permissions(false);
    if st.active_remote.is_some() || !st.screen.valid() || !ax_ok || !post_ok || is_session_locked()
    {
        return None;
    }
    release_slave_keys(src, st);
    let pt = st.bounds.global_point(st.screen.clamp(point));
    // SAFETY: Warps to a clamped global coordinate in the active desktop.
    (unsafe { CGWarpMouseCursorPosition(pt) } == 0).then_some(pt)
}

pub(super) fn release_slave_keys(src: *const c_void, st: &mut DaemonState) {
    let pt = CGPoint {
        x: st.slave_x,
        y: st.slave_y,
    };
    let flags = compute_slave_cg_flags(st.slave_held_modifiers, st.slave_caps_lock, 0);
    for button in 0..5_u8 {
        if (st.slave_held_buttons & (1_u8 << button)) == 0 {
            continue;
        }
        let (ev_type, cg_btn) = match button {
            0 => (K_CG_EVENT_LEFT_MOUSE_UP, 0),
            1 => (K_CG_EVENT_RIGHT_MOUSE_UP, 1),
            b => (K_CG_EVENT_OTHER_MOUSE_UP, u32::from(b)),
        };
        post_tagged_mouse(src, ev_type, pt, cg_btn, 1, flags, (0.0, 0.0));
    }
    st.slave_held_buttons = 0;
    st.slave_modifiers = 0;
    for kc in st.slave_held_keys.drain() {
        post_tagged_key(src, kc, false, Some(flags), false);
    }
    for bit in 0..8_u8 {
        if (st.slave_held_modifiers & (1_u8 << bit)) == 0 {
            continue;
        }
        st.slave_held_modifiers &= !(1_u8 << bit);
        if let Some(kc) = hid_to_macos_keycode(0xE0 + u16::from(bit)) {
            let next_flags =
                compute_slave_cg_flags(st.slave_held_modifiers, st.slave_caps_lock, kc);
            post_tagged_key(src, kc, false, Some(next_flags), false);
        }
    }
}

pub(super) fn refresh_screen_layout_locked(g: &Globals, mut st: MutexGuard<'_, DaemonState>) {
    let (bounds, mut actual) = crate::kvm_macos_ffi::screen_layout();
    actual.corners.clone_from(&st.screen.corners);
    if actual.valid() && (actual != st.screen || st.bounds != bounds) {
        st.last_local_point = bounds.current_cursor_point();
        st.bounds = bounds;
        st.screen = actual.clone();
        if st.active_remote.is_some() {
            restore_capture(&mut st);
            drop(st);
            emit_frame(
                g,
                SidecarIpcFrame::Control(KvmControlFrame::ScreenLeave {
                    returned_capture: None,
                }),
            );
        } else {
            drop(st);
        }
        let (ax_ok, listen_ok, post_ok) = probe_permissions(false);
        emit_frame(
            g,
            SidecarIpcFrame::Control(KvmControlFrame::LocalScreenInfo {
                screen: actual,
                accessibility_granted: ax_ok,
                listen_event_granted: listen_ok,
                post_event_granted: post_ok,
            }),
        );
    }
}

pub(super) fn handle_stdin_frame(g: &Globals, frame: SidecarIpcFrame) {
    match frame {
        SidecarIpcFrame::Control(KvmControlFrame::Heartbeat) => {
            let now = now_ms();
            g.last_hb_ms.store(now, Ordering::Relaxed);
            if let Ok(st) = g.state.lock() {
                if let Some(pointer) = st.slave_pointer {
                    emit_frame(
                        g,
                        SidecarIpcFrame::Control(KvmControlFrame::Ack {
                            capture: pointer.capture,
                        }),
                    );
                }
            }
            if now.saturating_sub(g.last_display_check.load(Ordering::Relaxed)) >= 1000 {
                g.last_display_check.store(now, Ordering::Relaxed);
                if let Ok(st) = g.state.lock() {
                    refresh_screen_layout_locked(g, st);
                }
            }
        }
        SidecarIpcFrame::Control(KvmControlFrame::ConfigureMaster {
            targets,
            cursor_locked,
            corners,
            edge_dwell_ms,
        }) => {
            if let Ok(mut st) = g.state.lock() {
                st.screen.corners = corners;
                st.edge_dwell_ms = i64::from(edge_dwell_ms.min(500));
                if st
                    .active_remote
                    .as_ref()
                    .is_some_and(|c| cursor_locked || !c.still_configured(&targets, &st.screen))
                {
                    restore_capture(&mut st);
                    emit_frame(
                        g,
                        SidecarIpcFrame::Control(KvmControlFrame::ScreenLeave {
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
                let Some(pt) = place_entry_pointer(src, &mut st, pointer.point) else {
                    reject_active_slave_capture(g, &mut st);
                    emit_frame(
                        g,
                        SidecarIpcFrame::Control(KvmControlFrame::CaptureRejected {
                            capture: pointer.capture,
                        }),
                    );
                    return;
                };
                release_master_capture_visuals(&mut st);
                st.wheel_carry = (0.0, 0.0);
                st.pixel_wheel_carry = (0.0, 0.0);
                st.slave_modifiers = modifiers;
                st.slave_held_modifiers = 0;

                st.slave_x = pt.x;
                st.slave_y = pt.y;

                let remote_caps = (modifiers & MOD_CAPS_LOCK) != 0;
                st.slave_caps_lock = remote_caps;
                if query_macos_caps_lock() != remote_caps && !set_macos_caps_lock(remote_caps) {
                    let caps_flags =
                        compute_slave_cg_flags(st.slave_held_modifiers, remote_caps, 57);
                    post_tagged_key(src, 57, true, Some(caps_flags), false);
                    post_tagged_key(src, 57, false, Some(caps_flags), false);
                }

                for (flag, hid) in HELD_MODIFIERS {
                    if modifiers & flag != 0 {
                        if let Some(bit) = hid.checked_sub(0xE0).filter(|b| *b < 8) {
                            st.slave_held_modifiers |= 1_u8 << bit;
                        }
                        if let Some(kc) = hid_to_macos_keycode(hid) {
                            let flags = compute_slave_cg_flags(
                                st.slave_held_modifiers,
                                st.slave_caps_lock,
                                kc,
                            );
                            post_tagged_key(src, kc, true, Some(flags), false);
                        }
                    }
                }
                st.slave_pointer = Some(pointer);
                st.last_local_point = None;
                show_cursor_if_needed(&mut st);
                emit_frame(
                    g,
                    SidecarIpcFrame::Control(KvmControlFrame::Ack {
                        capture: pointer.capture,
                    }),
                );
            }
        }
        SidecarIpcFrame::Control(KvmControlFrame::ScreenLeave { .. }) => {
            let src = g.event_source.load(Ordering::Relaxed).cast_const();
            if let Ok(mut st) = g.state.lock() {
                if st.slave_pointer.take().is_some() {
                    release_slave_keys(src, &mut st);
                    st.wheel_carry = (0.0, 0.0);
                    st.pixel_wheel_carry = (0.0, 0.0);
                    st.last_local_point = st.bounds.current_cursor_point();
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
            if button > 4 {
                return;
            }
            let src = g.event_source.load(Ordering::Relaxed).cast_const();
            let now = now_ms();
            if let Ok(mut st) = g.state.lock() {
                let Some(action) = pointer.action_at(&mut st.slave_pointer) else {
                    return;
                };
                st.slave_modifiers = modifiers;
                move_slave_pointer(src, &mut st, action.at);
                let bit = 1_u8 << button;
                if down {
                    st.slave_held_buttons |= bit;
                } else {
                    st.slave_held_buttons &= !bit;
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
                    (b, true) => (K_CG_EVENT_OTHER_MOUSE_DOWN, u32::from(b)),
                    (b, false) => (K_CG_EVENT_OTHER_MOUSE_UP, u32::from(b)),
                };
                post_tagged_mouse(
                    src,
                    ev_type,
                    pt,
                    cg_btn,
                    st.click_count.max(1),
                    compute_slave_cg_flags(st.slave_held_modifiers, st.slave_caps_lock, 0),
                    (0.0, 0.0),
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
                if let Some(bit) = hid_usage.checked_sub(0xE0).filter(|b| *b < 8) {
                    if down {
                        st.slave_held_modifiers |= 1_u8 << bit;
                    } else {
                        st.slave_held_modifiers &= !(1_u8 << bit);
                    }
                    let flags =
                        compute_slave_cg_flags(st.slave_held_modifiers, st.slave_caps_lock, kc);
                    post_tagged_key(src, kc, down, Some(flags), false);
                } else if is_modifier_keycode(kc) && kc == 57 {
                    if down {
                        st.slave_caps_lock = !st.slave_caps_lock;
                        if !set_macos_caps_lock(st.slave_caps_lock) {
                            let flags = compute_slave_cg_flags(
                                st.slave_held_modifiers,
                                st.slave_caps_lock,
                                kc,
                            );
                            post_tagged_key(src, kc, true, Some(flags), false);
                            post_tagged_key(src, kc, false, Some(flags), false);
                        }
                    }
                } else {
                    let autorepeat = if down {
                        !st.slave_held_keys.insert(kc)
                    } else {
                        st.slave_held_keys.remove(&kc);
                        false
                    };
                    let flags =
                        compute_slave_cg_flags(st.slave_held_modifiers, st.slave_caps_lock, kc);
                    post_tagged_key(src, kc, down, Some(flags), autorepeat);
                }
            }
        }
        SidecarIpcFrame::Datagram { pointer }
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
            px,
            py,
            phase,
            momentum,
        }) => {
            let src = g.event_source.load(Ordering::Relaxed).cast_const();
            if let Ok(mut guard) = g.state.lock() {
                let st = &mut *guard;
                let Some(action) = pointer.action_at(&mut st.slave_pointer) else {
                    return;
                };
                move_slave_pointer(src, st, action.at);
                if let Some(call) = wire_scroll_to_macos(
                    dx,
                    dy,
                    px,
                    py,
                    phase,
                    momentum,
                    &mut st.wheel_carry,
                    &mut st.pixel_wheel_carry,
                ) {
                    post_tagged_wheel(
                        src,
                        call.wheel1,
                        call.wheel2,
                        call.pixel,
                        call.point_x,
                        call.point_y,
                        phase,
                        momentum,
                        CGPoint {
                            x: st.slave_x,
                            y: st.slave_y,
                        },
                        compute_slave_cg_flags(st.slave_held_modifiers, st.slave_caps_lock, 0),
                    );
                }
                if let Some(p) = action.restore {
                    move_slave_pointer(src, st, p);
                }
            }
        }
        SidecarIpcFrame::Control(_) => {}
    }
}

pub(super) const fn slave_drag_event_and_button(held_buttons: u8) -> (u32, u32) {
    if (held_buttons & (1_u8 << 0)) != 0 {
        (K_CG_EVENT_LEFT_MOUSE_DRAGGED, 0)
    } else if (held_buttons & (1_u8 << 1)) != 0 {
        (K_CG_EVENT_RIGHT_MOUSE_DRAGGED, 1)
    } else if (held_buttons & (1_u8 << 2)) != 0 {
        (K_CG_EVENT_OTHER_MOUSE_DRAGGED, 2)
    } else if (held_buttons & (1_u8 << 3)) != 0 {
        (K_CG_EVENT_OTHER_MOUSE_DRAGGED, 3)
    } else if (held_buttons & (1_u8 << 4)) != 0 {
        (K_CG_EVENT_OTHER_MOUSE_DRAGGED, 4)
    } else {
        (K_CG_EVENT_MOUSE_MOVED, 0)
    }
}

fn move_slave_pointer(src: *const c_void, st: &mut DaemonState, p: Point) {
    let pt = st.bounds.global_point(st.screen.clamp(p));
    let delta_x = pt.x - st.slave_x;
    let delta_y = pt.y - st.slave_y;
    st.slave_x = pt.x;
    st.slave_y = pt.y;
    let (event, button) = slave_drag_event_and_button(st.slave_held_buttons);
    post_tagged_mouse(
        src,
        event,
        pt,
        button,
        0,
        compute_slave_cg_flags(st.slave_held_modifiers, st.slave_caps_lock, 0),
        (delta_x, delta_y),
    );
}

pub(super) fn crossing_step(delta: f64) -> i32 {
    if delta > 0.0 {
        delta.ceil().min(f64::from(i16::MAX)) as i32
    } else if delta < 0.0 {
        delta.floor().max(f64::from(i16::MIN)) as i32
    } else {
        0
    }
}

struct MacosScrollCall {
    wheel1: i32,
    wheel2: i32,
    pixel: bool,
    point_x: f64,
    point_y: f64,
}

#[allow(clippy::too_many_arguments)]
fn wire_scroll_to_macos(
    dx: i32,
    dy: i32,
    px: f32,
    py: f32,
    phase: u8,
    momentum: u8,
    line_carry: &mut (f64, f64),
    pixel_carry: &mut (f64, f64),
) -> Option<MacosScrollCall> {
    let is_pixel =
        phase != 0 || momentum != 0 || px.abs() > f32::EPSILON || py.abs() > f32::EPSILON;
    if is_pixel {
        let point_x = f64::from(-px);
        let point_y = f64::from(py);
        let wheel2 = accumulate_steps(&mut pixel_carry.0, point_x);
        let wheel1 = accumulate_steps(&mut pixel_carry.1, point_y);
        Some(MacosScrollCall {
            wheel1,
            wheel2,
            pixel: true,
            point_x,
            point_y,
        })
    } else {
        let wheel2 = accumulate_steps(&mut line_carry.0, f64::from(-dx) / 120.0);
        let wheel1 = accumulate_steps(&mut line_carry.1, f64::from(dy) / 120.0);
        (wheel1 != 0 || wheel2 != 0).then_some(MacosScrollCall {
            wheel1,
            wheel2,
            pixel: false,
            point_x: 0.0,
            point_y: 0.0,
        })
    }
}

fn macos_scroll_to_wire(
    pointer: PointerSample,
    is_continuous: bool,
    line: (i64, i64),
    point: (f64, f64),
    phase: u8,
    momentum: u8,
) -> Option<KvmControlFrame> {
    let (line_x, line_y) = line;
    let (point_x, point_y) = point;
    let (dx, dy, px, py) = if is_continuous || phase != 0 || momentum != 0 {
        let px = (-point_x) as f32;
        let py = point_y as f32;
        let dx = ((-point_x) * 12.0).round() as i32;
        let dy = (point_y * 12.0).round() as i32;
        (dx, dy, px, py)
    } else {
        let dx = (-(line_x.clamp(-100, 100) as i32)).saturating_mul(120);
        let dy = (line_y.clamp(-100, 100) as i32).saturating_mul(120);
        (dx, dy, 0.0, 0.0)
    };
    (dx != 0 || dy != 0 || px != 0.0 || py != 0.0 || phase != 0 || momentum != 0).then_some(
        KvmControlFrame::Wheel {
            pointer,
            dx,
            dy,
            px,
            py,
            phase,
            momentum,
        },
    )
}

pub(super) fn forward_macos_wheel(g: &Globals, pointer: PointerSample, event: CGEventRef) {
    // SAFETY: Reading scroll fields on a valid non-null CGEventRef.
    let (is_continuous, phase, momentum, line_y, line_x, point_y, point_x) = unsafe {
        (
            CGEventGetIntegerValueField(event, FIELD_SCROLL_IS_CONTINUOUS) != 0,
            CGEventGetIntegerValueField(event, FIELD_SCROLL_PHASE) as u8,
            CGEventGetIntegerValueField(event, FIELD_SCROLL_MOMENTUM_PHASE) as u8,
            CGEventGetIntegerValueField(event, FIELD_SCROLL_DELTA_AXIS_1),
            CGEventGetIntegerValueField(event, FIELD_SCROLL_DELTA_AXIS_2),
            CGEventGetDoubleValueField(event, FIELD_SCROLL_POINT_DELTA_AXIS_1),
            CGEventGetDoubleValueField(event, FIELD_SCROLL_POINT_DELTA_AXIS_2),
        )
    };
    if let Some(frame) = macos_scroll_to_wire(
        pointer,
        is_continuous,
        (line_x, line_y),
        (point_x, point_y),
        phase,
        momentum,
    ) {
        emit_frame(g, SidecarIpcFrame::Control(frame));
    }
}

pub(super) fn mouse_delta_precise(event: CGEventRef) -> (f64, f64) {
    // SAFETY: Reading double mouse delta fields on a valid non-null CGEventRef.
    unsafe {
        (
            CGEventGetDoubleValueField(event, FIELD_MOUSE_DELTA_X)
                .clamp(f64::from(i16::MIN), f64::from(i16::MAX)),
            CGEventGetDoubleValueField(event, FIELD_MOUSE_DELTA_Y)
                .clamp(f64::from(i16::MIN), f64::from(i16::MAX)),
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn wheel_translation_aligns_notch_scale_horizontal_sign_and_phases() -> Result<(), &'static str>
    {
        let pointer = PointerSample {
            capture: 1,
            seq: 2,
            point: Point::new(50, 60),
        };
        // Discrete wheel: 1 notch up, 1 notch left (macOS Axis2 +1) -> wire dy=+120, dx=-120
        let Some(KvmControlFrame::Wheel { dx, dy, px, py, .. }) =
            macos_scroll_to_wire(pointer, false, (1, 1), (0.0, 0.0), 0, 0)
        else {
            return Err("expected discrete wheel frame");
        };
        assert_eq!((dx, dy), (-120, 120));
        assert_eq!((px, py), (0.0, 0.0));

        // Receiving Windows 1 notch (dy=120, dx=120) -> macOS line mode 1 line up, Axis2 -1 (right)
        let mut line_carry = (0.0, 0.0);
        let mut pixel_carry = (0.0, 0.0);
        let call =
            wire_scroll_to_macos(120, 120, 0.0, 0.0, 0, 0, &mut line_carry, &mut pixel_carry)
                .ok_or("expected macos line scroll")?;
        assert!(!call.pixel);
        assert_eq!((call.wheel1, call.wheel2), (1, -1));

        // Fractional Windows wheel (dy=30) accumulates 4 ticks to 1 macOS line
        for _ in 0..3 {
            assert!(
                wire_scroll_to_macos(0, 30, 0.0, 0.0, 0, 0, &mut line_carry, &mut pixel_carry)
                    .is_none()
            );
        }
        let fourth = wire_scroll_to_macos(0, 30, 0.0, 0.0, 0, 0, &mut line_carry, &mut pixel_carry)
            .ok_or("expected accumulated line")?;
        assert_eq!(fourth.wheel1, 1);

        // Continuous trackpad with phase keeps pixel mode and flips Axis2 sign
        let Some(KvmControlFrame::Wheel {
            dx,
            dy,
            px,
            py,
            phase,
            momentum,
            ..
        }) = macos_scroll_to_wire(pointer, true, (0, 0), (-2.5, 4.0), 2, 0)
        else {
            return Err("expected continuous wheel frame");
        };
        assert_eq!((dx, dy, phase, momentum), (30, 48, 2, 0));
        assert!((px - 2.5).abs() < f32::EPSILON && (py - 4.0).abs() < f32::EPSILON);
        let pix = wire_scroll_to_macos(
            dx,
            dy,
            px,
            py,
            phase,
            momentum,
            &mut line_carry,
            &mut pixel_carry,
        )
        .ok_or("expected pixel call")?;
        assert!(pix.pixel && (pix.point_x - -2.5).abs() < 1e-4 && (pix.point_y - 4.0).abs() < 1e-4);
        Ok(())
    }

    #[test]
    fn pre_entry_key_keeps_its_local_release_after_repeats() {
        let arrow = 0x50;
        let mut held = HashSet::from([arrow]);
        assert!(key_owned_locally(&mut held, arrow, true, true));
        assert!(key_owned_locally(&mut held, arrow, true, true));
        assert!(key_owned_locally(&mut held, arrow, false, false));
        assert!(!held.contains(&arrow));

        assert!(!key_owned_locally(&mut held, arrow, true, false));
        assert!(!key_owned_locally(&mut held, arrow, true, true));
        assert!(!key_owned_locally(&mut held, arrow, false, false));
    }

    #[test]
    fn modifier_flags_side_masks_and_multi_button_drags_align_with_macos() {
        use crate::kvm_macos_ffi::{
            FLAG_CAPS, FLAG_CMD, FLAG_CTRL, FLAG_NUMERIC_PAD, FLAG_SECONDARY_FN,
        };

        assert!(is_modifier_keycode(55));
        assert!(is_modifier_keycode(59));
        assert!(!is_modifier_keycode(123));

        // Left Cmd (bit 3, NX 0x08) + CapsLock on arrow key 123 carries NumericPad + SecondaryFn.
        let cmd_arrow = compute_slave_cg_flags(1_u8 << 3, true, 123);
        assert_eq!(
            cmd_arrow,
            FLAG_CMD | FLAG_CAPS | 0x08 | FLAG_NUMERIC_PAD | FLAG_SECONDARY_FN
        );

        // Right Ctrl (bit 4, NX 0x2000) on keypad digit 82 carries NumericPad only.
        let rctrl_num = compute_slave_cg_flags(1_u8 << 4, false, 82);
        assert_eq!(rctrl_num, FLAG_CTRL | 0x2000 | FLAG_NUMERIC_PAD);

        // Holding side button 3 (Back) while middle is released keeps XButton1 drag state intact.
        assert_eq!(
            slave_drag_event_and_button(1_u8 << 3),
            (K_CG_EVENT_OTHER_MOUSE_DRAGGED, 3)
        );
        assert_eq!(
            slave_drag_event_and_button((1_u8 << 4) | (1_u8 << 2)),
            (K_CG_EVENT_OTHER_MOUSE_DRAGGED, 2)
        );
        assert_eq!(slave_drag_event_and_button(0), (K_CG_EVENT_MOUSE_MOVED, 0));
    }
}
