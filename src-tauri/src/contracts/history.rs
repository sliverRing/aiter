use serde::{Deserialize, Serialize};
use ts_rs::TS;

use super::{PeekViewMode, SshEnvTag, WorkspaceKind};

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct SavedWindowEntry {
    pub window_label: String,
    pub workspace_kind: WorkspaceKind,
    pub project_root: Option<String>,
    pub scratch_cwd: Option<String>,
    #[serde(default)]
    pub remote_host_id: Option<String>,
    #[serde(default)]
    pub remote_root: Option<String>,
    pub focused: bool,
    pub x: Option<i32>,
    pub y: Option<i32>,
    pub width: Option<u32>,
    pub height: Option<u32>,
    #[serde(default)]
    pub maximized: bool,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct WindowRestorePlan {
    pub windows: Vec<SavedWindowEntry>,
    pub quarantined: bool,
    pub quarantine_reason: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "kebab-case")]
#[ts(export)]
pub enum SessionCliKind {
    Claude,
    Codex,
    Antigravity,
    Opencode,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "kebab-case")]
#[ts(export)]
pub enum HistoryScope {
    Project,
    Worktrees,
    Global,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct AiSessionSummary {
    pub id: String,
    pub cli_type: SessionCliKind,
    pub session_id: String,
    pub cwd: String,
    pub git_branch: Option<String>,
    pub title: String,
    pub preview: String,
    pub message_count: u32,
    pub pinned: bool,
    pub archived: bool,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct AiSessionMessage {
    pub role: String,
    pub content: String,
    pub timestamp: Option<String>,
    #[serde(default)]
    pub is_injected: bool,
    #[serde(default)]
    pub injected_label: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct AiSessionBindRequest {
    pub cli_type: SessionCliKind,
    pub cwd: String,
    #[serde(default)]
    pub pty_id: Option<String>,
    #[serde(default)]
    #[ts(type = "number | null")]
    pub spawned_after_ms: Option<i64>,
    #[serde(default)]
    pub exclude_session_ids: Vec<String>,
    #[serde(default)]
    pub expected_session_id: Option<String>,
    #[serde(default)]
    pub prompt_hint: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct AiSessionDetail {
    pub summary: AiSessionSummary,
    pub messages: Vec<AiSessionMessage>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ActiveAiSessionLocation {
    pub cli_type: Option<SessionCliKind>,
    pub session_id: String,
    pub window_label: String,
    pub tab_id: String,
    pub pane_id: String,
    pub running: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum AiSessionDeleteOutcome {
    TrashedSource,
    DeletedViaCli,
    HiddenLocally,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct AiSessionDeleteResult {
    pub id: String,
    pub outcome: AiSessionDeleteOutcome,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct CommandHistoryEntry {
    pub id: String,
    pub project_root: Option<String>,
    pub cwd: Option<String>,
    pub command: String,
    pub exit_code: Option<i32>,
    pub duration_ms: Option<u32>,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct DraftHistoryEntry {
    pub id: String,
    pub project_root: Option<String>,
    pub prompt_text: String,
    pub target_mode: String,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct HotExitTabEntry {
    pub rel_path: String,
    pub view_mode: PeekViewMode,
    pub draft_content: String,
    pub saved_content: String,
    pub is_dirty: bool,
    pub target_line: Option<u32>,
    #[serde(default)]
    pub project_root: Option<String>,
    #[serde(default)]
    pub sftp_env_tag: Option<SshEnvTag>,
    #[serde(default)]
    pub sftp_host_label: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct HotExitDbTabEntry {
    pub kind: String,
    pub title: String,
    pub connection_id: String,
    pub schema_name: Option<String>,
    pub table_name: Option<String>,
    pub draft_sql: String,
    pub filters_json: Option<String>,
    pub sort_json: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct HotExitState {
    pub active_rel_path: Option<String>,
    pub presentation: String,
    #[serde(default)]
    pub dock_side: Option<String>,
    pub is_open: bool,
    pub tabs: Vec<HotExitTabEntry>,
    #[serde(default)]
    pub db_tabs: Vec<HotExitDbTabEntry>,
}
