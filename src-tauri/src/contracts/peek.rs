use serde::{Deserialize, Serialize};
use ts_rs::TS;

use super::HotExitState;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum PeekViewMode {
    Code,
    Diff,
    Preview,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct PeekOpenFileEvent {
    pub project_root: String,
    pub rel_path: String,
    pub mode: PeekViewMode,
    pub line: Option<u32>,
    #[serde(default)]
    pub source_window_label: Option<String>,
    #[serde(default)]
    pub state: Option<HotExitState>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum PeekInjectKind {
    LineRef,
    Snippet,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct PeekInjectEvent {
    pub kind: PeekInjectKind,
    pub target: String,
    pub rel_path: String,
    pub abs_path: String,
    pub start_line: u32,
    pub end_line: u32,
    pub code: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct PeekDetachedClosedEvent {
    pub window_label: String,
    pub rel_path: Option<String>,
    pub mode: Option<PeekViewMode>,
    #[serde(default)]
    pub state: Option<HotExitState>,
}
