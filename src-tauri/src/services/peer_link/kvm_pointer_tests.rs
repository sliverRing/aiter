use super::kvm_pointer::{Capture, DisplayRect, Motion, Point, Screen};
use super::kvm_wire::{KvmEdgeTarget, PointerSample};
use crate::contracts::{KvmCorner, KvmEdgeSide, KvmModifierProfile};

fn target(edge: KvmEdgeSide) -> KvmEdgeTarget {
    KvmEdgeTarget {
        node_id: "peer".into(),
        display_name: "Windows".into(),
        platform: "windows".into(),
        edge,
        offset: 0,
        modifier_profile: KvmModifierProfile::Native,
        screen: Screen::new(1920, 1080, vec![]),
    }
}

#[test]
fn height_and_first_real_motion_survive_a_hundred_round_trips() -> Result<(), &'static str> {
    let mut local = Screen::new(4352, 1224, vec![]);
    local.displays = vec![
        DisplayRect {
            left: 0,
            top: 0,
            right: 2176,
            bottom: 1224,
        },
        DisplayRect {
            left: 2176,
            top: 0,
            right: 4352,
            bottom: 1224,
        },
    ];
    for _ in 0..100 {
        for y in [0, 306, 612, 918, 1223] {
            let peer = target(KvmEdgeSide::Right);
            let Some(mut capture) =
                Capture::enter(&local, &peer, Point::new(4351, y), Point::new(1, 0))
            else {
                return Err("open seam expected");
            };
            let entry = capture.sample();
            assert!((entry.point.y * 1223 / 1079 - y).abs() <= 2);
            let Motion::Remote(first) = capture.advance(Point::new(15, 0)) else {
                return Err("first movement exits");
            };
            assert_eq!(first.point, Point::new(entry.point.x + 15, entry.point.y));
            let Motion::Local(back) = capture.advance(Point::new(-27, 0)) else {
                return Err("local return requires no remote acknowledgement");
            };
            assert!((back.y - y).abs() <= 1);
            assert!(back.x < 4351 && back.x >= 4338);
        }
    }
    Ok(())
}

#[test]
fn only_the_protected_corner_of_the_screen_being_left_blocks() -> Result<(), &'static str> {
    let local = Screen::new(4352, 1224, vec![KvmCorner::BottomRight]);
    let mut peer = target(KvmEdgeSide::Right);
    assert!(Capture::enter(&local, &peer, Point::new(4351, 1223), Point::new(1, 0)).is_none());
    peer.screen.corners = vec![KvmCorner::TopLeft];
    let Some(mut capture) = Capture::enter(&local, &peer, Point::new(4351, 0), Point::new(1, 0))
    else {
        return Err("top right must remain open");
    };
    assert!(matches!(
        capture.advance(Point::new(-20, 0)),
        Motion::Remote(_)
    ));
    capture.advance(Point::new(0, 70));
    assert!(matches!(
        capture.advance(Point::new(-20, 0)),
        Motion::Local(_)
    ));
    Ok(())
}

#[test]
fn offset_gaps_do_not_teleport_and_old_pointer_frames_cannot_win() -> Result<(), &'static str> {
    let local = Screen::new(4352, 1224, vec![]);
    let mut peer = target(KvmEdgeSide::Right);
    peer.offset = 250;
    assert!(Capture::enter(&local, &peer, Point::new(4351, 40), Point::new(1, 0)).is_none());
    let Some(mut capture) = Capture::enter(&local, &peer, Point::new(4351, 612), Point::new(1, 0))
    else {
        return Err("overlapping edge");
    };
    let entry = capture.sample();
    let Motion::Remote(newer) = capture.advance(Point::new(24, 10)) else {
        return Err("move");
    };
    assert!(newer.is_newer_than(entry));
    assert!(!entry.is_newer_than(newer));
    assert!(!PointerSample {
        capture: entry.capture.wrapping_add(1),
        ..newer
    }
    .is_newer_than(entry));
    Ok(())
}

#[test]
fn all_four_directions_preserve_the_crossing_and_overshoot() -> Result<(), &'static str> {
    let local = Screen::new(4352, 1224, vec![]);
    for (edge, at, out, expected, back) in [
        (
            KvmEdgeSide::Right,
            Point::new(4351, 612),
            Point::new(1, 0),
            Point::new(0, 540),
            Point::new(4344, 612),
        ),
        (
            KvmEdgeSide::Left,
            Point::new(0, 612),
            Point::new(-1, 0),
            Point::new(1919, 540),
            Point::new(7, 612),
        ),
        (
            KvmEdgeSide::Top,
            Point::new(2176, 0),
            Point::new(0, -1),
            Point::new(960, 1079),
            Point::new(2176, 7),
        ),
        (
            KvmEdgeSide::Bottom,
            Point::new(2176, 1223),
            Point::new(0, 1),
            Point::new(960, 0),
            Point::new(2176, 1216),
        ),
    ] {
        let mut capture =
            Capture::enter(&local, &target(edge), at, out).ok_or("missing neighbour")?;
        assert_eq!(capture.sample().point, expected);
        let Motion::Local(point) = capture.advance(Point::new(-7 * out.x, -7 * out.y)) else {
            return Err("missing local return");
        };
        assert!(point.x.abs_diff(back.x) <= 1 && point.y.abs_diff(back.y) <= 1);
    }
    Ok(())
}

#[test]
fn late_buttons_preserve_the_hit_target_and_restore_newer_stationary_motion() {
    let click = PointerSample {
        capture: 37,
        seq: 10,
        point: Point::new(10, 60),
    };
    let last = PointerSample {
        seq: 11,
        point: Point::new(40, 72),
        ..click
    };
    let mut latest = Some(last);
    let result = click.action_at(&mut latest).map(|a| (a.at, a.restore));
    assert_eq!(result, Some((click.point, Some(last.point))));
    assert_eq!(latest, Some(last));
    assert!(PointerSample {
        capture: 38,
        ..last
    }
    .action_at(&mut latest)
    .is_none());
}

#[test]
fn display_gaps_and_drag_release_follow_the_reachable_screen() -> Result<(), &'static str> {
    let local = Screen::new(4352, 1224, vec![]);
    let mut peer = target(KvmEdgeSide::Right);
    peer.screen.displays = vec![
        DisplayRect {
            left: 0,
            top: 0,
            right: 960,
            bottom: 540,
        },
        DisplayRect {
            left: 960,
            top: 0,
            right: 1920,
            bottom: 1080,
        },
    ];
    assert!(Capture::enter(&local, &peer, Point::new(4351, 1200), Point::new(1, 0)).is_none());
    let mut c = Capture::enter(&local, &peer, Point::new(4351, 120), Point::new(1, 0))
        .ok_or("reachable edge")?;
    c.button(0, true);
    assert!(matches!(c.advance(Point::new(-20, 0)), Motion::Remote(_)));
    c.button(0, false);
    assert!(matches!(c.advance(Point::new(-20, 0)), Motion::Local(_)));
    let mut changed = peer.clone();
    changed.screen = Screen::new(1280, 720, vec![]);
    assert!(!c.still_configured(&[changed], &local));
    assert_eq!(
        peer.screen.clamp(Point::new(400, 600)),
        Point::new(400, 539)
    );
    Ok(())
}
