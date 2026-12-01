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
        115 => 0x4A, // Home
        116 => 0x4B, // PageUp
        117 => 0x4C, // Forward Delete
        119 => 0x4D, // End
        121 => 0x4E, // PageDown
        124 => 0x4F, // Right Arrow
        123 => 0x50, // Left Arrow
        125 => 0x51, // Down Arrow
        126 => 0x52, // Up Arrow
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
        0x4A => 115,
        0x4B => 116,
        0x4C => 117,
        0x4D => 119,
        0x4E => 121,
        0x4F => 124,
        0x50 => 123,
        0x51 => 125,
        0x52 => 126,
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
        0x24 => 0x4A,                      // Home
        0x21 => 0x4B,                      // PageUp
        0x2E => 0x4C,                      // Delete
        0x23 => 0x4D,                      // End
        0x22 => 0x4E,                      // PageDown
        0x27 => 0x4F,                      // Right
        0x25 => 0x50,                      // Left
        0x28 => 0x51,                      // Down
        0x26 => 0x52,                      // Up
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

pub const fn win_hook_key_to_hid(vk: u16, scan: u32, extended: bool) -> Option<u16> {
    match vk {
        0x10 if scan == 0x36 => Some(0xe5), // generic Shift with the right Shift scan code
        0x11 if extended => Some(0xe4),     // generic Control with the E0 prefix
        0x12 if extended => Some(0xe6),     // generic Alt with the E0 prefix
        _ => win_vk_to_hid(vk),
    }
}

pub const fn hid_to_win_vk(hid: u16) -> Option<u16> {
    let vk = match hid {
        0x04..=0x1D => 0x41 + (hid - 0x04),
        0x1E..=0x26 => 0x31 + (hid - 0x1E),
        0x27 => 0x30,
        0x28 => 0x0D,
        0x29 => 0x1B,
        0x2A => 0x08,
        0x2B => 0x09,
        0x2C => 0x20,
        0x2D => 0xBD,
        0x2E => 0xBB,
        0x2F => 0xDB,
        0x30 => 0xDD,
        0x31 => 0xDC,
        0x33 => 0xBA,
        0x34 => 0xDE,
        0x35 => 0xC0,
        0x36 => 0xBC,
        0x37 => 0xBE,
        0x38 => 0xBF,
        0x39 => 0x14,
        0x3A..=0x45 => 0x70 + (hid - 0x3A),
        0x4A => 0x24,
        0x4B => 0x21,
        0x4C => 0x2E,
        0x4D => 0x23,
        0x4E => 0x22,
        0x4F => 0x27,
        0x50 => 0x25,
        0x51 => 0x28,
        0x52 => 0x26,
        0xE0 => 0xA2,
        0xE1 => 0xA0,
        0xE2 => 0xA4,
        0xE3 => 0x5B,
        0xE4 => 0xA3,
        0xE5 => 0xA1,
        0xE6 => 0xA5,
        0xE7 => 0x5C,
        _ => return None,
    };
    Some(vk)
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
}
