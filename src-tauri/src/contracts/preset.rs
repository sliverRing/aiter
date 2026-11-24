use std::collections::HashMap;

use serde::{Deserialize, Serialize};
use ts_rs::TS;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum ImagePasteMode {
    Native,
    Path,
    Template,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub enum CliIconId {
    #[serde(rename = "cli-claude")]
    CliClaude,
    #[serde(rename = "cli-codex")]
    CliCodex,
    #[serde(rename = "cli-antigravity")]
    CliAntigravity,
    #[serde(rename = "cli-aider")]
    CliAider,
    #[serde(rename = "cli-opencode")]
    CliOpencode,
    #[serde(rename = "cli-shell")]
    CliShell,
    #[serde(rename = "cli-custom")]
    CliCustom,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct CliPreset {
    pub id: String,
    pub name: String,
    pub short_label: String,
    pub icon: CliIconId,
    pub command: String,
    pub args: Vec<String>,
    pub resume_args: Option<Vec<String>>,
    pub env: Option<HashMap<String, String>>,
    pub detect_bin: Option<String>,
    pub file_ref_template: String,
    pub line_ref_template: String,
    pub newline_sequence: String,
    pub image_paste_mode: ImagePasteMode,
    #[serde(default)]
    pub triggers: Vec<String>,
    pub builtin: bool,
    pub enabled: bool,
    pub order: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct PromptSnippet {
    pub id: String,
    pub trigger: String,
    pub title: String,
    pub body: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct DetectResult {
    pub installed: bool,
    pub bin_path: Option<String>,
}
