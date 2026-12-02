#![allow(dead_code)]

use aiter_lib::services::peer_link::kvm_wire::{KvmControlFrame, PointerSample};

/// USB HID modifier usages E0–E7 distinguish the two sides of each modifier.
#[derive(Clone, Copy, Default)]
pub struct ModifierKeys(u8);

impl ModifierKeys {
    pub fn from_pressed(mut is_down: impl FnMut(u16) -> bool) -> Self {
        let mut keys = Self::default();
        for hid in 0xe0..=0xe7 {
            keys.set(hid, is_down(hid));
        }
        keys
    }

    pub fn set(&mut self, hid: u16, down: bool) {
        if (0xe0..=0xe7).contains(&hid) {
            let bit = 1 << (hid - 0xe0);
            if down {
                self.0 |= bit;
            } else {
                self.0 &= !bit;
            }
        }
    }

    pub const fn flags(self) -> u8 {
        (self.0 & 0x0f) | (self.0 >> 4)
    }

    pub fn entry_frames(
        self,
        target_node_id: String,
        pointer: PointerSample,
        toggles: u8,
    ) -> impl Iterator<Item = KvmControlFrame> {
        // ScreenEnter only carries aggregate flags. Send real key identities on the same
        // ordered stream, so a later right-key release matches the original press.
        let enter = KvmControlFrame::ScreenEnter {
            target_node_id,
            pointer,
            modifiers: toggles,
        };
        std::iter::once(enter).chain((0xe0..=0xe7).filter_map(move |hid_usage| {
            (self.0 & (1 << (hid_usage - 0xe0)) != 0).then_some(KvmControlFrame::KeyHid {
                hid_usage,
                down: true,
                modifiers: self.flags() | toggles,
            })
        }))
    }
}

/// Maps macOS `CGKeyCode` (`u16`) <-> USB HID Keyboard/Keypad Page (0x07) Usage ID (`u16`).
#[allow(clippy::too_many_lines)]
pub const fn macos_keycode_to_hid(kc: u16) -> Option<u16> {
    let hid = match kc {
        0 => 0x04,   // A
        11 => 0x05,  // B
        8 => 0x06,   // C
        2 => 0x07,   // D
        14 => 0x08,  // E
        3 => 0x09,   // F
        5 => 0x0A,   // G
        4 => 0x0B,   // H
        34 => 0x0C,  // I
        38 => 0x0D,  // J
        40 => 0x0E,  // K
        37 => 0x0F,  // L
        46 => 0x10,  // M
        45 => 0x11,  // N
        31 => 0x12,  // O
        35 => 0x13,  // P
        12 => 0x14,  // Q
        15 => 0x15,  // R
        1 => 0x16,   // S
        17 => 0x17,  // T
        32 => 0x18,  // U
        9 => 0x19,   // V
        13 => 0x1A,  // W
        7 => 0x1B,   // X
        16 => 0x1C,  // Y
        6 => 0x1D,   // Z
        18 => 0x1E,  // 1
        19 => 0x1F,  // 2
        20 => 0x20,  // 3
        21 => 0x21,  // 4
        23 => 0x22,  // 5
        22 => 0x23,  // 6
        26 => 0x24,  // 7
        28 => 0x25,  // 8
        25 => 0x26,  // 9
        29 => 0x27,  // 0
        36 => 0x28,  // Return
        53 => 0x29,  // Escape
        51 => 0x2A,  // Backspace
        48 => 0x2B,  // Tab
        49 => 0x2C,  // Space
        27 => 0x2D,  // -
        24 => 0x2E,  // =
        33 => 0x2F,  // [
        30 => 0x30,  // ]
        42 => 0x31,  // \
        41 => 0x33,  // ;
        39 => 0x34,  // '
        50 => 0x35,  // `
        43 => 0x36,  // ,
        47 => 0x37,  // .
        44 => 0x38,  // /
        57 => 0x39,  // CapsLock
        122 => 0x3A, // F1
        120 => 0x3B, // F2
        99 => 0x3C,  // F3
        118 => 0x3D, // F4
        96 => 0x3E,  // F5
        97 => 0x3F,  // F6
        98 => 0x40,  // F7
        100 => 0x41, // F8
        101 => 0x42, // F9
        109 => 0x43, // F10
        103 => 0x44, // F11
        111 => 0x45, // F12
        114 => 0x49, // Help / Insert
        115 => 0x4A, // Home
        116 => 0x4B, // PageUp
        117 => 0x4C, // Forward Delete
        119 => 0x4D, // End
        121 => 0x4E, // PageDown
        124 => 0x4F, // Right Arrow
        123 => 0x50, // Left Arrow
        125 => 0x51, // Down Arrow
        126 => 0x52, // Up Arrow
        71 => 0x53,  // Keypad Clear / NumLock
        75 => 0x54,  // Keypad /
        67 => 0x55,  // Keypad *
        78 => 0x56,  // Keypad -
        69 => 0x57,  // Keypad +
        76 => 0x58,  // Keypad Enter
        83 => 0x59,  // Keypad 1
        84 => 0x5A,  // Keypad 2
        85 => 0x5B,  // Keypad 3
        86 => 0x5C,  // Keypad 4
        87 => 0x5D,  // Keypad 5
        88 => 0x5E,  // Keypad 6
        89 => 0x5F,  // Keypad 7
        91 => 0x60,  // Keypad 8
        92 => 0x61,  // Keypad 9
        82 => 0x62,  // Keypad 0
        65 => 0x63,  // Keypad .
        10 => 0x64,  // ISO Section
        110 => 0x65, // Application / Contextual Menu
        81 => 0x67,  // Keypad =
        105 => 0x68, // F13
        107 => 0x69, // F14
        113 => 0x6A, // F15
        106 => 0x6B, // F16
        64 => 0x6C,  // F17
        79 => 0x6D,  // F18
        80 => 0x6E,  // F19
        90 => 0x6F,  // F20
        74 => 0x7F,  // Mute
        72 => 0x80,  // Volume Up
        73 => 0x81,  // Volume Down
        94 => 0x87,  // JIS _
        93 => 0x89,  // JIS Yen
        104 => 0x90, // JIS Kana
        102 => 0x91, // JIS Eisu
        59 => 0xE0,  // Left Control
        56 => 0xE1,  // Left Shift
        58 => 0xE2,  // Left Option/Alt
        55 => 0xE3,  // Left Command/Meta
        62 => 0xE4,  // Right Control
        60 => 0xE5,  // Right Shift
        61 => 0xE6,  // Right Option/Alt
        54 => 0xE7,  // Right Command/Meta
        _ => return None,
    };
    Some(hid)
}

#[allow(clippy::too_many_lines)]
pub const fn hid_to_macos_keycode(hid: u16) -> Option<u16> {
    let kc = match hid {
        0x04 => 0,
        0x05 => 11,
        0x06 => 8,
        0x07 => 2,
        0x08 => 14,
        0x09 => 3,
        0x0A => 5,
        0x0B => 4,
        0x0C => 34,
        0x0D => 38,
        0x0E => 40,
        0x0F => 37,
        0x10 => 46,
        0x11 => 45,
        0x12 => 31,
        0x13 => 35,
        0x14 => 12,
        0x15 => 15,
        0x16 => 1,
        0x17 => 17,
        0x18 => 32,
        0x19 => 9,
        0x1A => 13,
        0x1B => 7,
        0x1C => 16,
        0x1D => 6,
        0x1E => 18,
        0x1F => 19,
        0x20 => 20,
        0x21 => 21,
        0x22 => 23,
        0x23 => 22,
        0x24 => 26,
        0x25 => 28,
        0x26 => 25,
        0x27 => 29,
        0x28 => 36,
        0x29 => 53,
        0x2A => 51,
        0x2B => 48,
        0x2C => 49,
        0x2D => 27,
        0x2E => 24,
        0x2F => 33,
        0x30 => 30,
        0x31 => 42,
        0x33 => 41,
        0x34 => 39,
        0x35 => 50,
        0x36 => 43,
        0x37 => 47,
        0x38 => 44,
        0x39 => 57,
        0x3A => 122,
        0x3B => 120,
        0x3C => 99,
        0x3D => 118,
        0x3E => 96,
        0x3F => 97,
        0x40 => 98,
        0x41 => 100,
        0x42 => 101,
        0x43 => 109,
        0x44 => 103,
        0x45 => 111,
        0x49 => 114,
        0x4A => 115,
        0x4B => 116,
        0x4C => 117,
        0x4D => 119,
        0x4E => 121,
        0x4F => 124,
        0x50 => 123,
        0x51 => 125,
        0x52 => 126,
        0x53 => 71,
        0x54 => 75,
        0x55 => 67,
        0x56 => 78,
        0x57 => 69,
        0x58 => 76,
        0x59 => 83,
        0x5A => 84,
        0x5B => 85,
        0x5C => 86,
        0x5D => 87,
        0x5E => 88,
        0x5F => 89,
        0x60 => 91,
        0x61 => 92,
        0x62 => 82,
        0x63 => 65,
        0x64 => 10,
        0x65 => 110,
        0x67 => 81,
        0x68 => 105,
        0x69 => 107,
        0x6A => 113,
        0x6B => 106,
        0x6C => 64,
        0x6D => 79,
        0x6E => 80,
        0x6F => 90,
        0x7F => 74,
        0x80 => 72,
        0x81 => 73,
        0x87 => 94,
        0x89 => 93,
        0x90 => 104,
        0x91 => 102,
        0xE0 => 59,
        0xE1 => 56,
        0xE2 => 58,
        0xE3 => 55,
        0xE4 => 62,
        0xE5 => 60,
        0xE6 => 61,
        0xE7 => 54,
        _ => return None,
    };
    Some(kc)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct WinKeySpec {
    pub vk: u16,
    pub scan: u16,
    pub extended: bool,
    pub use_scancode: bool,
}

/// Maps Windows Virtual-Key (`u16`) <-> USB HID Usage (`u16`).
pub const fn win_vk_to_hid(vk: u16) -> Option<u16> {
    let hid = match vk {
        0x41..=0x5A => 0x04 + (vk - 0x41), // A..Z
        0x31..=0x39 => 0x1E + (vk - 0x31), // 1..9
        0x30 => 0x27,                      // 0
        0x0D => 0x28,                      // Enter
        0x1B => 0x29,                      // Escape
        0x08 => 0x2A,                      // Backspace
        0x09 => 0x2B,                      // Tab
        0x20 => 0x2C,                      // Space
        0xBD => 0x2D,                      // -
        0xBB => 0x2E,                      // =
        0xDB => 0x2F,                      // [
        0xDD => 0x30,                      // ]
        0xDC => 0x31,                      // \
        0xBA => 0x33,                      // ;
        0xDE => 0x34,                      // '
        0xC0 => 0x35,                      // `
        0xBC => 0x36,                      // ,
        0xBE => 0x37,                      // .
        0xBF => 0x38,                      // /
        0x14 => 0x39,                      // CapsLock
        0x70..=0x7B => 0x3A + (vk - 0x70), // F1..F12
        0x2C => 0x46,                      // PrintScreen
        0x91 => 0x47,                      // ScrollLock
        0x13 => 0x48,                      // Pause
        0x2D => 0x49,                      // Insert
        0x24 => 0x4A,                      // Home
        0x21 => 0x4B,                      // PageUp
        0x2E => 0x4C,                      // Delete
        0x23 => 0x4D,                      // End
        0x22 => 0x4E,                      // PageDown
        0x27 => 0x4F,                      // Right
        0x25 => 0x50,                      // Left
        0x28 => 0x51,                      // Down
        0x26 => 0x52,                      // Up
        0x90 => 0x53,                      // NumLock
        0x6F => 0x54,                      // Keypad /
        0x6A => 0x55,                      // Keypad *
        0x6D => 0x56,                      // Keypad -
        0x6B => 0x57,                      // Keypad +
        0x61..=0x69 => 0x59 + (vk - 0x61), // Keypad 1..9
        0x60 => 0x62,                      // Keypad 0
        0x6E => 0x63,                      // Keypad .
        0xE2 => 0x64,                      // ISO \ / |
        0x5D => 0x65,                      // Menu / Apps
        0x92 => 0x67,                      // Keypad =
        0x7C..=0x87 => 0x68 + (vk - 0x7C), // F13..F24
        0xAD => 0x7F,                      // Volume Mute
        0xAF => 0x80,                      // Volume Up
        0xAE => 0x81,                      // Volume Down
        0xC1 => 0x87,                      // JIS _ / ABNT C1
        0x15 => 0x90,                      // Kana / Hangul
        0x19 => 0x91,                      // Hanja / Eisu
        0xB0 => 0x0CB5,                    // Next Track
        0xB1 => 0x0CB6,                    // Previous Track
        0xB2 => 0x0CB7,                    // Stop
        0xB3 => 0x0CCD,                    // Play / Pause
        0xA2 | 0x11 => 0xE0,               // Left Ctrl / Ctrl
        0xA0 | 0x10 => 0xE1,               // Left Shift / Shift
        0xA4 | 0x12 => 0xE2,               // Left Alt / Menu
        0x5B => 0xE3,                      // Left Win
        0xA3 => 0xE4,                      // Right Ctrl
        0xA1 => 0xE5,                      // Right Shift
        0xA5 => 0xE6,                      // Right Alt
        0x5C => 0xE7,                      // Right Win
        _ => return None,
    };
    Some(hid)
}

pub const fn is_win_altgr_synthetic_lctrl(vk: u16, scan: u32, extended: bool) -> bool {
    (vk == 0xA2 || vk == 0x11) && scan == 0x21D && !extended
}

pub const fn win_hook_key_to_hid(vk: u16, scan: u32, extended: bool) -> Option<u16> {
    if is_win_altgr_synthetic_lctrl(vk, scan, extended) {
        return None;
    }
    match vk {
        0x10 if scan == 0x36 => Some(0xe5), // generic Shift with the right Shift scan code
        0x11 if extended => Some(0xe4),     // generic Control with the E0 prefix
        0x12 if extended => Some(0xe6),     // generic Alt with the E0 prefix
        0x0D if extended => Some(0x58),     // Keypad Enter carries E0
        0xDC if scan == 0x7D => Some(0x89), // JIS Yen
        0x0C => Some(0x5D),                 // Keypad 5 with NumLock off
        0x2D if !extended => Some(0x62),    // Keypad 0 with NumLock off
        0x2E if !extended => Some(0x63),    // Keypad . with NumLock off
        0x23 if !extended => Some(0x59),    // Keypad 1 with NumLock off
        0x28 if !extended => Some(0x5A),    // Keypad 2 with NumLock off
        0x22 if !extended => Some(0x5B),    // Keypad 3 with NumLock off
        0x25 if !extended => Some(0x5C),    // Keypad 4 with NumLock off
        0x27 if !extended => Some(0x5E),    // Keypad 6 with NumLock off
        0x24 if !extended => Some(0x5F),    // Keypad 7 with NumLock off
        0x26 if !extended => Some(0x60),    // Keypad 8 with NumLock off
        0x21 if !extended => Some(0x61),    // Keypad 9 with NumLock off
        _ => win_vk_to_hid(vk),
    }
}

pub const fn hid_to_win_vk(hid: u16) -> Option<u16> {
    match hid_to_win_key_spec(hid) {
        Some(spec) => Some(spec.vk),
        None => None,
    }
}

#[allow(clippy::too_many_lines)]
pub const fn hid_to_win_key_spec(hid: u16) -> Option<WinKeySpec> {
    const fn sc(vk: u16, scan: u16, extended: bool) -> WinKeySpec {
        WinKeySpec {
            vk,
            scan,
            extended,
            use_scancode: true,
        }
    }
    const fn vk_only(vk: u16, scan: u16, extended: bool) -> WinKeySpec {
        WinKeySpec {
            vk,
            scan,
            extended,
            use_scancode: false,
        }
    }
    let spec = match hid {
        0x04 => sc(0x41, 0x1E, false), // A
        0x05 => sc(0x42, 0x30, false), // B
        0x06 => sc(0x43, 0x2E, false), // C
        0x07 => sc(0x44, 0x20, false), // D
        0x08 => sc(0x45, 0x12, false), // E
        0x09 => sc(0x46, 0x21, false), // F
        0x0A => sc(0x47, 0x22, false), // G
        0x0B => sc(0x48, 0x23, false), // H
        0x0C => sc(0x49, 0x17, false), // I
        0x0D => sc(0x4A, 0x24, false), // J
        0x0E => sc(0x4B, 0x25, false), // K
        0x0F => sc(0x4C, 0x26, false), // L
        0x10 => sc(0x4D, 0x32, false), // M
        0x11 => sc(0x4E, 0x31, false), // N
        0x12 => sc(0x4F, 0x18, false), // O
        0x13 => sc(0x50, 0x19, false), // P
        0x14 => sc(0x51, 0x10, false), // Q
        0x15 => sc(0x52, 0x13, false), // R
        0x16 => sc(0x53, 0x1F, false), // S
        0x17 => sc(0x54, 0x14, false), // T
        0x18 => sc(0x55, 0x16, false), // U
        0x19 => sc(0x56, 0x2F, false), // V
        0x1A => sc(0x57, 0x11, false), // W
        0x1B => sc(0x58, 0x2D, false), // X
        0x1C => sc(0x59, 0x15, false), // Y
        0x1D => sc(0x5A, 0x2C, false), // Z
        0x1E..=0x26 => sc(0x31 + (hid - 0x1E), 0x02 + (hid - 0x1E), false),
        0x27 => sc(0x30, 0x0B, false),
        0x28 => sc(0x0D, 0x1C, false),
        0x29 => sc(0x1B, 0x01, false),
        0x2A => sc(0x08, 0x0E, false),
        0x2B => sc(0x09, 0x0F, false),
        0x2C => sc(0x20, 0x39, false),
        0x2D => sc(0xBD, 0x0C, false),
        0x2E => sc(0xBB, 0x0D, false),
        0x2F => sc(0xDB, 0x1A, false),
        0x30 => sc(0xDD, 0x1B, false),
        0x31 => sc(0xDC, 0x2B, false),
        0x33 => sc(0xBA, 0x27, false),
        0x34 => sc(0xDE, 0x28, false),
        0x35 => sc(0xC0, 0x29, false),
        0x36 => sc(0xBC, 0x33, false),
        0x37 => sc(0xBE, 0x34, false),
        0x38 => sc(0xBF, 0x35, false),
        0x39 => sc(0x14, 0x3A, false),
        0x3A..=0x43 => sc(0x70 + (hid - 0x3A), 0x3B + (hid - 0x3A), false),
        0x44 => sc(0x7A, 0x57, false),
        0x45 => sc(0x7B, 0x58, false),
        0x46 => sc(0x2C, 0x37, true),
        0x47 => sc(0x91, 0x46, false),
        0x48 => vk_only(0x13, 0x45, false),
        0x49 => sc(0x2D, 0x52, true),
        0x4A => sc(0x24, 0x47, true),
        0x4B => sc(0x21, 0x49, true),
        0x4C => sc(0x2E, 0x53, true),
        0x4D => sc(0x23, 0x4F, true),
        0x4E => sc(0x22, 0x51, true),
        0x4F => sc(0x27, 0x4D, true),
        0x50 => sc(0x25, 0x4B, true),
        0x51 => sc(0x28, 0x50, true),
        0x52 => sc(0x26, 0x48, true),
        0x53 => sc(0x90, 0x45, true),
        0x54 => sc(0x6F, 0x35, true),
        0x55 => sc(0x6A, 0x37, false),
        0x56 => sc(0x6D, 0x4A, false),
        0x57 => sc(0x6B, 0x4E, false),
        0x58 => sc(0x0D, 0x1C, true),
        0x59 => sc(0x61, 0x4F, false),
        0x5A => sc(0x62, 0x50, false),
        0x5B => sc(0x63, 0x51, false),
        0x5C => sc(0x64, 0x4B, false),
        0x5D => sc(0x65, 0x4C, false),
        0x5E => sc(0x66, 0x4D, false),
        0x5F => sc(0x67, 0x47, false),
        0x60 => sc(0x68, 0x48, false),
        0x61 => sc(0x69, 0x49, false),
        0x62 => sc(0x60, 0x52, false),
        0x63 => sc(0x6E, 0x53, false),
        0x64 => sc(0xE2, 0x56, false),
        0x65 => sc(0x5D, 0x5D, true),
        0x67 => vk_only(0x92, 0x59, false),
        0x68..=0x72 => sc(0x7C + (hid - 0x68), 0x64 + (hid - 0x68), false),
        0x73 => sc(0x87, 0x76, false),
        0x7F => vk_only(0xAD, 0x20, true),
        0x80 => vk_only(0xAF, 0x30, true),
        0x81 => vk_only(0xAE, 0x2E, true),
        0x87 => sc(0xC1, 0x73, false),
        0x89 => sc(0xDC, 0x7D, false),
        0x90 => vk_only(0x15, 0x70, false),
        0x91 => vk_only(0x19, 0x79, false),
        0x0CB5 => vk_only(0xB0, 0x19, true),
        0x0CB6 => vk_only(0xB1, 0x10, true),
        0x0CB7 => vk_only(0xB2, 0x24, true),
        0x0CCD => vk_only(0xB3, 0x22, true),
        0xE0 => sc(0xA2, 0x1D, false),
        0xE1 => sc(0xA0, 0x2A, false),
        0xE2 => sc(0xA4, 0x38, false),
        0xE3 => sc(0x5B, 0x5B, true),
        0xE4 => sc(0xA3, 0x1D, true),
        0xE5 => sc(0xA1, 0x36, false),
        0xE6 => sc(0xA5, 0x38, true),
        0xE7 => sc(0x5C, 0x5C, true),
        _ => return None,
    };
    Some(spec)
}

#[cfg(test)]
mod tests {
    use super::*;
    use aiter_lib::contracts::KvmModifierProfile;
    use aiter_lib::services::peer_link::kvm_pointer::Point;
    use aiter_lib::services::peer_link::kvm_wire::{
        map_hid_for_profile, map_modifiers_for_profile, HELD_MODIFIERS,
    };
    use std::collections::BTreeSet;

    #[test]
    fn held_macos_modifiers_enter_windows_and_release_on_their_own_side() -> Result<(), &'static str>
    {
        let pointer = PointerSample {
            capture: 1,
            seq: 0,
            point: Point::default(),
        };
        for profile in [KvmModifierProfile::Native, KvmModifierProfile::MacIntuition] {
            for mac_keys in [&[60][..], &[56, 60], &[61], &[62], &[55, 54], &[59, 62]] {
                let held = ModifierKeys::from_pressed(|hid| {
                    hid_to_macos_keycode(hid).is_some_and(|kc| mac_keys.contains(&kc))
                });
                let mut windows_keys = BTreeSet::new();
                for frame in held.entry_frames(String::from("peer"), pointer, 0) {
                    match frame {
                        KvmControlFrame::ScreenEnter { modifiers, .. } => {
                            let mapped = map_modifiers_for_profile(modifiers, profile);
                            for (flag, hid) in HELD_MODIFIERS {
                                if mapped & flag != 0 {
                                    windows_keys.insert(hid_to_win_vk(hid).ok_or("entry VK")?);
                                }
                            }
                        }
                        KvmControlFrame::KeyHid {
                            hid_usage,
                            down: true,
                            ..
                        } => {
                            windows_keys.insert(
                                hid_to_win_vk(map_hid_for_profile(hid_usage, profile))
                                    .ok_or("modifier VK")?,
                            );
                        }
                        _ => return Err("unexpected input during entry"),
                    }
                }
                assert_eq!(
                    windows_keys.len(),
                    mac_keys.len(),
                    "entry lost a side for {mac_keys:?} in {profile:?}"
                );
                for kc in mac_keys {
                    let hid = macos_keycode_to_hid(*kc).ok_or("physical key")?;
                    let vk =
                        hid_to_win_vk(map_hid_for_profile(hid, profile)).ok_or("release VK")?;
                    assert!(
                        windows_keys.remove(&vk),
                        "release of Mac {kc} did not match Windows {windows_keys:?} in {profile:?}"
                    );
                }
                assert!(windows_keys.is_empty());
            }
        }
        Ok(())
    }

    #[test]
    fn windows_hook_releases_one_modifier_while_its_partner_remains_down(
    ) -> Result<(), &'static str> {
        let mut held = ModifierKeys::default();
        for (vk, left_scan, right_scan, flag) in [
            (0x10, 0x2a, 0x36, 2),
            (0x11, 0x1d, 0x1d, 1),
            (0x12, 0x38, 0x38, 4),
        ] {
            let left = win_hook_key_to_hid(vk, left_scan, false).ok_or("left HID")?;
            let right = win_hook_key_to_hid(vk, right_scan, vk != 0x10).ok_or("right HID")?;
            assert_eq!(right, left + 4);
            held.set(left, true);
            held.set(right, true);
            held.set(left, false);
            assert_eq!(held.flags(), flag);
            held.set(right, false);
            assert_eq!(held.flags(), 0);
        }
        Ok(())
    }

    #[test]
    fn extended_keypad_nav_iso_jis_and_media_keys_round_trip() -> Result<(), &'static str> {
        // Navigation keys require E0 extended scancodes on Windows; keypad keys do not (except / and Enter).
        for hid in [0x49, 0x4A, 0x4B, 0x4C, 0x4D, 0x4E, 0x4F, 0x50, 0x51, 0x52] {
            let spec = hid_to_win_key_spec(hid).ok_or("nav spec")?;
            assert!(
                spec.use_scancode && spec.extended,
                "hid {hid:#x} must set E0"
            );
            assert_eq!(
                win_hook_key_to_hid(spec.vk, u32::from(spec.scan), true),
                Some(hid)
            );
        }

        // Main Return vs Keypad Enter
        let ret = hid_to_win_key_spec(0x28).ok_or("return")?;
        let kp_ret = hid_to_win_key_spec(0x58).ok_or("kp enter")?;
        assert!(!ret.extended && kp_ret.extended && ret.scan == kp_ret.scan);
        assert_eq!(win_hook_key_to_hid(0x0D, 0x1C, false), Some(0x28));
        assert_eq!(win_hook_key_to_hid(0x0D, 0x1C, true), Some(0x58));
        assert_eq!(macos_keycode_to_hid(76), Some(0x58));
        assert_eq!(hid_to_macos_keycode(0x58), Some(76));

        // NumLock-off keypad keys are distinguished from extended navigation keys.
        assert_eq!(win_hook_key_to_hid(0x24, 0x47, false), Some(0x5F)); // KP 7
        assert_eq!(win_hook_key_to_hid(0x24, 0x47, true), Some(0x4A)); // Home

        // PrintScreen, ScrollLock, Pause, Menu, F13..F24, ISO/JIS, Media
        for hid in [
            0x46, 0x47, 0x48, 0x64, 0x65, 0x68, 0x6F, 0x73, 0x7F, 0x80, 0x81, 0x87, 0x89, 0x90,
            0x91, 0x0CB5, 0x0CB6, 0x0CB7, 0x0CCD,
        ] {
            assert!(
                hid_to_win_key_spec(hid).is_some(),
                "missing win spec for {hid:#x}"
            );
        }
        for kc in [
            10, 64, 65, 67, 69, 71, 72, 73, 74, 75, 76, 78, 79, 80, 81, 82, 83, 84, 85, 86, 87, 88,
            89, 90, 91, 92, 93, 94, 102, 104, 105, 106, 107, 110, 113, 114,
        ] {
            let hid = macos_keycode_to_hid(kc).ok_or("mac keycode")?;
            assert_eq!(hid_to_macos_keycode(hid), Some(kc));
        }
        Ok(())
    }

    #[test]
    fn keypad_digits_and_operators_round_trip_distinct_from_top_row() -> Result<(), &'static str> {
        let top_row_hids: BTreeSet<u16> = (0x1E..=0x27).collect();
        let top_row_mac: BTreeSet<u16> = top_row_hids
            .iter()
            .filter_map(|hid| hid_to_macos_keycode(*hid))
            .collect();
        let top_row_win_vks: BTreeSet<u16> = top_row_hids
            .iter()
            .filter_map(|hid| hid_to_win_vk(*hid))
            .collect();

        // Keypad digits 1..9 (0x59..=0x61) and 0 (0x62)
        for hid in 0x59..=0x62 {
            assert!(!top_row_hids.contains(&hid));

            let mac_kc = hid_to_macos_keycode(hid).ok_or("missing macOS keypad digit")?;
            assert!(!top_row_mac.contains(&mac_kc));
            assert_eq!(macos_keycode_to_hid(mac_kc), Some(hid));

            let win_spec = hid_to_win_key_spec(hid).ok_or("missing Windows keypad digit")?;
            assert!(win_spec.use_scancode && !win_spec.extended);
            assert!(!top_row_win_vks.contains(&win_spec.vk));
            assert_eq!(
                win_hook_key_to_hid(win_spec.vk, u32::from(win_spec.scan), win_spec.extended),
                Some(hid)
            );
        }

        // Keypad operators: /, *, -, +, Enter, ., =
        for hid in [0x54, 0x55, 0x56, 0x57, 0x58, 0x63, 0x67] {
            let mac_kc = hid_to_macos_keycode(hid).ok_or("missing macOS keypad op")?;
            assert_eq!(macos_keycode_to_hid(mac_kc), Some(hid));

            let win_spec = hid_to_win_key_spec(hid).ok_or("missing Windows keypad op")?;
            assert_eq!(
                win_hook_key_to_hid(win_spec.vk, u32::from(win_spec.scan), win_spec.extended),
                Some(hid)
            );
        }

        Ok(())
    }

    #[test]
    fn filters_altgr_synthetic_lctrl_and_marks_numlock_extended() -> Result<(), &'static str> {
        assert!(is_win_altgr_synthetic_lctrl(0xA2, 0x21D, false));
        assert!(is_win_altgr_synthetic_lctrl(0x11, 0x21D, false));
        assert!(!is_win_altgr_synthetic_lctrl(0xA2, 0x1D, false));
        assert_eq!(win_hook_key_to_hid(0xA2, 0x21D, false), None);
        assert_eq!(win_hook_key_to_hid(0xA2, 0x1D, false), Some(0xE0));

        let numlock = hid_to_win_key_spec(0x53).ok_or("missing NumLock spec")?;
        assert!(numlock.use_scancode && numlock.extended && numlock.scan == 0x45);
        Ok(())
    }
}
