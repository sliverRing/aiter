use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

use quinn::Connection;
use tokio::sync::mpsc::{self, error::TryRecvError, UnboundedReceiver};
use tokio::task::JoinHandle;

use super::{connect, text_packet, wire_receipt, TestResult};
use crate::contracts::{
    PeerBeamItem, PeerBeamKind, PeerBeamSendRequest, PeerCapabilityScope, PeerLinkStatusSnapshot,
};
use crate::services::history::HistoryService;
use crate::services::peer_link::{
    session_loops::activate_trusted_session, transport::extract_peer_node_id, PeerLinkEventSink,
    PeerLinkService,
};
use crate::services::platform::secret_store::InMemorySecretStore;

struct BeamEvents(mpsc::UnboundedSender<String>);

impl PeerLinkEventSink for BeamEvents {
    fn on_beam_received(&self, item: PeerBeamItem) {
        let _ = self.0.send(item.id);
    }
    fn on_latency(&self, _: &str, _: u32) {}
    fn on_paired(&self, _: &str, _: PeerCapabilityScope) {}
    fn on_snapshot(&self, _: PeerLinkStatusSnapshot) {}
}

fn service(directory: &Path) -> TestResult<(Arc<PeerLinkService>, UnboundedReceiver<String>)> {
    let (sent, received) = mpsc::unbounded_channel();
    let service = PeerLinkService::new(
        directory,
        Arc::new(InMemorySecretStore::default()),
        HistoryService::new(directory.to_path_buf())?,
        Arc::new(BeamEvents(sent)),
    );
    service
        .identity
        .load_for_listener(service.secret_store.as_ref())?;
    Ok((service, received))
}

fn session(
    service: &Arc<PeerLinkService>,
    connection: &Connection,
    outbound: bool,
) -> TestResult<JoinHandle<()>> {
    let peer_id = extract_peer_node_id(connection).ok_or("Missing mTLS peer identity")?;
    Ok(tokio::spawn(activate_trusted_session(
        Arc::clone(service),
        peer_id,
        connection.clone(),
        None,
        outbound,
    )))
}

async fn send_manual_drops(
    sender: &Arc<PeerLinkService>,
    receiver: &PeerLinkService,
    events: &mut UnboundedReceiver<String>,
    source_dir: &Path,
) -> TestResult {
    let text = "手动发送第一行\n需要在收件箱确认第二行";
    let target = &receiver.identity.signer()?.node_id;
    sender
        .send_beam(PeerBeamSendRequest {
            target_node_id: target.clone(),
            text: Some(text.into()),
            file_path: None,
            from_clipboard: false,
            client_beam_id: None,
        })
        .await?;
    let items = receiver.snapshot().recent_beams;
    let [snippet] = items.as_slice() else {
        return Err("Expected exactly one pending text delivery after ACK".into());
    };
    assert_eq!(snippet.kind, PeerBeamKind::Text);
    assert_eq!(snippet.from_node_id, sender.identity.signer()?.node_id);
    assert!(snippet.pending_accept && snippet.saved_path.is_none());
    assert_eq!(snippet.text_content.as_deref(), Some(text));
    assert_eq!(events.recv().await.as_deref(), Some(snippet.id.as_str()));

    let bytes = b"\x00\xFF\x13";
    let filename = "临时空投附件.bin";
    let path = source_dir.join(filename);
    std::fs::write(&path, bytes)?;
    sender
        .send_beam(PeerBeamSendRequest {
            target_node_id: target.clone(),
            text: None,
            file_path: Some(path.to_str().ok_or("Non-UTF8 temporary path")?.into()),
            from_clipboard: false,
            client_beam_id: None,
        })
        .await?;
    let items = receiver.snapshot().recent_beams;
    let [file, previous] = items.as_slice() else {
        return Err("Expected exactly two pending deliveries after ACK".into());
    };
    assert_eq!(previous.id, snippet.id);
    assert_eq!(file.kind, PeerBeamKind::File);
    assert_eq!(file.title, filename);
    assert!(file.pending_accept && file.saved_path.is_none());
    assert_eq!(events.recv().await.as_deref(), Some(file.id.as_str()));
    let held = receiver
        .held_beams
        .lock()
        .map_err(|_| "Pending deliveries unavailable")?;
    assert_eq!(held.len(), 2);
    assert_eq!(
        held.get(&file.id)
            .and_then(crate::services::peer_link::beam::StoredBeam::test_bytes),
        Some(bytes.to_vec())
    );
    assert_eq!(
        held.get(&snippet.id)
            .and_then(crate::services::peer_link::beam::StoredBeam::test_bytes),
        Some(text.as_bytes().to_vec())
    );
    Ok(())
}

#[tokio::test]
async fn trusted_sessions_reject_auto_beams_and_queue_only_manual_drops() -> TestResult {
    tokio::time::timeout(Duration::from_secs(15), async {
        let mac_dir = tempfile::tempdir()?;
        let win_dir = tempfile::tempdir()?;
        let (mac, mut mac_events) = service(mac_dir.path())?;
        let (win, mut win_events) = service(win_dir.path())?;
        let mac_id = mac.identity.signer()?;
        let win_id = win.identity.signer()?;
        mac.trust_store.upsert_signed_grant(
            &win_id.node_id,
            "Windows",
            "windows",
            PeerCapabilityScope::DropOnly,
            None,
            None,
        )?;
        win.trust_store.upsert_signed_grant(
            &mac_id.node_id,
            "Mac",
            "macos",
            PeerCapabilityScope::OwnDevice,
            None,
            None,
        )?;
        let (mac_link, win_link) = connect(mac_id, win_id, Arc::default()).await?;
        assert!(mac.snapshot().recent_beams.is_empty());
        assert!(win.snapshot().recent_beams.is_empty());
        let mac_session = session(&mac, &mac_link.connection, true)?;
        let win_session = session(&win, &win_link.connection, false)?;

        // Invalid UTF-8 fails before this own-device receive path opens the OS clipboard.
        let mut invalid = text_packet("");
        invalid.payload = vec![0xff];
        assert_eq!(wire_receipt(&mac_link.connection, &invalid).await?, 0);
        assert!(win
            .clipboard_session(&mac_id.node_id, win_link.connection.stable_id())
            .is_some());
        assert!(win.snapshot().recent_beams.is_empty());

        send_manual_drops(&win, &mac, &mut mac_events, win_dir.path()).await?;
        let restricted = text_packet("仅空投设备无权自动写入");
        assert!(mac
            .clipboard_session(&win_id.node_id, mac_link.connection.stable_id())
            .is_none());
        assert_eq!(wire_receipt(&win_link.connection, &restricted).await?, 0);

        mac_link.connection.close(0_u32.into(), b"test complete");
        let (mac_closed, win_closed) = tokio::join!(mac_session, win_session);
        mac_closed?;
        win_closed?;
        assert_eq!(mac_events.try_recv(), Err(TryRecvError::Empty));
        assert_eq!(win_events.try_recv(), Err(TryRecvError::Empty));
        let mac_snapshot = mac.snapshot();
        let win_snapshot = win.snapshot();
        assert_eq!(mac_snapshot.recent_beams.len(), 2);
        assert!(mac_snapshot
            .recent_beams
            .iter()
            .all(|i| i.pending_accept && i.id != restricted.id));
        assert!(win_snapshot.recent_beams.is_empty());
        assert!(!mac_snapshot.kvm.daemon_running && !win_snapshot.kvm.daemon_running);
        TestResult::Ok(())
    })
    .await?
}
