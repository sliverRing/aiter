use std::ffi::c_void;
use std::sync::atomic::Ordering;

use aiter_lib::services::peer_link::kvm_pointer::Point;
use aiter_lib::services::peer_link::kvm_wire::{
    accumulate_steps, KvmControlFrame, PointerSample, SidecarIpcFrame, HELD_MODIFIERS,
};

use super::{
    emit_frame, hide_cursor_if_needed, now_ms, release_slave_keys, restore_capture,
    show_cursor_if_needed, DaemonState, Globals,
};
use crate::kvm_keymap::hid_to_macos_keycode;
use crate::kvm_macos_ffi::{
    mod_bitmap_to_cg_flags, post_tagged_key, post_tagged_mouse, post_tagged_wheel,
    AXIsProcessTrusted, CGEventGetDoubleValueField, CGEventGetIntegerValueField, CGEventRef,
    CGPoint, FIELD_MOUSE_DELTA_X, FIELD_MOUSE_DELTA_Y, FIELD_SCROLL_DELTA_AXIS_1,
    FIELD_SCROLL_DELTA_AXIS_2, FIELD_SCROLL_IS_CONTINUOUS, FIELD_SCROLL_MOMENTUM_PHASE,
    FIELD_SCROLL_PHASE, FIELD_SCROLL_POINT_DELTA_AXIS_1, FIELD_SCROLL_POINT_DELTA_AXIS_2,
    K_CG_EVENT_LEFT_MOUSE_DOWN, K_CG_EVENT_LEFT_MOUSE_DRAGGED, K_CG_EVENT_LEFT_MOUSE_UP,
    K_CG_EVENT_MOUSE_MOVED, K_CG_EVENT_OTHER_MOUSE_DOWN, K_CG_EVENT_OTHER_MOUSE_DRAGGED,
    K_CG_EVENT_OTHER_MOUSE_UP, K_CG_EVENT_RIGHT_MOUSE_DOWN, K_CG_EVENT_RIGHT_MOUSE_DRAGGED,
    K_CG_EVENT_RIGHT_MOUSE_UP,
};

pub(super) fn handle_stdin_frame(g: &Globals, frame: SidecarIpcFrame) {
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
                                // SAFETY: AXIsProcessTrusted reads current accessibility trust.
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
                if st.active_remote.is_some() || !st.screen.valid() {
                    emit_frame(
                        g,
                        SidecarIpcFrame::Control(KvmControlFrame::CaptureRejected {
                            capture: pointer.capture,
                        }),
                    );
                    return;
                }
                release_slave_keys(src, &mut st);
                st.wheel_carry = (0.0, 0.0);
                st.pixel_wheel_carry = (0.0, 0.0);
                st.slave_modifiers = modifiers;
                for (flag, hid) in HELD_MODIFIERS {
                    if modifiers & flag != 0 {
                        if let Some(kc) = hid_to_macos_keycode(hid) {
                            post_tagged_key(
                                src,
                                kc,
                                true,
                                Some(mod_bitmap_to_cg_flags(modifiers)),
                                false,
                            );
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
        SidecarIpcFrame::Control(KvmControlFrame::ScreenLeave { .. }) => {
            let src = g.event_source.load(Ordering::Relaxed).cast_const();
            if let Ok(mut st) = g.state.lock() {
                if st.slave_pointer.take().is_some() {
                    release_slave_keys(src, &mut st);
                    st.wheel_carry = (0.0, 0.0);
                    st.pixel_wheel_carry = (0.0, 0.0);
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
                let autorepeat = if down {
                    !st.slave_held_keys.insert(kc)
                } else {
                    st.slave_held_keys.remove(&kc);
                    false
                };
                post_tagged_key(
                    src,
                    kc,
                    down,
                    Some(mod_bitmap_to_cg_flags(modifiers)),
                    autorepeat,
                );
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
                        mod_bitmap_to_cg_flags(st.slave_modifiers),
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
fn move_slave_pointer(src: *const c_void, st: &mut DaemonState, p: Point) {
    let pt = st.bounds.global_point(st.screen.clamp(p));
    let delta_x = pt.x - st.slave_x;
    let delta_y = pt.y - st.slave_y;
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
}
