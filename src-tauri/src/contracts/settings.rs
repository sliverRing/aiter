use serde::{Deserialize, Serialize};
use ts_rs::TS;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub enum LocalePreference {
    #[serde(rename = "system")]
    System,
    #[serde(rename = "zh-CN")]
    ZhCn,
    #[serde(rename = "en-US")]
    EnUs,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct AppSettings {
    pub skin_id: String,
    pub locale: LocalePreference,
    pub glass_enabled: bool,
    pub fx_enabled: bool,
    pub mono_font: Option<String>,
}

impl Default for AppSettings {
    fn default() -> Self {
        Self {
            skin_id: "obsidian-pro".to_string(),
            locale: LocalePreference::System,
            glass_enabled: true,
            fx_enabled: true,
            mono_font: None,
        }
    }
}
