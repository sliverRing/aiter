use serde::{Deserialize, Serialize};
use ts_rs::TS;

use super::{
    AgentAttentionKind, IdeDiagnosticItem, IdeSelectionRange, LayoutDirection, PaneStatus,
    PeekViewMode, SshEnvTag, WorkspaceKind,
};

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
#[ts(export)]
pub enum OmniSplitNode {
    Leaf {
        pane_id: String,
    },
    Split {
        id: String,
        direction: LayoutDirection,
        ratio: f64,
        first: Box<OmniSplitNode>,
        second: Box<OmniSplitNode>,
    },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "kebab-case")]
#[ts(export)]
pub enum OmniPaneMode {
    ResumeSkeleton,
    Launcher,
    Terminal,
    Workbench,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct OmniGlassTabSummary {
    pub id: String,
    pub kind: String,
    pub title: String,
    pub rel_path: String,
    pub view_mode: PeekViewMode,
    pub is_dirty: bool,
    pub is_active: bool,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct OmniGlassSnapshot {
    pub is_open: bool,
    pub presentation: String,
    pub active_tab_id: Option<String>,
    pub active_file: Option<String>,
    pub selection: Option<IdeSelectionRange>,
    pub selected_text: Option<String>,
    pub tabs: Vec<OmniGlassTabSummary>,
    pub diagnostics: Vec<IdeDiagnosticItem>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct OmniPaneMirrorInput {
    pub pane_id: String,
    pub tab_id: String,
    pub mode: OmniPaneMode,
    pub pty_id: Option<String>,
    pub title: String,
    pub preset_id: Option<String>,
    #[serde(default)]
    pub ai_session_id: Option<String>,
    pub status: PaneStatus,
    pub live_cwd: Option<String>,
    pub worktree_root: Option<String>,
    pub worktree_branch: Option<String>,
    pub ssh_host_id: Option<String>,
    pub ssh_env_tag: Option<SshEnvTag>,
    pub docker_container_id: Option<String>,
    pub active_ports: Vec<u16>,
    pub exit_code: Option<i32>,
    pub unread_attention: bool,
    pub attention_kind: Option<AgentAttentionKind>,
    #[ts(type = "number | null")]
    pub human_last_input_at_ms: Option<i64>,
    pub human_locked: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct OmniTabMirror {
    pub id: String,
    pub title: String,
    pub root: OmniSplitNode,
    pub focused_pane_id: String,
    pub zoomed_pane_id: Option<String>,
    pub pane_ids: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct OmniWindowMirrorSyncRequest {
    pub window_label: String,
    pub workspace_kind: WorkspaceKind,
    pub project_root: Option<String>,
    pub window_focused: bool,
    pub sidebar_view: String,
    pub sidebar_collapsed: bool,
    pub active_tab_id: Option<String>,
    pub tabs: Vec<OmniTabMirror>,
    pub panes: Vec<OmniPaneMirrorInput>,
    pub glass: OmniGlassSnapshot,
    #[ts(type = "number")]
    pub synced_at_ms: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct OmniPaneSnapshot {
    pub pane_id: String,
    pub tab_id: String,
    pub mode: OmniPaneMode,
    pub pty_id: Option<String>,
    pub title: String,
    pub preset_id: Option<String>,
    #[serde(default)]
    pub ai_session_id: Option<String>,
    pub status: PaneStatus,
    pub live_cwd: Option<String>,
    pub worktree_root: Option<String>,
    pub worktree_branch: Option<String>,
    pub ssh_host_id: Option<String>,
    pub ssh_env_tag: Option<SshEnvTag>,
    pub docker_container_id: Option<String>,
    pub active_ports: Vec<u16>,
    pub exit_code: Option<i32>,
    pub unread_attention: bool,
    pub attention_kind: Option<AgentAttentionKind>,
    #[ts(type = "number | null")]
    pub human_last_input_at_ms: Option<i64>,
    pub human_locked: bool,
    pub pid: Option<u32>,
    pub last_command_exit_code: Option<i32>,
    #[ts(type = "number")]
    pub buffer_cursor: u64,
    pub is_prod_locked: bool,
    pub role: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct OmniWindowSnapshot {
    pub window_label: String,
    pub workspace_kind: WorkspaceKind,
    pub project_root: Option<String>,
    pub window_focused: bool,
    pub sidebar_view: String,
    pub sidebar_collapsed: bool,
    pub active_tab_id: Option<String>,
    pub tabs: Vec<OmniTabMirror>,
    pub panes: Vec<OmniPaneSnapshot>,
    pub glass: OmniGlassSnapshot,
    #[ts(type = "number")]
    pub synced_at_ms: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct OmniWorkspaceSnapshot {
    #[ts(type = "number")]
    pub generated_at_ms: i64,
    pub focused_window_label: Option<String>,
    pub windows: Vec<OmniWindowSnapshot>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct OmniPresetInfo {
    pub id: String,
    pub name: String,
    pub short_label: String,
    pub command: String,
    pub args: Vec<String>,
    pub builtin: bool,
    pub enabled: bool,
    pub installed: bool,
    pub resolved_path: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct OmniListPresetsResult {
    pub presets: Vec<OmniPresetInfo>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct OmniWhoamiResponse {
    pub window_label: String,
    pub workspace_kind: WorkspaceKind,
    pub project_root: Option<String>,
    pub tab_id: Option<String>,
    pub pane_id: String,
    pub pty_id: Option<String>,
    pub preset_id: Option<String>,
    pub live_cwd: Option<String>,
    pub worktree_branch: Option<String>,
    pub role: Option<String>,
    pub held_leases: Vec<String>,
    #[serde(default)]
    pub available_presets: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct OmniCommandBlock {
    #[serde(default)]
    pub command_id: Option<String>,
    pub cmdline: Option<String>,
    pub exit_code: Option<i32>,
    pub running: bool,
    #[ts(type = "number")]
    pub start_cursor: u64,
    #[ts(type = "number | null")]
    pub end_cursor: Option<u64>,
    #[ts(type = "number")]
    pub started_at_ms: i64,
    #[ts(type = "number | null")]
    pub finished_at_ms: Option<i64>,
    #[ts(type = "number | null")]
    pub duration_ms: Option<u64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct OmniPaneReadResult {
    pub pane_id: String,
    pub pty_id: String,
    pub lines: Vec<String>,
    #[ts(type = "number")]
    pub next_cursor: u64,
    pub truncated: bool,
    pub total_buffered: usize,
    #[serde(default)]
    pub command: Option<OmniCommandBlock>,
    #[serde(default)]
    pub recent_commands: Vec<OmniCommandBlock>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct OmniContextInspectResult {
    pub window_label: String,
    pub project_root: Option<String>,
    pub active_file: Option<String>,
    pub selection: Option<IdeSelectionRange>,
    pub selected_text: Option<String>,
    pub diagnostics: Vec<IdeDiagnosticItem>,
    #[serde(default)]
    pub git_is_repo: Option<bool>,
    #[serde(default)]
    pub git_status_reason: Option<String>,
    pub git_branch: Option<String>,
    pub git_staged_count: Option<usize>,
    pub git_unstaged_count: Option<usize>,
    pub git_changed_paths: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct OmniPaneSendResult {
    pub pane_id: String,
    pub pty_id: String,
    pub bytes_written: usize,
    pub signal_sent: Option<String>,
    #[ts(type = "number")]
    pub cursor: u64,
    #[serde(default)]
    pub command_id: Option<String>,
    pub wait: Option<OmniPaneWaitResult>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct OmniPaneWaitResult {
    pub pane_id: String,
    pub matched: bool,
    pub timed_out: bool,
    pub status: PaneStatus,
    pub exit_code: Option<i32>,
    pub last_command_exit_code: Option<i32>,
    pub matched_line: Option<String>,
    #[ts(type = "number")]
    pub next_cursor: u64,
    pub tail_lines: Vec<String>,
    #[serde(default)]
    pub command_id: Option<String>,
    #[serde(default)]
    pub command: Option<OmniCommandBlock>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct OmniPaneSpawnResult {
    pub window_label: String,
    pub pane_id: String,
    pub pty_id: Option<String>,
    pub ready: bool,
    pub direction: String,
    pub preset_id: String,
    pub worktree_path: Option<String>,
    pub worktree_branch: Option<String>,
    #[serde(default)]
    pub command_id: Option<String>,
    pub wait: Option<OmniPaneWaitResult>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct OmniActionEvent {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub pty_id: Option<String>,
    pub kind: String,
    pub tab_id: Option<String>,
    pub pane_id: Option<String>,
    pub target_pane_id: Option<String>,
    pub title: Option<String>,
    pub preset_id: Option<String>,
    pub direction: Option<String>,
    pub cwd: Option<String>,
    pub worktree_root: Option<String>,
    pub worktree_branch: Option<String>,
    pub role: Option<String>,
    pub initial_prompt: Option<String>,
    pub sidebar_tab: Option<String>,
    pub path: Option<String>,
    pub start_line: Option<u32>,
    pub end_line: Option<u32>,
    pub base_ref: Option<String>,
    pub markdown: Option<String>,
    pub presentation: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum OmniDialogueKind {
    Choice,
    Multi,
    Confirm,
    TextInput,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct OmniDialogueOption {
    pub id: String,
    pub label: String,
    pub description: Option<String>,
    pub destructive: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct OmniDialoguePromptEvent {
    pub request_id: String,
    pub pane_id: Option<String>,
    pub window_label: String,
    pub title: String,
    pub body: String,
    pub kind: OmniDialogueKind,
    pub options: Vec<OmniDialogueOption>,
    pub default_option_id: Option<String>,
    pub allow_free_text: bool,
    pub is_l2_gate: bool,
    pub timeout_ms: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum OmniAttachmentScope {
    Project,
    Local,
    Temporary,
}

/// Local file reference only. No file contents or remote upload are implied.
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct OmniDialogueAttachment {
    pub scope: OmniAttachmentScope,
    pub path: String,
    pub start_line: Option<u32>,
    pub end_line: Option<u32>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct OmniDialogueReplyRequest {
    pub cancelled: bool,
    pub attachments: Vec<OmniDialogueAttachment>,
    pub request_id: String,
    pub approved: bool,
    pub selected_option_id: Option<String>,
    #[serde(default)]
    pub selected_option_ids: Vec<String>,
    pub text: Option<String>,
    pub grant_for_session: bool,
    pub grant_scope: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, TS)]
#[allow(clippy::struct_excessive_bools)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct OmniDialogueAskResult {
    pub attachments: Vec<OmniDialogueAttachment>,
    pub request_id: String,
    pub approved: bool,
    pub selected_option_id: Option<String>,
    #[serde(default)]
    pub selected_option_ids: Vec<String>,
    pub text: Option<String>,
    pub timed_out: bool,
    pub cancelled: bool,
    pub granted_for_session: bool,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct OmniReviewLineComment {
    #[serde(default)]
    pub file_path: Option<String>,
    pub line: u32,
    pub side: String,
    pub comment: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct OmniReviewPromptEvent {
    pub request_id: String,
    pub window_label: String,
    pub path: String,
    #[serde(default)]
    pub paths: Vec<String>,
    #[serde(default)]
    pub scope_label: Option<String>,
    #[serde(default)]
    pub worktree_root: Option<String>,
    pub base_ref: Option<String>,
    pub summary: Option<String>,
    pub diff_mode: bool,
    pub timeout_ms: u32,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct OmniReviewReplyRequest {
    pub request_id: String,
    pub approved: bool,
    pub summary_comment: Option<String>,
    pub line_comments: Vec<OmniReviewLineComment>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct OmniReviewResult {
    pub request_id: String,
    pub approved: bool,
    pub summary_comment: Option<String>,
    pub line_comments: Vec<OmniReviewLineComment>,
    pub timed_out: bool,
    pub cancelled: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct OmniDialogueDismissEvent {
    pub request_id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct OmniNotifyEvent {
    pub window_label: String,
    pub pane_id: Option<String>,
    pub title: String,
    pub body: String,
    pub level: String,
    pub os_notify: bool,
    pub step_current: Option<u32>,
    pub step_total: Option<u32>,
}
