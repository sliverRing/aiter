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

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ContentSearchRequest {
    pub query: String,
    pub is_regex: bool,
    pub case_sensitive: bool,
    pub whole_word: bool,
    pub include_glob: Option<String>,
    pub exclude_glob: Option<String>,
    pub max_matches: Option<u32>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ContentSearchMatch {
    pub line_number: u32,
    pub column: u32,
    pub match_length: u32,
    pub line_text: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ContentSearchFileGroup {
    pub rel_path: String,
    pub matches: Vec<ContentSearchMatch>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ContentSearchResult {
    pub groups: Vec<ContentSearchFileGroup>,
    pub total_matches: u32,
    pub total_files: u32,
    pub truncated: bool,
    pub skipped_large_files: u32,
}

#[allow(clippy::struct_excessive_bools)]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ContentReplaceRequest {
    pub query: String,
    pub replacement: String,
    pub is_regex: bool,
    pub case_sensitive: bool,
    pub whole_word: bool,
    pub include_glob: Option<String>,
    pub exclude_glob: Option<String>,
    pub rel_paths: Option<Vec<String>>,
    pub dry_run: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ContentReplaceFileSummary {
    pub rel_path: String,
    pub replacements: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ContentReplaceResult {
    pub files: Vec<ContentReplaceFileSummary>,
    pub total_replacements: u32,
    pub total_files: u32,
    pub dry_run: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ImagePreviewResult {
    pub rel_path: String,
    pub mime_type: String,
    pub data_url: String,
    #[ts(type = "number")]
    pub byte_size: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum MediaPreviewKind {
    Video,
    Audio,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct MediaPreviewResult {
    pub rel_path: String,
    pub kind: MediaPreviewKind,
    pub mime_type: String,
    #[ts(type = "number")]
    pub byte_size: u64,
    #[ts(type = "number")]
    pub max_bytes: u64,
    pub too_large: bool,
    pub stream_url: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct FormatFileResult {
    pub formatted: String,
    pub formatter: String,
    pub changed: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct FileChunkReadResult {
    pub rel_path: String,
    pub content: String,
    pub encoding: String,
    pub is_binary: bool,
    #[ts(type = "number")]
    pub byte_size: u64,
    #[ts(type = "number")]
    pub start_offset: u64,
    #[ts(type = "number")]
    pub end_offset: u64,
    pub has_prev: bool,
    pub has_next: bool,
}
