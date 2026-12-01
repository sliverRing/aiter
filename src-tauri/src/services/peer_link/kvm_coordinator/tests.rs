use super::*;
use crate::services::peer_link::kvm_pointer::Point;
use std::sync::mpsc::{channel, sync_channel, Receiver, Sender, TryRecvError};

enum Outbound {
    Control(KvmControlFrame),
    Clipboard,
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
    fn on_screen_changed(&self) {}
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
fn screen_leave_keeps_the_same_wire_kind_for_both_versions() -> Result<(), serde_json::Error> {
    #[derive(serde::Deserialize, serde::Serialize)]
    #[serde(tag = "kind", rename_all = "kebab-case")]
    enum PreviousFrame {
        ScreenLeave,
    }
    let original = serde_json::to_value(PreviousFrame::ScreenLeave)?;
    assert_eq!(serde_json::to_value(leave(None))?, original);
    assert!(matches!(
        serde_json::from_value::<KvmControlFrame>(original)?,
        KvmControlFrame::ScreenLeave {
            returned_capture: None
        }
    ));
    let natural = serde_json::to_value(leave(Some(42)))?;
    assert_eq!(
        natural,
        serde_json::json!({"kind":"screen-leave","returned_capture":42})
    );
    assert!(matches!(
        serde_json::from_value::<PreviousFrame>(natural)?,
        PreviousFrame::ScreenLeave
    ));
    Ok(())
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
    let (writer, native) = sync_channel(8);
    *win.child_stdin.lock().map_err(|_| "stdin")? = Some(writer);
    win.daemon_running.store(true, Ordering::SeqCst);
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
    assert!(matches!(mac_events.try_recv(), Ok(Outbound::Clipboard)));
    win.handle_remote_control(&mac_peer, enter, &win_sink);
    assert!(matches!(
        native.try_recv(),
        Ok(SidecarIpcFrame::Control(
            KvmControlFrame::ScreenEnter { .. }
        ))
    ));
    assert!(matches!(win_events.try_recv(), Err(TryRecvError::Empty)));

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
        native.try_recv(),
        Ok(SidecarIpcFrame::Control(
            KvmControlFrame::ScreenLeave { .. }
        ))
    ));
    assert!(matches!(win_events.try_recv(), Ok(Outbound::Clipboard)));
    win.handle_remote_control(&mac_peer, leave(Some(17)), &win_sink);
    assert!(matches!(win_events.try_recv(), Err(TryRecvError::Empty)));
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
    let (writer, native) = sync_channel(8);
    *coord.child_stdin.lock().map_err(|_| "stdin")? = Some(writer);
    let receiving = || InputRole::Receiving {
        peer: current.clone(),
        capture: 12,
    };
    *coord.role.lock().map_err(|_| "role")? = receiving();
    coord.handle_remote_control(&previous, leave(Some(12)), &sink);
    coord.handle_remote_control(&current, leave(Some(11)), &sink);
    assert!(matches!(native.try_recv(), Err(TryRecvError::Empty)));
    coord.handle_remote_control(&current, leave(None), &sink);
    assert!(matches!(
        native.try_recv(),
        Ok(SidecarIpcFrame::Control(KvmControlFrame::ScreenLeave {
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
    assert!(matches!(native.try_recv(), Err(TryRecvError::Empty)));

    *coord.role.lock().map_err(|_| "role")? = InputRole::Sending {
        peer: current.clone(),
        capture: 12,
        name: "Mac".into(),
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
    assert!(matches!(native.try_recv(), Err(TryRecvError::Empty)));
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
    let (writer, frames) = sync_channel(8);
    *coord.child_stdin.lock().map_err(|_| "stdin")? = Some(writer);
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
    assert!(matches!(frames.try_recv(), Err(TryRecvError::Empty)));
    coord.handle_remote_datagram("peer", 6, point);
    assert!(
        matches!(frames.try_recv(),Ok(SidecarIpcFrame::Datagram{pointer,..}) if pointer==point)
    );
    current.revoke();
    coord.handle_remote_datagram("peer", 6, point);
    coord.peer_disconnected(&current);
    assert!(matches!(
        frames.try_recv(),
        Ok(SidecarIpcFrame::Control(KvmControlFrame::ScreenLeave {
            returned_capture: None
        }))
    ));
    assert!(matches!(
        frames.try_recv(),
        Ok(SidecarIpcFrame::Control(
            KvmControlFrame::ForceReleaseMaster
        ))
    ));
    assert!(matches!(frames.try_recv(), Err(TryRecvError::Empty)));
    Ok(())
}

#[test]
fn rejected_capture_restores_only_its_source() -> Result<(), Box<dyn std::error::Error>> {
    let coord = Arc::new(KvmCoordinator::new());
    let (writer, frames) = sync_channel(8);
    *coord.child_stdin.lock().map_err(|_| "stdin")? = Some(writer);
    let sink: Weak<dyn KvmOutboundSink> =
        Weak::<crate::services::peer_link::PeerLinkService>::new();
    let peer = Arc::new(InputPeer::new("peer", 1, true));
    *coord.role.lock().map_err(|_| "role")? = InputRole::Sending {
        peer: peer.clone(),
        capture: 12,
        name: "Laptop".into(),
    };
    coord.handle_remote_control(
        &peer,
        KvmControlFrame::CaptureRejected { capture: 11 },
        &sink,
    );
    assert!(matches!(frames.try_recv(), Err(TryRecvError::Empty)));
    assert!(coord.status().active_target_node_id.is_some());
    coord.handle_remote_control(
        &peer,
        KvmControlFrame::CaptureRejected { capture: 12 },
        &sink,
    );
    assert!(matches!(
        frames.try_recv(),
        Ok(SidecarIpcFrame::Control(KvmControlFrame::CaptureRejected {
            capture: 12
        }))
    ));
    assert!(coord.status().active_target_node_id.is_none());
    Ok(())
}
