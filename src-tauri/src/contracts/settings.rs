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

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum TerminalCursorStyle {
    #[default]
    Block,
    Bar,
    Underline,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize, TS)]
#[serde(rename_all = "kebab-case")]
#[ts(export)]
pub enum StartupBehavior {
    Welcome,
    #[default]
    RestoreLast,
    ScratchHome,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize, TS)]
#[serde(rename_all = "kebab-case")]
#[ts(export)]
pub enum BackgroundMediaKind {
    #[default]
    Image,
    Video,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize, TS)]
#[serde(rename_all = "kebab-case")]
#[ts(export)]
pub enum BackgroundCoverage {
    Workspace,
    ExceptWorkspace,
    #[default]
    Full,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize, TS)]
#[serde(rename_all = "kebab-case")]
#[ts(export)]
pub enum BackgroundFit {
    #[default]
    Cover,
    Contain,
    Fill,
    Center,
    Tile,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct BackgroundMediaMeta {
    pub path: String,
    pub file_name: String,
    pub kind: BackgroundMediaKind,
    pub mime_type: String,
    pub size_bytes: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", default)]
#[ts(export)]
#[allow(clippy::struct_excessive_bools)]
pub struct AppSettings {
    pub skin_id: String,
    pub locale: LocalePreference,
    pub glass_enabled: bool,
    pub fx_enabled: bool,
    pub mono_font: Option<String>,
    pub terminal_font_size: u16,
    pub terminal_line_height: f64,
    pub terminal_scrollback: u32,
    pub terminal_cursor_style: TerminalCursorStyle,
    pub terminal_cursor_blink: bool,
    pub copy_on_select: bool,
    pub inherit_pane_cwd: bool,
    pub startup_behavior: StartupBehavior,
    pub tray_enabled: bool,
    pub quick_terminal_enabled: bool,
    pub quick_terminal_hotkey: String,
    pub quick_terminal_hide_on_blur: bool,
    pub quick_terminal_width: u32,
    pub quick_terminal_height: u32,
    pub format_on_save: bool,
    pub editor_vim_mode: bool,
    pub lsp_enabled: bool,
    pub lsp_idle_timeout_secs: u32,
    pub allow_scrollback_clear: bool,
    pub mac_option_is_meta: bool,
    pub terminal_min_contrast: f64,
    pub background_enabled: bool,
    pub background_path: Option<String>,
    pub background_kind: BackgroundMediaKind,
    pub background_coverage: BackgroundCoverage,
    pub background_fit: BackgroundFit,
    pub background_blur_px: f64,
    pub background_opacity: f64,
}

impl Default for AppSettings {
    fn default() -> Self {
        Self {
            skin_id: "obsidian-pro".to_string(),
            locale: LocalePreference::System,
            glass_enabled: true,
            fx_enabled: true,
            mono_font: None,
            terminal_font_size: 13,
            terminal_line_height: 1.25,
            terminal_scrollback: 10_000,
            terminal_cursor_style: TerminalCursorStyle::Block,
            terminal_cursor_blink: true,
            copy_on_select: false,
            inherit_pane_cwd: true,
            startup_behavior: StartupBehavior::RestoreLast,
            tray_enabled: true,
            quick_terminal_enabled: true,
            quick_terminal_hotkey: "Alt+Space".to_string(),
            quick_terminal_hide_on_blur: true,
            quick_terminal_width: 860,
            quick_terminal_height: 460,
            format_on_save: false,
            editor_vim_mode: false,
            lsp_enabled: true,
            lsp_idle_timeout_secs: 300,
            allow_scrollback_clear: false,
            mac_option_is_meta: true,
            terminal_min_contrast: 1.0,
            background_enabled: false,
            background_path: None,
            background_kind: BackgroundMediaKind::Image,
            background_coverage: BackgroundCoverage::Full,
            background_fit: BackgroundFit::Cover,
            background_blur_px: 0.0,
            background_opacity: 0.28,
        }
    }
}
