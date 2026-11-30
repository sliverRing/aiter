use serde::{Deserialize, Serialize};
use ts_rs::TS;

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize, TS)]
#[serde(rename_all = "kebab-case")]
#[ts(export)]
pub enum PeerCapabilityScope {
    DropOnly,
    SharedPane,
    OwnDevice,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "kebab-case")]
#[ts(export)]
pub enum PeerRouteKind {
    LanDirect,
    VirtualMesh,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "kebab-case")]
#[ts(export)]
pub enum KvmEdgeSide {
    Left,
    Right,
    Top,
    Bottom,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "kebab-case")]
#[ts(export)]
pub enum KvmCorner {
    TopLeft,
    TopRight,
    BottomLeft,
    BottomRight,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "kebab-case")]
#[ts(export)]
pub enum KvmModifierProfile {
    Native,
    MacIntuition,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "kebab-case")]
#[ts(export)]
pub enum PeerPairingDirection {
    Incoming,
    Outgoing,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "kebab-case")]
#[ts(export)]
pub enum PeerPairingPhase {
    AwaitingPin,
    AwaitingConfirm,
    Completed,
    Failed,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "kebab-case")]
#[ts(export)]
pub enum PeerBeamKind {
    Text,
    ImagePng,
    File,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct DiscoveredPeer {
    pub node_id: String,
    pub short_id: String,
    pub display_name: String,
    pub platform: String,
    pub addresses: Vec<String>,
    pub quic_port: u16,
    pub route_kind: PeerRouteKind,
    #[ts(type = "number")]
    pub last_seen_ms: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct TrustedPeerInfo {
    pub node_id: String,
    pub short_id: String,
    pub display_name: String,
    pub platform: String,
    pub scope: PeerCapabilityScope,
    pub last_addr: Option<String>,
    pub connected: bool,
    pub rtt_ms: Option<u32>,
    pub kvm_edge: Option<KvmEdgeSide>,
    pub kvm_offset: i16,
    pub kvm_modifier_profile: KvmModifierProfile,
    pub peer_screen_width: Option<u32>,
    pub peer_screen_height: Option<u32>,
    pub signature_valid: bool,
    pub trusted_at: String,
    pub expires_at: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct PairingSessionView {
    pub session_id: String,
    pub requested_scope: Option<PeerCapabilityScope>,
    pub peer_node_id: String,
    pub peer_short_id: String,
    pub peer_name: String,
    pub peer_platform: String,
    pub peer_addr: String,
    pub direction: PeerPairingDirection,
    pub phase: PeerPairingPhase,
    pub pin_code: Option<String>,
    pub sas_code: Option<String>,
    #[ts(type = "number")]
    pub expires_at_ms: i64,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct PeerBeamItem {
    pub id: String,
    pub from_node_id: String,
    pub from_name: String,
    pub kind: PeerBeamKind,
    pub title: String,
    pub text_content: Option<String>,
    #[ts(type = "number")]
    pub byte_len: u64,
    pub saved_path: Option<String>,
    pub pending_accept: bool,
    #[ts(type = "number")]
    pub created_at_ms: i64,
}

#[allow(clippy::struct_excessive_bools)]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct PeerKvmStatus {
    pub supported: bool,
    pub accessibility_granted: bool,
    pub enabled: bool,
    pub daemon_running: bool,
    pub active_target_node_id: Option<String>,
    pub active_target_name: Option<String>,
    pub cursor_locked: bool,
    pub protected_corners: Vec<KvmCorner>,
    pub local_screen_width: u32,
    pub local_screen_height: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct PeerLinkStatusSnapshot {
    pub enabled: bool,
    pub node_id: String,
    pub short_id: String,
    pub display_name: String,
    pub platform: String,
    pub quic_port: u16,
    pub local_ips: Vec<String>,
    pub quick_connect_code: Option<String>,
    pub discovered_peers: Vec<DiscoveredPeer>,
    pub trusted_peers: Vec<TrustedPeerInfo>,
    pub active_pairing: Option<PairingSessionView>,
    pub recent_beams: Vec<PeerBeamItem>,
    pub kvm: PeerKvmStatus,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct PeerGrantUpdateRequest {
    pub node_id: String,
    pub scope: PeerCapabilityScope,
    pub kvm_edge: Option<KvmEdgeSide>,
    #[serde(default)]
    pub kvm_offset: i16,
    pub kvm_modifier_profile: KvmModifierProfile,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct PeerBeamSendRequest {
    pub target_node_id: String,
    pub text: Option<String>,
    pub file_path: Option<String>,
    pub from_clipboard: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct PeerLatencyUpdate {
    pub node_id: String,
    pub rtt_ms: u32,
}
