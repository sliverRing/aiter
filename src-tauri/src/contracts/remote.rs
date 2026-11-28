use std::collections::HashMap;

use serde::{Deserialize, Serialize};
use ts_rs::TS;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum SshAuthMethod {
    #[default]
    Agent,
    PrivateKey,
    Password,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "kebab-case")]
#[ts(export)]
pub enum SshEnvTag {
    Dev,
    Staging,
    Prod,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize, TS)]
#[serde(rename_all = "kebab-case")]
#[ts(export)]
pub enum SshHostSource {
    #[default]
    Aiter,
    SshConfig,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize, TS)]
#[serde(rename_all = "kebab-case")]
#[ts(export)]
pub enum SshHostRole {
    #[default]
    Server,
    Bastion,
    SftpOnly,
    GitIdentity,
}

fn default_ssh_port() -> u16 {
    22
}

const fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct SshHostConfig {
    pub id: String,
    pub name: String,
    pub group: Option<String>,
    pub host: String,
    #[serde(default = "default_ssh_port")]
    pub port: u16,
    pub username: String,
    #[serde(default)]
    pub auth_method: SshAuthMethod,
    pub private_key_path: Option<String>,
    pub secret_ref_id: Option<String>,
    pub jump_host_id: Option<String>,
    pub default_remote_dir: Option<String>,
    pub env_tag: Option<SshEnvTag>,
    pub env: Option<HashMap<String, String>>,
    #[serde(default)]
    pub source: SshHostSource,
    #[serde(default)]
    pub role: SshHostRole,
    #[serde(default)]
    pub role_override: Option<SshHostRole>,
    #[serde(default)]
    pub pinned_project_roots: Vec<String>,
    #[serde(default = "default_true")]
    pub workbench_visible: bool,
    #[serde(default)]
    #[ts(type = "number | null")]
    pub last_connected_at_ms: Option<u64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct SshConfigHostPatchRequest {
    pub host_id: String,
    pub env_tag: Option<SshEnvTag>,
    pub role_override: Option<SshHostRole>,
    pub default_remote_dir: Option<String>,
    #[serde(default)]
    pub pinned_project_roots: Vec<String>,
    #[serde(default = "default_true")]
    pub workbench_visible: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct SshDiscoveredHost {
    pub id: String,
    pub label: String,
    pub host: String,
    pub port: u16,
    pub username: String,
    pub role: SshHostRole,
    pub source_file: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct SftpBindHostResult {
    pub host_id: String,
    pub host_name: String,
    pub virtual_root: String,
    pub remote_root: String,
    pub env_tag: Option<SshEnvTag>,
    pub role: SshHostRole,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct SshHostSaveRequest {
    pub host: SshHostConfig,
    pub secret_value: Option<String>,
    #[serde(default)]
    pub clear_secret: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct SshHostTestResult {
    pub ok: bool,
    pub latency_ms: u64,
    pub message: String,
    pub server_banner: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct SshHostStats {
    pub cpu_percent: Option<f32>,
    pub mem_used_mb: Option<u64>,
    pub mem_total_mb: Option<u64>,
    pub disk_used_percent: Option<u8>,
    pub load_avg: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct DockerContainerInfo {
    pub id: String,
    pub short_id: String,
    pub name: String,
    pub image: String,
    pub status: String,
    pub state: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "kebab-case")]
#[ts(export)]
pub enum SshTunnelStatus {
    Connecting,
    Active,
    Reconnecting,
    Closed,
    Error,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct SshTunnelAcquireRequest {
    pub host_id: String,
    pub remote_host: String,
    pub remote_port: u16,
    pub local_port: Option<u16>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct SshTunnelInfo {
    pub tunnel_id: String,
    pub host_id: String,
    pub remote_host: String,
    pub remote_port: u16,
    pub local_host: String,
    pub local_port: u16,
    pub ref_count: u32,
    pub status: SshTunnelStatus,
    pub last_error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct WindowOpenRemoteSftpResult {
    pub window_label: String,
    pub host_id: String,
    pub host_name: String,
    pub remote_root: String,
    pub env_tag: Option<SshEnvTag>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct SftpTransferResult {
    pub local_path: String,
    pub remote_path: String,
    pub bytes_transferred: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct RemoteSendToAiEvent {
    pub source_host_name: String,
    pub rel_path: String,
    pub text: String,
}
