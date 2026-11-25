use std::collections::HashMap;

use serde::{Deserialize, Serialize};
use ts_rs::TS;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum PaneStatus {
    Running,
    Waiting,
    Attention,
    Idle,
    Exited,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct PtySpawnRequest {
    pub window_label: String,
    pub cwd: Option<String>,
    pub preset_id: Option<String>,
    pub command: Option<String>,
    pub args: Option<Vec<String>>,
    pub env: Option<HashMap<String, String>>,
    #[serde(default)]
    pub triggers: Option<Vec<String>>,
    #[serde(default)]
    pub ssh_host_id: Option<String>,
    #[serde(default)]
    pub ssh_remote_dir: Option<String>,
    pub cols: u16,
    pub rows: u16,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct PtyOscCwdEvent {
    pub pty_id: String,
    pub cwd: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct PtySpawnResponse {
    pub pty_id: String,
    pub pid: Option<u32>,
    pub resolved_title: String,
    pub resolved_cwd: String,
    pub shell: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct PtyStatusEvent {
    pub pty_id: String,
    pub state: PaneStatus,
    pub bell: bool,
    pub notice: Option<String>,
    pub detected_ports: Vec<u16>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct PtyExitEvent {
    pub pty_id: String,
    pub exit_code: Option<i32>,
    pub signal: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct PtyTailResponse {
    pub pty_id: String,
    pub lines: Vec<String>,
    pub total_buffered: usize,
}
