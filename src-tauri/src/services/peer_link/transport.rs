use std::net::{Ipv4Addr, SocketAddr, SocketAddrV4};
use std::sync::Arc;
use std::time::Duration;

use quinn::crypto::rustls::{QuicClientConfig, QuicServerConfig};
use quinn::{
    ClientConfig, Connection, Endpoint, RecvStream, SendStream, ServerConfig, TransportConfig,
};
use rustls::crypto::ring as rustls_ring;
use rustls::pki_types::CertificateDer;
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use tokio::io::{AsyncReadExt, AsyncWriteExt};

use crate::error::{AppError, ErrorCode};

use super::beam::{BeamWirePacket, MAX_CLIPBOARD_BYTES};
use super::identity::{
    extract_node_id_from_cert, NodeIdentity, PeerAdmissionGate, PeerClientCertVerifier,
    PeerServerCertVerifier, ALPN_AITER_LINK,
};

pub const DEFAULT_QUIC_PORT: u16 = 47501;

pub const STREAM_TAG_PAIRING: u8 = 0x01;
pub const STREAM_TAG_PRESENCE: u8 = 0x02;
pub const STREAM_TAG_BEAM: u8 = 0x03;
pub const STREAM_TAG_KVM_CTRL: u8 = 0x04;
pub const STREAM_TAG_PING: u8 = 0x05;

const MAX_WIRE_FRAME_BYTES: usize = 60 * 1024 * 1024;
// The existing Beam wire format encodes a byte as up to three digits and a comma.
const MAX_BEAM_FRAME_BYTES: usize = 4 * MAX_CLIPBOARD_BYTES + 4096;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PresenceHelloWire {
    pub node_id: String,
    pub display_name: String,
    pub platform: String,
    #[serde(default)]
    pub screen_width: u32,
    #[serde(default)]
    pub screen_height: u32,
}

fn build_transport_config() -> Arc<TransportConfig> {
    let mut cfg = TransportConfig::default();
    if let Ok(idle) = Duration::from_secs(12).try_into() {
        cfg.max_idle_timeout(Some(idle));
    }
    cfg.keep_alive_interval(Some(Duration::from_secs(3)));
    cfg.datagram_receive_buffer_size(Some(262_144));
    cfg.datagram_send_buffer_size(262_144);
    Arc::new(cfg)
}

pub fn build_quic_server_config(
    identity: &NodeIdentity,
    gate: Arc<dyn PeerAdmissionGate>,
) -> Result<ServerConfig, AppError> {
    let provider = Arc::new(rustls_ring::default_provider());
    let verifier = Arc::new(PeerClientCertVerifier::new(gate));
    let mut tls = rustls::ServerConfig::builder_with_provider(provider)
        .with_safe_default_protocol_versions()
        .map_err(|e| AppError::new(ErrorCode::PeerLinkError, e.to_string()))?
        .with_client_cert_verifier(verifier)
        .with_single_cert(
            vec![identity.cert_der.clone()],
            identity.clone_private_key_der(),
        )
        .map_err(|e| AppError::new(ErrorCode::PeerLinkError, e.to_string()))?;
    tls.alpn_protocols = vec![ALPN_AITER_LINK.to_vec()];

    let quic_tls = QuicServerConfig::try_from(tls)
        .map_err(|e| AppError::new(ErrorCode::PeerLinkError, e.to_string()))?;
    let mut server_cfg = ServerConfig::with_crypto(Arc::new(quic_tls));
    server_cfg.transport_config(build_transport_config());
    Ok(server_cfg)
}

pub fn build_quic_client_config(
    identity: &NodeIdentity,
    expected_node_id: Option<String>,
) -> Result<ClientConfig, AppError> {
    let provider = Arc::new(rustls_ring::default_provider());
    let verifier = Arc::new(PeerServerCertVerifier::new(expected_node_id));
    let mut tls = rustls::ClientConfig::builder_with_provider(provider)
        .with_safe_default_protocol_versions()
        .map_err(|e| AppError::new(ErrorCode::PeerLinkError, e.to_string()))?
        .dangerous()
        .with_custom_certificate_verifier(verifier)
        .with_client_auth_cert(
            vec![identity.cert_der.clone()],
            identity.clone_private_key_der(),
        )
        .map_err(|e| AppError::new(ErrorCode::PeerLinkError, e.to_string()))?;
    tls.alpn_protocols = vec![ALPN_AITER_LINK.to_vec()];

    let quic_tls = QuicClientConfig::try_from(tls)
        .map_err(|e| AppError::new(ErrorCode::PeerLinkError, e.to_string()))?;
    let mut client_cfg = ClientConfig::new(Arc::new(quic_tls));
    client_cfg.transport_config(build_transport_config());
    Ok(client_cfg)
}

pub fn bind_quic_endpoint(server_cfg: ServerConfig) -> Result<(Endpoint, u16), AppError> {
    let preferred = SocketAddr::V4(SocketAddrV4::new(Ipv4Addr::UNSPECIFIED, DEFAULT_QUIC_PORT));
    let endpoint = Endpoint::server(server_cfg.clone(), preferred)
        .or_else(|_| {
            let fallback = SocketAddr::V4(SocketAddrV4::new(Ipv4Addr::UNSPECIFIED, 0));
            Endpoint::server(server_cfg, fallback)
        })
        .map_err(|e| AppError::new(ErrorCode::PeerLinkError, format!("QUIC bind failed: {e}")))?;

    let port = endpoint
        .local_addr()
        .map_err(|e| AppError::new(ErrorCode::PeerLinkError, e.to_string()))?
        .port();
    Ok((endpoint, port))
}

pub fn extract_peer_node_id(conn: &Connection) -> Option<String> {
    let identity_any = conn.peer_identity()?;
    let certs = identity_any
        .downcast::<Vec<CertificateDer<'static>>>()
        .ok()?;
    let leaf = certs.first()?;
    extract_node_id_from_cert(leaf)
}

pub async fn dial_first_reachable(
    endpoint: &Endpoint,
    client_cfg: ClientConfig,
    addrs: &[SocketAddr],
) -> Result<Connection, AppError> {
    if addrs.is_empty() {
        return Err(AppError::new(
            ErrorCode::InvalidInput,
            "No target peer address available",
        ));
    }
    let mut last_err = String::from("Unreachable");
    for addr in addrs {
        match endpoint.connect_with(client_cfg.clone(), *addr, "peer.aiter.local") {
            Ok(connecting) => {
                match tokio::time::timeout(Duration::from_millis(2500), connecting).await {
                    Ok(Ok(conn)) => return Ok(conn),
                    Ok(Err(e)) => last_err = e.to_string(),
                    Err(_) => last_err = format!("Connect timeout to {addr}"),
                }
            }
            Err(e) => last_err = e.to_string(),
        }
    }
    Err(AppError::new(
        ErrorCode::PeerLinkError,
        format!("Failed to connect to peer: {last_err}"),
    ))
}

pub async fn open_tagged_bi(
    conn: &Connection,
    tag: u8,
) -> Result<(SendStream, RecvStream), AppError> {
    let (mut send, recv) = conn
        .open_bi()
        .await
        .map_err(|e| AppError::new(ErrorCode::PeerLinkError, e.to_string()))?;
    send.write_u8(tag)
        .await
        .map_err(|e| AppError::new(ErrorCode::PeerLinkError, e.to_string()))?;
    Ok((send, recv))
}

pub async fn open_tagged_uni(conn: &Connection, tag: u8) -> Result<SendStream, AppError> {
    let mut send = conn
        .open_uni()
        .await
        .map_err(|e| AppError::new(ErrorCode::PeerLinkError, e.to_string()))?;
    send.write_u8(tag)
        .await
        .map_err(|e| AppError::new(ErrorCode::PeerLinkError, e.to_string()))?;
    Ok(send)
}

pub async fn write_json_frame<T: Serialize>(
    send: &mut SendStream,
    msg: &T,
) -> Result<(), AppError> {
    let bytes = serde_json::to_vec(msg)
        .map_err(|e| AppError::new(ErrorCode::PeerLinkError, e.to_string()))?;
    write_frame_bytes(send, &bytes).await
}

async fn write_frame_bytes(send: &mut SendStream, bytes: &[u8]) -> Result<(), AppError> {
    let len = u32::try_from(bytes.len())
        .map_err(|_| AppError::new(ErrorCode::InvalidInput, "Wire frame too large"))?;
    send.write_all(&len.to_le_bytes())
        .await
        .map_err(|e| AppError::new(ErrorCode::PeerLinkError, e.to_string()))?;
    send.write_all(bytes)
        .await
        .map_err(|e| AppError::new(ErrorCode::PeerLinkError, e.to_string()))?;
    Ok(())
}

pub async fn read_json_frame<T: DeserializeOwned>(recv: &mut RecvStream) -> Result<T, AppError> {
    let bytes = read_frame_bytes(recv, MAX_WIRE_FRAME_BYTES).await?;
    serde_json::from_slice(&bytes)
        .map_err(|e| AppError::new(ErrorCode::PeerLinkError, e.to_string()))
}

async fn read_frame_bytes(recv: &mut RecvStream, limit: usize) -> Result<Vec<u8>, AppError> {
    let mut len_buf = [0_u8; 4];
    recv.read_exact(&mut len_buf)
        .await
        .map_err(|e| AppError::new(ErrorCode::PeerLinkError, e.to_string()))?;
    let wire_len = u32::from_le_bytes(len_buf);
    let len = usize::try_from(wire_len).unwrap_or(0);
    if len == 0 || len > limit {
        return Err(AppError::new(
            ErrorCode::PeerLinkError,
            "Invalid wire frame size",
        ));
    }
    // A declared length alone must not reserve an entire clipboard image.
    let mut buf = Vec::with_capacity(len.min(64 * 1024));
    let received = recv
        .take(u64::from(wire_len))
        .read_to_end(&mut buf)
        .await
        .map_err(|e| AppError::new(ErrorCode::PeerLinkError, e.to_string()))?;
    if received != len {
        return Err(AppError::new(
            ErrorCode::PeerLinkError,
            "Incomplete wire frame",
        ));
    }
    Ok(buf)
}

pub(super) async fn read_beam(recv: &mut RecvStream) -> Result<BeamWirePacket, AppError> {
    let bytes = read_frame_bytes(recv, MAX_BEAM_FRAME_BYTES).await?;
    tokio::task::spawn_blocking(move || serde_json::from_slice(&bytes))
        .await
        .map_err(|e| AppError::new(ErrorCode::InternalError, e.to_string()))?
        .map_err(|e| AppError::new(ErrorCode::PeerLinkError, e.to_string()))
}

pub(super) async fn deliver_beam(
    conn: &Connection,
    packet: BeamWirePacket,
) -> Result<(), AppError> {
    let (mut send, mut recv) = open_tagged_bi(conn, STREAM_TAG_BEAM).await?;
    let bytes = tokio::task::spawn_blocking(move || serde_json::to_vec(&packet))
        .await
        .map_err(|e| AppError::new(ErrorCode::InternalError, e.to_string()))?
        .map_err(|e| AppError::new(ErrorCode::PeerLinkError, e.to_string()))?;
    write_frame_bytes(&mut send, &bytes).await?;
    drop(bytes);
    send.finish()
        .map_err(|e| AppError::new(ErrorCode::PeerLinkError, e.to_string()))?;
    match tokio::time::timeout(Duration::from_secs(5), recv.read_u8()).await {
        Ok(Ok(1)) => Ok(()),
        Ok(_) => Err(AppError::new(
            ErrorCode::PeerLinkError,
            "Beam delivery was not acknowledged",
        )),
        Err(_) => Err(AppError::new(
            ErrorCode::Timeout,
            "Beam acknowledgement timed out",
        )),
    }
}

pub(super) async fn acknowledge_beam(send: &mut SendStream, delivered: bool) {
    let _ = send.write_u8(u8::from(delivered)).await;
    let _ = send.finish();
}
