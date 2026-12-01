use std::ptr;
use std::sync::atomic::Ordering;

use windows_sys::Win32::Foundation::{LPARAM, LRESULT, POINT, WPARAM};
use windows_sys::Win32::UI::Input::KeyboardAndMouse::{
    GetAsyncKeyState, GetKeyState, VK_CAPITAL, VK_LBUTTON, VK_MBUTTON, VK_RBUTTON,
};
use windows_sys::Win32::UI::WindowsAndMessaging::{
    CallNextHookEx, GetCursorPos, KBDLLHOOKSTRUCT, LLKHF_EXTENDED, MSLLHOOKSTRUCT, WM_KEYDOWN,
    WM_KEYUP, WM_LBUTTONDOWN, WM_LBUTTONUP, WM_MBUTTONDOWN, WM_MBUTTONUP, WM_MOUSEHWHEEL,
    WM_MOUSEMOVE, WM_MOUSEWHEEL, WM_RBUTTONDOWN, WM_RBUTTONUP, WM_SYSKEYDOWN, WM_SYSKEYUP,
};

use aiter_lib::services::peer_link::kvm_pointer::{Capture, Motion, Point, KVM_EDGE_DWELL_MS};
use aiter_lib::services::peer_link::kvm_wire::{
    KvmControlFrame, SidecarIpcFrame, MOD_CAPS_LOCK, MOD_LEFT_ALT, MOD_LEFT_CTRL, MOD_LEFT_SHIFT,
};

use super::{
    desktop_bounds, emit_frame, engage_hider_on_gui_thread, move_pointer, now_ms,
    release_hider_on_gui_thread, restore_capture, LLKHF_INJECTED, LLMHF_INJECTED, SELF_EXTRA_INFO,
    WIN_GLOBALS,
};
use crate::kvm_keymap::{hid_to_win_vk, win_hook_key_to_hid, ModifierKeys};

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
    if (info.flags & LLMHF_INJECTED) != 0 || info.dwExtraInfo == SELF_EXTRA_INFO {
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
    if let Some(capture) = st.active_remote.as_mut() {
        if msg == WM_MOUSEMOVE {
            if let Some(motion) = capture.advance_precise(f64::from(delta.x), f64::from(delta.y)) {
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
                            st.capture_anchor = None;
                            st.cursor_hidden = false;
                            st.local_held_hids.extend(st.pre_entry_held_hids.drain());
                        }
                        drop(st);
                        release_hider_on_gui_thread(g.hider_hwnd.load(Ordering::Relaxed));
                        move_pointer(desktop_bounds(), point);
                        emit_frame(
                            g,
                            SidecarIpcFrame::Control(KvmControlFrame::ScreenLeave {
                                returned_capture,
                            }),
                        );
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
    if st.slave_pointer.is_none() && st.cursor_hidden {
        st.cursor_hidden = false;
        release_hider_on_gui_thread(g.hider_hwnd.load(Ordering::Relaxed));
    }
    if st.slave_pointer.is_none()
        && !st.cursor_locked
        && !st.targets.is_empty()
        && msg == WM_MOUSEMOVE
        && [VK_LBUTTON, VK_RBUTTON, VK_MBUTTON]
            .iter()
            .all(|key| unsafe { GetAsyncKeyState(i32::from(*key)) } >= 0)
    {
        let b = st.bounds;
        let at = Point::new(info.pt.x - b.min_x, info.pt.y - b.min_y);
        let previous = Point::new(cur.x - b.min_x, cur.y - b.min_y);
        let candidate = st
            .targets
            .iter()
            .find_map(|t| Capture::enter(&st.screen, t, at, delta, Some(previous)));
        if st
            .edge_dwell
            .admit(now_ms(), candidate.is_some(), KVM_EDGE_DWELL_MS)
        {
            if let Some(capture) = candidate {
                let held = ModifierKeys::from_pressed(|hid| {
                    hid_to_win_vk(hid)
                        .is_some_and(|vk| unsafe { GetAsyncKeyState(i32::from(vk)) < 0 })
                });
                // SAFETY: GetKeyState(VK_CAPITAL) reads the CapsLock toggle bit.
                let caps_toggles = if (unsafe { GetKeyState(i32::from(VK_CAPITAL)) } & 1) != 0 {
                    MOD_CAPS_LOCK
                } else {
                    0
                };
                let mut entry =
                    held.entry_frames(capture.target.clone(), capture.sample(), caps_toggles);
                st.master_modifiers = held;
                st.pre_entry_held_hids = st.local_held_hids.clone();
                let anchor = crate::kvm_windows_ffi::capture_anchor(info.pt, b);
                st.cursor_hidden = true;
                st.capture_anchor = Some(anchor);
                st.active_remote = Some(capture);
                drop(st);
                let hwnd = g.hider_hwnd.load(Ordering::Relaxed);
                engage_hider_on_gui_thread(hwnd, anchor.x, anchor.y);
                if !move_pointer(b, Point::new(anchor.x - b.min_x, anchor.y - b.min_y)) {
                    if let Ok(mut guard) = g.state.lock() {
                        let st = &mut *guard;
                        st.active_remote = None;
                        st.capture_anchor = None;
                        st.cursor_hidden = false;
                        st.local_held_hids.extend(st.pre_entry_held_hids.drain());
                    }
                    release_hider_on_gui_thread(hwnd);
                    return unsafe { CallNextHookEx(ptr::null_mut(), code, wparam, lparam) };
                }
                if entry.all(|frame| emit_frame(g, SidecarIpcFrame::Control(frame))) {
                    return 1;
                }
                if let Ok(mut st) = g.state.lock() {
                    restore_capture(g, &mut st);
                }
                return unsafe { CallNextHookEx(ptr::null_mut(), code, wparam, lparam) };
            }
        }
    }
    drop(st);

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
    if (info.flags & LLKHF_INJECTED) != 0 || info.dwExtraInfo == SELF_EXTRA_INFO {
        return unsafe { CallNextHookEx(ptr::null_mut(), code, wparam, lparam) };
    }
    let Some(g) = WIN_GLOBALS.get() else {
        return unsafe { CallNextHookEx(ptr::null_mut(), code, wparam, lparam) };
    };
    let msg = wparam as u32;
    let down = msg == WM_KEYDOWN || msg == WM_SYSKEYDOWN;
    let up = msg == WM_KEYUP || msg == WM_SYSKEYUP;
    let vk = info.vkCode as u16;
    let hid = win_hook_key_to_hid(vk, info.scanCode, info.flags & LLKHF_EXTENDED != 0);
    let Ok(mut st) = g.state.lock() else {
        return unsafe { CallNextHookEx(ptr::null_mut(), code, wparam, lparam) };
    };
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
        restore_capture(g, &mut st);
        drop(st);
        emit_frame(
            g,
            SidecarIpcFrame::Control(KvmControlFrame::EscapeTriggered),
        );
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
