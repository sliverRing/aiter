use std::sync::atomic::Ordering;

use aiter_lib::services::peer_link::kvm_pointer::Point;
use aiter_lib::services::peer_link::kvm_wire::{
    KvmControlFrame, SidecarIpcFrame, HELD_MODIFIERS, MOD_CAPS_LOCK,
};
use windows_sys::Win32::UI::Input::KeyboardAndMouse::{
    MOUSEEVENTF_HWHEEL, MOUSEEVENTF_LEFTDOWN, MOUSEEVENTF_LEFTUP, MOUSEEVENTF_MIDDLEDOWN,
    MOUSEEVENTF_MIDDLEUP, MOUSEEVENTF_RIGHTDOWN, MOUSEEVENTF_RIGHTUP, MOUSEEVENTF_WHEEL,
    MOUSEEVENTF_XDOWN, MOUSEEVENTF_XUP,
};

use super::{
    apply_restore_capture, emit_frame, emit_uipi_issue, move_pointer, now_ms, place_entry_pointer,
    reject_slave_capture, release_held_inputs, send_hid_input, send_pointer_at,
    take_restore_capture, WinGlobals, XBUTTON1_DATA, XBUTTON2_DATA,
};
use crate::kvm_keymap::{accumulate_win_wheel_delta, hid_to_win_key_spec};
use crate::kvm_windows_ffi::{
    engage_hider_on_gui_thread, foreground_input_blocked, live_caps_lock_on, screen_layout,
};

pub(super) fn refresh_screen_layout(g: &WinGlobals) {
    let (bounds, mut actual) = screen_layout();
    if let Ok(mut st) = g.state.lock() {
        actual.corners.clone_from(&st.screen.corners);
        if actual.valid() && (actual != st.screen || bounds != st.bounds) {
            st.screen = actual.clone();
            st.bounds = bounds;
            let target = take_restore_capture(&mut st);
            let ready = st.desktop == crate::kvm_desktop::Desktop::Ready;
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
            if ready {
                super::report_screen(g, actual);
            }
        }
    }
}

fn revoke_input(g: &WinGlobals, st: &mut super::WinDaemonState, capture: u64) {
    emit_uipi_issue(g, st, true);
    reject_slave_capture(g, st, capture);
}

fn check_delivery(g: &WinGlobals, st: &mut super::WinDaemonState, delivered: bool) {
    if !delivered || foreground_input_blocked(false) {
        if let Some(pointer) = st.slave_pointer {
            revoke_input(g, st, pointer.capture);
        }
    }
}

pub(super) fn handle_stdin_frame(g: &WinGlobals, frame: SidecarIpcFrame) {
    match frame {
        SidecarIpcFrame::Control(KvmControlFrame::Heartbeat) => {
            let now = now_ms();
            g.last_hb_ms.store(now, Ordering::Relaxed);
            super::reconcile_desktop(g);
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
                refresh_screen_layout(g);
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
                if !st.desktop.can_receive(foreground_input_blocked(true))
                    || !release_held_inputs(&mut st)
                {
                    revoke_input(g, &mut st, pointer.capture);
                    return;
                }
                if !place_entry_pointer(g, &mut st, pointer.point) {
                    reject_slave_capture(g, &mut st, pointer.capture);
                    return;
                }
                st.wheel_carry = (0.0, 0.0);
                emit_uipi_issue(g, &mut st, false);
                for (flag, hid) in HELD_MODIFIERS {
                    if modifiers & flag != 0 {
                        if !send_hid_input(hid, true) {
                            revoke_input(g, &mut st, pointer.capture);
                            return;
                        }
                        st.held.hids.insert(hid);
                    }
                }
                let local_caps = live_caps_lock_on();
                let remote_caps = (modifiers & MOD_CAPS_LOCK) != 0;
                if local_caps != remote_caps {
                    if !send_hid_input(0x39, true) {
                        revoke_input(g, &mut st, pointer.capture);
                        return;
                    }
                    if !send_hid_input(0x39, false) {
                        st.held.hids.insert(0x39);
                        revoke_input(g, &mut st, pointer.capture);
                        return;
                    }
                }
                if foreground_input_blocked(true) {
                    revoke_input(g, &mut st, pointer.capture);
                    return;
                }
                st.slave_pointer = Some(pointer);
                emit_frame(
                    g,
                    SidecarIpcFrame::Control(KvmControlFrame::Ack {
                        capture: pointer.capture,
                    }),
                );
            }
        }
        SidecarIpcFrame::Control(KvmControlFrame::ScreenLeave { .. }) => {
            let park = if let Ok(mut st) = g.state.lock() {
                if st.slave_pointer.take().is_none() {
                    return;
                }
                st.wheel_carry = (0.0, 0.0);
                if foreground_input_blocked(true) || !release_held_inputs(&mut st) {
                    emit_uipi_issue(g, &mut st, true);
                    return;
                }
                emit_uipi_issue(g, &mut st, false);
                st.cursor_hidden = true;
                let park_pos = st.screen.clamp(Point::new(
                    st.screen.width.saturating_sub(1),
                    st.screen.height.saturating_sub(1),
                ));
                Some((st.bounds, park_pos))
            } else {
                None
            };
            if let Some((bounds, park_pos)) = park {
                let _ = move_pointer(bounds, park_pos);
                engage_hider_on_gui_thread(
                    g.hider_hwnd.load(Ordering::Relaxed),
                    bounds.min_x + park_pos.x,
                    bounds.min_y + park_pos.y,
                );
            }
        }
        SidecarIpcFrame::Control(KvmControlFrame::ReleaseAllKeys) => {
            if let Ok(mut st) = g.state.lock() {
                if !st.held.is_empty()
                    && (foreground_input_blocked(true) || !release_held_inputs(&mut st))
                {
                    if let Some(pointer) = st.slave_pointer {
                        revoke_input(g, &mut st, pointer.capture);
                    }
                }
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
            let (flag, data) = match (button, down) {
                (0, true) => (MOUSEEVENTF_LEFTDOWN, 0),
                (0, false) => (MOUSEEVENTF_LEFTUP, 0),
                (1, true) => (MOUSEEVENTF_RIGHTDOWN, 0),
                (1, false) => (MOUSEEVENTF_RIGHTUP, 0),
                (2, true) => (MOUSEEVENTF_MIDDLEDOWN, 0),
                (2, false) => (MOUSEEVENTF_MIDDLEUP, 0),
                (3, true) => (MOUSEEVENTF_XDOWN, XBUTTON1_DATA),
                (3, false) => (MOUSEEVENTF_XUP, XBUTTON1_DATA),
                (4, true) => (MOUSEEVENTF_XDOWN, XBUTTON2_DATA),
                (4, false) => (MOUSEEVENTF_XUP, XBUTTON2_DATA),
                _ => return,
            };
            let bit = 1_u8 << button;
            let applied = send_pointer_at(st.bounds, st.screen.clamp(action.at), flag, data);
            if applied {
                if down {
                    st.held.buttons |= bit;
                } else {
                    st.held.buttons &= !bit;
                }
            }
            let sent = applied
                && action
                    .restore
                    .is_none_or(|p| move_pointer(st.bounds, st.screen.clamp(p)));
            check_delivery(g, &mut st, sent);
        }
        SidecarIpcFrame::Control(KvmControlFrame::KeyHid {
            hid_usage, down, ..
        }) => {
            if hid_to_win_key_spec(hid_usage).is_none() {
                return;
            }
            let Ok(mut st) = g.state.lock() else { return };
            if st.slave_pointer.is_none() {
                return;
            }
            let sent = send_hid_input(hid_usage, down);
            if sent {
                if down {
                    st.held.hids.insert(hid_usage);
                } else {
                    st.held.hids.remove(&hid_usage);
                }
            }
            check_delivery(g, &mut st, sent);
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
                let sent = move_pointer(st.bounds, st.screen.clamp(pointer.point));
                st.slave_pointer = Some(pointer);
                check_delivery(g, &mut st, sent);
            }
        }
        SidecarIpcFrame::Control(KvmControlFrame::Wheel {
            pointer,
            dx,
            dy,
            px,
            py,
            ..
        }) => {
            if let Ok(mut st) = g.state.lock() {
                let Some(action) = pointer.action_at(&mut st.slave_pointer) else {
                    return;
                };
                let at = st.screen.clamp(action.at);
                let horizontal_wheel = accumulate_win_wheel_delta(&mut st.wheel_carry.0, dx, px);
                let vertical_wheel = accumulate_win_wheel_delta(&mut st.wheel_carry.1, dy, py);
                let applied = (vertical_wheel == 0
                    || send_pointer_at(st.bounds, at, MOUSEEVENTF_WHEEL, vertical_wheel))
                    && (horizontal_wheel == 0
                        || send_pointer_at(st.bounds, at, MOUSEEVENTF_HWHEEL, horizontal_wheel))
                    && action
                        .restore
                        .is_none_or(|p| move_pointer(st.bounds, st.screen.clamp(p)));
                check_delivery(g, &mut st, applied);
            }
        }
        SidecarIpcFrame::Control(_) => {}
    }
}
