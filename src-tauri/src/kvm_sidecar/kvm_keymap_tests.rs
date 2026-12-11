use super::*;
use aiter_lib::contracts::KvmModifierProfile;
use aiter_lib::services::peer_link::kvm_pointer::Point;
use aiter_lib::services::peer_link::kvm_wire::{
    map_hid_for_profile, map_modifiers_for_profile, PointerSample, HELD_MODIFIERS,
};
use std::collections::BTreeSet;

#[test]
fn held_macos_modifiers_enter_windows_and_release_on_their_own_side() -> Result<(), &'static str> {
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
                let vk = hid_to_win_vk(map_hid_for_profile(hid, profile)).ok_or("release VK")?;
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
fn windows_hook_releases_one_modifier_while_its_partner_remains_down() -> Result<(), &'static str> {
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

    // ISO backslash (0x64) & JIS Yen/Ro/Muhenkan/Henkan + Keypad '=' + F13..F24
    for (mac_kc, hid) in [
        (10, 0x64),
        (93, 0x89),
        (94, 0x87),
        (102, 0x91),
        (104, 0x90),
        (81, 0x67),
        (105, 0x68),
        (107, 0x69),
        (113, 0x6A),
        (106, 0x6B),
        (64, 0x6C),
        (79, 0x6D),
        (80, 0x6E),
        (90, 0x6F),
    ] {
        assert_eq!(macos_keycode_to_hid(mac_kc), Some(hid));
        assert_eq!(hid_to_macos_keycode(hid), Some(mac_kc));
    }

    Ok(())
}

#[test]
fn keypad_digits_and_operators_round_trip_distinct_from_top_row() -> Result<(), &'static str> {
    let top_row_hids: [u16; 10] = [0x1E, 0x1F, 0x20, 0x21, 0x22, 0x23, 0x24, 0x25, 0x26, 0x27];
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
    assert_eq!(win_hook_key_to_hid(0x90, 0x45, true), Some(0x53));
    assert_eq!(win_hook_key_to_hid(0x13, 0x45, false), Some(0x48));

    // Non-QWERTY layouts (AZERTY physical Q has VK_A=0x41 & scan=0x10): scan code must win.
    assert_eq!(win_hook_key_to_hid(0x41, 0x10, false), Some(0x14));
    // Virtual key fallback when scan code is zero (e.g. IME/software synthesis).
    assert_eq!(win_hook_key_to_hid(0x41, 0, false), Some(0x04));
    Ok(())
}

#[test]
fn windows_absolute_coord_and_wheel_carry_handle_edges() {
    assert_eq!(normalize_win_absolute_coord(0, 0, 1920), 0);
    assert_eq!(normalize_win_absolute_coord(1919, 0, 1920), 65_535);
    assert_eq!(normalize_win_absolute_coord(-1920, -1920, 3840), 0);
    assert_eq!(normalize_win_absolute_coord(1919, -1920, 3840), 65_535);

    let mut carry = 0.0;
    assert_eq!(accumulate_win_wheel_delta(&mut carry, 120, 0.0), 120);
    assert_eq!(carry, 0.0);
    for _ in 0..4 {
        assert_eq!(accumulate_win_wheel_delta(&mut carry, 24, 2.0), 0);
    }
    assert_eq!(accumulate_win_wheel_delta(&mut carry, 24, 2.0), 120);
    assert_eq!(carry, 0.0);
}
