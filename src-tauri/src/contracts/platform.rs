use serde::{Deserialize, Serialize};
use ts_rs::TS;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize, TS)]
#[serde(rename_all = "kebab-case")]
#[ts(export)]
pub enum WorkspaceKind {
    #[default]
    Welcome,
    LocalProject,
    ScratchHome,
    RemoteSftp,
    DatabaseWorkbench,
    SshWorkbench,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct WindowBootContext {
    pub home_dir: String,
    pub last_project_path: Option<String>,
    pub pending_project_path: Option<String>,
    pub pending_scratch: bool,
    pub pending_ssh_host: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct WindowOpenScratchResult {
    pub window_label: String,
    pub home_dir: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct WindowOpenDbWorkbenchResult {
    pub window_label: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct WindowOpenSshWorkbenchResult {
    pub window_label: String,
    pub created: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct CliInstallStatus {
    pub installed: bool,
    pub installed_path: Option<String>,
    pub in_path: bool,
    pub path_hint: Option<String>,
    pub app_bundle_path: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct FinderActionStatus {
    pub supported: bool,
    pub installed: bool,
    pub workflow_path: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct PlatformStatus {
    pub cli: CliInstallStatus,
    pub finder_action: FinderActionStatus,
    pub quick_terminal_hotkey_active: bool,
    pub quick_terminal_hotkey_error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct CtlCommandEvent {
    pub action: String,
    pub path: Option<String>,
    pub line: Option<u32>,
    pub direction: Option<String>,
    pub preset_id: Option<String>,
    pub worktree_branch: Option<String>,
    pub title: Option<String>,
    pub message: Option<String>,
    pub pane_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct IdeSelectionRange {
    pub start_line: u32,
    pub start_col: u32,
    pub end_line: u32,
    pub end_col: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct IdeDiagnosticItem {
    pub rel_path: String,
    pub line: u32,
    pub severity: String,
    pub message: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct IdeContextSyncRequest {
    pub window_label: String,
    pub project_root: Option<String>,
    pub active_file: Option<String>,
    pub selection: Option<IdeSelectionRange>,
    pub selected_text: Option<String>,
    pub open_tabs: Vec<String>,
    pub diagnostics: Vec<IdeDiagnosticItem>,
    pub muted: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct IdeBridgeActionEvent {
    pub action: String,
    pub path: String,
    pub line: Option<u32>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "kebab-case")]
#[ts(export)]
pub enum LoginStartupStatus {
    Disabled,
    Configured,
    Enabled,
    RequiresApproval,
}
