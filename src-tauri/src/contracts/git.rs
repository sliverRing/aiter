use std::collections::HashMap;

use serde::{Deserialize, Serialize};
use ts_rs::TS;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum GitFileStatus {
    Modified,
    Added,
    Deleted,
    Renamed,
    Untracked,
    Conflicted,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum GitDiffScope {
    #[default]
    Head,
    Worktree,
    Staged,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct GitStatusSnapshot {
    pub is_repo: bool,
    pub branch: Option<String>,
    pub entries: HashMap<String, GitFileStatus>,
    #[serde(default)]
    pub staged_entries: HashMap<String, GitFileStatus>,
    #[serde(default)]
    pub unstaged_entries: HashMap<String, GitFileStatus>,
    #[serde(default)]
    pub ahead: u32,
    #[serde(default)]
    pub behind: u32,
    #[serde(default)]
    pub upstream: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct GitDiffResult {
    pub rel_path: String,
    pub original_content: String,
    pub modified_content: String,
    pub unified_patch: String,
    pub status: GitFileStatus,
    pub is_binary: bool,
    #[serde(default)]
    pub scope: GitDiffScope,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct GitStatusChangedEvent {
    pub project_root: String,
    pub snapshot: GitStatusSnapshot,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum GitHunkAction {
    Stage,
    Unstage,
    Discard,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum GitSyncAction {
    Pull,
    Push,
    PushForceWithLease,
    Fetch,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct GitSyncResult {
    pub action: GitSyncAction,
    pub summary: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct GitCommitResult {
    pub hash: String,
    pub summary: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct GitBranchItem {
    pub name: String,
    pub is_current: bool,
    pub upstream: Option<String>,
    pub last_commit_subject: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct GitWorktreeItem {
    pub path: String,
    pub branch: Option<String>,
    pub head_short: String,
    pub is_current: bool,
    pub is_bare: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct GitBranchOverview {
    pub current_branch: Option<String>,
    pub branches: Vec<GitBranchItem>,
    pub worktrees: Vec<GitWorktreeItem>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum GitStashAction {
    Save,
    Apply,
    Pop,
    Drop,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct GitStashItem {
    pub index: u32,
    pub reference: String,
    pub message: String,
    pub relative_time: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct GitCommitFileEntry {
    pub rel_path: String,
    pub status: GitFileStatus,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct GitLogEntry {
    pub hash: String,
    pub short_hash: String,
    pub subject: String,
    pub author: String,
    pub relative_date: String,
    pub files: Vec<GitCommitFileEntry>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct TurnCheckpoint {
    pub id: String,
    pub project_root: String,
    pub pane_id: String,
    pub tree_oid: String,
    pub head_oid: Option<String>,
    pub created_at: String,
    pub summary: String,
    pub file_count: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct TurnCheckpointCreateResult {
    pub checkpoint: Option<TurnCheckpoint>,
    pub skipped_reason: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct TurnCheckpointDiffEntry {
    pub rel_path: String,
    pub status: GitFileStatus,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct TurnCheckpointPreview {
    pub checkpoint: TurnCheckpoint,
    pub head_moved: bool,
    pub head_commit_summary: Option<String>,
    pub changes: Vec<TurnCheckpointDiffEntry>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct GitWorktreeCreateRequest {
    pub project_root: String,
    pub branch_name: String,
    pub base_ref: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct GitWorktreeCreateResult {
    pub path: String,
    pub branch: String,
    pub created_branch: bool,
}
