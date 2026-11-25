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
