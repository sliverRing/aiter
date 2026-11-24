use tauri::WebviewWindow;

use crate::contracts::{SkinMode, VibrancyMaterial};
use crate::services::vibrancy::set_window_vibrancy;

pub fn configure_window_chrome(window: &WebviewWindow) {
    let _ = set_window_vibrancy(window, VibrancyMaterial::Hud, true, SkinMode::Dark);
}
