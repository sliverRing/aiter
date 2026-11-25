use serde::{Deserialize, Serialize};
use ts_rs::TS;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, TS)]
#[serde(rename_all = "kebab-case")]
#[ts(export)]
pub enum LspServerId {
    Typescript,
    Rust,
    Python,
    Go,
    Clangd,
    Yaml,
    Json,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct LspDetectItem {
    pub server_id: LspServerId,
    pub language_label: String,
    pub binary_name: String,
    pub available: bool,
    pub bin_path: Option<String>,
    pub running: bool,
    pub session_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct LspStartResult {
    pub session_id: String,
    pub server_id: LspServerId,
    pub bin_path: String,
    pub reused: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct LspRpcRecvEvent {
    pub session_id: String,
    pub server_id: LspServerId,
    pub project_root: String,
    pub message: String,
}
