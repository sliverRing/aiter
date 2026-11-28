use serde::{Deserialize, Serialize};
use ts_rs::TS;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum SkinMode {
    Dark,
    Light,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum ChromeStyle {
    Modern,
    Field,
    Ceramic,
    Frost,
    Moss,
    Dusk,
    Eink,
    Arcade,
    Pixel,
    Crt,
    Neon,
    Paper,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub enum ShadowStyle {
    #[serde(rename = "glass-soft")]
    GlassSoft,
    #[serde(rename = "field-glass")]
    FieldGlass,
    #[serde(rename = "ceramic-glass")]
    CeramicGlass,
    #[serde(rename = "frost-glass")]
    FrostGlass,
    #[serde(rename = "moss-glass")]
    MossGlass,
    #[serde(rename = "dusk-glass")]
    DuskGlass,
    #[serde(rename = "eink-flat")]
    EinkFlat,
    #[serde(rename = "flat")]
    Flat,
    #[serde(rename = "arcade-glass")]
    ArcadeGlass,
    #[serde(rename = "pixel-glass")]
    PixelGlass,
    #[serde(rename = "neon-glass")]
    NeonGlass,
    #[serde(rename = "crt-glass")]
    CrtGlass,
    #[serde(rename = "paper-glass")]
    PaperGlass,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub enum VibrancyMaterial {
    #[serde(rename = "sidebar")]
    Sidebar,
    #[serde(rename = "hud")]
    Hud,
    #[serde(rename = "under-window")]
    UnderWindow,
    #[serde(rename = "light-popover")]
    LightPopover,
    #[serde(rename = "none")]
    None,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum IconShapeRendering {
    GeometricPrecision,
    CrispEdges,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct SkinMeta {
    pub id: String,
    pub name: String,
    pub author: String,
    pub version: String,
    pub mode: SkinMode,
    pub chrome_style: ChromeStyle,
    pub description: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct SkinTokens {
    pub bg_app: String,
    pub bg_sidebar: String,
    pub bg_terminal: String,
    pub bg_drawer: String,
    pub bg_surface: String,
    pub bg_hover: String,
    pub bg_active: String,
    pub border: String,
    pub border_strong: String,
    pub text_primary: String,
    pub text_secondary: String,
    pub text_muted: String,
    pub accent: String,
    pub accent_alt: String,
    pub status_added: String,
    pub status_modified: String,
    pub status_deleted: String,
    pub status_running: String,
    pub status_waiting: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct SkinChrome {
    pub radius_sm: String,
    pub radius_md: String,
    pub border_width: String,
    pub shadow_style: ShadowStyle,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct SkinGlass {
    pub vibrancy_material: VibrancyMaterial,
    pub sidebar_opacity: f64,
    pub drawer_opacity: f64,
    pub surface_opacity: f64,
    pub terminal_opacity: f64,
    pub blur_px: u32,
    pub saturate_pct: u32,
    pub specular_border: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct SkinTypography {
    pub ui_font: String,
    pub display_font: String,
    pub mono_font_fallback: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct SkinIcons {
    pub pack_id: String,
    pub fallback_pack_id: String,
    pub stroke_width: f64,
    pub shape_rendering: IconShapeRendering,
    pub custom_svg_dir: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
#[allow(clippy::struct_excessive_bools)]
pub struct SkinFx {
    pub scanlines: bool,
    pub scanline_opacity: f64,
    pub cursor_glow: bool,
    pub tab_breathing_ring: bool,
    pub pulse_highlight: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct TerminalPalette {
    pub background: String,
    pub foreground: String,
    pub cursor: String,
    pub cursor_accent: String,
    pub selection_background: String,
    pub black: String,
    pub red: String,
    pub green: String,
    pub yellow: String,
    pub blue: String,
    pub magenta: String,
    pub cyan: String,
    pub white: String,
    pub bright_black: String,
    pub bright_red: String,
    pub bright_green: String,
    pub bright_yellow: String,
    pub bright_blue: String,
    pub bright_magenta: String,
    pub bright_cyan: String,
    pub bright_white: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", default)]
#[ts(export)]
pub struct EditorPalette {
    pub keyword: String,
    pub control_keyword: String,
    pub string: String,
    pub regexp: String,
    pub number: String,
    pub constant: String,
    pub function: String,
    pub macro_name: String,
    pub r#type: String,
    pub tag: String,
    pub property: String,
    pub variable: String,
    pub operator: String,
    pub comment: String,
    pub selection_bg: String,
    pub selection_match_bg: String,
    pub diff_added_bg: String,
    pub diff_removed_bg: String,
    pub diff_added_text_bg: String,
    pub diff_removed_text_bg: String,
    pub line_highlight: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct SkinDefinition {
    pub meta: SkinMeta,
    pub tokens: SkinTokens,
    pub chrome: SkinChrome,
    pub glass: SkinGlass,
    pub typography: SkinTypography,
    pub icons: SkinIcons,
    pub fx: SkinFx,
    pub terminal: TerminalPalette,
    pub editor: EditorPalette,
}
