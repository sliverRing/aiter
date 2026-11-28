#![allow(
    clippy::cast_possible_truncation,
    clippy::cast_possible_wrap,
    clippy::cast_precision_loss,
    clippy::cast_sign_loss,
    clippy::struct_excessive_bools,
    clippy::too_many_lines
)]

use std::collections::HashSet;
use std::io::BufReader;
use std::mem::size_of;
use std::ptr;
use std::sync::atomic::{AtomicBool, AtomicI64, AtomicU32, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use windows_sys::Win32::Foundation::{LPARAM, LRESULT, POINT, WPARAM};
use windows_sys::Win32::UI::Input::KeyboardAndMouse::{
    GetAsyncKeyState, SendInput, INPUT, INPUT_0, INPUT_KEYBOARD, INPUT_MOUSE, KEYBDINPUT,
    KEYEVENTF_KEYUP, MOUSEEVENTF_HWHEEL, MOUSEEVENTF_LEFTDOWN, MOUSEEVENTF_LEFTUP,
    MOUSEEVENTF_MIDDLEDOWN, MOUSEEVENTF_MIDDLEUP, MOUSEEVENTF_RIGHTDOWN, MOUSEEVENTF_RIGHTUP,
    MOUSEEVENTF_WHEEL, MOUSEINPUT, VK_CONTROL, VK_LWIN, VK_MENU, VK_SHIFT,
};
use windows_sys::Win32::UI::WindowsAndMessaging::{
    CallNextHookEx, GetCursorPos, GetMessageW, GetSystemMetrics, SetCursorPos, SetWindowsHookExW,
    KBDLLHOOKSTRUCT, MSG, MSLLHOOKSTRUCT, SM_CXSCREEN, SM_CYSCREEN, WH_KEYBOARD_LL, WH_MOUSE_LL,
    WM_KEYDOWN, WM_KEYUP, WM_LBUTTONDOWN, WM_LBUTTONUP, WM_MBUTTONDOWN, WM_MBUTTONUP,
    WM_MOUSEHWHEEL, WM_MOUSEMOVE, WM_MOUSEWHEEL, WM_RBUTTONDOWN, WM_RBUTTONUP, WM_SYSKEYDOWN,
    WM_SYSKEYUP,
};

use aiter_lib::contracts::KvmEdgeSide;
use aiter_lib::services::peer_link::kvm_wire::{
    opposite_edge, read_sidecar_frame, write_sidecar_frame, KvmControlFrame, KvmDatagram,
    KvmEdgeTarget, SidecarIpcFrame, MOD_LEFT_ALT, MOD_LEFT_CTRL, MOD_LEFT_META, MOD_LEFT_SHIFT,
};

use crate::kvm_keymap::{hid_to_win_vk, win_vk_to_hid};

const LLMHF_INJECTED: u32 = 0x01;
const LLKHF_INJECTED: u32 = 0x10;
const SELF_EXTRA_INFO: usize = 0x4149_5452;
const CORNER_DEAD_ZONE_PX: i32 = 48;

struct WinDaemonState {
    targets: Vec<KvmEdgeTarget>,
    cursor_locked: bool,
    active_remote: Option<(String, KvmEdgeSide)>,
    anchor_pt: POINT,
    slave_active: bool,
    slave_entry_edge: KvmEdgeSide,
    slave_x: i32,
    slave_y: i32,
    slave_held_vks: HashSet<u16>,
}

struct WinGlobals {
    state: Mutex<WinDaemonState>,
    stdout_lock: Mutex<std::io::Stdout>,
    last_hb_ms: AtomicI64,
    stdin_alive: AtomicBool,
    seq: AtomicU32,
}

static WIN_GLOBALS: OnceLock<WinGlobals> = OnceLock::new();

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_millis() as i64)
}

pub fn probe_screen() -> (bool, u32, u32) {
    let (w, h) = screen_bounds();
    (true, w as u32, h as u32)
}

fn screen_bounds() -> (i32, i32) {
    unsafe {
        let w = GetSystemMetrics(SM_CXSCREEN).max(640);
        let h = GetSystemMetrics(SM_CYSCREEN).max(480);
        (w, h)
    }
}

fn emit_frame(g: &WinGlobals, frame: &SidecarIpcFrame) {
    if let Ok(mut out) = g.stdout_lock.lock() {
        let _ = write_sidecar_frame(&mut *out, frame);
    }
}

fn release_held_vks(st: &mut WinDaemonState) {
    for vk in st.slave_held_vks.drain() {
        send_vk_input(vk, false);
    }
}

fn send_vk_input(vk: u16, down: bool) {
    let inp = INPUT {
        r#type: INPUT_KEYBOARD,
        Anonymous: INPUT_0 {
            ki: KEYBDINPUT {
                wVk: vk,
                wScan: 0,
                dwFlags: if down { 0 } else { KEYEVENTF_KEYUP },
                time: 0,
                dwExtraInfo: SELF_EXTRA_INFO,
            },
        },
    };
    unsafe {
        let _ = SendInput(1, &raw const inp, size_of::<INPUT>() as i32);
    }
}

fn send_mouse_flag(flags: u32, mouse_data: i32) {
    let inp = INPUT {
        r#type: INPUT_MOUSE,
        Anonymous: INPUT_0 {
            mi: MOUSEINPUT {
                dx: 0,
                dy: 0,
                mouseData: mouse_data as u32,
                dwFlags: flags,
                time: 0,
                dwExtraInfo: SELF_EXTRA_INFO,
            },
        },
    };
    unsafe {
        let _ = SendInput(1, &raw const inp, size_of::<INPUT>() as i32);
    }
}

pub fn run_daemon() {
    let (_, w, h) = probe_screen();
    let globals = WIN_GLOBALS.get_or_init(|| WinGlobals {
        state: Mutex::new(WinDaemonState {
            targets: Vec::new(),
            cursor_locked: false,
            active_remote: None,
            anchor_pt: POINT {
                x: (w / 2) as i32,
                y: (h / 2) as i32,
            },
            slave_active: false,
            slave_entry_edge: KvmEdgeSide::Left,
            slave_x: (w / 2) as i32,
            slave_y: (h / 2) as i32,
            slave_held_vks: HashSet::new(),
        }),
        stdout_lock: Mutex::new(std::io::stdout()),
        last_hb_ms: AtomicI64::new(now_ms()),
        stdin_alive: AtomicBool::new(true),
        seq: AtomicU32::new(1),
    });

    emit_frame(
        globals,
        &SidecarIpcFrame::Control(KvmControlFrame::LocalScreenInfo {
            width: w,
            height: h,
            accessibility_granted: true,
        }),
    );

    std::thread::spawn(|| loop {
        std::thread::sleep(Duration::from_millis(200));
        let Some(g) = WIN_GLOBALS.get() else { continue };
        let hb_expired = now_ms().saturating_sub(g.last_hb_ms.load(Ordering::Relaxed)) > 900;
        if !g.stdin_alive.load(Ordering::Relaxed) || hb_expired {
            if let Ok(mut st) = g.state.lock() {
                release_held_vks(&mut st);
            }
            std::process::exit(0);
        }
    });

    std::thread::spawn(|| {
        let mut reader = BufReader::new(std::io::stdin());
        while let Ok(frame) = read_sidecar_frame(&mut reader) {
            if let Some(g) = WIN_GLOBALS.get() {
                handle_stdin_frame(g, frame);
            }
        }
        if let Some(g) = WIN_GLOBALS.get() {
            g.stdin_alive.store(false, Ordering::SeqCst);
            if let Ok(mut st) = g.state.lock() {
                release_held_vks(&mut st);
            }
        }
        std::process::exit(0);
    });

    unsafe {
        let _m_hook = SetWindowsHookExW(WH_MOUSE_LL, Some(mouse_ll_proc), ptr::null_mut(), 0);
        let _k_hook = SetWindowsHookExW(WH_KEYBOARD_LL, Some(keyboard_ll_proc), ptr::null_mut(), 0);
        let mut msg: MSG = std::mem::zeroed();
        while GetMessageW(&raw mut msg, ptr::null_mut(), 0, 0) > 0 {}
    }
}

fn handle_stdin_frame(g: &WinGlobals, frame: SidecarIpcFrame) {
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
                    }
                }
                st.targets = targets;
                st.cursor_locked = cursor_locked;
            }
        }
        SidecarIpcFrame::Control(KvmControlFrame::ForceReleaseMaster) => {
            if let Ok(mut st) = g.state.lock() {
                st.active_remote = None;
            }
        }
        SidecarIpcFrame::Control(KvmControlFrame::EdgeReturn {
            return_edge,
            norm_pos,
        }) => {
            let (w, h) = screen_bounds();
            let ratio = f64::from(norm_pos) / 65535.0;
            let (x, y) = match return_edge {
                KvmEdgeSide::Left => (6, ((ratio * f64::from(h)) as i32).clamp(8, h - 8)),
                KvmEdgeSide::Right => (w - 6, ((ratio * f64::from(h)) as i32).clamp(8, h - 8)),
                KvmEdgeSide::Top => (((ratio * f64::from(w)) as i32).clamp(8, w - 8), 6),
                KvmEdgeSide::Bottom => (((ratio * f64::from(w)) as i32).clamp(8, w - 8), h - 6),
            };
            if let Ok(mut st) = g.state.lock() {
                st.active_remote = None;
                unsafe {
                    let _ = SetCursorPos(x, y);
                }
            }
        }
        SidecarIpcFrame::Control(KvmControlFrame::ScreenEnter {
            entry_edge,
            norm_pos,
            ..
        }) => {
            let (w, h) = screen_bounds();
            let ratio = f64::from(norm_pos) / 65535.0;
            if let Ok(mut st) = g.state.lock() {
                st.slave_active = true;
                st.slave_entry_edge = entry_edge;
                match entry_edge {
                    KvmEdgeSide::Left => {
                        st.slave_x = 4;
                        st.slave_y = ((ratio * f64::from(h)) as i32).clamp(4, h - 4);
                    }
                    KvmEdgeSide::Right => {
                        st.slave_x = w - 4;
                        st.slave_y = ((ratio * f64::from(h)) as i32).clamp(4, h - 4);
                    }
                    KvmEdgeSide::Top => {
                        st.slave_x = ((ratio * f64::from(w)) as i32).clamp(4, w - 4);
                        st.slave_y = 4;
                    }
                    KvmEdgeSide::Bottom => {
                        st.slave_x = ((ratio * f64::from(w)) as i32).clamp(4, w - 4);
                        st.slave_y = h - 4;
                    }
                }
                unsafe {
                    let _ = SetCursorPos(st.slave_x, st.slave_y);
                }
            }
        }
        SidecarIpcFrame::Control(KvmControlFrame::ScreenLeave) => {
            if let Ok(mut st) = g.state.lock() {
                st.slave_active = false;
                release_held_vks(&mut st);
            }
        }
        SidecarIpcFrame::Control(KvmControlFrame::ReleaseAllKeys) => {
            if let Ok(mut st) = g.state.lock() {
                release_held_vks(&mut st);
            }
        }
        SidecarIpcFrame::Control(KvmControlFrame::MouseButton { button, down, .. }) => {
            let active = g.state.lock().ok().is_some_and(|st| st.slave_active);
            if !active {
                return;
            }
            let flag = match (button, down) {
                (0, true) => MOUSEEVENTF_LEFTDOWN,
                (0, false) => MOUSEEVENTF_LEFTUP,
                (1, true) => MOUSEEVENTF_RIGHTDOWN,
                (1, false) => MOUSEEVENTF_RIGHTUP,
                (_, true) => MOUSEEVENTF_MIDDLEDOWN,
                (_, false) => MOUSEEVENTF_MIDDLEUP,
            };
            send_mouse_flag(flag, 0);
        }
        SidecarIpcFrame::Control(KvmControlFrame::KeyHid {
            hid_usage, down, ..
        }) => {
            let Some(vk) = hid_to_win_vk(hid_usage) else {
                return;
            };
            if let Ok(mut st) = g.state.lock() {
                if !st.slave_active {
                    return;
                }
                if down {
                    st.slave_held_vks.insert(vk);
                } else {
                    st.slave_held_vks.remove(&vk);
                }
            }
            send_vk_input(vk, down);
        }
        SidecarIpcFrame::Datagram { raw, .. } => {
            let Some(dgram) = KvmDatagram::decode(&raw) else {
                return;
            };
            match dgram {
                KvmDatagram::MouseDelta { dx, dy, .. } => handle_slave_mouse_delta(g, dx, dy),
                KvmDatagram::Wheel { dx, dy, .. } => {
                    if dy != 0 {
                        send_mouse_flag(MOUSEEVENTF_WHEEL, i32::from(dy) * 10);
                    }
                    if dx != 0 {
                        send_mouse_flag(MOUSEEVENTF_HWHEEL, i32::from(dx) * 10);
                    }
                }
            }
        }
        SidecarIpcFrame::Control(_) => {}
    }
}

fn handle_slave_mouse_delta(g: &WinGlobals, dx: i16, dy: i16) {
    let (w, h) = screen_bounds();
    let mut return_msg: Option<(KvmEdgeSide, u16)> = None;

    if let Ok(mut st) = g.state.lock() {
        if !st.slave_active {
            return;
        }
        let nx = st.slave_x + i32::from(dx);
        let ny = st.slave_y + i32::from(dy);
        let in_corner = (nx < CORNER_DEAD_ZONE_PX || nx > w - CORNER_DEAD_ZONE_PX)
            && (ny < CORNER_DEAD_ZONE_PX || ny > h - CORNER_DEAD_ZONE_PX);

        if !in_corner {
            match st.slave_entry_edge {
                KvmEdgeSide::Left if nx <= 0 && dx < 0 => {
                    return_msg = Some((KvmEdgeSide::Left, norm_ratio(ny, h)));
                }
                KvmEdgeSide::Right if nx >= w - 1 && dx > 0 => {
                    return_msg = Some((KvmEdgeSide::Right, norm_ratio(ny, h)));
                }
                KvmEdgeSide::Top if ny <= 0 && dy < 0 => {
                    return_msg = Some((KvmEdgeSide::Top, norm_ratio(nx, w)));
                }
                KvmEdgeSide::Bottom if ny >= h - 1 && dy > 0 => {
                    return_msg = Some((KvmEdgeSide::Bottom, norm_ratio(nx, w)));
                }
                _ => {}
            }
        }

        if return_msg.is_some() {
            st.slave_active = false;
            release_held_vks(&mut st);
        } else {
            st.slave_x = nx.clamp(0, w - 1);
            st.slave_y = ny.clamp(0, h - 1);
            unsafe {
                let _ = SetCursorPos(st.slave_x, st.slave_y);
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

unsafe extern "system" fn mouse_ll_proc(code: i32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
    if code < 0 || lparam == 0 {
        return unsafe { CallNextHookEx(ptr::null_mut(), code, wparam, lparam) };
    }
    let info = unsafe { &*(lparam as *const MSLLHOOKSTRUCT) };
    if (info.flags & LLMHF_INJECTED) != 0 || info.dwExtraInfo == SELF_EXTRA_INFO {
        return unsafe { CallNextHookEx(ptr::null_mut(), code, wparam, lparam) };
    }
    let Some(g) = WIN_GLOBALS.get() else {
        return unsafe { CallNextHookEx(ptr::null_mut(), code, wparam, lparam) };
    };
    let msg = wparam as u32;
    let mods = current_win_mods();

    let Ok(mut st) = g.state.lock() else {
        return unsafe { CallNextHookEx(ptr::null_mut(), code, wparam, lparam) };
    };

    if let Some((target_id, _)) = st.active_remote.clone() {
        let anchor = st.anchor_pt;
        drop(st);
        match msg {
            WM_MOUSEMOVE => {
                let dx =
                    (info.pt.x - anchor.x).clamp(i32::from(i16::MIN), i32::from(i16::MAX)) as i16;
                let dy =
                    (info.pt.y - anchor.y).clamp(i32::from(i16::MIN), i32::from(i16::MAX)) as i16;
                if dx != 0 || dy != 0 {
                    let seq = g.seq.fetch_add(1, Ordering::Relaxed);
                    let raw = KvmDatagram::MouseDelta { seq, dx, dy }.encode();
                    emit_frame(
                        g,
                        &SidecarIpcFrame::Datagram {
                            target_node_id: target_id,
                            raw,
                        },
                    );
                }
            }
            WM_LBUTTONDOWN | WM_LBUTTONUP => emit_frame(
                g,
                &SidecarIpcFrame::Control(KvmControlFrame::MouseButton {
                    button: 0,
                    down: msg == WM_LBUTTONDOWN,
                    modifiers: mods,
                }),
            ),
            WM_RBUTTONDOWN | WM_RBUTTONUP => emit_frame(
                g,
                &SidecarIpcFrame::Control(KvmControlFrame::MouseButton {
                    button: 1,
                    down: msg == WM_RBUTTONDOWN,
                    modifiers: mods,
                }),
            ),
            WM_MBUTTONDOWN | WM_MBUTTONUP => emit_frame(
                g,
                &SidecarIpcFrame::Control(KvmControlFrame::MouseButton {
                    button: 2,
                    down: msg == WM_MBUTTONDOWN,
                    modifiers: mods,
                }),
            ),
            WM_MOUSEWHEEL => {
                let delta = ((info.mouseData >> 16) as i16) / 10;
                let raw = KvmDatagram::Wheel {
                    dx: 0,
                    dy: delta,
                    pixel: false,
                }
                .encode();
                emit_frame(
                    g,
                    &SidecarIpcFrame::Datagram {
                        target_node_id: target_id,
                        raw,
                    },
                );
            }
            WM_MOUSEHWHEEL => {
                let delta = ((info.mouseData >> 16) as i16) / 10;
                let raw = KvmDatagram::Wheel {
                    dx: delta,
                    dy: 0,
                    pixel: false,
                }
                .encode();
                emit_frame(
                    g,
                    &SidecarIpcFrame::Datagram {
                        target_node_id: target_id,
                        raw,
                    },
                );
            }
            _ => {}
        }
        return 1;
    }

    if !st.cursor_locked && !st.targets.is_empty() && msg == WM_MOUSEMOVE {
        let mut cur = POINT { x: 0, y: 0 };
        let _ = unsafe { GetCursorPos(&raw mut cur) };
        let (w, h) = screen_bounds();
        let in_corner = (info.pt.x < CORNER_DEAD_ZONE_PX || info.pt.x > w - CORNER_DEAD_ZONE_PX)
            && (info.pt.y < CORNER_DEAD_ZONE_PX || info.pt.y > h - CORNER_DEAD_ZONE_PX);

        if !in_corner {
            let crossed = st.targets.iter().find_map(|t| match t.edge {
                KvmEdgeSide::Left if info.pt.x <= 0 && info.pt.x < cur.x => Some((
                    t.node_id.clone(),
                    KvmEdgeSide::Left,
                    norm_ratio(info.pt.y, h),
                )),
                KvmEdgeSide::Right if info.pt.x >= w - 1 && info.pt.x > cur.x => Some((
                    t.node_id.clone(),
                    KvmEdgeSide::Right,
                    norm_ratio(info.pt.y, h),
                )),
                KvmEdgeSide::Top if info.pt.y <= 0 && info.pt.y < cur.y => Some((
                    t.node_id.clone(),
                    KvmEdgeSide::Top,
                    norm_ratio(info.pt.x, w),
                )),
                KvmEdgeSide::Bottom if info.pt.y >= h - 1 && info.pt.y > cur.y => Some((
                    t.node_id.clone(),
                    KvmEdgeSide::Bottom,
                    norm_ratio(info.pt.x, w),
                )),
                _ => None,
            });
            if let Some((target_id, edge, norm_pos)) = crossed {
                let anchor = POINT { x: w / 2, y: h / 2 };
                st.active_remote = Some((target_id.clone(), edge));
                st.anchor_pt = anchor;
                unsafe {
                    let _ = SetCursorPos(anchor.x, anchor.y);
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
                return 1;
            }
        }
    }

    unsafe { CallNextHookEx(ptr::null_mut(), code, wparam, lparam) }
}

unsafe extern "system" fn keyboard_ll_proc(code: i32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
    if code < 0 || lparam == 0 {
        return unsafe { CallNextHookEx(ptr::null_mut(), code, wparam, lparam) };
    }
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
    let mods = current_win_mods();

    // Line 1 Hardware Escape Chord on Windows: Ctrl + Alt + Shift + Esc (0x1B)
    if down
        && vk == 0x1B
        && (mods & MOD_LEFT_CTRL) != 0
        && (mods & MOD_LEFT_ALT) != 0
        && (mods & MOD_LEFT_SHIFT) != 0
    {
        let mut released = false;
        if let Ok(mut st) = g.state.lock() {
            if st.active_remote.take().is_some() {
                released = true;
            }
        }
        if released {
            emit_frame(
                g,
                &SidecarIpcFrame::Control(KvmControlFrame::EscapeTriggered),
            );
            return 1;
        }
    }

    let target_opt = g
        .state
        .lock()
        .ok()
        .and_then(|st| st.active_remote.as_ref().map(|(id, _)| id.clone()));
    if let Some(target_id) = target_opt {
        if (down || up) && vk != 0 {
            if let Some(hid) = win_vk_to_hid(vk) {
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
        return 1;
    }

    unsafe { CallNextHookEx(ptr::null_mut(), code, wparam, lparam) }
}

fn current_win_mods() -> u8 {
    let mut out = 0_u8;
    unsafe {
        if (GetAsyncKeyState(i32::from(VK_CONTROL)) as u16 & 0x8000) != 0 {
            out |= MOD_LEFT_CTRL;
        }
        if (GetAsyncKeyState(i32::from(VK_SHIFT)) as u16 & 0x8000) != 0 {
            out |= MOD_LEFT_SHIFT;
        }
        if (GetAsyncKeyState(i32::from(VK_MENU)) as u16 & 0x8000) != 0 {
            out |= MOD_LEFT_ALT;
        }
        if (GetAsyncKeyState(i32::from(VK_LWIN)) as u16 & 0x8000) != 0 {
            out |= MOD_LEFT_META;
        }
    }
    out
}

fn norm_ratio(val: i32, span: i32) -> u16 {
    if span <= 1 {
        return 32768;
    }
    ((f64::from(val) / f64::from(span)).clamp(0.0, 1.0) * 65535.0) as u16
}
