use std::collections::HashMap;
use std::net::{IpAddr, Ipv4Addr, SocketAddr, SocketAddrV4};
use std::sync::{Arc, RwLock};
use std::time::Duration;

use chrono::Utc;
use if_addrs::{get_if_addrs, IfAddr};
use serde::{Deserialize, Serialize};
use tokio::net::UdpSocket;
use tokio::sync::watch;

use crate::contracts::{DiscoveredPeer, PeerRouteKind};

use super::identity::{format_short_node_id, verify_node_signature, NodeIdentity};

pub const DISCOVERY_UDP_PORT: u16 = 47500;
const MULTICAST_V4: Ipv4Addr = Ipv4Addr::new(239, 255, 75, 1);
const STALE_PEER_MS: i64 = 15_000;

#[derive(Debug, Clone)]
pub struct LocalInterfaceV4 {
    pub ip: Ipv4Addr,
    pub broadcast: Ipv4Addr,
    pub route_kind: PeerRouteKind,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SignedDiscoveryBeacon {
    magic: String,
    node_id: String,
    display_name: String,
    platform: String,
    quic_port: u16,
    timestamp_sec: i64,
    signature: String,
}

pub fn enumerate_local_ipv4s() -> Vec<LocalInterfaceV4> {
    let Ok(ifaces) = get_if_addrs() else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for iface in ifaces {
        if iface.is_loopback() {
            continue;
        }
        let IfAddr::V4(v4) = iface.addr else {
            continue;
        };
        let ip = v4.ip;
        if ip.is_loopback() || ip.is_unspecified() {
            continue;
        }
        let octets = ip.octets();
        // Skip IANA 198.18.0.0/15 benchmark range used by Clash/Surge/Mihomo fake-IP TUN adapters.
        if octets[0] == 198 && (octets[1] == 18 || octets[1] == 19) {
            continue;
        }
        let is_cgnat_mesh = octets[0] == 100 && (64..=127).contains(&octets[1]);
        let is_link_local = octets[0] == 169 && octets[1] == 254;
        if is_link_local {
            continue;
        }
        let route_kind = if is_cgnat_mesh {
            PeerRouteKind::VirtualMesh
        } else {
            PeerRouteKind::LanDirect
        };
        let mask_u32 = u32::from(v4.netmask);
        let ip_u32 = u32::from(ip);
        let bcast = v4.broadcast.unwrap_or_else(|| {
            if mask_u32 != 0 && mask_u32 != u32::MAX {
                Ipv4Addr::from(ip_u32 | !mask_u32)
            } else {
                Ipv4Addr::BROADCAST
            }
        });
        if !out.iter().any(|item: &LocalInterfaceV4| item.ip == ip) {
            out.push(LocalInterfaceV4 {
                ip,
                broadcast: bcast,
                route_kind,
            });
        }
    }
    out.sort_by_key(|item| match item.route_kind {
        PeerRouteKind::VirtualMesh => 0_u8,
        PeerRouteKind::LanDirect => 1_u8,
    });
    out
}

pub fn encode_quick_connect_uri(ips: &[String], quic_port: u16, pin: Option<&str>) -> String {
    let joined = ips.join(",");
    match pin.filter(|p| !p.trim().is_empty()) {
        Some(code) => format!("aiter://link/v1/{joined}:{quic_port}#{}", code.trim()),
        None => format!("aiter://link/v1/{joined}:{quic_port}"),
    }
}

pub fn decode_quick_connect_target(raw: &str) -> Option<(Vec<SocketAddr>, Option<String>)> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    let body = trimmed
        .strip_prefix("aiter://link/v1/")
        .unwrap_or(trimmed)
        .trim();
    let (addr_part, pin_opt) = match body.split_once('#') {
        Some((left, right)) => {
            let clean_pin: String = right.chars().filter(char::is_ascii_digit).collect();
            (left.trim(), (!clean_pin.is_empty()).then_some(clean_pin))
        }
        None => (body, None),
    };
    let (hosts_str, port_str) = addr_part.rsplit_once(':')?;
    let port: u16 = port_str.trim().parse().ok()?;
    let mut addrs = Vec::new();
    for part in hosts_str.split(',') {
        if let Ok(ip) = part.trim().parse::<IpAddr>() {
            addrs.push(SocketAddr::new(ip, port));
        }
    }
    (!addrs.is_empty()).then_some((addrs, pin_opt))
}

#[derive(Default)]
pub struct DiscoveryTable {
    peers: RwLock<HashMap<String, DiscoveredPeer>>,
}

impl DiscoveryTable {
    pub fn clear(&self) {
        if let Ok(mut guard) = self.peers.write() {
            guard.clear();
        }
    }

    pub fn list_fresh(&self) -> Vec<DiscoveredPeer> {
        let now_ms = Utc::now().timestamp_millis();
        let Ok(mut guard) = self.peers.write() else {
            return Vec::new();
        };
        guard.retain(|_, p| now_ms.saturating_sub(p.last_seen_ms) <= STALE_PEER_MS);
        let mut list: Vec<DiscoveredPeer> = guard.values().cloned().collect();
        list.sort_by(|a, b| a.display_name.cmp(&b.display_name));
        list
    }

    pub fn lookup_addrs(&self, node_id: &str) -> Vec<SocketAddr> {
        let key = node_id.to_ascii_lowercase();
        let Ok(guard) = self.peers.read() else {
            return Vec::new();
        };
        let Some(peer) = guard.get(&key) else {
            return Vec::new();
        };
        peer.addresses
            .iter()
            .filter_map(|ip_s| {
                ip_s.parse::<IpAddr>()
                    .ok()
                    .map(|ip| SocketAddr::new(ip, peer.quic_port))
            })
            .collect()
    }

    fn ingest_beacon(&self, beacon: SignedDiscoveryBeacon, src_ip: IpAddr, own_node_id: &str) {
        let norm_id = beacon.node_id.trim().to_ascii_lowercase();
        if norm_id == own_node_id || beacon.magic != "aiter-beacon-v1" || beacon.quic_port == 0 {
            return;
        }
        let now_sec = Utc::now().timestamp();
        if (now_sec - beacon.timestamp_sec).abs() > 120 {
            return;
        }
        let signed_msg = format!(
            "aiter-beacon-v1|{norm_id}|{}|{}",
            beacon.quic_port, beacon.timestamp_sec
        );
        if !verify_node_signature(&norm_id, signed_msg.as_bytes(), &beacon.signature) {
            return;
        }
        let ip_str = src_ip.to_string();
        let route_kind = match src_ip {
            IpAddr::V4(v4) => {
                let oct = v4.octets();
                if (oct[0] == 100 && (64..=127).contains(&oct[1]))
                    || (oct[0] == 169 && oct[1] == 254)
                {
                    PeerRouteKind::VirtualMesh
                } else {
                    PeerRouteKind::LanDirect
                }
            }
            IpAddr::V6(_) => PeerRouteKind::LanDirect,
        };
        let now_ms = Utc::now().timestamp_millis();
        if let Ok(mut guard) = self.peers.write() {
            let entry = guard
                .entry(norm_id.clone())
                .or_insert_with(|| DiscoveredPeer {
                    short_id: format_short_node_id(&norm_id),
                    node_id: norm_id,
                    display_name: beacon.display_name.clone(),
                    platform: beacon.platform.clone(),
                    addresses: Vec::new(),
                    quic_port: beacon.quic_port,
                    route_kind,
                    last_seen_ms: now_ms,
                });
            entry.display_name = beacon.display_name;
            entry.platform = beacon.platform;
            entry.quic_port = beacon.quic_port;
            entry.last_seen_ms = now_ms;
            if route_kind == PeerRouteKind::VirtualMesh {
                entry.route_kind = PeerRouteKind::VirtualMesh;
            }
            if !entry.addresses.contains(&ip_str) {
                entry.addresses.insert(0, ip_str);
                entry.addresses.truncate(4);
            }
        }
    }
}

pub async fn run_discovery_loop(
    identity: NodeIdentity,
    display_name: String,
    platform: String,
    quic_port: u16,
    table: Arc<DiscoveryTable>,
    mut stop_rx: watch::Receiver<bool>,
) {
    let bind_addr = SocketAddrV4::new(Ipv4Addr::UNSPECIFIED, DISCOVERY_UDP_PORT);
    let sock = if let Ok(s) = UdpSocket::bind(bind_addr).await {
        s
    } else {
        let Ok(fallback) = UdpSocket::bind(SocketAddrV4::new(Ipv4Addr::UNSPECIFIED, 0)).await
        else {
            return;
        };
        fallback
    };
    let _ = sock.set_broadcast(true);
    let _ = sock.join_multicast_v4(MULTICAST_V4, Ipv4Addr::UNSPECIFIED);

    let mut tick = tokio::time::interval(Duration::from_millis(2500));
    let mut buf = [0_u8; 2048];

    loop {
        tokio::select! {
            changed = stop_rx.changed() => {
                if changed.is_err() || *stop_rx.borrow() {
                    break;
                }
            }
            _ = tick.tick() => {
                let ts = Utc::now().timestamp();
                let msg = format!("aiter-beacon-v1|{}|{quic_port}|{ts}", identity.node_id);
                let beacon = SignedDiscoveryBeacon {
                    magic: "aiter-beacon-v1".to_string(),
                    node_id: identity.node_id.clone(),
                    display_name: display_name.clone(),
                    platform: platform.clone(),
                    quic_port,
                    timestamp_sec: ts,
                    signature: identity.sign_bytes(msg.as_bytes()),
                };
                if let Ok(raw) = serde_json::to_vec(&beacon) {
                    let _ = sock.send_to(&raw, SocketAddrV4::new(MULTICAST_V4, DISCOVERY_UDP_PORT)).await;
                    let _ = sock.send_to(&raw, SocketAddrV4::new(Ipv4Addr::BROADCAST, DISCOVERY_UDP_PORT)).await;
                    for iface in enumerate_local_ipv4s() {
                        let _ = sock.send_to(&raw, SocketAddrV4::new(iface.broadcast, DISCOVERY_UDP_PORT)).await;
                    }
                }
            }
            recv = sock.recv_from(&mut buf) => {
                if let Ok((len, src)) = recv {
                    if let Ok(beacon) = serde_json::from_slice::<SignedDiscoveryBeacon>(&buf[..len]) {
                        table.ingest_beacon(beacon, src.ip(), &identity.node_id);
                    }
                }
            }
        }
    }
}
