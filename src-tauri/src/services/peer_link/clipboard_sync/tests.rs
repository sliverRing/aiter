use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Duration;

use quinn::{Connection, Endpoint};
use tokio::io::AsyncReadExt;

use super::super::beam::wire::{
    acknowledge, read_header, read_memory_parts, write_header, BeamHeader, BeamSource, PartFormat,
    WirePart,
};
use super::super::beam::{BeamWirePacket, CaptureResult, ClipBundle};
use super::super::identity::NodeIdentity;
use super::super::kvm_coordinator::InputPeer;
use super::super::tests::OnlyPeer;
use super::super::transport::{
    build_quic_client_config, build_quic_server_config, open_tagged_bi, STREAM_TAG_BEAM,
};
use super::ClipboardSync;
use crate::contracts::PeerBeamKind;
use crate::error::{AppError, ErrorCode};

mod session;

type TestResult<T = ()> = Result<T, Box<dyn std::error::Error>>;

fn text_packet(text: &str) -> BeamWirePacket {
    BeamWirePacket {
        id: "clipboard-fixture".into(),
        kind: PeerBeamKind::Text,
        title: "clipboard".into(),
        auto_clipboard: true,
        payload: text.as_bytes().to_vec(),
    }
}

#[derive(Default)]
struct MemoryClipboard(Mutex<String>);

impl MemoryClipboard {
    fn contents(&self) -> MutexGuard<'_, String> {
        self.0
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    fn apply(&self, bundle: &ClipBundle, writable: bool) -> Result<Option<u64>, AppError> {
        assert_eq!(bundle.kind(), PeerBeamKind::Text);
        if !writable {
            return Err(AppError::new(
                ErrorCode::ClipboardError,
                "Fixture clipboard busy",
            ));
        }
        *self.contents() = bundle.text.clone().unwrap_or_default();
        Ok(None)
    }
}

struct Peer {
    _endpoint: Endpoint,
    connection: Connection,
    sync: Arc<ClipboardSync>,
    grant: Arc<InputPeer>,
    clipboard: Arc<MemoryClipboard>,
}

impl Peer {
    fn new(
        endpoint: Endpoint,
        connection: Connection,
        peer_id: &str,
        clipboard: Arc<MemoryClipboard>,
    ) -> Self {
        let grant = Arc::new(InputPeer::new(peer_id, connection.stable_id(), true));
        Self {
            _endpoint: endpoint,
            connection,
            sync: Arc::default(),
            grant,
            clipboard,
        }
    }

    async fn send(&self) -> Result<(), AppError> {
        let clipboard = Arc::clone(&self.clipboard);
        self.sync
            .send(
                &self.connection,
                &self.grant,
                self.sync.departure(),
                move |_last_token| CaptureResult::Ready {
                    bundle: ClipBundle::text("clipboard-fixture", &clipboard.contents()),
                    token: None,
                },
            )
            .await
    }

    async fn receive_one(&self, writable: bool) -> TestResult<Result<(), AppError>> {
        let (mut ack, mut data) = self.connection.accept_bi().await?;
        assert_eq!(data.read_u8().await?, STREAM_TAG_BEAM);
        let departure = self.sync.last_departure();
        let header = read_header(&mut data).await?;
        let parts = read_memory_parts(&mut data, &header).await?;
        let bundle = ClipBundle::from_wire(&header, parts)?;
        let clipboard = Arc::clone(&self.clipboard);
        let applied = self
            .sync
            .receive(
                Arc::clone(&self.grant),
                data.id().index(),
                departure,
                bundle,
                move |bundle| clipboard.apply(bundle, writable),
            )
            .await;
        acknowledge(&mut ack, &mut data, applied.is_ok()).await;
        Ok(applied)
    }
}

async fn connect(
    local: &NodeIdentity,
    remote: &NodeIdentity,
    local_clipboard: Arc<MemoryClipboard>,
) -> TestResult<(Peer, Peer)> {
    let loopback = "127.0.0.1:0".parse()?;
    let server_config =
        build_quic_server_config(remote, Arc::new(OnlyPeer(local.node_id.clone())))?;
    let server = Endpoint::server(server_config, loopback)?;
    let client = Endpoint::client(loopback)?;
    let dial = client.connect_with(
        build_quic_client_config(local, Some(remote.node_id.clone()))?,
        server.local_addr()?,
        "peer.aiter.local",
    )?;
    let (outgoing, incoming) = tokio::join!(dial, async {
        let incoming = server.accept().await.ok_or("fixture endpoint closed")?;
        TestResult::Ok(incoming.await?)
    });
    Ok((
        Peer::new(client, outgoing?, &remote.node_id, local_clipboard),
        Peer::new(server, incoming?, &local.node_id, Arc::default()),
    ))
}

async fn transfer(from: &Peer, to: &Peer, writable: bool) -> TestResult {
    let (sent, received) = tokio::join!(from.send(), to.receive_one(writable));
    if writable {
        received??;
        sent?;
    } else {
        assert_eq!(
            received?.err().map(|e| e.code),
            Some(ErrorCode::ClipboardError)
        );
        assert_eq!(sent.err().map(|e| e.code), Some(ErrorCode::PeerLinkError));
    }
    Ok(())
}

async fn wire_receipt(connection: &Connection, packet: &BeamWirePacket) -> TestResult<u8> {
    let (mut frame, mut ack) = open_tagged_bi(connection, STREAM_TAG_BEAM).await?;
    let header = BeamHeader {
        id: packet.id.clone(),
        kind: packet.kind,
        title: packet.title.clone(),
        auto_clipboard: packet.auto_clipboard,
        source: BeamSource::Clipboard,
        parts: vec![WirePart {
            format: PartFormat::Text,
            len: packet.payload.len() as u64,
        }],
        resumable: false,
        digest: None,
        mime: None,
    };
    write_header(&mut frame, &header).await?;
    frame.write_all(&packet.payload).await?;
    frame.finish()?;
    Ok(ack.read_u8().await?)
}

#[tokio::test]
async fn clipboard_crosses_quic_both_ways_and_retries_on_the_right_peer() -> TestResult {
    tokio::time::timeout(Duration::from_secs(15), async {
        let mac_id = NodeIdentity::from_seed([11; 32])?;
        let win_id = NodeIdentity::from_seed([22; 32])?;
        let (mac, win) = connect(&mac_id, &win_id, Arc::default()).await?;
        *mac.clipboard.contents() = "从 Mac 复制\n到 Windows 粘贴".into();
        transfer(&mac, &win, true).await?;
        assert_eq!(&*win.clipboard.contents(), "从 Mac 复制\n到 Windows 粘贴");

        *win.clipboard.contents() = "Windows 的新内容，带回 Mac".into();
        transfer(&win, &mac, true).await?;
        assert_eq!(&*mac.clipboard.contents(), "Windows 的新内容，带回 Mac");

        let retry_text = "剪贴板恢复后原文重试";
        *mac.clipboard.contents() = retry_text.into();
        transfer(&mac, &win, false).await?;
        assert_eq!(&*win.clipboard.contents(), "Windows 的新内容，带回 Mac");
        win.send().await?;
        assert_eq!(&*mac.clipboard.contents(), retry_text);
        transfer(&mac, &win, true).await?;
        assert_eq!(&*win.clipboard.contents(), retry_text);
        // With no receiver waiting, this succeeds only if the confirmed text is skipped.
        mac.send().await?;

        let third_id = NodeIdentity::from_seed([33; 32])?;
        let (mac_to_third, third) = connect(&mac_id, &third_id, Arc::clone(&mac.clipboard)).await?;
        transfer(&mac_to_third, &third, true).await?;
        assert_eq!(&*third.clipboard.contents(), retry_text);
        TestResult::Ok(())
    })
    .await?
}

#[tokio::test]
async fn rejected_wire_receipt_is_zero() -> TestResult {
    tokio::time::timeout(Duration::from_secs(5), async {
        let (mac, win) = connect(
            &NodeIdentity::from_seed([41; 32])?,
            &NodeIdentity::from_seed([42; 32])?,
            Arc::default(),
        )
        .await?;
        let packet = text_packet("等待写入");
        let (ack, reception) = tokio::join!(
            wire_receipt(&mac.connection, &packet),
            win.receive_one(false)
        );
        assert!(reception?.is_err());
        assert_eq!(ack?, 0);
        assert!(win.clipboard.contents().is_empty());
        TestResult::Ok(())
    })
    .await?
}

#[tokio::test]
async fn superseded_stream_and_revoked_grant_do_not_change_the_clipboard() -> Result<(), AppError> {
    let sync = Arc::new(ClipboardSync::default());
    let grant = Arc::new(InputPeer::new("test-peer", 1, true));
    let clipboard = Arc::new(MemoryClipboard::default());
    let receive = |stream, departure, text: &str| {
        let clipboard = Arc::clone(&clipboard);
        sync.receive(
            Arc::clone(&grant),
            stream,
            departure,
            ClipBundle::text("clipboard-fixture", text),
            move |bundle| clipboard.apply(bundle, true),
        )
    };
    let opened = sync.last_departure();
    receive(2, opened, "已写入").await?;
    let stale = receive(1, opened, "过期的帧").await;
    assert_eq!(stale.err().map(|e| e.code), Some(ErrorCode::ClipboardError));
    let after_departure = sync.departure();
    let late = receive(3, opened, "离开前打开的流").await;
    assert_eq!(late.err().map(|e| e.code), Some(ErrorCode::ClipboardError));
    grant.revoke();
    let revoked = receive(4, after_departure, "权限已撤销").await;
    assert_eq!(
        revoked.err().map(|e| e.code),
        Some(ErrorCode::PeerAuthFailed)
    );
    assert_eq!(&*clipboard.contents(), "已写入");
    Ok(())
}

#[tokio::test]
async fn changing_capture_options_invalidates_skipped_token_and_pending_stream() {
    let sync = Arc::new(ClipboardSync::default());
    let departure = sync.departure();
    sync.state().last_token = Some(42);
    sync.invalidate_preferences();
    assert!(sync.state().last_token.is_none());
    let grant = Arc::new(InputPeer::new("peer", 1, true));
    let result = sync
        .receive(grant, 1, departure, ClipBundle::text("id", "stale"), |_| {
            Ok(Some(1))
        })
        .await;
    assert!(result.is_err());
    assert!(sync.state().last_token.is_none());
}
