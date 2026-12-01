#![allow(
    clippy::cast_possible_truncation,
    clippy::cast_precision_loss,
    clippy::cast_sign_loss
)]

use std::ffi::c_void;
use std::ptr;

use aiter_lib::services::peer_link::kvm_pointer::Point;
use aiter_lib::services::peer_link::kvm_wire::{
    MOD_CAPS_LOCK, MOD_LEFT_ALT, MOD_LEFT_CTRL, MOD_LEFT_META, MOD_LEFT_SHIFT,
};

use crate::kvm_keymap::{hid_to_macos_keycode, macos_keycode_to_hid, ModifierKeys};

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
pub const FIELD_KEYBOARD_AUTOREPEAT: u32 = 8;
pub const FIELD_KEYBOARD_KEYCODE: u32 = 9;
pub const FIELD_SCROLL_DELTA_AXIS_1: u32 = 11;
pub const FIELD_SCROLL_DELTA_AXIS_2: u32 = 12;
pub const FIELD_EVENT_SOURCE_USER_DATA: u32 = 42;
pub const FIELD_SCROLL_IS_CONTINUOUS: u32 = 88;
pub const FIELD_SCROLL_POINT_DELTA_AXIS_1: u32 = 96;
pub const FIELD_SCROLL_POINT_DELTA_AXIS_2: u32 = 97;
pub const FIELD_SCROLL_PHASE: u32 = 99;
pub const FIELD_SCROLL_MOMENTUM_PHASE: u32 = 123;

pub const K_CG_SCROLL_EVENT_UNIT_PIXEL: u32 = 0;
pub const K_CG_SCROLL_EVENT_UNIT_LINE: u32 = 1;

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

#[link(name = "Carbon", kind = "framework")]
extern "C" {
    pub fn IsSecureEventInputEnabled() -> bool;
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
    fn CGEventCreate(source: CGEventSourceRef) -> CGEventRef;
    pub fn CGEventGetLocation(event: CGEventRef) -> CGPoint;
    pub fn CGEventGetFlags(event: CGEventRef) -> u64;
    fn CGEventSourceKeyState(state: i32, key: u16) -> bool;
    pub fn CGEventSetFlags(event: CGEventRef, flags: u64);
    pub fn CGEventGetIntegerValueField(event: CGEventRef, field: u32) -> i64;
    pub fn CGEventSetIntegerValueField(event: CGEventRef, field: u32, value: i64);
    pub fn CGEventGetDoubleValueField(event: CGEventRef, field: u32) -> f64;
    pub fn CGEventSetDoubleValueField(event: CGEventRef, field: u32, value: f64);
    pub fn CGEventCreateMouseEvent(
        source: *const c_void,
        mouse_type: u32,
        mouse_cursor_position: CGPoint,
        mouse_button: u32,
    ) -> CGEventRef;
    pub fn CGEventCreateScrollWheelEvent2(
        source: *const c_void,
        units: u32,
        wheel_count: u32,
        wheel1: i32,
        wheel2: i32,
        wheel3: i32,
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

pub fn event_keycode(event: CGEventRef) -> u16 {
    unsafe { CGEventGetIntegerValueField(event, FIELD_KEYBOARD_KEYCODE) as u16 }
}

pub fn key_transition(event_type: u32, keycode: u16, flags: u64) -> Option<(u16, bool)> {
    let hid = macos_keycode_to_hid(keycode)?;
    let down = match event_type {
        K_CG_EVENT_KEY_DOWN => true,
        K_CG_EVENT_KEY_UP => false,
        K_CG_EVENT_FLAGS_CHANGED if keycode == 57 => flags & FLAG_CAPS != 0,
        K_CG_EVENT_FLAGS_CHANGED => modifier_key_down(hid, flags),
        _ => return None,
    };
    Some((hid, down))
}

pub fn held_modifiers(flags: u64) -> ModifierKeys {
    ModifierKeys::from_pressed(|hid| modifier_key_down(hid, flags))
}

fn modifier_key_down(hid: u16, flags: u64) -> bool {
    // The Quartz event's NX_DEVICE*KEYMASK bits describe each physical side at event time.
    const DEVICE_MASKS: [u64; 8] = [0x01, 0x02, 0x20, 0x08, 0x2000, 0x04, 0x40, 0x10];
    let Some(index) = hid.checked_sub(0xe0).map(usize::from).filter(|i| *i < 8) else {
        return false;
    };
    let group = index % 4;
    if flags & (DEVICE_MASKS[group] | DEVICE_MASKS[group + 4]) != 0 {
        return flags & DEVICE_MASKS[index] != 0;
    }
    let aggregate = [FLAG_CTRL, FLAG_SHIFT, FLAG_ALT, FLAG_CMD][group];
    flags & aggregate != 0
        && hid_to_macos_keycode(hid).is_some_and(|kc| unsafe {
            CGEventSourceKeyState(K_CG_EVENT_SOURCE_STATE_HID_SYSTEM_STATE, kc)
        })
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

impl DesktopBounds {
    pub fn current_cursor_point(self) -> Option<Point> {
        unsafe {
            let event = CGEventCreate(ptr::null_mut());
            if event.is_null() {
                return None;
            }
            let point = self.local_point(CGEventGetLocation(event));
            CFRelease(event.cast_const());
            Some(point)
        }
    }

    pub fn global_point(self, p: Point) -> CGPoint {
        CGPoint {
            x: (self.min_x + f64::from(p.x)).clamp(self.min_x, self.max_x - 1.0),
            y: (self.min_y + f64::from(p.y)).clamp(self.min_y, self.max_y - 1.0),
        }
    }

    pub fn local_point(self, p: CGPoint) -> Point {
        // Display rectangles are half-open. The last half point on a Retina display is still on it.
        Point::new(
            (p.x - self.min_x).floor() as i32,
            (p.y - self.min_y).floor() as i32,
        )
    }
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
    screen.scale_milli = 1000;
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
    delta: (f64, f64),
) {
    let (delta_x, delta_y) = delta;
    // SAFETY: Caller passes a valid CGEventSourceRef (or null) and finite coordinates.
    unsafe {
        let ev = CGEventCreateMouseEvent(src, ev_type, pt, btn);
        if !ev.is_null() {
            CGEventSetFlags(ev, flags);
            if delta_x != 0.0 {
                CGEventSetDoubleValueField(ev, FIELD_MOUSE_DELTA_X, delta_x);
            }
            if delta_y != 0.0 {
                CGEventSetDoubleValueField(ev, FIELD_MOUSE_DELTA_Y, delta_y);
            }
            if clicks > 0 {
                CGEventSetIntegerValueField(ev, FIELD_MOUSE_EVENT_CLICK_STATE, clicks);
            }
            CGEventSetIntegerValueField(ev, FIELD_EVENT_SOURCE_USER_DATA, SELF_INJECTED_TAG);
            CGEventPost(K_CG_HID_EVENT_TAP, ev);
            CFRelease(ev.cast_const());
        }
    }
}

pub fn post_tagged_key(
    src: *const c_void,
    kc: u16,
    down: bool,
    flags: Option<u64>,
    autorepeat: bool,
) {
    // SAFETY: Caller passes a valid CGEventSourceRef (or null).
    unsafe {
        let ev = CGEventCreateKeyboardEvent(src, kc, down);
        if !ev.is_null() {
            if let Some(f) = flags {
                CGEventSetFlags(ev, f);
            }
            if autorepeat {
                CGEventSetIntegerValueField(ev, FIELD_KEYBOARD_AUTOREPEAT, 1);
            }
            CGEventSetIntegerValueField(ev, FIELD_EVENT_SOURCE_USER_DATA, SELF_INJECTED_TAG);
            CGEventPost(K_CG_HID_EVENT_TAP, ev);
            CFRelease(ev.cast_const());
        }
    }
}

#[allow(clippy::too_many_arguments)]
pub fn post_tagged_wheel(
    src: *const c_void,
    wheel1: i32,
    wheel2: i32,
    pixel: bool,
    point_x: f64,
    point_y: f64,
    phase: u8,
    momentum: u8,
    at: CGPoint,
    flags: u64,
) {
    // SAFETY: CGEventCreateScrollWheelEvent2 is non-variadic and accepts a nullable source.
    unsafe {
        let units = if pixel {
            K_CG_SCROLL_EVENT_UNIT_PIXEL
        } else {
            K_CG_SCROLL_EVENT_UNIT_LINE
        };
        let ev = CGEventCreateScrollWheelEvent2(src, units, 2, wheel1, wheel2, 0);
        if !ev.is_null() {
            if pixel {
                CGEventSetDoubleValueField(ev, FIELD_SCROLL_POINT_DELTA_AXIS_1, point_y);
                CGEventSetDoubleValueField(ev, FIELD_SCROLL_POINT_DELTA_AXIS_2, point_x);
                if phase != 0 {
                    CGEventSetIntegerValueField(ev, FIELD_SCROLL_PHASE, i64::from(phase));
                }
                if momentum != 0 {
                    CGEventSetIntegerValueField(
                        ev,
                        FIELD_SCROLL_MOMENTUM_PHASE,
                        i64::from(momentum),
                    );
                }
            }
            CGEventSetLocation(ev, at);
            CGEventSetFlags(ev, flags);
            CGEventSetIntegerValueField(ev, FIELD_EVENT_SOURCE_USER_DATA, SELF_INJECTED_TAG);
            CGEventPost(K_CG_HID_EVENT_TAP, ev);
            CFRelease(ev.cast_const());
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn releasing_one_shift_keeps_only_the_physical_partner_pressed() {
        for (flags, left, right) in [
            (FLAG_SHIFT | 0x02, true, false),
            (FLAG_SHIFT | 0x02 | 0x04, true, true),
            (FLAG_SHIFT | 0x04, false, true),
            (0, false, false),
        ] {
            assert_eq!(
                key_transition(K_CG_EVENT_FLAGS_CHANGED, 56, flags),
                Some((0xe1, left))
            );
            assert_eq!(
                key_transition(K_CG_EVENT_FLAGS_CHANGED, 60, flags),
                Some((0xe5, right))
            );
        }
    }

    #[test]
    #[ignore = "requires an active macOS desktop"]
    fn native_cursor_position_is_available_before_the_first_mouse_event() -> Result<(), &'static str>
    {
        let (bounds, screen) = screen_layout();
        let point = bounds.current_cursor_point().ok_or("cursor unavailable")?;
        assert!(screen.valid());
        assert_eq!(screen.clamp(point), point);
        Ok(())
    }

    #[test]
    fn retina_fractional_edge_belongs_to_its_display() {
        let bounds = DesktopBounds {
            min_x: -2176.0,
            min_y: 0.0,
            max_x: 2176.0,
            max_y: 1224.0,
        };
        for (x, y, expected) in [
            (2175.5, 612.0, Point::new(4351, 612)),
            (100.0, 1223.75, Point::new(2276, 1223)),
            (-0.25, 100.0, Point::new(2175, 100)),
            (0.0, 100.0, Point::new(2176, 100)),
        ] {
            assert_eq!(bounds.local_point(CGPoint { x, y }), expected);
        }
    }
}
