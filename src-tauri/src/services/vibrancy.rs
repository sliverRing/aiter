use tauri::{Theme, WebviewWindow};

use crate::contracts::{SkinMode, VibrancyMaterial};
use crate::error::AppError;
#[cfg(target_os = "macos")]
use crate::error::ErrorCode;

#[cfg(target_os = "macos")]
pub fn set_window_vibrancy(
    window: &WebviewWindow,
    material: VibrancyMaterial,
    enabled: bool,
    mode: SkinMode,
) -> Result<(), AppError> {
    use window_vibrancy::{
        apply_vibrancy, clear_vibrancy, NSVisualEffectMaterial, NSVisualEffectState,
    };

    let target_theme = match mode {
        SkinMode::Dark => Theme::Dark,
        SkinMode::Light => Theme::Light,
    };
    let _ = window.set_theme(Some(target_theme));

    loop {
        match clear_vibrancy(window) {
            Ok(true) => {}
            Ok(false) => break,
            Err(err) => {
                if !enabled || matches!(material, VibrancyMaterial::None) {
                    return Err(AppError::new(
                        ErrorCode::VibrancyUnsupported,
                        format!("Failed to clear macOS vibrancy: {err}"),
                    ));
                }
                break;
            }
        }
    }

    if !enabled || matches!(material, VibrancyMaterial::None) {
        return Ok(());
    }

    let ns_material = match material {
        VibrancyMaterial::Sidebar => NSVisualEffectMaterial::Sidebar,
        VibrancyMaterial::Hud => NSVisualEffectMaterial::HudWindow,
        VibrancyMaterial::UnderWindow => NSVisualEffectMaterial::UnderWindowBackground,
        VibrancyMaterial::LightPopover => NSVisualEffectMaterial::Popover,
        VibrancyMaterial::None => return Ok(()),
    };

    apply_vibrancy(window, ns_material, Some(NSVisualEffectState::Active), None).map_err(|err| {
        AppError::new(
            ErrorCode::VibrancyUnsupported,
            format!("Failed to apply macOS vibrancy: {err}"),
        )
    })
}

#[cfg(not(target_os = "macos"))]
pub fn set_window_vibrancy(
    window: &WebviewWindow,
    _material: VibrancyMaterial,
    _enabled: bool,
    mode: SkinMode,
) -> Result<(), AppError> {
    let target_theme = match mode {
        SkinMode::Dark => Theme::Dark,
        SkinMode::Light => Theme::Light,
    };
    let _ = window.set_theme(Some(target_theme));
    Ok(())
}
