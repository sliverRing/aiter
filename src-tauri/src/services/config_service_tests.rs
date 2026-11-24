use std::fs;
use std::path::PathBuf;

use crate::contracts::{AppSettings, LocalePreference, ProjectConfigPatch, PromptSnippet};
use crate::error::AppError;
use crate::services::env_probe::EnvService;

use super::ConfigService;

fn temp_dir(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("aicli_cfg_test_{name}_{}", std::process::id()));
    let _ = fs::remove_dir_all(&dir);
    let _ = fs::create_dir_all(&dir);
    dir
}

#[test]
fn lists_builtin_presets_and_detects_shell() -> Result<(), AppError> {
    let cfg_dir = temp_dir("presets");
    let svc = ConfigService::new(cfg_dir.clone());
    let presets = svc.list_presets()?;
    assert!(presets.iter().any(|p| p.id == "claude"));
    assert!(presets.iter().any(|p| p.id == "antigravity"));
    assert!(!presets.iter().any(|p| p.id == "gemini"));
    assert!(presets.iter().any(|p| p.id == "shell"));

    let detected = svc.detect_presets(&EnvService::new(), true)?;
    assert_eq!(detected.get("shell").map(|d| d.installed), Some(true));
    let _ = fs::remove_dir_all(&cfg_dir);
    Ok(())
}

#[test]
fn migrates_retired_builtin_gemini_preset_to_antigravity() -> Result<(), AppError> {
    let cfg_dir = temp_dir("migrate_gemini");
    let legacy_json = r#"[
      {
        "id": "gemini",
        "name": "Gemini CLI",
        "shortLabel": "Gemini",
        "icon": "cli-gemini",
        "command": "gemini",
        "args": [],
        "resumeArgs": ["--resume", "latest"],
        "env": null,
        "detectBin": "gemini",
        "fileRefTemplate": "@{{relPath}} ",
        "lineRefTemplate": "@{{relPath}}:{{startLine}}-{{endLine}} ",
        "newlineSequence": "\u001b[13;2u",
        "imagePasteMode": "template",
        "builtin": true,
        "enabled": true,
        "order": 3
      }
    ]"#;
    fs::write(cfg_dir.join("presets.json"), legacy_json)
        .map_err(|err| AppError::new(crate::error::ErrorCode::ConfigIoError, err.to_string()))?;

    let svc = ConfigService::new(cfg_dir.clone());
    let presets = svc.list_presets()?;
    assert!(!presets.iter().any(|p| p.id == "gemini"));
    let agy = presets
        .iter()
        .find(|p| p.id == "antigravity")
        .ok_or_else(|| AppError::new(crate::error::ErrorCode::PresetInvalid, "missing agy"))?;
    assert_eq!(agy.command, "agy");
    let _ = fs::remove_dir_all(&cfg_dir);
    Ok(())
}

#[test]
fn stores_project_config_outside_repo_and_caps_recent_at_12() -> Result<(), AppError> {
    let cfg_dir = temp_dir("projects_cfg");
    let projects_root = temp_dir("projects_dirs");
    let svc = ConfigService::new(cfg_dir.clone());

    for i in 0..14 {
        let proj = projects_root.join(format!("proj_{i}"));
        let _ = fs::create_dir_all(&proj);
        let _ = svc.open_project(&proj.to_string_lossy())?;
        // Guarantee zero dotfile pollution inside project root
        assert_eq!(fs::read_dir(&proj).map(Iterator::count).unwrap_or(99), 0);
    }

    let recent = svc.list_recent_projects()?;
    assert_eq!(recent.len(), 12);

    let first_proj = projects_root.join("proj_13");
    let updated = svc.save_project_patch(
        &first_proj.to_string_lossy(),
        ProjectConfigPatch {
            auto_launch_preset_id: Some("codex".to_string()),
            sidebar_width: Some(300),
            ..ProjectConfigPatch::default()
        },
    )?;
    assert_eq!(updated.auto_launch_preset_id.as_deref(), Some("codex"));
    assert_eq!(updated.sidebar_width, 300);

    let _ = fs::remove_dir_all(&cfg_dir);
    let _ = fs::remove_dir_all(&projects_root);
    Ok(())
}

#[test]
fn lists_builtin_snippets_and_persists_updates() -> Result<(), AppError> {
    let cfg_dir = temp_dir("snippets");
    let svc = ConfigService::new(cfg_dir.clone());

    let initial = svc.list_snippets()?;
    assert!(initial.iter().any(|s| s.trigger == "plan"));

    svc.save_snippets(&[PromptSnippet {
        id: "custom-1".to_string(),
        trigger: "ship".to_string(),
        title: "Ship check".to_string(),
        body: "Verify {{branch}}".to_string(),
    }])?;

    let reloaded = svc.list_snippets()?;
    assert_eq!(reloaded.len(), 1);
    assert_eq!(reloaded[0].trigger, "ship");

    let _ = fs::remove_dir_all(&cfg_dir);
    Ok(())
}

#[test]
fn reads_default_settings_and_persists_updates() -> Result<(), AppError> {
    let cfg_dir = temp_dir("settings");
    let svc = ConfigService::new(cfg_dir.clone());

    let initial = svc.get_settings()?;
    assert_eq!(initial.skin_id, "obsidian-pro");
    assert_eq!(initial.locale, LocalePreference::System);
    assert!(initial.glass_enabled);

    let updated = AppSettings {
        skin_id: "warm-paper".to_string(),
        locale: LocalePreference::EnUs,
        glass_enabled: false,
        fx_enabled: true,
        mono_font: Some("JetBrains Mono".to_string()),
    };
    svc.save_settings(&updated)?;

    let reloaded = svc.get_settings()?;
    assert_eq!(reloaded.skin_id, "warm-paper");
    assert_eq!(reloaded.locale, LocalePreference::EnUs);
    assert!(!reloaded.glass_enabled);
    assert_eq!(reloaded.mono_font.as_deref(), Some("JetBrains Mono"));

    let _ = fs::remove_dir_all(&cfg_dir);
    Ok(())
}
