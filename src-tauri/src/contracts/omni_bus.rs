use serde::{Deserialize, Serialize};
use ts_rs::TS;

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct OmniAgentProfile {
    pub pane_id: String,
    pub window_label: String,
    pub role: String,
    pub capabilities: Vec<String>,
    pub summary: Option<String>,
    #[ts(type = "number")]
    pub registered_at_ms: i64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum OmniAgentMessageKind {
    Task,
    Handoff,
    ReviewReq,
    Reply,
    Info,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct OmniAgentMessage {
    pub id: String,
    pub window_label: String,
    pub from_pane_id: String,
    pub from_role: Option<String>,
    pub to_pane_id: String,
    pub to_role: Option<String>,
    pub kind: OmniAgentMessageKind,
    pub body: String,
    pub paths: Vec<String>,
    pub in_reply_to: Option<String>,
    #[ts(type = "number")]
    pub created_at_ms: i64,
    #[ts(type = "number | null")]
    pub read_at_ms: Option<i64>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct OmniAgentSendResult {
    pub message_ids: Vec<String>,
    pub delivered_panes: Vec<String>,
    pub woken_panes: Vec<String>,
    #[serde(default)]
    pub wake_pending_panes: Vec<String>,
    pub hop_count: u32,
    pub reply: Option<OmniAgentMessage>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct OmniAgentInboxResult {
    pub pane_id: String,
    pub unread_count: usize,
    pub messages: Vec<OmniAgentMessage>,
    pub timed_out: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum OmniBoardTaskStatus {
    Todo,
    Claimed,
    Review,
    Done,
    Cancelled,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct OmniBoardTask {
    pub id: String,
    pub window_label: String,
    pub title: String,
    pub description: Option<String>,
    pub status: OmniBoardTaskStatus,
    pub created_by_pane_id: String,
    pub assignee_pane_id: Option<String>,
    pub assignee_role: Option<String>,
    pub result_summary: Option<String>,
    pub changed_files: Vec<String>,
    #[ts(type = "number")]
    pub version: u64,
    #[ts(type = "number")]
    pub created_at_ms: i64,
    #[ts(type = "number")]
    pub updated_at_ms: i64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct OmniBoardTaskResult {
    pub window_label: String,
    pub action: String,
    pub task: Option<OmniBoardTask>,
    pub tasks: Vec<OmniBoardTask>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct OmniFileLease {
    pub id: String,
    pub window_label: String,
    pub pane_id: String,
    pub role: Option<String>,
    pub globs: Vec<String>,
    #[ts(type = "number")]
    pub acquired_at_ms: i64,
    #[ts(type = "number")]
    pub expires_at_ms: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct OmniFileLeaseConflict {
    pub requested_glob: String,
    pub held_glob: String,
    pub holder_pane_id: String,
    pub holder_role: Option<String>,
    pub lease_id: String,
    #[ts(type = "number")]
    pub expires_at_ms: i64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct OmniFileLeaseResult {
    pub window_label: String,
    pub action: String,
    pub acquired: bool,
    pub lease: Option<OmniFileLease>,
    pub leases: Vec<OmniFileLease>,
    pub conflicts: Vec<OmniFileLeaseConflict>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct OmniSharedContextEntry {
    pub key: String,
    pub value: String,
    pub updated_by_pane_id: String,
    pub updated_by_role: Option<String>,
    #[ts(type = "number")]
    pub updated_at_ms: i64,
    #[ts(type = "number | null")]
    pub expires_at_ms: Option<i64>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct OmniSharedContextResult {
    pub window_label: String,
    pub action: String,
    pub entry: Option<OmniSharedContextEntry>,
    pub entries: Vec<OmniSharedContextEntry>,
    pub deleted: bool,
}
