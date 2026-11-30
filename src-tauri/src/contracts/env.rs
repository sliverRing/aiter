use serde::{Deserialize, Serialize};
use ts_rs::TS;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum EnvProbeSource {
    LoginShell,
    Process,
    Fallback,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct EnvSummary {
    pub shell: String,
    pub path_entries: usize,
    pub source: EnvProbeSource,
    pub duration_ms: u32,
    pub has_node: bool,
    pub detected_bins: Vec<String>,
    #[serde(default)]
    pub hostname: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct PathRegisterPlan {
    pub target_dir: String,
    pub shell: String,
    pub config_path: String,
    pub backup_path: String,
    pub snippet: String,
    pub already_registered: bool,
    pub can_undo: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct PathRegisterResult {
    pub config_path: String,
    pub backup_path: String,
    pub applied: bool,
    pub can_undo: bool,
}
