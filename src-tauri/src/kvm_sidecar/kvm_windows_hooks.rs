use std::ptr;
use std::sync::atomic::Ordering;
use std::sync::MutexGuard;

use windows_sys::Win32::Foundation::{LPARAM, LRESULT, POINT, WPARAM};
use windows_sys::Win32::UI::Input::KeyboardAndMouse::{
    GetAsyncKeyState, VK_LBUTTON, VK_MBUTTON, VK_RBUTTON, VK_XBUTTON1, VK_XBUTTON2,
};
use windows_sys::Win32::UI::WindowsAndMessaging::{
    CallNextHookEx, GetCursorPos, KBDLLHOOKSTRUCT, LLKHF_EXTENDED, MSLLHOOKSTRUCT, WM_KEYDOWN,
    WM_KEYUP, WM_LBUTTONDOWN, WM_LBUTTONUP, WM_MBUTTONDOWN, WM_MBUTTONUP, WM_MOUSEHWHEEL,
    WM_MOUSEMOVE, WM_MOUSEWHEEL, WM_RBUTTONDOWN, WM_RBUTTONUP, WM_SYSKEYDOWN, WM_SYSKEYUP,
    WM_XBUTTONDOWN, WM_XBUTTONUP,
};

use aiter_lib::services::peer_link::kvm_pointer::{
    is_touching_target_edge, Capture, Motion, Point,
};
use aiter_lib::services::peer_link::kvm_wire::{
    KvmControlFrame, SidecarIpcFrame, MOD_CAPS_LOCK, MOD_LEFT_ALT, MOD_LEFT_CTRL, MOD_LEFT_SHIFT,
};

use super::{
    apply_restore_capture, emit_frame, move_pointer, now_ms, take_restore_capture, WinDaemonState,
    WinGlobals, SELF_EXTRA_INFO, WIN_GLOBALS,
};
use crate::kvm_keymap::{
    hid_to_win_vk, is_win_altgr_synthetic_lctrl, win_hook_key_to_hid, ModifierKeys,
};
use crate::kvm_windows_ffi::{
    capture_anchor, hide_hider_window_any_thread, live_caps_lock_on, query_mouse_speed_factor,
    PostMessageW, WM_APP_KVM_ENGAGE_ANCHOR,
};

fn try_edge_entry_locked(
    g: &WinGlobals,
    mut st: MutexGuard<'_, WinDaemonState>,
    pt: POINT,
    cur: POINT,
    delta: Point,
) -> bool {
    if delta == Point::new(0, 0)
        || st.desktop != crate::kvm_desktop::Desktop::Ready
        || g.hook_issue_active.load(Ordering::Acquire)
        || st.active_remote.is_some()
        || st.slave_pointer.is_some()
        || st.cursor_locked
        || st.targets.is_empty()
        || [VK_LBUTTON, VK_RBUTTON, VK_MBUTTON, VK_XBUTTON1, VK_XBUTTON2]
            .iter()
            .any(|key| unsafe { GetAsyncKeyState(i32::from(*key)) } < 0)
    {
        return false;
    }
    let b = st.bounds;
    let at = Point::new(pt.x - b.min_x, pt.y - b.min_y);
    let previous = Point::new(cur.x - b.min_x, cur.y - b.min_y);
    let dwell_ms = st.edge_dwell_ms;
    let candidate = st
        .targets
        .iter()
        .find_map(|t| Capture::enter(&st.screen, t, at, delta, Some(previous)));
    let at_edge = st
        .targets
        .iter()
        .any(|t| is_touching_target_edge(&st.screen, t, at));
    if !st
        .edge_dwell
        .admit_at_edge(now_ms(), candidate.is_some(), at_edge, dwell_ms)
    {
        return false;
    }
    let Some(capture) = candidate else {
        return false;
    };
    let right_alt_down = unsafe { GetAsyncKeyState(0xA5) } < 0;
    let held = ModifierKeys::from_pressed(|hid| {
        if hid == 0xE0 && right_alt_down && !st.local_held_hids.contains(&0xE0) {
            return false;
        }
        hid_to_win_vk(hid).is_some_and(|vk| unsafe { GetAsyncKeyState(i32::from(vk)) < 0 })
    });
    let caps_toggles = if live_caps_lock_on() {
        MOD_CAPS_LOCK
    } else {
        0
    };
    let mut entry = held.entry_frames(capture.target.clone(), capture.sample(), caps_toggles);
    st.master_modifiers = held;
    st.pre_entry_held_hids = std::mem::take(&mut st.local_held_hids);
    let anchor = capture_anchor(pt, b);
    st.cursor_hidden = true;
    st.pending_anchor_warp = true;
    st.capture_anchor = Some(anchor);
    st.active_remote = Some(capture);
    g.raw_delta_x.store(0, Ordering::Release);
    g.raw_delta_y.store(0, Ordering::Release);
    drop(st);
    let hwnd = g.hider_hwnd.load(Ordering::Relaxed);
    if !hwnd.is_null() {
        // SAFETY: Requests GUI thread to asynchronously raise hider and warp cursor to anchor.
        unsafe {
            let _ = PostMessageW(hwnd, WM_APP_KVM_ENGAGE_ANCHOR, 0, 0);
        }
    }
    if entry.all(|frame| emit_frame(g, SidecarIpcFrame::Control(frame))) {
        return true;
    }
    let rollback_target = g
        .state
        .lock()
        .ok()
        .and_then(|mut st| take_restore_capture(&mut st));
    apply_restore_capture(g, rollback_target, true);
    false
}

pub(super) fn try_raw_edge_entry(g: &WinGlobals) {
    let Ok(st) = g.state.lock() else {
        return;
    };
    if st.active_remote.is_some()
        || st.slave_pointer.is_some()
        || st.cursor_locked
        || st.targets.is_empty()
    {
        return;
    }
    let mut cur = POINT { x: 0, y: 0 };
    if unsafe { GetCursorPos(&raw mut cur) } == 0 {
        return;
    }
    let delta = Point::new(
        g.raw_delta_x.swap(0, Ordering::AcqRel),
        g.raw_delta_y.swap(0, Ordering::AcqRel),
    );
    if delta == Point::new(0, 0) {
        return;
    }
    let _ = try_edge_entry_locked(g, st, cur, cur, delta);
}

pub(super) unsafe extern "system" fn mouse_ll_proc(
    code: i32,
    wparam: WPARAM,
    lparam: LPARAM,
) -> LRESULT {
    if code < 0 || lparam == 0 {
        // SAFETY: Forwards unhandled low-level hook event to the next hook in chain.
        return unsafe { CallNextHookEx(ptr::null_mut(), code, wparam, lparam) };
    }
    // SAFETY: Windows passes a valid MSLLHOOKSTRUCT pointer when code >= 0.
    let info = unsafe { &*(lparam as *const MSLLHOOKSTRUCT) };
    if info.dwExtraInfo == SELF_EXTRA_INFO {
        return unsafe { CallNextHookEx(ptr::null_mut(), code, wparam, lparam) };
    }
    let Some(g) = WIN_GLOBALS.get() else {
        return unsafe { CallNextHookEx(ptr::null_mut(), code, wparam, lparam) };
    };
    g.last_mouse_hook_ms.store(now_ms(), Ordering::Relaxed);
    let msg = wparam as u32;
    let Ok(mut st) = g.state.lock() else {
        return unsafe { CallNextHookEx(ptr::null_mut(), code, wparam, lparam) };
    };

    let mods = st.master_modifiers.flags();
    let mut cur = POINT { x: 0, y: 0 };
    // SAFETY: GetCursorPos writes current desktop cursor coordinate into `cur`.
    if unsafe { GetCursorPos(&raw mut cur) } == 0 {
        drop(st);
        return unsafe { CallNextHookEx(ptr::null_mut(), code, wparam, lparam) };
    }
    let delta = Point::new(
        info.pt.x.saturating_sub(cur.x),
        info.pt.y.saturating_sub(cur.y),
    );
    let pending_warp = st.pending_anchor_warp;
    if let Some(capture) = st.active_remote.as_mut() {
        if msg == WM_MOUSEMOVE {
            let (horizontal_delta, vertical_delta) =
                if !pending_warp && (delta.x != 0 || delta.y != 0) {
                    g.raw_delta_x.store(0, Ordering::Release);
                    g.raw_delta_y.store(0, Ordering::Release);
                    (f64::from(delta.x), f64::from(delta.y))
                } else if now_ms().saturating_sub(g.raw_delta_ms.load(Ordering::Acquire)) <= 80 {
                    let rx = g.raw_delta_x.swap(0, Ordering::AcqRel);
                    let ry = g.raw_delta_y.swap(0, Ordering::AcqRel);
                    if rx != 0 || ry != 0 {
                        let factor = query_mouse_speed_factor();
                        (f64::from(rx) * factor, f64::from(ry) * factor)
                    } else {
                        (0.0, 0.0)
                    }
                } else {
                    (0.0, 0.0)
                };
            if horizontal_delta != 0.0 || vertical_delta != 0.0 {
                if let Some(motion) = capture.advance_precise(horizontal_delta, vertical_delta) {
                    match motion {
                        Motion::Remote(pointer) => {
                            drop(st);
                            emit_frame(g, SidecarIpcFrame::Datagram { pointer });
                        }
                        Motion::Local(point) => {
                            let returned_capture = Some(capture.sample().capture);
                            let bounds = st.bounds;
                            {
                                let st = &mut *st;
                                st.active_remote = None;
                                st.capture_anchor = None;
                                st.pending_anchor_warp = false;
                                st.cursor_hidden = false;
                                st.local_held_hids.extend(st.pre_entry_held_hids.drain());
                            }
                            drop(st);
                            hide_hider_window_any_thread(g.hider_hwnd.load(Ordering::Relaxed));
                            move_pointer(bounds, point);
                            emit_frame(
                                g,
                                SidecarIpcFrame::Control(KvmControlFrame::ScreenLeave {
                                    returned_capture,
                                }),
                            );
                        }
                    }
                }
            }
            return 1;
        }
        let pointer = capture.sample();
        let button = match msg {
            WM_LBUTTONDOWN | WM_LBUTTONUP => Some((0, msg == WM_LBUTTONDOWN)),
            WM_RBUTTONDOWN | WM_RBUTTONUP => Some((1, msg == WM_RBUTTONDOWN)),
            WM_MBUTTONDOWN | WM_MBUTTONUP => Some((2, msg == WM_MBUTTONDOWN)),
            WM_XBUTTONDOWN | WM_XBUTTONUP => match info.mouseData >> 16 {
                1 => Some((3, msg == WM_XBUTTONDOWN)),
                2 => Some((4, msg == WM_XBUTTONDOWN)),
                _ => None,
            },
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
            return 1;
        }
        drop(st);
        match msg {
            WM_MOUSEWHEEL | WM_MOUSEHWHEEL => {
                let wheel_delta = i32::from((info.mouseData >> 16) as i16);
                if wheel_delta != 0 {
                    let (dx, dy) = if msg == WM_MOUSEWHEEL {
                        (0, wheel_delta)
                    } else {
                        (wheel_delta, 0)
                    };
                    emit_frame(
                        g,
                        SidecarIpcFrame::Control(KvmControlFrame::Wheel {
                            pointer,
                            dx,
                            dy,
                            px: 0.0,
                            py: 0.0,
                            phase: 0,
                            momentum: 0,
                        }),
                    );
                }
            }
            _ => {}
        }
        return 1;
    }
    let mut release_hider = false;
    if st.slave_pointer.is_none() && st.cursor_hidden {
        st.cursor_hidden = false;
        release_hider = true;
    }
    if msg == WM_MOUSEMOVE {
        let effective_delta = if delta == Point::new(0, 0)
            && now_ms().saturating_sub(g.raw_delta_ms.load(Ordering::Acquire)) <= 50
        {
            let rx = g.raw_delta_x.swap(0, Ordering::AcqRel);
            let ry = g.raw_delta_y.swap(0, Ordering::AcqRel);
            if rx != 0 || ry != 0 {
                let factor = query_mouse_speed_factor();
                Point::new(
                    (f64::from(rx) * factor).round() as i32,
                    (f64::from(ry) * factor).round() as i32,
                )
            } else {
                Point::new(0, 0)
            }
        } else {
            g.raw_delta_x.store(0, Ordering::Release);
            g.raw_delta_y.store(0, Ordering::Release);
            delta
        };
        if release_hider {
            hide_hider_window_any_thread(g.hider_hwnd.load(Ordering::Relaxed));
        }
        if try_edge_entry_locked(g, st, info.pt, cur, effective_delta) {
            return 1;
        }
    } else {
        drop(st);
        if release_hider {
            hide_hider_window_any_thread(g.hider_hwnd.load(Ordering::Relaxed));
        }
    }

    unsafe { CallNextHookEx(ptr::null_mut(), code, wparam, lparam) }
}

pub(super) unsafe extern "system" fn keyboard_ll_proc(
    code: i32,
    wparam: WPARAM,
    lparam: LPARAM,
) -> LRESULT {
    if code < 0 || lparam == 0 {
        return unsafe { CallNextHookEx(ptr::null_mut(), code, wparam, lparam) };
    }
    // SAFETY: Windows passes a valid KBDLLHOOKSTRUCT pointer when code >= 0.
    let info = unsafe { &*(lparam as *const KBDLLHOOKSTRUCT) };
    if info.dwExtraInfo == SELF_EXTRA_INFO {
        return unsafe { CallNextHookEx(ptr::null_mut(), code, wparam, lparam) };
    }
    let Some(g) = WIN_GLOBALS.get() else {
        return unsafe { CallNextHookEx(ptr::null_mut(), code, wparam, lparam) };
    };
    let msg = wparam as u32;
    let down = msg == WM_KEYDOWN || msg == WM_SYSKEYDOWN;
    let up = msg == WM_KEYUP || msg == WM_SYSKEYUP;
    let vk = info.vkCode as u16;
    let extended = info.flags & LLKHF_EXTENDED != 0;
    let is_altgr_lctrl = is_win_altgr_synthetic_lctrl(vk, info.scanCode, extended);
    let hid = win_hook_key_to_hid(vk, info.scanCode, extended);
    let Ok(mut st) = g.state.lock() else {
        return unsafe { CallNextHookEx(ptr::null_mut(), code, wparam, lparam) };
    };
    if st.desktop != crate::kvm_desktop::Desktop::Ready {
        drop(st);
        return unsafe { CallNextHookEx(ptr::null_mut(), code, wparam, lparam) };
    }
    if st.active_remote.is_none() {
        if let Some(hid) = hid.filter(|h| (down || up) && *h != 0x39) {
            if down {
                st.local_held_hids.insert(hid);
            } else {
                st.local_held_hids.remove(&hid);
            }
        }
        drop(st);
        return unsafe { CallNextHookEx(ptr::null_mut(), code, wparam, lparam) };
    }
    if is_altgr_lctrl {
        drop(st);
        return 1;
    }
    let Some(hid_usage) = hid.filter(|_| down || up) else {
        // Pass unmapped keys through to local Windows instead of swallowing them.
        drop(st);
        return unsafe { CallNextHookEx(ptr::null_mut(), code, wparam, lparam) };
    };
    // A low-level hook runs before Windows updates its asynchronous key state.
    st.master_modifiers.set(hid_usage, down);
    let mods = st.master_modifiers.flags();

    // Line 1 Hardware Escape Chord on Windows: Ctrl + Alt + Shift + Esc (0x1B)
    if down
        && vk == 0x1B
        && (mods & MOD_LEFT_CTRL) != 0
        && (mods & MOD_LEFT_ALT) != 0
        && (mods & MOD_LEFT_SHIFT) != 0
    {
        let target = take_restore_capture(&mut st);
        drop(st);
        apply_restore_capture(g, target, true);
        emit_frame(
            g,
            SidecarIpcFrame::Control(KvmControlFrame::EscapeTriggered),
        );
        return 1;
    }

    if down && st.pre_entry_held_hids.contains(&hid_usage) {
        return 1;
    }
    if up && st.pre_entry_held_hids.remove(&hid_usage) {
        drop(st);
        if (0xE0..=0xE7).contains(&hid_usage) {
            emit_frame(
                g,
                SidecarIpcFrame::Control(KvmControlFrame::KeyHid {
                    hid_usage,
                    down: false,
                    modifiers: mods,
                }),
            );
        }
        return unsafe { CallNextHookEx(ptr::null_mut(), code, wparam, lparam) };
    }

    drop(st);
    emit_frame(
        g,
        SidecarIpcFrame::Control(KvmControlFrame::KeyHid {
            hid_usage,
            down,
            modifiers: mods,
        }),
    );
    1
}
