use super::*;
use crate::services::peer_link::kvm_pointer::Point;
use std::sync::mpsc::{sync_channel, TryRecvError};

#[test]
fn entry_without_a_native_input_writer_keeps_control_local(
) -> Result<(), Box<dyn std::error::Error>> {
    let coord = Arc::new(KvmCoordinator::new());
    coord.daemon_running.store(true, Ordering::SeqCst);
    let sink: Weak<dyn KvmOutboundSink> =
        Weak::<crate::services::peer_link::PeerLinkService>::new();
    let peer = Arc::new(InputPeer::new("peer", 4, true));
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
    coord.handle_remote_control(&old, KvmControlFrame::ScreenLeave, &sink);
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
        Ok(SidecarIpcFrame::Control(KvmControlFrame::ScreenLeave))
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
