#![allow(
    clippy::cast_possible_truncation,
    clippy::cast_precision_loss,
    clippy::cast_sign_loss
)]

use std::ffi::c_void;
use std::ptr;

use aiter_lib::services::peer_link::kvm_wire::{
    MOD_CAPS_LOCK, MOD_LEFT_ALT, MOD_LEFT_CTRL, MOD_LEFT_META, MOD_LEFT_SHIFT,
};

pub type CGDirectDisplayID = u32;
pub type CGEventRef = *mut c_void;
pub type CGEventSourceRef = *mut c_void;
pub type CGEventTapProxy = *mut c_void;
pub type CFMachPortRef = *mut c_void;
pub type CFRunLoopSourceRef = *mut c_void;
pub type CFRunLoopRef = *mut c_void;
pub type CFDictionaryRef = *const c_void;
pub type CFStringRef = *const c_void;
pub type CFTypeRef = *const c_void;

#[repr(C)]
#[derive(Clone, Copy)]
pub struct CGPoint {
    pub x: f64,
    pub y: f64,
}

#[repr(C)]
#[derive(Clone, Copy)]
pub struct CGSize {
    pub width: f64,
    pub height: f64,
}

#[repr(C)]
#[derive(Clone, Copy)]
pub struct CGRect {
    pub origin: CGPoint,
    pub size: CGSize,
}

pub const K_CG_NULL_DIRECT_DISPLAY: u32 = 0;
pub const K_CG_EVENT_SOURCE_STATE_HID_SYSTEM_STATE: i32 = 1;
pub const K_CF_STRING_ENCODING_UTF8: u32 = 0x0800_0100;

pub const K_CG_HID_EVENT_TAP: u32 = 0;
pub const K_CG_HEAD_INSERT_EVENT_TAP: u32 = 0;
pub const K_CG_EVENT_TAP_OPTION_DEFAULT: u32 = 0;

pub const K_CG_EVENT_LEFT_MOUSE_DOWN: u32 = 1;
pub const K_CG_EVENT_LEFT_MOUSE_UP: u32 = 2;
pub const K_CG_EVENT_RIGHT_MOUSE_DOWN: u32 = 3;
pub const K_CG_EVENT_RIGHT_MOUSE_UP: u32 = 4;
pub const K_CG_EVENT_MOUSE_MOVED: u32 = 5;
pub const K_CG_EVENT_LEFT_MOUSE_DRAGGED: u32 = 6;
pub const K_CG_EVENT_RIGHT_MOUSE_DRAGGED: u32 = 7;
pub const K_CG_EVENT_KEY_DOWN: u32 = 10;
pub const K_CG_EVENT_KEY_UP: u32 = 11;
pub const K_CG_EVENT_FLAGS_CHANGED: u32 = 12;
pub const K_CG_EVENT_SCROLL_WHEEL: u32 = 22;
pub const K_CG_EVENT_OTHER_MOUSE_DOWN: u32 = 25;
pub const K_CG_EVENT_OTHER_MOUSE_UP: u32 = 26;
pub const K_CG_EVENT_OTHER_MOUSE_DRAGGED: u32 = 27;
pub const K_CG_EVENT_TAP_DISABLED_BY_TIMEOUT: u32 = 0xFFFF_FFFE;
pub const K_CG_EVENT_TAP_DISABLED_BY_USER: u32 = 0xFFFF_FFFF;

pub const FIELD_MOUSE_EVENT_CLICK_STATE: u32 = 1;
pub const FIELD_MOUSE_DELTA_X: u32 = 4;
pub const FIELD_MOUSE_DELTA_Y: u32 = 5;
pub const FIELD_KEYBOARD_KEYCODE: u32 = 9;
pub const FIELD_SCROLL_DELTA_AXIS_1: u32 = 11;
pub const FIELD_SCROLL_DELTA_AXIS_2: u32 = 12;
pub const FIELD_EVENT_SOURCE_USER_DATA: u32 = 42;

pub const FLAG_CAPS: u64 = 0x0001_0000;
pub const FLAG_SHIFT: u64 = 0x0002_0000;
pub const FLAG_CTRL: u64 = 0x0004_0000;
pub const FLAG_ALT: u64 = 0x0008_0000;
pub const FLAG_CMD: u64 = 0x0010_0000;

pub const SELF_INJECTED_TAG: i64 = 0x4149_5452;

#[link(name = "ApplicationServices", kind = "framework")]
extern "C" {
    pub fn AXIsProcessTrusted() -> bool;
    pub fn AXIsProcessTrustedWithOptions(options: CFDictionaryRef) -> bool;
    pub static kAXTrustedCheckOptionPrompt: CFStringRef;
}

#[link(name = "CoreFoundation", kind = "framework")]
extern "C" {
    pub static kCFBooleanTrue: CFTypeRef;
    pub static kCFRunLoopCommonModes: CFStringRef;
    pub fn CFStringCreateWithCString(
        alloc: CFTypeRef,
        c_str: *const std::ffi::c_char,
        encoding: u32,
    ) -> CFStringRef;
    pub fn CFDictionaryCreate(
        allocator: CFTypeRef,
        keys: *const CFTypeRef,
        values: *const CFTypeRef,
        num_values: isize,
        key_callbacks: *const c_void,
        value_callbacks: *const c_void,
    ) -> CFDictionaryRef;
    pub fn CFRelease(cf: CFTypeRef);
    pub fn CFMachPortCreateRunLoopSource(
        allocator: CFTypeRef,
        port: CFMachPortRef,
        order: isize,
    ) -> CFRunLoopSourceRef;
    pub fn CFRunLoopGetCurrent() -> CFRunLoopRef;
    pub fn CFRunLoopAddSource(rl: CFRunLoopRef, source: CFRunLoopSourceRef, mode: CFStringRef);
    pub fn CFRunLoopRun();
}

#[link(name = "CoreGraphics", kind = "framework")]
extern "C" {
    pub fn CGSMainConnectionID() -> u32;
    pub fn CGSSetConnectionProperty(
        cid: u32,
        target_cid: u32,
        key: CFStringRef,
        value: CFTypeRef,
    ) -> i32;
    pub fn CGMainDisplayID() -> CGDirectDisplayID;
    pub fn CGGetActiveDisplayList(
        max_displays: u32,
        active_displays: *mut CGDirectDisplayID,
        display_count: *mut u32,
    ) -> i32;
    pub fn CGDisplayBounds(display: CGDirectDisplayID) -> CGRect;
    pub fn CGDisplayHideCursor(display: CGDirectDisplayID) -> i32;
    pub fn CGDisplayShowCursor(display: CGDirectDisplayID) -> i32;
    pub fn CGAssociateMouseAndMouseCursorPosition(connected: bool) -> i32;
    pub fn CGWarpMouseCursorPosition(new_cursor_position: CGPoint) -> i32;
    pub fn CGEventSourceCreate(state_id: i32) -> CGEventSourceRef;
    pub fn CGEventSourceSetLocalEventsSuppressionInterval(source: CGEventSourceRef, seconds: f64);
    pub fn CGEventTapCreate(
        tap: u32,
        place: u32,
        options: u32,
        events_of_interest: u64,
        callback: extern "C" fn(CGEventTapProxy, u32, CGEventRef, *mut c_void) -> CGEventRef,
        user_info: *mut c_void,
    ) -> CFMachPortRef;
    pub fn CGEventTapEnable(tap: CFMachPortRef, enable: bool);
    pub fn CGEventSetLocation(event: CGEventRef, location: CGPoint);
    pub fn CGEventGetLocation(event: CGEventRef) -> CGPoint;
    pub fn CGEventGetFlags(event: CGEventRef) -> u64;
    pub fn CGEventSetFlags(event: CGEventRef, flags: u64);
    pub fn CGEventGetIntegerValueField(event: CGEventRef, field: u32) -> i64;
    pub fn CGEventSetIntegerValueField(event: CGEventRef, field: u32, value: i64);
    pub fn CGEventCreateMouseEvent(
        source: *const c_void,
        mouse_type: u32,
        mouse_cursor_position: CGPoint,
        mouse_button: u32,
    ) -> CGEventRef;
    pub fn CGEventCreateScrollWheelEvent(
        source: *const c_void,
        units: u32,
        wheel_count: u32,
        wheel1: i32,
        wheel2: i32,
    ) -> CGEventRef;
    pub fn CGEventCreateKeyboardEvent(
        source: *const c_void,
        virtual_key: u16,
        key_down: bool,
    ) -> CGEventRef;
    pub fn CGEventPost(tap: u32, event: CGEventRef);
}

pub const fn cg_flags_to_mod_bitmap(flags: u64) -> u8 {
    let mut out = 0_u8;
    if (flags & FLAG_CTRL) != 0 {
        out |= MOD_LEFT_CTRL;
    }
    if (flags & FLAG_SHIFT) != 0 {
        out |= MOD_LEFT_SHIFT;
    }
    if (flags & FLAG_ALT) != 0 {
        out |= MOD_LEFT_ALT;
    }
    if (flags & FLAG_CMD) != 0 {
        out |= MOD_LEFT_META;
    }
    if (flags & FLAG_CAPS) != 0 {
        out |= MOD_CAPS_LOCK;
    }
    out
}

pub const fn mod_bitmap_to_cg_flags(mods: u8) -> u64 {
    let mut out = 0_u64;
    if (mods & MOD_LEFT_CTRL) != 0 {
        out |= FLAG_CTRL;
    }
    if (mods & MOD_LEFT_SHIFT) != 0 {
        out |= FLAG_SHIFT;
    }
    if (mods & MOD_LEFT_ALT) != 0 {
        out |= FLAG_ALT;
    }
    if (mods & MOD_LEFT_META) != 0 {
        out |= FLAG_CMD;
    }
    if (mods & MOD_CAPS_LOCK) != 0 {
        out |= FLAG_CAPS;
    }
    out
}

#[derive(Clone, Copy, PartialEq)]
pub struct DesktopBounds {
    pub min_x: f64,
    pub min_y: f64,
    pub max_x: f64,
    pub max_y: f64,
}

pub fn screen_layout() -> (
    DesktopBounds,
    aiter_lib::services::peer_link::kvm_pointer::Screen,
) {
    use aiter_lib::services::peer_link::kvm_pointer::{DisplayRect, Screen};
    let mut ids = [0; 32];
    let mut count = 0;
    if unsafe { CGGetActiveDisplayList(32, ids.as_mut_ptr(), &raw mut count) } != 0 || count == 0 {
        ids[0] = unsafe { CGMainDisplayID() };
        count = 1;
    }
    // Both display bounds and CGEvent locations are in Quartz global points, including on Retina.
    let mut displays: Vec<_> = ids
        .iter()
        .take(count as usize)
        .map(|id| unsafe { CGDisplayBounds(*id) })
        .filter(|r| r.size.width > 0.0 && r.size.height > 0.0)
        .map(|r| DisplayRect {
            left: r.origin.x.round() as i32,
            top: r.origin.y.round() as i32,
            right: (r.origin.x + r.size.width).round() as i32,
            bottom: (r.origin.y + r.size.height).round() as i32,
        })
        .collect();
    let left = displays.iter().map(|r| r.left).min().unwrap_or(0);
    let top = displays.iter().map(|r| r.top).min().unwrap_or(0);
    let right = displays.iter().map(|r| r.right).max().unwrap_or(0);
    let bottom = displays.iter().map(|r| r.bottom).max().unwrap_or(0);
    let bounds = DesktopBounds {
        min_x: f64::from(left),
        min_y: f64::from(top),
        max_x: f64::from(right),
        max_y: f64::from(bottom),
    };
    let mut screen = Screen::new(right - left, bottom - top, vec![]);
    if displays.len() > 1 {
        for r in &mut displays {
            r.left -= left;
            r.right -= left;
            r.top -= top;
            r.bottom -= top;
        }
        displays.sort_unstable();
        displays.dedup();
        screen.displays = displays;
    }
    (bounds, screen)
}

pub fn probe_accessibility(prompt: bool) -> bool {
    unsafe {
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
    }
}

pub fn enable_background_cursor_control() -> *mut c_void {
    unsafe {
        let cid = CGSMainConnectionID();
        let key = CFStringCreateWithCString(
            ptr::null(),
            c"SetsCursorInBackground".as_ptr(),
            K_CF_STRING_ENCODING_UTF8,
        );
        if !key.is_null() {
            let _ = CGSSetConnectionProperty(cid, cid, key, kCFBooleanTrue);
            CFRelease(key as CFTypeRef);
        }
        let src = CGEventSourceCreate(K_CG_EVENT_SOURCE_STATE_HID_SYSTEM_STATE);
        if !src.is_null() {
            CGEventSourceSetLocalEventsSuppressionInterval(src, 0.0);
        }
        src
    }
}

pub fn post_tagged_mouse(
    src: *const c_void,
    ev_type: u32,
    pt: CGPoint,
    btn: u32,
    clicks: i64,
    flags: u64,
) {
    unsafe {
        let ev = CGEventCreateMouseEvent(src, ev_type, pt, btn);
        if !ev.is_null() {
            CGEventSetFlags(ev, flags);
            if clicks > 0 {
                CGEventSetIntegerValueField(ev, FIELD_MOUSE_EVENT_CLICK_STATE, clicks);
            }
            CGEventSetIntegerValueField(ev, FIELD_EVENT_SOURCE_USER_DATA, SELF_INJECTED_TAG);
            CGEventPost(K_CG_HID_EVENT_TAP, ev);
            CFRelease(ev.cast_const());
        }
    }
}

pub fn post_tagged_key(src: *const c_void, kc: u16, down: bool, flags: Option<u64>) {
    unsafe {
        let ev = CGEventCreateKeyboardEvent(src, kc, down);
        if !ev.is_null() {
            if let Some(f) = flags {
                CGEventSetFlags(ev, f);
            }
            CGEventSetIntegerValueField(ev, FIELD_EVENT_SOURCE_USER_DATA, SELF_INJECTED_TAG);
            CGEventPost(K_CG_HID_EVENT_TAP, ev);
            CFRelease(ev.cast_const());
        }
    }
}

pub fn post_tagged_wheel(
    src: *const c_void,
    dx: i16,
    dy: i16,
    pixel: bool,
    at: CGPoint,
    flags: u64,
) {
    unsafe {
        let units = u32::from(!pixel);
        let ev = CGEventCreateScrollWheelEvent(src, units, 2, i32::from(dy), i32::from(dx));
        if !ev.is_null() {
            CGEventSetLocation(ev, at);
            CGEventSetFlags(ev, flags);
            CGEventSetIntegerValueField(ev, FIELD_EVENT_SOURCE_USER_DATA, SELF_INJECTED_TAG);
            CGEventPost(K_CG_HID_EVENT_TAP, ev);
            CFRelease(ev.cast_const());
        }
    }
}
