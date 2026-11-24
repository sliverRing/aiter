use serde::{Deserialize, Serialize};
use ts_rs::TS;

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct SavedClipboardImage {
    pub abs_path: String,
    pub file_name: String,
    pub width: u32,
    pub height: u32,
}
