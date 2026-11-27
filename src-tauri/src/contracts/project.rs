use serde::{Deserialize, Serialize};
use ts_rs::TS;

use super::history::HotExitState;
use super::{CliPreset, LayoutDirection};

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
#[ts(export)]
pub enum SplitLayoutNode {
    Leaf {
        preset_id: Option<String>,
        title: Option<String>,
        #[serde(default)]
        custom_title: bool,
        #[serde(default)]
        live_cwd: Option<String>,
        #[serde(default)]
        worktree_root: Option<String>,
        #[serde(default)]
        worktree_branch: Option<String>,
        #[serde(default)]
        ai_session_id: Option<String>,
        #[serde(default)]
        ghost_tail_lines: Vec<String>,
        #[serde(default)]
        workbench_state: Option<Box<HotExitState>>,
    },
    Split {
        direction: LayoutDirection,
        ratio: f64,
        first: Box<SplitLayoutNode>,
        second: Box<SplitLayoutNode>,
    },
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct SavedTabLayout {
    pub id: String,
    pub title: String,
    pub root: SplitLayoutNode,
    #[serde(default)]
    pub custom_title: bool,
    #[serde(default)]
    pub focused_leaf_index: Option<u32>,
    #[serde(default)]
    pub zoomed_leaf_index: Option<u32>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ProjectLastLayout {
    pub active_tab_id: Option<String>,
    pub tabs: Vec<SavedTabLayout>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ProjectConfig {
    pub path: String,
    pub name: String,
    pub last_opened_at: String,
    pub git_branch: Option<String>,
    pub auto_launch_preset_id: Option<String>,
    pub sidebar_width: u32,
    pub sidebar_collapsed: bool,
    pub last_layout: Option<ProjectLastLayout>,
    pub custom_presets: Vec<CliPreset>,
    #[serde(default)]
    pub trust_local_binaries: bool,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ProjectConfigPatch {
    pub auto_launch_preset_id: Option<String>,
    pub clear_auto_launch: Option<bool>,
    pub sidebar_width: Option<u32>,
    pub sidebar_collapsed: Option<bool>,
    pub last_layout: Option<ProjectLastLayout>,
    pub custom_presets: Option<Vec<CliPreset>>,
    #[serde(default)]
    pub trust_local_binaries: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ProjectSummary {
    pub path: String,
    pub name: String,
    pub last_opened_at: String,
    pub git_branch: Option<String>,
    pub exists: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct WindowOpenProjectResult {
    pub window_label: String,
    pub created: bool,
    pub project_root: String,
}
