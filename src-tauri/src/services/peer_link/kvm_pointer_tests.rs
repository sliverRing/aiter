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
        DisplayRect::new(0, 0, 2176, 1224),
        DisplayRect::new(2176, 0, 4352, 1224),
    ];
    for _ in 0..100 {
        for y in [0, 306, 612, 918, 1223] {
            let peer = target(KvmEdgeSide::Right);
            let Some(mut capture) =
                Capture::enter(&local, &peer, Point::new(4351, y), Point::new(1, 0), None)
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
    assert!(Capture::enter(
        &local,
        &peer,
        Point::new(4351, 1223),
        Point::new(1, 0),
        None
    )
    .is_none());
    peer.screen.corners = vec![KvmCorner::TopLeft];
    let Some(mut capture) =
        Capture::enter(&local, &peer, Point::new(4351, 0), Point::new(1, 0), None)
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
    assert!(Capture::enter(&local, &peer, Point::new(4351, 40), Point::new(1, 0), None).is_none());
    let Some(mut capture) =
        Capture::enter(&local, &peer, Point::new(4351, 612), Point::new(1, 0), None)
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
            Capture::enter(&local, &target(edge), at, out, None).ok_or("missing neighbour")?;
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
        DisplayRect::new(0, 0, 960, 540),
        DisplayRect::new(960, 0, 1920, 1080),
    ];
    assert!(Capture::enter(
        &local,
        &peer,
        Point::new(4351, 1200),
        Point::new(1, 0),
        None
    )
    .is_none());
    let mut c = Capture::enter(&local, &peer, Point::new(4351, 120), Point::new(1, 0), None)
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

#[test]
fn entry_carries_only_motion_beyond_each_seam_in_its_first_sample() -> Result<(), &'static str> {
    let local = Screen::new(4352, 1224, vec![]);
    for (edge, previous, at, delta, expected) in [
        (
            KvmEdgeSide::Right,
            (4351, 612),
            (4351, 612),
            (24, 0),
            (24, 540),
        ),
        (
            KvmEdgeSide::Right,
            (4347, 612),
            (4351, 612),
            (24, 0),
            (20, 540),
        ),
        (KvmEdgeSide::Left, (4, 612), (0, 612), (-24, 0), (1899, 540)),
        (
            KvmEdgeSide::Bottom,
            (2176, 1219),
            (2176, 1223),
            (0, 24),
            (960, 20),
        ),
        (
            KvmEdgeSide::Top,
            (2176, 4),
            (2176, 0),
            (0, -24),
            (960, 1059),
        ),
        (
            KvmEdgeSide::Right,
            (4327, 612),
            (4351, 612),
            (24, 0),
            (0, 540),
        ),
    ] {
        let capture = Capture::enter(
            &local,
            &target(edge),
            Point::new(at.0, at.1),
            Point::new(delta.0, delta.1),
            Some(Point::new(previous.0, previous.1)),
        )
        .ok_or("reachable seam")?;
        assert_eq!(capture.sample().point, Point::new(expected.0, expected.1));
    }
    Ok(())
}

#[test]
fn diagonal_entry_uses_the_height_where_motion_crossed_the_seam() -> Result<(), &'static str> {
    let local = Screen::new(101, 101, vec![]);
    let mut peer = target(KvmEdgeSide::Right);
    peer.screen = Screen::new(201, 201, vec![]);
    let enter = |at, delta, previous| Capture::enter(&local, &peer, at, delta, Some(previous));
    let before = Point::new(96, 45);
    // Reach (100, 47) after four units; the remaining (16, 8) belong to the peer.
    let capture = enter(Point::new(100, 55), Point::new(20, 10), before).ok_or("diagonal")?;
    assert_eq!(capture.entry, Point::new(100, 47));
    assert_eq!(capture.sample().point, Point::new(16, 102));
    assert!(enter(Point::new(90, 55), Point::new(10, 0), Point::new(80, 55)).is_none());
    assert!(enter(Point::new(100, 55), Point::new(0, 10), before).is_none());
    Ok(())
}

#[test]
fn clipped_diagonals_and_cursor_warps_respect_the_actual_protected_corner(
) -> Result<(), &'static str> {
    let local = Screen::new(101, 101, vec![KvmCorner::TopRight]);
    let mut peer = target(KvmEdgeSide::Right);
    peer.screen = Screen::new(101, 101, vec![]);
    let enter = |before, at, delta| Capture::enter(&local, &peer, at, delta, Some(before));
    // This crosses at y=45, then hits the top of the desktop. The top-right corner is protected.
    assert!(enter(Point::new(96, 65), Point::new(100, 0), Point::new(20, -100)).is_none());
    // Another app can warp the cursor without a mouse event. The next move is purely horizontal.
    let capture = enter(Point::new(100, 10), Point::new(100, 80), Point::new(1, 0))
        .ok_or("moved at the unprotected height")?;
    assert_eq!(capture.entry, Point::new(100, 80));
    Ok(())
}

#[test]
fn deltas_convert_through_logical_scale_with_carried_remainders() -> Result<(), &'static str> {
    // A Retina Mac (points) controls a Windows desktop at 150% (physical pixels).
    let mut mac = Screen::new(1728, 1117, vec![]);
    mac.scale_milli = 1000;
    let mut peer = target(KvmEdgeSide::Right);
    peer.screen.scale_milli = 1500;
    let mut capture = Capture::enter(&mac, &peer, Point::new(1727, 500), Point::new(1, 0), None)
        .ok_or("open seam expected")?;
    let start = capture.sample().point;
    let mut last = start;
    for _ in 0..10 {
        // 0.4 point steps become 0.6 pixel steps: nothing is lost to rounding.
        if let Some(Motion::Remote(p)) = capture.advance_precise(0.4, 0.0) {
            last = p.point;
        }
    }
    assert_eq!(last.x - start.x, 6);

    // The reverse direction slows down by the same factor.
    let mut win = Screen::new(2880, 1800, vec![]);
    win.scale_milli = 1500;
    let mut mac_target = target(KvmEdgeSide::Right);
    mac_target.screen = mac;
    let mut capture = Capture::enter(
        &win,
        &mac_target,
        Point::new(2879, 900),
        Point::new(1, 0),
        None,
    )
    .ok_or("open seam expected")?;
    let start = capture.sample().point;
    let Some(Motion::Remote(p)) = capture.advance_precise(30.0, -15.0) else {
        return Err("remote motion expected");
    };
    assert_eq!((p.point.x - start.x, p.point.y - start.y), (20, -10));
    assert!(capture.advance_precise(0.1, 0.0).is_none());
    Ok(())
}

#[test]
fn unknown_scale_keeps_raw_deltas() {
    assert!((Screen::new(10, 10, vec![]).units_per_point() - 1.0).abs() < f64::EPSILON);
    let mut huge = Screen::new(10, 10, vec![]);
    huge.scale_milli = 99_000;
    assert!((huge.units_per_point() - 1.0).abs() < f64::EPSILON);
}

#[test]
fn changing_corner_protection_keeps_an_active_capture() -> Result<(), &'static str> {
    let local = Screen::new(1920, 1080, vec![]);
    let peer = target(KvmEdgeSide::Right);
    let capture = Capture::enter(&local, &peer, Point::new(1919, 500), Point::new(2, 0), None)
        .ok_or("open seam expected")?;
    let mut cornered_local = local.clone();
    cornered_local.corners = vec![KvmCorner::TopLeft];
    let mut cornered_peer = peer.clone();
    cornered_peer.screen.corners = vec![KvmCorner::BottomRight];
    assert!(capture.still_configured(&[cornered_peer.clone()], &cornered_local));
    cornered_peer.screen.width = 2560;
    assert!(!capture.still_configured(&[cornered_peer], &cornered_local));
    Ok(())
}

#[test]
fn edge_dwell_is_off_by_default_and_resets_when_the_pointer_backs_off() {
    use super::kvm_pointer::{EdgeDwell, KVM_EDGE_DWELL_MS};
    let mut dwell = EdgeDwell::default();
    assert!(dwell.admit(0, true, KVM_EDGE_DWELL_MS));
    assert!(!dwell.admit(0, true, 120));
    assert!(!dwell.admit(100, true, 120));
    assert!(!dwell.admit(110, false, 120));
    assert!(!dwell.admit(200, true, 120));
    assert!(dwell.admit(320, true, 120));
}

#[test]
fn cross_dpi_return_scales_overshoot_without_stalling_at_zero() -> Result<(), &'static str> {
    // 150% Windows (2880x1800) returning left into 100% Mac (1728x1117) on the right edge.
    let mut win = Screen::new(2880, 1800, vec![]);
    win.scale_milli = 1500;
    let mut mac = Screen::new(1728, 1117, vec![]);
    mac.scale_milli = 1000;

    let mut mac_to_win = target(KvmEdgeSide::Right);
    mac_to_win.screen = win;
    let mut mac_cap = Capture::enter(
        &mac,
        &mac_to_win,
        Point::new(1727, 500),
        Point::new(1, 0),
        None,
    )
    .ok_or("mac->win entry expected")?;

    // A 30px return move on 150% Windows scales to 20pt on 100% Mac: point lands well inside Mac.
    let Motion::Local(landing) = mac_cap.advance(Point::new(-30, 0)) else {
        return Err("expected return from 150% win to 100% mac");
    };
    assert!(
        landing.x < mac.width - 10,
        "30px return overshoot must clear edge, got x={}",
        landing.x
    );

    // Even a tiny 1px overshoot at high DPI (e.g. 300%) must advance >=1pt off the outer edge.
    let mut win_300 = Screen::new(3840, 2160, vec![]);
    win_300.scale_milli = 3000;
    let mut target_300 = target(KvmEdgeSide::Right);
    target_300.screen = win_300;
    let mut cap_300 = Capture::enter(
        &mac,
        &target_300,
        Point::new(1727, 500),
        Point::new(1, 0),
        None,
    )
    .ok_or("mac->win300 entry expected")?;
    let Motion::Local(min_landing) = cap_300.advance(Point::new(-1, 0)) else {
        return Err("expected 1px return from 300% win");
    };
    assert_eq!(min_landing.x, mac.width - 2);
    Ok(())
}

#[test]
fn l_shaped_local_monitors_allow_crossing_from_exposed_recessed_edge_and_return(
) -> Result<(), &'static str> {
    let mut local = Screen::new(3360, 1440, vec![]);
    local.displays = vec![
        DisplayRect::with_scale(0, 0, 1440, 1440, 2000),
        DisplayRect::with_scale(1440, 0, 3360, 900, 1000),
    ];
    let mut peer = target(KvmEdgeSide::Right);
    peer.screen = Screen::new(1920, 1080, vec![]);
    peer.screen.scale_milli = 1000;

    // Internal seam between A and B at y=500 must NOT cross to peer.
    assert!(Capture::enter(&local, &peer, Point::new(1439, 500), Point::new(4, 0), None).is_none());

    // Exposed outer right edge of A below B (y=1100) must cross cleanly and use A's 2000 scale!
    let mut cap = Capture::enter(
        &local,
        &peer,
        Point::new(1439, 1100),
        Point::new(4, 0),
        None,
    )
    .ok_or("exposed edge on recessed display should cross")?;
    assert_eq!(cap.entry, Point::new(1439, 1100));
    let entry_x = cap.sample().point.x;
    let Motion::Remote(moved) = cap.advance_precise(20.0, 0.0).ok_or("scaled motion")? else {
        return Err("expected remote motion");
    };
    assert_eq!(moved.point.x - entry_x, 10);

    // Returning left must land back near x=1439 on Display A rather than falling into blank space.
    let Motion::Local(ret) = cap.advance(Point::new(-30, 0)) else {
        return Err("expected local return to exposed Display A edge");
    };
    assert!(
        ret.x <= 1439 && ret.x >= 1350 && ret.y >= 700,
        "expected landing on Display A, got {ret:?}"
    );
    Ok(())
}

#[test]
fn l_shaped_remote_fast_flick_returns_through_exposed_recessed_edge() -> Result<(), &'static str> {
    let local = Screen::new(1920, 1080, vec![]);
    let mut remote = Screen::new(1920, 2000, vec![]);
    remote.displays = vec![
        DisplayRect::with_scale(0, 0, 1920, 1080, 1000),
        DisplayRect::with_scale(400, 1080, 1920, 2000, 1000),
    ];
    let mut peer = target(KvmEdgeSide::Right);
    peer.screen = remote;

    let mut cap = Capture::enter(
        &local,
        &peer,
        Point::new(1919, 200),
        Point::new(12, 0),
        None,
    )
    .ok_or("entry to remote expected")?;

    // Move onto indented lower display (left exposed seam at x = 400).
    let Motion::Remote(on_indented) = cap.advance(Point::new(410, 1130)) else {
        return Err("expected motion onto lower display");
    };
    assert!(
        on_indented.point.x >= 400 && on_indented.point.y >= 1080,
        "expected point on indented display, got {:?}",
        on_indented.point
    );

    // Fast left flick crossing past x=0 in one step must use exposed_seam x=400, not trapped at x=0!
    let Motion::Local(ret) = cap.advance(Point::new(-450, 0)) else {
        return Err("expected local return from indented remote edge");
    };
    assert!(ret.x < 1919 && ret.y > 0, "got {ret:?}");
    Ok(())
}

#[test]
fn u_shaped_local_monitors_prefer_the_departure_edge_until_it_ends() -> Result<(), &'static str> {
    let mut local = Screen::new(300, 200, vec![]);
    local.displays = vec![
        DisplayRect::new(0, 0, 100, 100),
        DisplayRect::new(200, 0, 300, 100),
        DisplayRect::new(0, 100, 300, 200),
    ];
    let mut peer = target(KvmEdgeSide::Right);
    peer.screen = Screen::new(300, 200, vec![]);

    for (slide, expected) in [
        (0, Point::new(98, 50)),
        (27, Point::new(98, 77)),
        (100, Point::new(298, 150)),
    ] {
        let departure = Point::new(99, 50);
        let mut capture = Capture::enter(&local, &peer, departure, Point::new(1, 0), None)
            .ok_or("recessed edge should allow crossing")?;
        assert_eq!(capture.entry, departure);
        assert!(matches!(
            capture.advance(Point::new(0, slide)),
            Motion::Remote(_)
        ));
        let Motion::Local(back) = capture.advance(Point::new(-1, 0)) else {
            return Err("expected return from the remote edge");
        };
        assert_eq!(back, expected);
    }
    Ok(())
}

#[test]
fn fast_diagonal_flick_into_internal_display_seam_does_not_cross() {
    let mut local = Screen::new(3840, 1600, vec![]);
    local.displays = vec![
        DisplayRect::with_scale(0, 0, 1920, 1080, 1000),
        DisplayRect::with_scale(1920, 600, 3840, 1600, 1000),
    ];
    let mut peer = target(KvmEdgeSide::Right);
    peer.screen = Screen::new(1920, 1080, vec![]);

    // At y=580 on Display A's exposed right seam (1919), a steep diagonal move reaches x=1950 at
    // y=700 where seam x=1919 is covered by Display B (not an exposed outer edge). Must stay local.
    let crossed = Capture::enter(
        &local,
        &peer,
        Point::new(1910, 580),
        Point::new(40, 220),
        None,
    );
    assert!(crossed.is_none());
}

#[test]
fn safe_park_point_stays_on_entry_display_in_dual_monitor_setup() {
    let mut local = Screen::new(4352, 1224, vec![]);
    local.displays = vec![
        DisplayRect::with_scale(0, 0, 2176, 1224, 1000),
        DisplayRect::with_scale(2176, 0, 4352, 1224, 1000),
    ];
    assert_eq!(
        local.safe_park_point(Point::new(4351, 612)),
        Point::new(3264, 612)
    );
    assert_eq!(
        local.safe_park_point(Point::new(0, 612)),
        Point::new(1088, 612)
    );
}

#[test]
fn warp_delta_filter_strips_pure_and_mixed_macos_warp_spikes() -> Result<(), &'static str> {
    use super::kvm_pointer::WarpDeltaFilter;

    let mut filter = WarpDeltaFilter::default();
    filter.record(1000, -1087.0, 0.0);
    assert_eq!(filter.filter(1010, -1087.0, 0.0), None);
    // Once consumed, normal negative movement passes through untouched.
    assert_eq!(filter.filter(1020, -12.0, 0.0), Some((-12.0, 0.0)));

    // Simultaneous user motion during warp preserves real user delta.
    filter.record(2000, -1087.0, 0.0);
    assert_eq!(filter.filter(2010, -1082.0, 3.0), Some((5.0, 3.0)));

    // Normal small move before delayed spike passes through; subsequent spike within 250ms drops.
    filter.record(3000, -1087.0, 0.0);
    assert_eq!(filter.filter(3005, 4.0, -1.0), Some((4.0, -1.0)));
    assert_eq!(filter.filter(3020, -1087.0, 0.0), None);

    // Expired warp lets subsequent deltas pass through untouched.
    filter.record(4000, -1087.0, 0.0);
    assert_eq!(filter.filter(4300, -1087.0, 0.0), Some((-1087.0, 0.0)));

    // End-to-end dual-monitor crossing simulation: Mac right edge -> Windows -> warp park spike.
    let mut mac = Screen::new(4352, 1224, vec![]);
    mac.displays = vec![
        DisplayRect::with_scale(0, 0, 2176, 1224, 1000),
        DisplayRect::with_scale(2176, 0, 4352, 1224, 1000),
    ];
    let mut win_target = target(KvmEdgeSide::Right);
    win_target.screen = Screen::new(1920, 1080, vec![]);
    let entry_at = Point::new(4351, 612);
    let mut capture = Capture::enter(&mac, &win_target, entry_at, Point::new(8, 0), None)
        .ok_or("dual-monitor entry expected")?;
    let park = mac.safe_park_point(capture.entry);
    assert_eq!(park, Point::new(3264, 612));
    filter.record(
        5000,
        f64::from(park.x - entry_at.x),
        f64::from(park.y - entry_at.y),
    );
    let (dx, dy) = filter
        .filter(5016, f64::from(park.x - entry_at.x) + 5.0, 2.0)
        .ok_or("mixed user delta expected")?;
    let motion = capture
        .advance_precise(dx, dy)
        .ok_or("expected remote motion on Windows")?;
    assert!(
        matches!(motion, Motion::Remote(_)),
        "warp spike must not bounce back to macOS, got {motion:?}"
    );
    Ok(())
}

#[test]
fn edge_dwell_survives_vertical_jitter_at_edge_and_resets_when_backing_off() {
    use super::kvm_pointer::{is_touching_target_edge, EdgeDwell};

    let mut local = Screen::new(4352, 1224, vec![]);
    local.displays = vec![
        DisplayRect::with_scale(0, 0, 2176, 1224, 1000),
        DisplayRect::with_scale(2176, 0, 4352, 1224, 1000),
    ];
    let peer = target(KvmEdgeSide::Right);
    assert!(is_touching_target_edge(
        &local,
        &peer,
        Point::new(4351, 612)
    ));
    assert!(!is_touching_target_edge(
        &local,
        &peer,
        Point::new(4340, 612)
    ));

    let mut dwell = EdgeDwell::default();
    assert!(!dwell.admit_at_edge(1000, true, true, 40));
    // Micro vertical jitter at the wall (dx == 0, still touching edge) must not wipe dwell timer.
    assert!(!dwell.admit_at_edge(1020, false, true, 40));
    assert!(dwell.admit_at_edge(1045, true, true, 40));

    // Backing away from the edge clears dwell progress.
    assert!(!dwell.admit_at_edge(2000, true, true, 40));
    assert!(!dwell.admit_at_edge(2015, false, false, 40));
    assert!(!dwell.admit_at_edge(2045, true, true, 40));
    assert!(dwell.admit_at_edge(2085, true, true, 40));
}
