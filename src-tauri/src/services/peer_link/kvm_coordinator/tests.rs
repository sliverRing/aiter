use super::*;
use crate::services::peer_link::kvm_pointer::Point;
use std::sync::mpsc::{channel, Receiver, Sender, TryRecvError};

fn test_outbox() -> Arc<SidecarOutbox> {
    Arc::new(SidecarOutbox::new(8, Duration::ZERO))
}

fn pop_frame(outbox: &SidecarOutbox) -> Option<SidecarIpcFrame> {
    outbox.try_pop().map(SidecarIpcFrame::from)
}

enum Outbound {
    Control(KvmControlFrame),
    Clipboard,
    ScreenChanged,
}

struct RecordingSink {
    peer: Arc<InputPeer>,
    events: Sender<Outbound>,
}

impl KvmOutboundSink for RecordingSink {
    fn input_peer(&self, node_id: &str) -> Option<Arc<InputPeer>> {
        (node_id == self.peer.node_id).then(|| self.peer.clone())
    }
    fn on_master_datagram(&self, _: &InputPeer, _: PointerSample) {}
    fn on_master_control(&self, _: &InputPeer, frame: KvmControlFrame) {
        let _ = self.events.send(Outbound::Control(frame));
    }
    fn on_clipboard_departure(&self, peer: &InputPeer) {
        assert!(std::ptr::eq(peer, self.peer.as_ref()));
        let _ = self.events.send(Outbound::Clipboard);
    }
    fn on_screen_changed(&self) {
        let _ = self.events.send(Outbound::ScreenChanged);
    }
    fn on_state_changed(&self) {}
}

fn recording_sink(peer: &Arc<InputPeer>) -> (Arc<dyn KvmOutboundSink>, Receiver<Outbound>) {
    let (events, rx) = channel();
    (
        Arc::new(RecordingSink {
            peer: peer.clone(),
            events,
        }),
        rx,
    )
}

fn leave(returned_capture: Option<u64>) -> KvmControlFrame {
    KvmControlFrame::ScreenLeave { returned_capture }
}

#[test]
fn kvm_preferences_snapshot_reports_values_at_their_revision() {
    let coord = KvmCoordinator::new();
    let first = coord.status();
    coord.apply_preferences(&KvmPreferencesUpdate {
        edge_dwell_ms: Some(120),
        scroll_scale_percent: Some(150),
        ..KvmPreferencesUpdate::default()
    });
    let second = coord.status();
    assert_eq!(second.prefs_revision, first.prefs_revision + 1);
    assert_eq!(second.edge_dwell_ms, 120);
    assert_eq!(second.scroll_scale_percent, 150);

    coord.apply_preferences(&KvmPreferencesUpdate {
        scroll_reverse: Some(true),
        ..KvmPreferencesUpdate::default()
    });
    let third = coord.status();
    assert_eq!(third.prefs_revision, second.prefs_revision + 1);
    assert_eq!(third.edge_dwell_ms, 120);
    assert_eq!(third.scroll_scale_percent, 150);
    assert!(third.scroll_reverse);
}

#[cfg(any(target_os = "macos", target_os = "windows"))]
#[test]
fn clipboard_leaves_each_device_once_in_a_single_mouse_round_trip(
) -> Result<(), Box<dyn std::error::Error>> {
    use crate::contracts::{KvmEdgeSide, KvmModifierProfile};

    let mac = Arc::new(KvmCoordinator::new());
    let win = Arc::new(KvmCoordinator::new());
    let mac_peer = Arc::new(InputPeer::new("mac", 11, true));
    let win_peer = Arc::new(InputPeer::new("win", 12, true));
    let (mac_recorder, mac_events) = recording_sink(&win_peer);
    let (win_recorder, win_events) = recording_sink(&mac_peer);
    let (mac_sink, win_sink) = (Arc::downgrade(&mac_recorder), Arc::downgrade(&win_recorder));
    let native = test_outbox();
    *win.child_stdin.lock().map_err(|_| "stdin")? = Some(Arc::clone(&native));
    win.daemon_running.store(true, Ordering::SeqCst);
    win.accessibility_granted.store(true, Ordering::SeqCst);
    win.post_event_granted.store(true, Ordering::SeqCst);
    mac.cached_targets
        .lock()
        .map_err(|_| "targets")?
        .push(KvmEdgeTarget {
            node_id: "win".into(),
            display_name: "Windows".into(),
            platform: "windows".into(),
            edge: KvmEdgeSide::Right,
            screen: Screen::new(1920, 1080, vec![]),
            offset: 0,
            modifier_profile: KvmModifierProfile::Native,
        });
    let pointer = PointerSample {
        capture: 17,
        seq: 0,
        point: Point::new(4, 540),
    };
    mac.dispatch_sidecar_control(
        KvmControlFrame::ScreenEnter {
            target_node_id: "win".into(),
            pointer,
            modifiers: 0,
        },
        &mac_sink,
    );
    let Outbound::Control(enter @ KvmControlFrame::ScreenEnter { .. }) = mac_events.try_recv()?
    else {
        return Err("clipboard capture preceded entry".into());
    };
    assert!(matches!(mac_events.try_recv(), Err(TryRecvError::Empty)));
    win.handle_remote_control(&mac_peer, enter, &win_sink);
    assert!(matches!(
        pop_frame(&native),
        Some(SidecarIpcFrame::Control(
            KvmControlFrame::ScreenEnter { .. }
        ))
    ));
    win.tick_active_session(Instant::now(), &win_sink);
    assert!(matches!(win_events.try_recv(), Err(TryRecvError::Empty)));
    win.dispatch_sidecar_control(KvmControlFrame::Ack { capture: 17 }, &win_sink);
    assert!(matches!(
        win_events.try_recv(),
        Ok(Outbound::Control(KvmControlFrame::Ack { capture: 17 }))
    ));
    assert!(matches!(win_events.try_recv(), Err(TryRecvError::Empty)));

    mac.handle_remote_control(&win_peer, KvmControlFrame::Ack { capture: 16 }, &mac_sink);
    assert!(matches!(mac_events.try_recv(), Err(TryRecvError::Empty)));
    mac.handle_remote_control(&win_peer, KvmControlFrame::Ack { capture: 17 }, &mac_sink);
    assert!(matches!(mac_events.try_recv(), Ok(Outbound::Clipboard)));
    mac.handle_remote_control(&win_peer, KvmControlFrame::Ack { capture: 17 }, &mac_sink);
    assert!(matches!(mac_events.try_recv(), Err(TryRecvError::Empty)));
    mac.dispatch_sidecar_control(leave(Some(16)), &mac_sink);
    assert!(matches!(mac_events.try_recv(), Err(TryRecvError::Empty)));
    mac.dispatch_sidecar_control(leave(Some(17)), &mac_sink);
    let Outbound::Control(
        back @ KvmControlFrame::ScreenLeave {
            returned_capture: Some(17),
        },
    ) = mac_events.try_recv()?
    else {
        return Err("the return lost its capture id".into());
    };
    assert!(matches!(mac_events.try_recv(), Err(TryRecvError::Empty)));
    win.handle_remote_control(&mac_peer, back, &win_sink);
    assert!(matches!(
        pop_frame(&native),
        Some(SidecarIpcFrame::Control(
            KvmControlFrame::ScreenLeave { .. }
        ))
    ));
    assert!(matches!(win_events.try_recv(), Ok(Outbound::Clipboard)));
    win.handle_remote_control(&mac_peer, leave(Some(17)), &win_sink);
    assert!(matches!(win_events.try_recv(), Err(TryRecvError::Empty)));
    Ok(())
}

#[cfg(any(target_os = "macos", target_os = "windows"))]
#[test]
fn native_receiver_controls_ack_and_revokes_its_capture() -> Result<(), Box<dyn std::error::Error>>
{
    let coord = Arc::new(KvmCoordinator::new());
    let peer = Arc::new(InputPeer::new("peer", 1, true));
    let (link, events) = recording_sink(&peer);
    let sink = Arc::downgrade(&link);
    let native = test_outbox();
    *coord.child_stdin.lock().map_err(|_| "stdin")? = Some(Arc::clone(&native));
    coord.daemon_running.store(true, Ordering::SeqCst);
    coord.accessibility_granted.store(true, Ordering::SeqCst);
    coord.post_event_granted.store(false, Ordering::SeqCst);
    let enter = KvmControlFrame::ScreenEnter {
        target_node_id: String::new(),
        pointer: PointerSample {
            capture: 42,
            seq: 0,
            point: Point::new(0, 100),
        },
        modifiers: 0,
    };
    coord.handle_remote_control(&peer, enter.clone(), &sink);
    assert!(pop_frame(&native).is_none());
    assert!(matches!(
        events.try_recv(),
        Ok(Outbound::Control(KvmControlFrame::CaptureRejected {
            capture: 42
        }))
    ));

    coord.post_event_granted.store(true, Ordering::SeqCst);
    coord.handle_remote_control(&peer, enter, &sink);
    assert!(matches!(
        pop_frame(&native),
        Some(SidecarIpcFrame::Control(
            KvmControlFrame::ScreenEnter { .. }
        ))
    ));
    coord.dispatch_sidecar_control(KvmControlFrame::Ack { capture: 41 }, &sink);
    coord.tick_active_session(Instant::now(), &sink);
    assert!(matches!(events.try_recv(), Err(TryRecvError::Empty)));
    coord.dispatch_sidecar_control(KvmControlFrame::Ack { capture: 42 }, &sink);
    assert!(matches!(
        events.try_recv(),
        Ok(Outbound::Control(KvmControlFrame::Ack { capture: 42 }))
    ));

    coord.dispatch_sidecar_control(KvmControlFrame::CaptureRejected { capture: 42 }, &sink);
    assert!(matches!(
        events.try_recv(),
        Ok(Outbound::Control(KvmControlFrame::CaptureRejected {
            capture: 42
        }))
    ));
    coord.dispatch_sidecar_control(KvmControlFrame::Ack { capture: 42 }, &sink);
    coord.tick_active_session(Instant::now(), &sink);
    coord.handle_remote_control(&peer, leave(Some(42)), &sink);
    assert!(matches!(events.try_recv(), Err(TryRecvError::Empty)));
    assert!(pop_frame(&native).is_none());

    // The same authorised peer may re-enter once the desktop is available.
    // A late rejection or heartbeat cannot affect the new capture.
    coord.handle_remote_control(
        &peer,
        KvmControlFrame::ScreenEnter {
            target_node_id: String::new(),
            pointer: PointerSample {
                capture: 43,
                seq: 0,
                point: Point::new(0, 100),
            },
            modifiers: 0,
        },
        &sink,
    );
    assert!(matches!(
        pop_frame(&native),
        Some(SidecarIpcFrame::Control(
            KvmControlFrame::ScreenEnter { .. }
        ))
    ));
    coord.dispatch_sidecar_control(KvmControlFrame::CaptureRejected { capture: 42 }, &sink);
    coord.dispatch_sidecar_control(KvmControlFrame::Ack { capture: 42 }, &sink);
    coord.dispatch_sidecar_control(KvmControlFrame::Ack { capture: 43 }, &sink);
    assert!(matches!(
        events.try_recv(),
        Ok(Outbound::Control(KvmControlFrame::Ack { capture: 43 }))
    ));
    assert!(matches!(events.try_recv(), Err(TryRecvError::Empty)));
    Ok(())
}

#[test]
fn cancellation_stale_and_rejected_returns_never_send_the_clipboard(
) -> Result<(), Box<dyn std::error::Error>> {
    let coord = Arc::new(KvmCoordinator::new());
    let current = Arc::new(InputPeer::new("mac", 2, true));
    let previous = Arc::new(InputPeer::new("mac", 1, true));
    let (link, events) = recording_sink(&current);
    let sink = Arc::downgrade(&link);
    let native = test_outbox();
    *coord.child_stdin.lock().map_err(|_| "stdin")? = Some(Arc::clone(&native));
    let receiving = || InputRole::Receiving {
        peer: current.clone(),
        capture: 12,
    };
    *coord.role.lock().map_err(|_| "role")? = receiving();
    coord.handle_remote_control(&previous, leave(Some(12)), &sink);
    coord.handle_remote_control(&current, leave(Some(11)), &sink);
    assert!(pop_frame(&native).is_none());
    coord.handle_remote_control(&current, leave(None), &sink);
    assert!(matches!(
        pop_frame(&native),
        Some(SidecarIpcFrame::Control(KvmControlFrame::ScreenLeave {
            returned_capture: None
        }))
    ));
    assert!(matches!(events.try_recv(), Err(TryRecvError::Empty)));

    *coord.role.lock().map_err(|_| "role")? = receiving();
    coord.dispatch_sidecar_control(KvmControlFrame::CaptureRejected { capture: 12 }, &sink);
    assert!(matches!(
        events.try_recv(),
        Ok(Outbound::Control(KvmControlFrame::CaptureRejected {
            capture: 12
        }))
    ));
    coord.handle_remote_control(&current, leave(Some(12)), &sink);
    assert!(matches!(events.try_recv(), Err(TryRecvError::Empty)));
    assert!(pop_frame(&native).is_none());

    *coord.role.lock().map_err(|_| "role")? = InputRole::Sending {
        peer: current.clone(),
        capture: 12,
        name: "Mac".into(),
        entered: Instant::now(),
        last_ack: None,
    };
    coord.dispatch_sidecar_control(KvmControlFrame::EscapeTriggered, &sink);
    assert!(matches!(
        events.try_recv(),
        Ok(Outbound::Control(KvmControlFrame::ScreenLeave {
            returned_capture: None
        }))
    ));
    assert!(matches!(events.try_recv(), Err(TryRecvError::Empty)));

    *coord.role.lock().map_err(|_| "role")? = receiving();
    current.revoke();
    coord.handle_remote_control(&current, leave(Some(12)), &sink);
    assert!(pop_frame(&native).is_none());
    coord.peer_disconnected(&current);
    coord.handle_remote_control(&current, leave(Some(12)), &sink);
    assert!(matches!(events.try_recv(), Err(TryRecvError::Empty)));
    Ok(())
}

#[test]
fn entry_without_a_native_input_writer_keeps_control_local(
) -> Result<(), Box<dyn std::error::Error>> {
    let coord = Arc::new(KvmCoordinator::new());
    coord.daemon_running.store(true, Ordering::SeqCst);
    let peer = Arc::new(InputPeer::new("peer", 4, true));
    let (link, events) = recording_sink(&peer);
    let sink = Arc::downgrade(&link);
    coord.handle_remote_control(
        &peer,
        KvmControlFrame::ScreenEnter {
            target_node_id: "local".into(),
            pointer: PointerSample {
                capture: 41,
                seq: 0,
                point: Point::new(16, 300),
            },
            modifiers: 0,
        },
        &sink,
    );
    assert!(matches!(
        *coord.role.lock().map_err(|_| "role")?,
        InputRole::Local
    ));
    assert!(matches!(
        events.try_recv(),
        Ok(Outbound::Control(KvmControlFrame::CaptureRejected {
            capture: 41
        }))
    ));
    assert!(matches!(events.try_recv(), Err(TryRecvError::Empty)));
    Ok(())
}

#[test]
fn stale_connection_cannot_move_or_release_a_new_capture() -> Result<(), Box<dyn std::error::Error>>
{
    let coord = Arc::new(KvmCoordinator::new());
    let sink: Weak<dyn KvmOutboundSink> =
        Weak::<crate::services::peer_link::PeerLinkService>::new();
    let frames = test_outbox();
    *coord.child_stdin.lock().map_err(|_| "stdin")? = Some(Arc::clone(&frames));
    let old = Arc::new(InputPeer::new("peer", 5, true));
    let current = Arc::new(InputPeer::new("peer", 6, true));
    let point = PointerSample {
        capture: 28,
        seq: 10,
        point: Point::new(12, 540),
    };
    *coord.role.lock().map_err(|_| "role")? = InputRole::Receiving {
        peer: current.clone(),
        capture: 28,
    };
    old.revoke();
    coord.handle_remote_control(
        &old,
        KvmControlFrame::ScreenEnter {
            target_node_id: String::new(),
            pointer: point,
            modifiers: 0,
        },
        &sink,
    );
    coord.handle_remote_control(&old, leave(None), &sink);
    coord.peer_disconnected(&old);
    coord.handle_remote_datagram("peer", 5, point);
    coord.handle_remote_datagram(
        "peer",
        6,
        PointerSample {
            capture: 27,
            ..point
        },
    );
    assert!(pop_frame(&frames).is_none());
    coord.handle_remote_datagram("peer", 6, point);
    assert!(
        matches!(pop_frame(&frames), Some(SidecarIpcFrame::Datagram{pointer}) if pointer==point)
    );
    current.revoke();
    coord.handle_remote_datagram("peer", 6, point);
    coord.peer_disconnected(&current);
    assert!(matches!(
        pop_frame(&frames),
        Some(SidecarIpcFrame::Control(KvmControlFrame::ScreenLeave {
            returned_capture: None
        }))
    ));
    assert!(matches!(
        pop_frame(&frames),
        Some(SidecarIpcFrame::Control(
            KvmControlFrame::ForceReleaseMaster
        ))
    ));
    assert!(pop_frame(&frames).is_none());
    Ok(())
}

#[test]
fn rejected_capture_restores_only_its_source() -> Result<(), Box<dyn std::error::Error>> {
    let coord = Arc::new(KvmCoordinator::new());
    let frames = test_outbox();
    *coord.child_stdin.lock().map_err(|_| "stdin")? = Some(Arc::clone(&frames));
    let sink: Weak<dyn KvmOutboundSink> =
        Weak::<crate::services::peer_link::PeerLinkService>::new();
    let peer = Arc::new(InputPeer::new("peer", 1, true));
    *coord.role.lock().map_err(|_| "role")? = InputRole::Sending {
        peer: peer.clone(),
        capture: 12,
        name: "Laptop".into(),
        entered: Instant::now(),
        last_ack: None,
    };
    coord.handle_remote_control(
        &peer,
        KvmControlFrame::CaptureRejected { capture: 11 },
        &sink,
    );
    assert!(pop_frame(&frames).is_none());
    assert!(coord.status().active_target_node_id.is_some());
    coord.handle_remote_control(
        &peer,
        KvmControlFrame::CaptureRejected { capture: 12 },
        &sink,
    );
    assert!(matches!(
        pop_frame(&frames),
        Some(SidecarIpcFrame::Control(KvmControlFrame::CaptureRejected {
            capture: 12
        }))
    ));
    assert!(coord.status().active_target_node_id.is_none());
    Ok(())
}

#[test]
fn silent_receiver_restores_capture_after_ack_timeout() -> Result<(), Box<dyn std::error::Error>> {
    let coord = Arc::new(KvmCoordinator::new());
    let frames = test_outbox();
    *coord.child_stdin.lock().map_err(|_| "stdin")? = Some(Arc::clone(&frames));
    let peer = Arc::new(InputPeer::new("peer", 7, true));
    let (link, events) = recording_sink(&peer);
    let sink = Arc::downgrade(&link);

    let entered = Instant::now();
    *coord.role.lock().map_err(|_| "role")? = InputRole::Sending {
        peer: peer.clone(),
        capture: 91,
        name: "Win".into(),
        entered,
        last_ack: None,
    };
    assert!(coord.is_active_with("peer"));
    assert!(!coord.is_active_with("other"));

    // Receiving an ack refreshes the 1800ms deadline.
    coord.tick_active_session(entered + Duration::from_millis(600), &sink);
    assert!(coord.is_active_with("peer"));
    coord.handle_remote_control(&peer, KvmControlFrame::Ack { capture: 91 }, &sink);
    assert!(matches!(events.try_recv(), Ok(Outbound::Clipboard)));
    let acked_at = Instant::now();
    coord.tick_active_session(acked_at + Duration::from_millis(400), &sink);
    assert!(coord.is_active_with("peer"));
    coord.tick_active_session(acked_at + Duration::from_millis(1500), &sink);
    assert!(coord.is_active_with("peer"));

    // Silence >1800ms after an ack restores the local pointer.
    coord.tick_active_session(acked_at + Duration::from_millis(1850), &sink);
    assert!(!coord.is_active_with("peer"));
    assert!(matches!(
        pop_frame(&frames),
        Some(SidecarIpcFrame::Control(
            KvmControlFrame::ForceReleaseMaster
        ))
    ));
    assert!(matches!(
        events.try_recv(),
        Ok(Outbound::Control(KvmControlFrame::ScreenLeave {
            returned_capture: None
        }))
    ));
    Ok(())
}

#[test]
fn full_outbox_drops_new_frame_without_killing_sidecar_handle(
) -> Result<(), Box<dyn std::error::Error>> {
    let coord = Arc::new(KvmCoordinator::new());
    let tiny = Arc::new(SidecarOutbox::new(1, Duration::ZERO));
    *coord.child_stdin.lock().map_err(|_| "stdin")? = Some(Arc::clone(&tiny));

    assert!(coord.send_to_sidecar(&SidecarIpcFrame::Control(KvmControlFrame::Heartbeat)));
    assert!(!coord.send_to_sidecar(&SidecarIpcFrame::Control(KvmControlFrame::ReleaseAllKeys)));
    assert!(coord.child_stdin.lock().map_err(|_| "stdin")?.is_some());
    assert!(!tiny.is_closed());
    Ok(())
}

#[test]
fn desktop_resume_readvertises_unchanged_screen_and_rejects_enter_while_locked() {
    let coord = Arc::new(KvmCoordinator::new());
    let peer = Arc::new(InputPeer::new("windows", 1, true));
    let (link, events) = recording_sink(&peer);
    let sink = Arc::downgrade(&link);
    let info = KvmControlFrame::LocalScreenInfo {
        screen: Screen::new(1600, 900, vec![]),
        accessibility_granted: true,
        listen_event_granted: true,
        post_event_granted: true,
    };
    coord.dispatch_sidecar_control(info.clone(), &sink);
    assert!(matches!(events.try_recv(), Ok(Outbound::ScreenChanged)));
    coord.dispatch_sidecar_control(KvmControlFrame::ScreenUnavailable, &sink);
    coord.dispatch_sidecar_control(KvmControlFrame::ScreenUnavailable, &sink);
    assert!(coord.desktop_suspended());
    assert!(matches!(events.try_recv(), Ok(Outbound::ScreenChanged)));
    coord.handle_remote_control(
        &peer,
        KvmControlFrame::ScreenEnter {
            target_node_id: String::new(),
            pointer: PointerSample {
                capture: 7,
                seq: 0,
                point: Point::new(0, 10),
            },
            modifiers: 0,
        },
        &sink,
    );
    assert!(matches!(
        events.try_recv(),
        Ok(Outbound::Control(KvmControlFrame::CaptureRejected {
            capture: 7
        }))
    ));
    coord.dispatch_sidecar_control(info.clone(), &sink);
    coord.dispatch_sidecar_control(info, &sink);
    assert!(!coord.desktop_suspended());
    assert!(matches!(events.try_recv(), Ok(Outbound::ScreenChanged)));
    assert!(matches!(events.try_recv(), Err(TryRecvError::Empty)));
}

#[test]
fn capture_issue_propagates_to_status_and_clears_on_stop() {
    let coord = Arc::new(KvmCoordinator::new());
    let peer = Arc::new(InputPeer::new("peer", 1, true));
    let (link, _) = recording_sink(&peer);
    let sink = Arc::downgrade(&link);

    coord.dispatch_sidecar_control(
        KvmControlFrame::CaptureIssue {
            issue: Some(KvmCaptureIssue::SecureInputActive),
        },
        &sink,
    );
    assert_eq!(
        coord.status().capture_issue,
        Some(KvmCaptureIssue::SecureInputActive)
    );

    coord.stop_all(&sink);
    assert_eq!(coord.status().capture_issue, None);
}

#[test]
fn crash_breaker_survives_screen_info_and_trips_on_fourth_crash_until_stable() {
    let coord = Arc::new(KvmCoordinator::new());
    let peer = Arc::new(InputPeer::new("peer", 1, true));
    let (link, _) = recording_sink(&peer);
    let sink = Arc::downgrade(&link);

    assert!(!coord.record_unexpected_exit());
    assert!(!coord.record_unexpected_exit());
    assert!(!coord.record_unexpected_exit());
    coord.dispatch_sidecar_control(
        KvmControlFrame::LocalScreenInfo {
            screen: Screen::new(1920, 1080, vec![]),
            accessibility_granted: true,
            listen_event_granted: true,
            post_event_granted: true,
        },
        &sink,
    );
    assert!(
        coord.record_unexpected_exit(),
        "4th crash must trip breaker even after LocalScreenInfo"
    );

    let launched = Instant::now();
    if let Ok(mut started) = coord.daemon_started_at.lock() {
        *started = Some(launched);
    }
    coord.maybe_reset_stable_respawn_budget(launched + Duration::from_secs(10));
    assert!(
        coord.record_unexpected_exit(),
        "10s uptime must not reset prior crash history"
    );
    if let Ok(mut started) = coord.daemon_started_at.lock() {
        *started = Some(launched);
    }
    coord.maybe_reset_stable_respawn_budget(launched + super::RESPAWN_WINDOW);
    assert!(
        !coord.record_unexpected_exit(),
        "30s stable uptime must clear prior crash history"
    );
}

#[test]
fn restart_if_running_stops_daemon_without_clearing_enabled() {
    let coord = Arc::new(KvmCoordinator::new());
    let peer = Arc::new(InputPeer::new("peer", 1, true));
    let (link, _) = recording_sink(&peer);
    let sink = Arc::downgrade(&link);

    coord
        .enabled
        .store(true, std::sync::atomic::Ordering::SeqCst);
    coord
        .daemon_running
        .store(true, std::sync::atomic::Ordering::SeqCst);
    coord.restart_if_running(&sink);

    assert!(
        !coord
            .daemon_running
            .load(std::sync::atomic::Ordering::SeqCst),
        "restart_if_running must tear down stale sidecar process"
    );
    assert!(
        coord.enabled.load(std::sync::atomic::Ordering::SeqCst),
        "restart_if_running must preserve enabled state for immediate respawn"
    );
}

#[test]
fn expired_first_ack_does_not_publish_clipboard() -> Result<(), Box<dyn std::error::Error>> {
    let coord = Arc::new(KvmCoordinator::new());
    let peer = Arc::new(InputPeer::new("peer", 1, true));
    let (link, events) = recording_sink(&peer);
    let sink = Arc::downgrade(&link);
    *coord.role.lock().map_err(|_| "role")? = InputRole::Sending {
        peer: peer.clone(),
        capture: 12,
        name: "Laptop".into(),
        entered: Instant::now()
            .checked_sub(FIRST_ACK_TIMEOUT + Duration::from_millis(1))
            .ok_or("time underflow")?,
        last_ack: None,
    };
    coord.handle_remote_control(&peer, KvmControlFrame::Ack { capture: 12 }, &sink);
    assert!(matches!(events.try_recv(), Err(TryRecvError::Empty)));
    Ok(())
}

#[test]
fn desktop_switch_discards_late_edge_entry_and_ack_until_fresh_capture(
) -> Result<(), Box<dyn std::error::Error>> {
    use crate::contracts::{KvmEdgeSide, KvmModifierProfile};
    let coord = Arc::new(KvmCoordinator::new());
    let peer = Arc::new(InputPeer::new("mac", 1, true));
    let (link, events) = recording_sink(&peer);
    let sink = Arc::downgrade(&link);
    let native = test_outbox();
    *coord.child_stdin.lock().map_err(|_| "stdin")? = Some(Arc::clone(&native));
    let screen = Screen::new(1600, 900, vec![]);
    coord
        .cached_targets
        .lock()
        .map_err(|_| "targets")?
        .push(KvmEdgeTarget {
            node_id: peer.node_id.clone(),
            display_name: "Laptop".into(),
            platform: "macos".into(),
            edge: KvmEdgeSide::Right,
            screen: screen.clone(),
            offset: 0,
            modifier_profile: KvmModifierProfile::Native,
        });
    let enter = |capture| KvmControlFrame::ScreenEnter {
        target_node_id: peer.node_id.clone(),
        pointer: PointerSample {
            capture,
            seq: 0,
            point: Point::new(0, 45),
        },
        modifiers: 0,
    };
    coord.dispatch_sidecar_control(KvmControlFrame::ScreenUnavailable, &sink);
    assert!(matches!(events.try_recv(), Ok(Outbound::ScreenChanged)));
    coord.dispatch_sidecar_control(enter(6), &sink);
    assert!(matches!(
        pop_frame(&native),
        Some(SidecarIpcFrame::Control(KvmControlFrame::CaptureRejected {
            capture: 6
        }))
    ));
    coord.handle_remote_control(&peer, KvmControlFrame::Ack { capture: 6 }, &sink);
    assert!(matches!(events.try_recv(), Err(TryRecvError::Empty)));
    coord.dispatch_sidecar_control(
        KvmControlFrame::LocalScreenInfo {
            screen,
            accessibility_granted: true,
            listen_event_granted: true,
            post_event_granted: true,
        },
        &sink,
    );
    assert!(matches!(events.try_recv(), Ok(Outbound::ScreenChanged)));
    coord.dispatch_sidecar_control(enter(7), &sink);
    assert!(matches!(
        events.try_recv(),
        Ok(Outbound::Control(KvmControlFrame::ScreenEnter { .. }))
    ));
    coord.handle_remote_control(&peer, KvmControlFrame::Ack { capture: 6 }, &sink);
    assert!(matches!(events.try_recv(), Err(TryRecvError::Empty)));
    coord.handle_remote_control(&peer, KvmControlFrame::Ack { capture: 7 }, &sink);
    assert!(matches!(events.try_recv(), Ok(Outbound::Clipboard)));
    Ok(())
}
