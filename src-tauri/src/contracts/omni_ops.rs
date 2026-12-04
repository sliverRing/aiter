use serde::{Deserialize, Serialize};
use ts_rs::TS;

use super::{IdeDiagnosticItem, OmniPaneMode};

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct OmniPaneHydrateResult {
    pub window_label: String,
    pub pane_id: String,
    pub pty_id: Option<String>,
    pub mode: OmniPaneMode,
    pub ready: bool,
    pub already_hydrated: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct OmniWorktreeEntry {
    pub path: String,
    pub branch: Option<String>,
    pub head: String,
    pub is_main: bool,
    pub is_bare: bool,
    pub ahead_count: usize,
    pub behind_count: usize,
    pub dirty_count: usize,
    pub pane_ids: Vec<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct OmniWorktreeListResult {
    pub project_root: String,
    pub base_branch: Option<String>,
    pub worktrees: Vec<OmniWorktreeEntry>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, TS)]
#[allow(clippy::struct_excessive_bools)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct OmniWorktreeMergeCheckResult {
    pub base_branch: String,
    pub source_branch: String,
    pub ahead_count: usize,
    pub behind_count: usize,
    pub base_dirty_count: usize,
    pub worktree_dirty_count: usize,
    pub can_merge_cleanly: bool,
    pub has_conflicts: bool,
    pub conflict_files: Vec<String>,
    pub changed_files: Vec<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct OmniWorktreeMergeResult {
    pub base_branch: String,
    pub source_branch: String,
    pub merge_commit: Option<String>,
    pub merged_files: Vec<String>,
    pub worktree_removed: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum OmniLspQueryKind {
    Diagnostics,
    Definition,
    References,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct OmniLspLocationItem {
    pub rel_path: String,
    pub line: u32,
    pub column: u32,
    pub end_line: Option<u32>,
    pub end_column: Option<u32>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct OmniLspQueryEvent {
    pub request_id: String,
    pub window_label: String,
    pub project_root: String,
    pub kind: OmniLspQueryKind,
    pub paths: Vec<String>,
    pub path: Option<String>,
    pub line: Option<u32>,
    pub column: Option<u32>,
    pub start_if_stopped: bool,
    pub timeout_ms: u32,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct OmniLspQueryReplyRequest {
    pub request_id: String,
    #[serde(default)]
    pub diagnostics: Vec<IdeDiagnosticItem>,
    #[serde(default)]
    pub locations: Vec<OmniLspLocationItem>,
    #[serde(default)]
    pub queried_paths: Vec<String>,
    #[serde(default)]
    pub unavailable_paths: Vec<String>,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct OmniLspQueryResult {
    pub request_id: String,
    pub diagnostics: Vec<IdeDiagnosticItem>,
    pub locations: Vec<OmniLspLocationItem>,
    pub queried_paths: Vec<String>,
    pub unavailable_paths: Vec<String>,
    pub error: Option<String>,
    pub timed_out: bool,
}
