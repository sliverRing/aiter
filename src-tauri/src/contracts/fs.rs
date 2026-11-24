use serde::{Deserialize, Serialize};
use ts_rs::TS;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum FsEntryKind {
    File,
    Dir,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct DirEntryNode {
    pub name: String,
    pub rel_path: String,
    pub is_dir: bool,
    pub is_ignored: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct FuzzyFileMatch {
    pub rel_path: String,
    pub file_name: String,
    pub dir_path: String,
    pub score: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct FileReadResult {
    pub rel_path: String,
    pub content: String,
    pub encoding: String,
    pub is_binary: bool,
    #[ts(type = "number")]
    pub byte_size: u64,
    pub truncated: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct FsChangedEvent {
    pub project_root: String,
    pub modified: Vec<String>,
    pub created: Vec<String>,
    pub removed: Vec<String>,
}
