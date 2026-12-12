use super::*;
use std::time::Duration;

fn sample(seq: u32) -> PointerSample {
    PointerSample {
        capture: 9,
        seq,
        point: Point::new(i32::try_from(seq).unwrap_or_default(), -4),
    }
}

fn wheel(seq: u32, dy: i32, phase: u8) -> KvmControlFrame {
    KvmControlFrame::Wheel {
        pointer: sample(seq),
        dx: 0,
        dy,
        px: 0.5,
        py: 1.5,
        phase,
        momentum: 0,
    }
}

fn round_trip(frame: &SidecarIpcFrame) -> std::io::Result<SidecarIpcFrame> {
    let mut wire = Vec::new();
    write_sidecar_frame(&mut wire, frame)?;
    read_sidecar_frame(&mut wire.as_slice())
}

#[test]
fn binary_frames_round_trip_without_a_target_id() -> std::io::Result<()> {
    let motion = SidecarIpcFrame::Datagram { pointer: sample(7) };
    let mut wire = Vec::new();
    encode_sidecar_frame(&motion, &mut wire)?;
    assert_eq!(
        wire.len(),
        4 + 1 + 20,
        "motion must stay a fixed 25-byte frame"
    );
    assert!(
        matches!(round_trip(&motion)?, SidecarIpcFrame::Datagram { pointer } if pointer == sample(7))
    );

    let key = SidecarIpcFrame::Control(KvmControlFrame::KeyHid {
        hid_usage: 0x58,
        down: true,
        modifiers: 3,
    });
    assert!(matches!(
        round_trip(&key)?,
        SidecarIpcFrame::Control(KvmControlFrame::KeyHid {
            hid_usage: 0x58,
            down: true,
            modifiers: 3
        })
    ));
    let button = SidecarIpcFrame::Control(KvmControlFrame::MouseButton {
        button: 1,
        down: false,
        modifiers: 8,
        pointer: sample(3),
    });
    assert!(matches!(
        round_trip(&button)?,
        SidecarIpcFrame::Control(KvmControlFrame::MouseButton { button: 1, down: false, modifiers: 8, pointer }) if pointer == sample(3)
    ));
    let Ok(SidecarIpcFrame::Control(KvmControlFrame::Wheel {
        dy, px, py, phase, ..
    })) = round_trip(&SidecarIpcFrame::Control(wheel(4, -240, 2)))
    else {
        return Err(std::io::Error::other("wheel lost"));
    };
    assert_eq!((dy, phase), (-240, 2));
    assert!((px - 0.5).abs() < f32::EPSILON && (py - 1.5).abs() < f32::EPSILON);
    assert!(matches!(
        round_trip(&SidecarIpcFrame::Control(KvmControlFrame::Heartbeat))?,
        SidecarIpcFrame::Control(KvmControlFrame::Heartbeat)
    ));
    assert!(matches!(
        round_trip(&SidecarIpcFrame::Control(KvmControlFrame::ScreenLeave {
            returned_capture: Some(5)
        }))?,
        SidecarIpcFrame::Control(KvmControlFrame::ScreenLeave {
            returned_capture: Some(5)
        })
    ));
    Ok(())
}

#[test]
fn corrupt_frames_are_rejected() {
    assert!(decode_sidecar_payload(&[]).is_err());
    assert!(decode_sidecar_payload(&[1, 0, 0]).is_err());
    assert!(decode_sidecar_payload(&[2, 4, 0, 1, 0, 9]).is_err());
    assert!(decode_sidecar_payload(&[99]).is_err());
}

#[test]
fn motion_keeps_only_the_latest_sample_in_production_order() {
    let outbox = SidecarOutbox::new(8, Duration::ZERO);
    assert!(outbox.set_pointer(sample(1)));
    assert!(outbox.push_control(KvmControlFrame::ReleaseAllKeys));
    for seq in 2..=50 {
        assert!(outbox.set_pointer(sample(seq)));
    }
    assert!(matches!(
        outbox.try_pop(),
        Some(Outgoing::Control(KvmControlFrame::ReleaseAllKeys))
    ));
    assert!(matches!(outbox.try_pop(), Some(Outgoing::Pointer(p)) if p == sample(50)));
    assert!(outbox.try_pop().is_none());
}

#[test]
fn pending_motion_precedes_a_later_control_and_newer_motion_follows_it() {
    let outbox = SidecarOutbox::new(8, Duration::ZERO);
    outbox.set_pointer(sample(1));
    outbox.push_control(KvmControlFrame::ReleaseAllKeys);
    assert!(matches!(outbox.try_pop(), Some(Outgoing::Pointer(p)) if p == sample(1)));
    outbox.set_pointer(sample(2));
    outbox.set_pointer(sample(3));
    assert!(matches!(
        outbox.try_pop(),
        Some(Outgoing::Control(KvmControlFrame::ReleaseAllKeys))
    ));
    assert!(matches!(outbox.try_pop(), Some(Outgoing::Pointer(p)) if p == sample(3)));
    assert!(outbox.try_pop().is_none());
}

#[test]
fn a_full_queue_drops_the_new_frame_and_stays_open() {
    let outbox = SidecarOutbox::new(2, Duration::ZERO);
    assert!(outbox.push_control(KvmControlFrame::Heartbeat));
    assert!(outbox.push_control(KvmControlFrame::ReleaseAllKeys));
    assert!(!outbox.push_control(KvmControlFrame::Heartbeat));
    assert_eq!(outbox.dropped(), 1);
    assert!(!outbox.is_closed());
    // Motion has its own slot and still gets through.
    assert!(outbox.set_pointer(sample(4)));
    assert!(matches!(
        outbox.try_pop(),
        Some(Outgoing::Control(KvmControlFrame::Heartbeat))
    ));
    assert!(outbox.push_control(KvmControlFrame::ForceReleaseMaster));
}

#[test]
fn closing_drains_queued_frames_then_ends_the_writer() {
    let outbox = SidecarOutbox::new(4, Duration::ZERO);
    outbox.push_control(KvmControlFrame::ForceReleaseMaster);
    outbox.push_control(KvmControlFrame::ReleaseAllKeys);
    outbox.close();
    assert!(!outbox.push_control(KvmControlFrame::Heartbeat));
    assert!(matches!(
        outbox.pop(),
        Some(Outgoing::Control(KvmControlFrame::ForceReleaseMaster))
    ));
    assert!(matches!(
        outbox.pop(),
        Some(Outgoing::Control(KvmControlFrame::ReleaseAllKeys))
    ));
    assert!(outbox.pop().is_none());
}

#[test]
fn motion_is_paced_but_controls_are_not() {
    let outbox = SidecarOutbox::new(4, Duration::from_millis(40));
    outbox.set_pointer(sample(1));
    assert!(matches!(outbox.try_pop(), Some(Outgoing::Pointer(_))));
    outbox.set_pointer(sample(2));
    assert!(
        outbox.try_pop().is_none(),
        "second sample inside the interval"
    );
    outbox.push_control(KvmControlFrame::ReleaseAllKeys);
    // The pending sample was produced first, so it is flushed ahead of the control.
    assert!(matches!(outbox.try_pop(), Some(Outgoing::Pointer(p)) if p == sample(2)));
    assert!(matches!(outbox.try_pop(), Some(Outgoing::Control(_))));
    outbox.set_pointer(sample(3));
    std::thread::sleep(Duration::from_millis(45));
    assert!(matches!(outbox.pop(), Some(Outgoing::Pointer(p)) if p == sample(3)));
}

#[test]
fn steady_wheel_steps_are_summed_but_phase_edges_are_kept() -> Result<(), &'static str> {
    let outbox = SidecarOutbox::new(8, Duration::ZERO);
    for seq in 1..=10 {
        assert!(queue_sidecar_frame(
            &outbox,
            SidecarIpcFrame::Control(wheel(seq, 12, SCROLL_PHASE_CHANGED))
        ));
    }
    queue_sidecar_frame(&outbox, SidecarIpcFrame::Control(wheel(11, 0, 4)));
    let Some(Outgoing::Control(KvmControlFrame::Wheel {
        dy, py, pointer, ..
    })) = outbox.try_pop()
    else {
        return Err("summed wheel missing");
    };
    assert_eq!((dy, pointer.seq), (120, 10));
    assert!((py - 15.0).abs() < 1e-4);
    assert!(matches!(
        outbox.try_pop(),
        Some(Outgoing::Control(KvmControlFrame::Wheel { phase: 4, .. }))
    ));
    Ok(())
}

#[test]
fn fractional_steps_carry_over() {
    let mut carry = 0.0;
    let steps: Vec<i32> = (0..8)
        .map(|_| accumulate_steps(&mut carry, 15.0 / 120.0))
        .collect();
    assert_eq!(steps, [0, 0, 0, 0, 0, 0, 0, 1]);
    assert_eq!(accumulate_steps(&mut carry, -2.5), -2);
    assert_eq!(accumulate_steps(&mut carry, -0.5), -1);
    assert_eq!(accumulate_steps(&mut carry, f64::NAN), 0);
}

#[test]
fn pushing_control_resets_motion_pacing_for_next_pointer() {
    let outbox = SidecarOutbox::new(4, Duration::from_millis(40));
    outbox.set_pointer(sample(1));
    assert!(matches!(outbox.try_pop(), Some(Outgoing::Pointer(p)) if p == sample(1)));

    outbox.push_control(KvmControlFrame::ForceReleaseMaster);
    assert!(matches!(
        outbox.try_pop(),
        Some(Outgoing::Control(KvmControlFrame::ForceReleaseMaster))
    ));

    outbox.set_pointer(sample(2));
    assert!(
        matches!(outbox.try_pop(), Some(Outgoing::Pointer(p)) if p == sample(2)),
        "first pointer sample after a control frame must not wait for pacing"
    );
}

#[test]
fn control_payload_requires_tagged_frames() -> std::io::Result<()> {
    let mut bin = Vec::new();
    let ptr_frame = KvmControlFrame::Pointer {
        pointer: sample(12),
    };
    encode_control_payload(&ptr_frame, &mut bin)?;
    assert_eq!(bin.len(), 21);
    assert!(matches!(
        decode_control_payload(&bin)?,
        KvmControlFrame::Pointer { pointer } if pointer == sample(12)
    ));

    let leave = KvmControlFrame::ScreenLeave {
        returned_capture: Some(42),
    };
    let untagged = serde_json::to_vec(&leave).map_err(std::io::Error::other)?;
    assert!(decode_control_payload(&untagged).is_err());
    encode_control_payload(&leave, &mut bin)?;

    let mut sidecar = Vec::new();
    encode_sidecar_frame(&SidecarIpcFrame::Control(leave), &mut sidecar)?;
    assert_eq!(bin.as_slice(), &sidecar[4..]);
    assert!(matches!(
        decode_control_payload(&bin)?,
        KvmControlFrame::ScreenLeave {
            returned_capture: Some(42)
        }
    ));
    encode_sidecar_frame(
        &SidecarIpcFrame::Datagram {
            pointer: sample(12),
        },
        &mut sidecar,
    )?;
    assert!(decode_control_payload(&sidecar[4..]).is_err());
    Ok(())
}
