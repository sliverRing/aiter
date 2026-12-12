use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr, SocketAddrV4, SocketAddrV6};
use std::sync::Arc;
use std::time::Duration;

use quinn::crypto::rustls::{QuicClientConfig, QuicServerConfig};
use quinn::{
    ClientConfig, Connection, ConnectionError, Endpoint, EndpointConfig, RecvStream, SendStream,
    ServerConfig, TransportConfig, TransportErrorCode,
};
use rustls::crypto::ring as rustls_ring;
use rustls::pki_types::CertificateDer;
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use socket2::{Domain, Protocol, Socket, Type};
use tokio::io::{AsyncReadExt, AsyncWriteExt};

use crate::error::{AppError, ErrorCode};

use super::identity::{
    extract_node_id_from_cert, NodeIdentity, PeerAdmissionGate, PeerClientCertVerifier,
    PeerServerCertVerifier,
};
use super::link_health::CLOSE_DUPLICATE;

pub const DEFAULT_QUIC_PORT: u16 = 47501;

pub const STREAM_TAG_PAIRING: u8 = 0x01;
pub const STREAM_TAG_PRESENCE: u8 = 0x02;
pub const STREAM_TAG_BEAM: u8 = 0x03;
pub const STREAM_TAG_KVM_CTRL: u8 = 0x04;
pub const STREAM_TAG_PING: u8 = 0x05;

const MAX_WIRE_FRAME_BYTES: usize = 60 * 1024 * 1024;
// v2 requires tagged KVM control payloads on the reliable input stream.
const ALPN_AITER_LINK: &[u8] = b"aiter-link/2";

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

/// Idle timeout: QUIC keep-alive (2s) keeps healthy links open; a dead peer is detected in ~8s.
const IDLE_TIMEOUT: Duration = Duration::from_secs(8);
const KEEP_ALIVE: Duration = Duration::from_secs(2);
/// Handshake RTT guess for private/mesh addresses (WAN default is 333ms → ~1s per lost packet).
const LAN_INITIAL_RTT: Duration = Duration::from_millis(50);
/// Server side cannot know the route before the first packet; use a middle ground.
const SERVER_INITIAL_RTT: Duration = Duration::from_millis(100);
const DIAL_TIMEOUT: Duration = Duration::from_millis(2500);
const DIAL_STAGGER: Duration = Duration::from_millis(150);

fn build_transport_config(initial_rtt: Option<Duration>) -> Arc<TransportConfig> {
    let mut cfg = TransportConfig::default();
    if let Ok(idle) = IDLE_TIMEOUT.try_into() {
        cfg.max_idle_timeout(Some(idle));
    }
    cfg.keep_alive_interval(Some(KEEP_ALIVE));
    if let Some(rtt) = initial_rtt {
        cfg.initial_rtt(rtt);
    }
    cfg.datagram_receive_buffer_size(Some(262_144));
    cfg.datagram_send_buffer_size(262_144);
    Arc::new(cfg)
}

/// Private, CGNAT/mesh, link-local and ULA addresses are treated as low-latency routes.
pub fn is_private_route(ip: IpAddr) -> bool {
    match canonical_ip(ip) {
        IpAddr::V4(v4) => {
            let o = v4.octets();
            v4.is_private()
                || v4.is_link_local()
                || v4.is_loopback()
                || (o[0] == 100 && (64..=127).contains(&o[1]))
        }
        IpAddr::V6(v6) => {
            let first = v6.segments()[0];
            v6.is_loopback() || (first & 0xfe00) == 0xfc00 || (first & 0xffc0) == 0xfe80
        }
    }
}

/// Unmaps `::ffff:a.b.c.d` (dual-stack endpoints report IPv4 peers that way).
pub fn canonical_ip(ip: IpAddr) -> IpAddr {
    ip.to_canonical()
}

/// Remote address of a connection with IPv4-mapped addresses unmapped.
pub fn canonical_remote(conn: &Connection) -> SocketAddr {
    let addr = conn.remote_address();
    SocketAddr::new(canonical_ip(addr.ip()), addr.port())
}

fn build_server_tls_config(
    identity: &NodeIdentity,
    gate: Arc<dyn PeerAdmissionGate>,
) -> Result<rustls::ServerConfig, AppError> {
    let provider = Arc::new(rustls_ring::default_provider());
    let verifier = Arc::new(PeerClientCertVerifier::new(gate));
    rustls::ServerConfig::builder_with_provider(provider)
        .with_safe_default_protocol_versions()
        .map_err(|e| AppError::new(ErrorCode::PeerLinkError, e.to_string()))?
        .with_client_cert_verifier(verifier)
        .with_single_cert(
            vec![identity.cert_der.clone()],
            identity.clone_private_key_der(),
        )
        .map_err(|e| AppError::new(ErrorCode::PeerLinkError, e.to_string()))
}

pub fn build_quic_server_config(
    identity: &NodeIdentity,
    gate: Arc<dyn PeerAdmissionGate>,
) -> Result<ServerConfig, AppError> {
    let mut tls = build_server_tls_config(identity, gate)?;
    tls.alpn_protocols = vec![ALPN_AITER_LINK.to_vec()];

    let quic_tls = QuicServerConfig::try_from(tls)
        .map_err(|e| AppError::new(ErrorCode::PeerLinkError, e.to_string()))?;
    let mut server_cfg = ServerConfig::with_crypto(Arc::new(quic_tls));
    server_cfg.transport_config(build_transport_config(Some(SERVER_INITIAL_RTT)));
    Ok(server_cfg)
}

fn build_client_tls_config(
    identity: &NodeIdentity,
    expected_node_id: Option<String>,
) -> Result<rustls::ClientConfig, AppError> {
    let provider = Arc::new(rustls_ring::default_provider());
    let verifier = Arc::new(PeerServerCertVerifier::new(expected_node_id));
    rustls::ClientConfig::builder_with_provider(provider)
        .with_safe_default_protocol_versions()
        .map_err(|e| AppError::new(ErrorCode::PeerLinkError, e.to_string()))?
        .dangerous()
        .with_custom_certificate_verifier(verifier)
        .with_client_auth_cert(
            vec![identity.cert_der.clone()],
            identity.clone_private_key_der(),
        )
        .map_err(|e| AppError::new(ErrorCode::PeerLinkError, e.to_string()))
}

pub fn build_quic_client_config(
    identity: &NodeIdentity,
    expected_node_id: Option<String>,
) -> Result<ClientConfig, AppError> {
    let mut tls = build_client_tls_config(identity, expected_node_id)?;
    tls.alpn_protocols = vec![ALPN_AITER_LINK.to_vec()];

    let quic_tls = QuicClientConfig::try_from(tls)
        .map_err(|e| AppError::new(ErrorCode::PeerLinkError, e.to_string()))?;
    let mut client_cfg = ClientConfig::new(Arc::new(quic_tls));
    client_cfg.transport_config(build_transport_config(None));
    Ok(client_cfg)
}

/// Binds dual-stack `[::]` (`set_only_v6(false)`) first so both IPv4 and IPv6 peers work
/// on macOS and Windows; falls back to IPv4-only `0.0.0.0` when IPv6 is unavailable.
pub fn bind_quic_endpoint(server_cfg: &ServerConfig) -> Result<(Endpoint, u16), AppError> {
    let mut last_err = String::from("no candidate");
    for port in [DEFAULT_QUIC_PORT, 0] {
        let v6_addr = SocketAddr::V6(SocketAddrV6::new(Ipv6Addr::UNSPECIFIED, port, 0, 0));
        match bind_dual_stack_endpoint(server_cfg, v6_addr) {
            Ok((endpoint, bound_port)) => return Ok((endpoint, bound_port)),
            Err(err) => last_err = err,
        }
    }
    let candidates = [
        SocketAddr::V4(SocketAddrV4::new(Ipv4Addr::UNSPECIFIED, DEFAULT_QUIC_PORT)),
        SocketAddr::V4(SocketAddrV4::new(Ipv4Addr::UNSPECIFIED, 0)),
    ];
    for addr in candidates {
        match Endpoint::server(server_cfg.clone(), addr) {
            Ok(endpoint) => {
                let port = endpoint
                    .local_addr()
                    .map_err(|e| AppError::new(ErrorCode::PeerLinkError, e.to_string()))?
                    .port();
                return Ok((endpoint, port));
            }
            Err(e) => last_err = e.to_string(),
        }
    }
    Err(AppError::new(
        ErrorCode::PeerLinkError,
        format!("QUIC bind failed: {last_err}"),
    ))
}

fn bind_dual_stack_endpoint(
    server_cfg: &ServerConfig,
    addr: SocketAddr,
) -> Result<(Endpoint, u16), String> {
    let sock =
        Socket::new(Domain::IPV6, Type::DGRAM, Some(Protocol::UDP)).map_err(|e| e.to_string())?;
    sock.set_only_v6(false).map_err(|e| e.to_string())?;
    sock.set_nonblocking(true).map_err(|e| e.to_string())?;
    sock.bind(&addr.into()).map_err(|e| e.to_string())?;
    let std_sock: std::net::UdpSocket = sock.into();
    let endpoint = Endpoint::new(
        EndpointConfig::default(),
        Some(server_cfg.clone()),
        std_sock,
        quinn::default_runtime().ok_or_else(|| "QUIC runtime unavailable".to_string())?,
    )
    .map_err(|e| e.to_string())?;
    let port = endpoint.local_addr().map_err(|e| e.to_string())?.port();
    Ok((endpoint, port))
}

/// Converts IPv4 dial targets to `::ffff:a.b.c.d` when the local endpoint is dual-stack IPv6.
pub fn normalize_dial_addr(endpoint: &Endpoint, addr: SocketAddr) -> SocketAddr {
    let is_v6_ep = endpoint.local_addr().is_ok_and(|a| a.is_ipv6());
    match (is_v6_ep, addr) {
        (true, SocketAddr::V4(v4)) => {
            SocketAddr::V6(SocketAddrV6::new(v4.ip().to_ipv6_mapped(), v4.port(), 0, 0))
        }
        (false, SocketAddr::V6(v6)) => match v6.ip().to_ipv4_mapped() {
            Some(v4) => SocketAddr::V4(std::net::SocketAddrV4::new(v4, v6.port())),
            None => addr,
        },
        _ => addr,
    }
}

fn client_config_for(base: &ClientConfig, addr: SocketAddr) -> ClientConfig {
    let mut cfg = base.clone();
    let initial_rtt = is_private_route(addr.ip()).then_some(LAN_INITIAL_RTT);
    cfg.transport_config(build_transport_config(initial_rtt));
    cfg
}

pub fn extract_peer_node_id(conn: &Connection) -> Option<String> {
    let identity_any = conn.peer_identity()?;
    let certs = identity_any
        .downcast::<Vec<CertificateDer<'static>>>()
        .ok()?;
    let leaf = certs.first()?;
    extract_node_id_from_cert(leaf)
}

fn is_incompatible_protocol(err: &ConnectionError) -> bool {
    let no_application_protocol =
        TransportErrorCode::crypto(u8::from(rustls::AlertDescription::NoApplicationProtocol));
    match err {
        ConnectionError::TransportError(err) => err.code == no_application_protocol,
        ConnectionError::ConnectionClosed(err) => err.error_code == no_application_protocol,
        _ => false,
    }
}

pub async fn dial_first_reachable(
    endpoint: &Endpoint,
    client_cfg: ClientConfig,
    addrs: &[SocketAddr],
) -> Result<Connection, AppError> {
    enum DialFailure {
        Offline(String),
        ProtocolMismatch,
    }

    if addrs.is_empty() {
        return Err(AppError::new(
            ErrorCode::InvalidInput,
            "No target peer address available",
        ));
    }
    // Happy-eyeballs style race: start each address 150ms after the previous one.
    let mut race = tokio::task::JoinSet::new();
    for (index, addr) in addrs.iter().copied().enumerate() {
        let delay = DIAL_STAGGER * u32::try_from(index).unwrap_or(u32::MAX);
        let cfg = client_config_for(&client_cfg, addr);
        let ep = endpoint.clone();
        let target_addr = normalize_dial_addr(&ep, addr);
        race.spawn(async move {
            tokio::time::sleep(delay).await;
            let connecting = ep
                .connect_with(cfg, target_addr, "peer.aiter.local")
                .map_err(|e| DialFailure::Offline(e.to_string()))?;
            match tokio::time::timeout(DIAL_TIMEOUT, connecting).await {
                Ok(Ok(conn)) => Ok(conn),
                Ok(Err(e)) if is_incompatible_protocol(&e) => Err(DialFailure::ProtocolMismatch),
                Ok(Err(e)) => Err(DialFailure::Offline(e.to_string())),
                Err(_) => Err(DialFailure::Offline(format!("Connect timeout to {addr}"))),
            }
        });
    }
    let mut last_err = String::from("Unreachable");
    let mut protocol_mismatch = false;
    while let Some(joined) = race.join_next().await {
        match joined {
            Ok(Ok(conn)) => {
                race.abort_all();
                // Close any racer that finished in the same instant so the peer keeps one link.
                while let Some(extra) = race.join_next().await {
                    if let Ok(Ok(extra)) = extra {
                        extra.close(CLOSE_DUPLICATE.into(), b"duplicate");
                    }
                }
                return Ok(conn);
            }
            Ok(Err(DialFailure::ProtocolMismatch)) => protocol_mismatch = true,
            Ok(Err(DialFailure::Offline(e))) => last_err = e,
            Err(e) => last_err = e.to_string(),
        }
    }
    if protocol_mismatch {
        return Err(AppError::with_param(
            ErrorCode::PeerLinkError,
            "Peer Link protocol version mismatch",
            "reason",
            "peerProtocol",
        ));
    }
    Err(AppError::with_param(
        ErrorCode::PeerLinkError,
        format!("Failed to connect to peer: {last_err}"),
        "reason",
        "peerOffline",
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

pub(super) async fn write_frame_bytes(send: &mut SendStream, bytes: &[u8]) -> Result<(), AppError> {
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

pub(super) async fn read_frame_bytes(
    recv: &mut RecvStream,
    limit: usize,
) -> Result<Vec<u8>, AppError> {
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

#[cfg(test)]
mod tests {
    use super::*;
    use crate::services::peer_link::identity::{NodeIdentity, PeerAdmissionGate};

    #[derive(Debug)]
    struct AllowAny;
    impl PeerAdmissionGate for AllowAny {
        fn is_peer_admitted(&self, _: &str) -> bool {
            true
        }
    }

    #[test]
    fn private_route_classifies_lan_mesh_and_mapped_ipv4() -> Result<(), Box<dyn std::error::Error>>
    {
        assert!(is_private_route("192.168.1.5".parse()?));
        assert!(is_private_route("10.0.0.1".parse()?));
        assert!(is_private_route("100.81.2.4".parse()?));
        assert!(is_private_route("127.0.0.1".parse()?));
        assert!(is_private_route("::ffff:192.168.1.5".parse()?));
        assert!(is_private_route("fd00::1".parse()?));
        assert!(!is_private_route("8.8.8.8".parse()?));
        assert!(!is_private_route("2001:4860:4860::8888".parse()?));
        assert_eq!(
            canonical_ip("::ffff:10.0.0.2".parse()?),
            IpAddr::V4(Ipv4Addr::new(10, 0, 0, 2))
        );
        Ok(())
    }

    #[tokio::test]
    async fn mixed_peer_protocols_fail_during_the_handshake(
    ) -> Result<(), Box<dyn std::error::Error>> {
        let client_identity = NodeIdentity::from_seed([53; 32])?;
        let server_identity = NodeIdentity::from_seed([54; 32])?;
        let mut old_client_tls =
            build_client_tls_config(&client_identity, Some(server_identity.node_id.clone()))?;
        old_client_tls.alpn_protocols = vec![b"aiter-link/1".to_vec()];
        let old_client = ClientConfig::new(Arc::new(QuicClientConfig::try_from(old_client_tls)?));

        let mut old_server_tls = build_server_tls_config(&server_identity, Arc::new(AllowAny))?;
        old_server_tls.alpn_protocols = vec![b"aiter-link/1".to_vec()];
        let old_server =
            ServerConfig::with_crypto(Arc::new(QuicServerConfig::try_from(old_server_tls)?));

        let current_client =
            build_quic_client_config(&client_identity, Some(server_identity.node_id.clone()))?;
        let current_server = build_quic_server_config(&server_identity, Arc::new(AllowAny))?;

        for (server_cfg, client_cfg) in [(old_server, current_client), (current_server, old_client)]
        {
            let server = Endpoint::server(server_cfg, "127.0.0.1:0".parse()?)?;
            let client = Endpoint::client("127.0.0.1:0".parse()?)?;
            let addrs = [server.local_addr()?];
            let (dial, accept) = tokio::time::timeout(Duration::from_secs(5), async {
                tokio::join!(dial_first_reachable(&client, client_cfg, &addrs), async {
                    if let Some(incoming) = server.accept().await {
                        Some(incoming.await)
                    } else {
                        None
                    }
                })
            })
            .await?;
            assert_eq!(
                dial.err().and_then(|err| err.params),
                Some(vec![("reason".to_owned(), "peerProtocol".to_owned())])
            );
            assert!(matches!(accept, Some(Err(_))));
        }
        Ok(())
    }

    #[tokio::test]
    async fn dial_first_reachable_staggers_and_picks_live_address(
    ) -> Result<(), Box<dyn std::error::Error>> {
        let a = NodeIdentity::from_seed([51; 32])?;
        let b = NodeIdentity::from_seed([52; 32])?;
        let server_cfg = build_quic_server_config(&b, Arc::new(AllowAny))?;
        let server = Endpoint::server(server_cfg, "127.0.0.1:0".parse()?)?;
        let server_addr = server.local_addr()?;
        let accept_task = tokio::spawn(async move {
            if let Some(inc) = server.accept().await {
                let _ = inc.await;
            }
        });

        let dead_sock = std::net::UdpSocket::bind("127.0.0.1:0")?;
        let dead_addr = dead_sock.local_addr()?;
        drop(dead_sock);

        let client = Endpoint::client("127.0.0.1:0".parse()?)?;
        let client_cfg = build_quic_client_config(&a, Some(b.node_id.clone()))?;
        let started = std::time::Instant::now();
        let conn = dial_first_reachable(&client, client_cfg, &[dead_addr, server_addr]).await?;
        assert!(
            started.elapsed() < Duration::from_millis(1800),
            "second address should win via 150ms stagger without waiting 2.5s timeout"
        );
        assert_eq!(extract_peer_node_id(&conn), Some(b.node_id));
        conn.close(0_u32.into(), b"done");
        let _ = accept_task.await;
        Ok(())
    }
}
