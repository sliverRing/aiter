use std::collections::{BTreeSet, HashMap};
use std::net::{IpAddr, Ipv4Addr, SocketAddr, SocketAddrV4};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, RwLock};
use std::time::Duration;

use chrono::Utc;
use if_addrs::{get_if_addrs, IfAddr};
use serde::{Deserialize, Serialize};
use tokio::net::UdpSocket;
use tokio::sync::{mpsc, watch, Notify};
use tokio::time::MissedTickBehavior;

use crate::contracts::{DiscoveredPeer, PeerRouteKind};

use super::identity::{format_short_node_id, verify_node_signature, NodeIdentity};

pub const DISCOVERY_UDP_PORT: u16 = 47500;
const MULTICAST_V4: Ipv4Addr = Ipv4Addr::new(239, 255, 75, 1);
const STALE_PEER_MS: i64 = 15_000;
const BEACON_MAGIC: &str = "aiter-beacon-v1";
const BYE_MAGIC: &str = "aiter-bye-v1";
const MAX_CLOCK_SKEW_SEC: i64 = 600;
const PORT_REBIND_INTERVAL: Duration = Duration::from_secs(10);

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

pub(super) fn is_ignored_virtual_interface_name(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    [
        "vethernet",
        "wsl",
        "hyper-v",
        "virtualbox",
        "vmware",
        "docker",
        "npcap",
        "teredo",
        "isatap",
    ]
    .iter()
    .any(|needle| lower.contains(needle))
}

pub(super) fn is_usable_interface(iface: &if_addrs::Interface) -> bool {
    if iface.is_loopback() || !iface.is_oper_up() {
        return false;
    }
    if let IfAddr::V4(v4) = &iface.addr {
        let oct = v4.ip.octets();
        if oct[0] == 100 && (64..=127).contains(&oct[1]) {
            return true;
        }
    }
    !is_ignored_virtual_interface_name(&iface.name)
}

pub fn enumerate_local_ipv4s() -> Vec<LocalInterfaceV4> {
    let Ok(ifaces) = get_if_addrs() else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for iface in ifaces {
        if !is_usable_interface(&iface) {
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
        let cleaned = part
            .trim()
            .strip_prefix('[')
            .and_then(|s| s.strip_suffix(']'))
            .unwrap_or(part.trim());
        if let Ok(ip) = cleaned.parse::<IpAddr>() {
            addrs.push(SocketAddr::new(ip, port));
        }
    }
    (!addrs.is_empty()).then_some((addrs, pin_opt))
}

#[derive(Default)]
pub struct DiscoveryTable {
    peers: RwLock<HashMap<String, DiscoveredPeer>>,
    /// Per peer, per address `last_seen_ms` so stale addresses age out independently.
    addr_seen: RwLock<HashMap<String, HashMap<String, i64>>>,
    /// Wakes the discovery loop to send a beacon right away (wake / network change).
    pub(crate) beacon_now: Notify,
    /// Receives node ids that just (re)appeared or gained an address.
    fresh_tx: Mutex<Option<mpsc::UnboundedSender<String>>>,
    /// True while the well-known UDP port is unavailable and an ephemeral port is used.
    port_fallback: AtomicBool,
}

impl DiscoveryTable {
    pub fn clear(&self) {
        if let Ok(mut guard) = self.peers.write() {
            guard.clear();
        }
        if let Ok(mut guard) = self.addr_seen.write() {
            guard.clear();
        }
    }

    pub(crate) fn subscribe_fresh(&self) -> mpsc::UnboundedReceiver<String> {
        let (tx, rx) = mpsc::unbounded_channel();
        if let Ok(mut slot) = self.fresh_tx.lock() {
            *slot = Some(tx);
        }
        rx
    }

    /// Whether beacons can currently be received on the well-known port.
    pub(crate) fn is_port_fallback(&self) -> bool {
        self.port_fallback.load(Ordering::Relaxed)
    }

    pub fn list_fresh(&self) -> Vec<DiscoveredPeer> {
        let now_ms = Utc::now().timestamp_millis();
        let Ok(mut guard) = self.peers.write() else {
            return Vec::new();
        };
        guard.retain(|_, p| now_ms.saturating_sub(p.last_seen_ms) <= STALE_PEER_MS);
        if let Ok(mut seen) = self.addr_seen.write() {
            seen.retain(|id, _| guard.contains_key(id));
            for (id, peer) in guard.iter_mut() {
                if let Some(addrs) = seen.get_mut(id) {
                    prune_addresses(addrs, &mut peer.addresses, now_ms);
                }
            }
        }
        let mut list: Vec<DiscoveredPeer> = guard.values().cloned().collect();
        list.sort_by(|a, b| a.display_name.cmp(&b.display_name));
        list
    }

    pub fn lookup_addrs(&self, node_id: &str) -> Vec<SocketAddr> {
        let key = node_id.to_ascii_lowercase();
        let now_ms = Utc::now().timestamp_millis();
        let Ok(guard) = self.peers.read() else {
            return Vec::new();
        };
        let Some(peer) = guard.get(&key) else {
            return Vec::new();
        };
        let seen = self.addr_seen.read().ok();
        let fresh = |ip_s: &&String| {
            seen.as_ref()
                .and_then(|m| m.get(&key))
                .and_then(|m| m.get(*ip_s))
                .is_some_and(|t| now_ms.saturating_sub(*t) <= STALE_PEER_MS)
        };
        peer.addresses
            .iter()
            .filter(fresh)
            .filter_map(|ip_s| {
                ip_s.parse::<IpAddr>()
                    .ok()
                    .map(|ip| SocketAddr::new(ip, peer.quic_port))
            })
            .collect()
    }

    fn remove_peer(&self, norm_id: &str) {
        if let Ok(mut guard) = self.peers.write() {
            guard.remove(norm_id);
        }
        if let Ok(mut guard) = self.addr_seen.write() {
            guard.remove(norm_id);
        }
    }

    fn ingest_beacon(&self, beacon: SignedDiscoveryBeacon, src_ip: IpAddr, own_node_id: &str) {
        let norm_id = beacon.node_id.trim().to_ascii_lowercase();
        let Some(kind) = classify_beacon(&beacon, &norm_id, own_node_id, Utc::now().timestamp())
        else {
            return;
        };
        let signed_msg = format!(
            "{}|{norm_id}|{}|{}",
            beacon.magic, beacon.quic_port, beacon.timestamp_sec
        );
        if !verify_node_signature(&norm_id, signed_msg.as_bytes(), &beacon.signature) {
            return;
        }
        if kind == BeaconKind::Bye {
            self.remove_peer(&norm_id);
            return;
        }
        let src_ip = src_ip.to_canonical();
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
        let mut fresh = false;
        if let Ok(mut guard) = self.peers.write() {
            let stale = guard
                .get(&norm_id)
                .is_none_or(|p| now_ms.saturating_sub(p.last_seen_ms) > STALE_PEER_MS);
            let entry = guard
                .entry(norm_id.clone())
                .or_insert_with(|| DiscoveredPeer {
                    short_id: format_short_node_id(&norm_id),
                    node_id: norm_id.clone(),
                    display_name: beacon.display_name.clone(),
                    platform: beacon.platform.clone(),
                    addresses: Vec::new(),
                    quic_port: beacon.quic_port,
                    route_kind,
                    last_seen_ms: now_ms,
                });
            entry.display_name = beacon.display_name;
            entry.platform = beacon.platform;
            fresh = stale || entry.quic_port != beacon.quic_port;
            entry.quic_port = beacon.quic_port;
            entry.last_seen_ms = now_ms;
            if route_kind == PeerRouteKind::VirtualMesh {
                entry.route_kind = PeerRouteKind::VirtualMesh;
            }
            if let Ok(mut seen) = self.addr_seen.write() {
                let addrs = seen.entry(norm_id.clone()).or_default();
                addrs.insert(ip_str.clone(), now_ms);
                prune_addresses(addrs, &mut entry.addresses, now_ms);
            }
            if !entry.addresses.contains(&ip_str) {
                fresh = true;
                entry.addresses.insert(0, ip_str);
                entry.addresses.truncate(4);
            }
        }
        if fresh {
            if let Ok(slot) = self.fresh_tx.lock() {
                if let Some(tx) = slot.as_ref() {
                    let _ = tx.send(norm_id);
                }
            }
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum BeaconKind {
    Hello,
    Bye,
}

/// Cheap pre-signature checks. Clock skew up to 600s is tolerated (LINK-14).
fn classify_beacon(
    beacon: &SignedDiscoveryBeacon,
    norm_id: &str,
    own_node_id: &str,
    now_sec: i64,
) -> Option<BeaconKind> {
    let kind = match beacon.magic.as_str() {
        BEACON_MAGIC => BeaconKind::Hello,
        BYE_MAGIC => BeaconKind::Bye,
        _ => return None,
    };
    if norm_id == own_node_id
        || beacon.quic_port == 0
        || now_sec.saturating_sub(beacon.timestamp_sec).abs() > MAX_CLOCK_SKEW_SEC
    {
        return None;
    }
    Some(kind)
}

fn prune_addresses(seen: &mut HashMap<String, i64>, list: &mut Vec<String>, now_ms: i64) {
    seen.retain(|_, t| now_ms.saturating_sub(*t) <= STALE_PEER_MS);
    list.retain(|ip| seen.contains_key(ip));
}

fn build_beacon(
    identity: &NodeIdentity,
    display_name: &str,
    platform: &str,
    quic_port: u16,
    magic: &str,
) -> Option<Vec<u8>> {
    let ts = Utc::now().timestamp();
    let msg = format!("{magic}|{}|{quic_port}|{ts}", identity.node_id);
    serde_json::to_vec(&SignedDiscoveryBeacon {
        magic: magic.to_string(),
        node_id: identity.node_id.clone(),
        display_name: display_name.to_string(),
        platform: platform.to_string(),
        quic_port,
        timestamp_sec: ts,
        signature: identity.sign_bytes(msg.as_bytes()),
    })
    .ok()
}

fn beacon_targets() -> Vec<SocketAddrV4> {
    let mut targets = vec![
        SocketAddrV4::new(MULTICAST_V4, DISCOVERY_UDP_PORT),
        SocketAddrV4::new(Ipv4Addr::BROADCAST, DISCOVERY_UDP_PORT),
    ];
    for iface in enumerate_local_ipv4s() {
        let target = SocketAddrV4::new(iface.broadcast, DISCOVERY_UDP_PORT);
        if !targets.contains(&target) {
            targets.push(target);
        }
    }
    targets
}

/// Joins the multicast group on every interface (not only the default route, which may be a
/// VPN `utun`). Returns the interface set so callers can re-join after a network change.
fn join_multicast_all(sock: &UdpSocket, joined: &mut BTreeSet<Ipv4Addr>) {
    let current: BTreeSet<Ipv4Addr> = enumerate_local_ipv4s().into_iter().map(|i| i.ip).collect();
    if joined.is_empty() {
        let _ = sock.join_multicast_v4(MULTICAST_V4, Ipv4Addr::UNSPECIFIED);
    }
    for ip in current.difference(joined) {
        let _ = sock.join_multicast_v4(MULTICAST_V4, *ip);
    }
    *joined = current;
    joined.insert(Ipv4Addr::UNSPECIFIED);
}

async fn bind_discovery_socket(table: &DiscoveryTable) -> Option<UdpSocket> {
    let preferred = SocketAddrV4::new(Ipv4Addr::UNSPECIFIED, DISCOVERY_UDP_PORT);
    if let Ok(sock) = UdpSocket::bind(preferred).await {
        table.port_fallback.store(false, Ordering::Relaxed);
        return Some(sock);
    }
    // Still able to announce ourselves; inbound beacons resume once the port frees up.
    table.port_fallback.store(true, Ordering::Relaxed);
    UdpSocket::bind(SocketAddrV4::new(Ipv4Addr::UNSPECIFIED, 0))
        .await
        .ok()
}

async fn broadcast_beacon_all(sock: &UdpSocket, raw: &[u8]) {
    for target in beacon_targets() {
        let _ = sock.send_to(raw, target).await;
    }
    let mcast_target = SocketAddrV4::new(MULTICAST_V4, DISCOVERY_UDP_PORT);
    for iface in enumerate_local_ipv4s() {
        if iface.route_kind != PeerRouteKind::LanDirect {
            continue;
        }
        if let Ok(nic_sock) = UdpSocket::bind(SocketAddrV4::new(iface.ip, 0)).await {
            let _ = nic_sock.set_broadcast(true);
            let _ = nic_sock.send_to(raw, mcast_target).await;
            let _ = nic_sock
                .send_to(raw, SocketAddrV4::new(iface.broadcast, DISCOVERY_UDP_PORT))
                .await;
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
    let Some(mut sock) = bind_discovery_socket(&table).await else {
        return;
    };
    let _ = sock.set_broadcast(true);
    let mut joined = BTreeSet::new();
    join_multicast_all(&sock, &mut joined);

    let mut tick = tokio::time::interval(Duration::from_millis(2500));
    tick.set_missed_tick_behavior(MissedTickBehavior::Delay);
    let mut rebind_tick = tokio::time::interval(PORT_REBIND_INTERVAL);
    rebind_tick.set_missed_tick_behavior(MissedTickBehavior::Delay);
    let mut buf = [0_u8; 2048];

    loop {
        let mut send_now = false;
        let mut replacement = None;
        tokio::select! {
            changed = stop_rx.changed() => {
                if changed.is_err() || *stop_rx.borrow() {
                    break;
                }
            }
            _ = tick.tick() => send_now = true,
            () = table.beacon_now.notified() => {
                join_multicast_all(&sock, &mut joined);
                send_now = true;
            }
            _ = rebind_tick.tick(), if table.is_port_fallback() => {
                let preferred = SocketAddrV4::new(Ipv4Addr::UNSPECIFIED, DISCOVERY_UDP_PORT);
                replacement = UdpSocket::bind(preferred).await.ok();
            }
            recv = sock.recv_from(&mut buf) => {
                if let Ok((len, src)) = recv {
                    if let Ok(beacon) = serde_json::from_slice::<SignedDiscoveryBeacon>(&buf[..len]) {
                        table.ingest_beacon(beacon, src.ip(), &identity.node_id);
                    }
                }
            }
        }
        if let Some(next) = replacement {
            let _ = next.set_broadcast(true);
            sock = next;
            joined.clear();
            join_multicast_all(&sock, &mut joined);
            table.port_fallback.store(false, Ordering::Relaxed);
            send_now = true;
        }
        if send_now {
            if let Some(raw) =
                build_beacon(&identity, &display_name, &platform, quic_port, BEACON_MAGIC)
            {
                broadcast_beacon_all(&sock, &raw).await;
            }
        }
    }
}

/// Synchronously announces that this node is going offline so peers drop it immediately.
pub fn send_bye_beacon(identity: &NodeIdentity, display_name: &str, platform: &str, port: u16) {
    if port == 0 {
        return;
    }
    let Some(raw) = build_beacon(identity, display_name, platform, port, BYE_MAGIC) else {
        return;
    };
    if let Ok(sock) = std::net::UdpSocket::bind(SocketAddrV4::new(Ipv4Addr::UNSPECIFIED, 0)) {
        let _ = sock.set_broadcast(true);
        for target in beacon_targets() {
            let _ = sock.send_to(&raw, target);
        }
    }
    let mcast_target = SocketAddrV4::new(MULTICAST_V4, DISCOVERY_UDP_PORT);
    for iface in enumerate_local_ipv4s() {
        if iface.route_kind != PeerRouteKind::LanDirect {
            continue;
        }
        if let Ok(nic_sock) = std::net::UdpSocket::bind(SocketAddrV4::new(iface.ip, 0)) {
            let _ = nic_sock.set_broadcast(true);
            let _ = nic_sock.send_to(&raw, mcast_target);
            let _ = nic_sock.send_to(&raw, SocketAddrV4::new(iface.broadcast, DISCOVERY_UDP_PORT));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn beacon(magic: &str, ts: i64) -> SignedDiscoveryBeacon {
        SignedDiscoveryBeacon {
            magic: magic.into(),
            node_id: "peer".into(),
            display_name: String::new(),
            platform: String::new(),
            quic_port: 47501,
            timestamp_sec: ts,
            signature: String::new(),
        }
    }

    #[test]
    fn classify_accepts_bye_and_tolerates_ten_minutes_of_skew() {
        let now = 1_000_000;
        assert_eq!(
            classify_beacon(&beacon(BEACON_MAGIC, now - 500), "peer", "me", now),
            Some(BeaconKind::Hello)
        );
        assert_eq!(
            classify_beacon(&beacon(BYE_MAGIC, now + 590), "peer", "me", now),
            Some(BeaconKind::Bye)
        );
        assert_eq!(
            classify_beacon(&beacon(BEACON_MAGIC, now - 601), "peer", "me", now),
            None
        );
        assert_eq!(
            classify_beacon(&beacon(BEACON_MAGIC, now), "me", "me", now),
            None
        );
        assert_eq!(
            classify_beacon(&beacon("nope", now), "peer", "me", now),
            None
        );
    }

    #[test]
    fn stale_addresses_age_out_independently() {
        let mut seen = HashMap::from([
            ("10.0.0.2".to_string(), 0),
            ("10.0.0.3".to_string(), 20_000),
        ]);
        let mut list = vec!["10.0.0.2".to_string(), "10.0.0.3".to_string()];
        prune_addresses(&mut seen, &mut list, 20_001);
        assert_eq!(list, vec!["10.0.0.3".to_string()]);
    }

    #[test]
    fn signed_beacon_respects_skew_window_and_bye_removes_peer(
    ) -> Result<(), Box<dyn std::error::Error>> {
        let peer = NodeIdentity::from_seed([41_u8; 32])?;
        let me = NodeIdentity::from_seed([42_u8; 32])?;
        let table = DiscoveryTable::default();
        let src_ip = IpAddr::V4(Ipv4Addr::new(192, 168, 1, 50));

        let sign = |magic: &str, ts: i64| {
            let msg = format!("{magic}|{}|47501|{ts}", peer.node_id);
            SignedDiscoveryBeacon {
                magic: magic.to_string(),
                node_id: peer.node_id.clone(),
                display_name: "Peer".to_string(),
                platform: "macos".to_string(),
                quic_port: 47501,
                timestamp_sec: ts,
                signature: peer.sign_bytes(msg.as_bytes()),
            }
        };

        let now = Utc::now().timestamp();
        // 650s skew exceeds MAX_CLOCK_SKEW_SEC (600s) -> ignored.
        table.ingest_beacon(sign(BEACON_MAGIC, now - 650), src_ip, &me.node_id);
        assert!(table.list_fresh().is_empty());

        // 500s skew is tolerated -> peer discovered.
        table.ingest_beacon(sign(BEACON_MAGIC, now - 500), src_ip, &me.node_id);
        assert_eq!(table.list_fresh().len(), 1);
        assert_eq!(table.lookup_addrs(&peer.node_id).len(), 1);

        // Signed bye beacon removes the peer immediately.
        table.ingest_beacon(sign(BYE_MAGIC, now), src_ip, &me.node_id);
        assert!(table.list_fresh().is_empty());
        assert_eq!(
            table.lookup_addrs(&peer.node_id),
            Vec::<std::net::SocketAddr>::new()
        );
        Ok(())
    }

    #[test]
    fn skips_virtual_switch_adapters_while_keeping_physical_and_mesh_names() {
        for noisy in [
            "vEthernet (Default Switch)",
            "vEthernet (WSL (Hyper-V firewall))",
            "VMware Network Adapter VMnet8",
            "VirtualBox Host-Only Ethernet Adapter",
        ] {
            assert!(is_ignored_virtual_interface_name(noisy), "{noisy}");
        }
        for keep in ["Wi-Fi", "Ethernet", "en0", "Tailscale"] {
            assert!(!is_ignored_virtual_interface_name(keep), "{keep}");
        }
    }

    #[test]
    fn quick_connect_decodes_bracketed_ipv6_and_mixed_lists() {
        let (addrs, pin) = decode_quick_connect_target("aiter://link/v1/[fd00::1]:47501#123456")
            .unwrap_or_default();
        assert_eq!(
            addrs,
            vec!["[fd00::1]:47501".parse::<SocketAddr>().ok()]
                .into_iter()
                .flatten()
                .collect::<Vec<_>>()
        );
        assert_eq!(pin.as_deref(), Some("123456"));

        let (mixed, _) =
            decode_quick_connect_target("192.168.1.9,[fe80::2]:47501").unwrap_or_default();
        assert_eq!(mixed.len(), 2);
    }
}
