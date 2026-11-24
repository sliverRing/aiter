use serde::{Deserialize, Serialize};
use ts_rs::TS;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum EnvProbeSource {
    LoginShell,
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
