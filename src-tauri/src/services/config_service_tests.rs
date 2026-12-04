use std::fs;
use std::path::PathBuf;

use crate::contracts::{
    AppSettings, LocalePreference, ProjectConfigPatch, PromptSnippet, TerminalCursorStyle,
};
use crate::error::AppError;
use crate::services::env_probe::EnvService;

use super::ConfigService;

fn temp_dir(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("aiter_cfg_test_{name}_{}", std::process::id()));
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
    assert!(presets.iter().any(|p| p.id == "shell"));

    let detected = svc.detect_presets(&EnvService::new(), true)?;
    assert_eq!(
        detected.get("shell").map(|d| (d.installed, d.status)),
        Some((true, crate::contracts::DetectStatus::InPath))
    );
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
        assert_eq!(fs::read_dir(&proj).map_or(99, Iterator::count), 0);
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

    let latest = svc.latest_existing_project_path()?;
    assert_eq!(latest.as_deref(), Some(updated.path.as_str()));
    let _ = fs::remove_dir_all(&first_proj);
    let fallback_latest = svc.latest_existing_project_path()?;
    assert_ne!(fallback_latest.as_deref(), Some(updated.path.as_str()));
    assert!(fallback_latest.is_some());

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
#[allow(clippy::too_many_lines)]
fn reads_default_settings_and_persists_updates() -> Result<(), AppError> {
    let cfg_dir = temp_dir("settings");
    let svc = ConfigService::new(cfg_dir.clone());

    let initial = svc.get_settings()?;
    assert_eq!(initial.skin_id, "obsidian-pro");
    assert_eq!(initial.locale, LocalePreference::System);
    assert_eq!(initial.glass_enabled, cfg!(target_os = "macos"));

    let toggled_glass = !initial.glass_enabled;
    let updated = AppSettings {
        skin_id: "warm-paper".to_string(),
        locale: LocalePreference::EnUs,
        glass_enabled: toggled_glass,
        fx_enabled: true,
        mono_font: Some("JetBrains Mono".to_string()),
        terminal_font_size: 16,
        terminal_line_height: 1.4,
        terminal_scrollback: 25_000,
        terminal_cursor_style: TerminalCursorStyle::Bar,
        terminal_cursor_blink: false,
        copy_on_select: true,
        tray_enabled: false,
        quick_terminal_enabled: true,
        quick_terminal_hotkey: "Ctrl+`".to_string(),
        quick_terminal_hide_on_blur: false,
        quick_terminal_width: 960,
        quick_terminal_height: 520,
        format_on_save: true,
        editor_vim_mode: true,
        lsp_enabled: false,
        lsp_idle_timeout_secs: 600,
        allow_scrollback_clear: false,
        mac_option_is_meta: false,
        terminal_min_contrast: 3.0,
        background_enabled: true,
        background_path: Some("/tmp/wallpaper.mp4".to_string()),
        background_kind: crate::contracts::BackgroundMediaKind::Video,
        background_coverage: crate::contracts::BackgroundCoverage::Workspace,
        background_fit: crate::contracts::BackgroundFit::Cover,
        background_blur_px: 8.0,
        background_opacity: 0.35,
        omni_auto_mount_enabled: true,
    };
    svc.save_settings(&updated)?;

    let reloaded = svc.get_settings()?;
    assert!(reloaded.background_enabled);
    assert_eq!(
        reloaded.background_path.as_deref(),
        Some("/tmp/wallpaper.mp4")
    );
    assert_eq!(
        reloaded.background_coverage,
        crate::contracts::BackgroundCoverage::Workspace
    );
    assert!((reloaded.background_blur_px - 8.0).abs() < 0.01);
    assert!((reloaded.background_opacity - 0.35).abs() < 0.01);
    assert!(!reloaded.mac_option_is_meta);
    assert!((reloaded.terminal_min_contrast - 3.0).abs() < 0.01);
    assert_eq!(reloaded.skin_id, "warm-paper");
    assert_eq!(reloaded.locale, LocalePreference::EnUs);
    assert_eq!(reloaded.glass_enabled, toggled_glass);
    assert_eq!(reloaded.mono_font.as_deref(), Some("JetBrains Mono"));
    assert_eq!(reloaded.terminal_font_size, 16);
    assert!((reloaded.terminal_line_height - 1.4).abs() < 0.001);
    assert_eq!(reloaded.terminal_scrollback, 25_000);
    assert_eq!(reloaded.terminal_cursor_style, TerminalCursorStyle::Bar);
    assert!(!reloaded.terminal_cursor_blink);
    assert!(reloaded.copy_on_select);
    assert!(!reloaded.tray_enabled);
    assert_eq!(reloaded.quick_terminal_hotkey, "Ctrl+`");
    assert!(!reloaded.quick_terminal_hide_on_blur);
    assert_eq!(reloaded.quick_terminal_width, 960);
    assert_eq!(reloaded.quick_terminal_height, 520);

    // Out-of-range values should be clamped on save, and partial JSON fills defaults via #[serde(default)].
    let clamped = AppSettings {
        terminal_font_size: 99,
        terminal_line_height: 5.0,
        terminal_scrollback: 100,
        quick_terminal_width: 200,
        quick_terminal_height: 9999,
        quick_terminal_hotkey: "   ".to_string(),
        ..updated
    };
    svc.save_settings(&clamped)?;
    let after_clamp = svc.get_settings()?;
    assert_eq!(after_clamp.terminal_font_size, 28);
    assert!((after_clamp.terminal_line_height - 2.0).abs() < 0.001);
    assert_eq!(after_clamp.terminal_scrollback, 1_000);
    assert_eq!(after_clamp.quick_terminal_width, 520);
    assert_eq!(after_clamp.quick_terminal_height, 1000);
    assert_eq!(after_clamp.quick_terminal_hotkey, "Alt+Space");

    let partial_json = r#"{"skinId":"crt-hacker"}"#;
    fs::write(cfg_dir.join("settings.json"), partial_json)
        .map_err(|err| AppError::new(crate::error::ErrorCode::ConfigIoError, err.to_string()))?;
    let from_partial = svc.get_settings()?;
    assert_eq!(from_partial.skin_id, "crt-hacker");
    assert_eq!(from_partial.terminal_font_size, 13);
    assert!((from_partial.terminal_line_height - 1.25).abs() < 0.001);
    assert_eq!(from_partial.terminal_scrollback, 10_000);
    assert_eq!(
        from_partial.terminal_cursor_style,
        TerminalCursorStyle::Block
    );
    assert!(from_partial.terminal_cursor_blink);
    assert!(!from_partial.copy_on_select);

    let _ = fs::remove_dir_all(&cfg_dir);
    Ok(())
}

#[test]
fn save_presets_invalidates_detect_cache_and_remove_recent_matches_variants() -> Result<(), AppError>
{
    let cfg_dir = temp_dir("cache_remove");
    let projects_root = temp_dir("cache_remove_proj");
    let proj = projects_root.join("my-repo");
    let _ = fs::create_dir_all(&proj);
    let svc = ConfigService::new(cfg_dir.clone());
    let env_svc = EnvService::new();

    let first = svc.detect_presets(&env_svc, false)?;
    assert!(!first.contains_key("custom-echo"));

    let mut presets = svc.list_presets()?;
    presets.push(crate::contracts::CliPreset {
        id: "custom-echo".to_string(),
        name: "Echo Tool".to_string(),
        short_label: "echo".to_string(),
        icon: crate::contracts::CliIconId::CliShell,
        command: String::new(),
        args: Vec::new(),
        resume_args: None,
        detect_bin: None,
        env: None,
        file_ref_template: "{{relPath}} ".to_string(),
        line_ref_template: "{{relPath}}:{{startLine}}-{{endLine}} ".to_string(),
        newline_sequence: "\\n".to_string(),
        image_paste_mode: crate::contracts::ImagePasteMode::Path,
        triggers: Vec::new(),
        builtin: false,
        enabled: true,
        order: 99,
    });
    svc.save_presets(&presets)?;
    let refreshed = svc.detect_presets(&env_svc, false)?;
    assert!(refreshed.contains_key("custom-echo"));

    let opened = svc.open_project(&proj.to_string_lossy())?;
    assert_eq!(svc.list_recent_projects()?.len(), 1);
    svc.remove_recent_project(&format!("{}/", opened.path))?;
    assert!(svc.list_recent_projects()?.is_empty());

    let modified = svc
        .list_presets()?
        .into_iter()
        .map(|mut p| {
            if p.id == "codex" {
                p.args = Vec::new();
            }
            p
        })
        .collect::<Vec<_>>();
    svc.save_presets(&modified)?;
    let reset = svc.reset_builtin_presets()?;
    assert!(reset
        .iter()
        .any(|p| p.id == "codex" && p.args == ["--disable", "tui_workspace"]));
    assert!(reset.iter().any(|p| p.id == "custom-echo"));

    let _ = fs::remove_dir_all(&cfg_dir);
    let _ = fs::remove_dir_all(&projects_root);
    Ok(())
}

#[test]
fn presets_tolerant_loader_drops_retired_builtin_and_keeps_custom() -> Result<(), AppError> {
    let cfg_dir = temp_dir("tolerant_presets");
    let svc = ConfigService::new(cfg_dir.clone());
    let raw = r#"[
      {
        "id": "retired-tool",
        "name": "Retired Tool",
        "shortLabel": "Retired",
        "icon": "cli-retired",
        "command": "retired",
        "args": [],
        "resumeArgs": null,
        "env": null,
        "detectBin": "retired",
        "fileRefTemplate": "{{relPath}} ",
        "lineRefTemplate": "{{relPath}}:{{startLine}}-{{endLine}} ",
        "newlineSequence": "\\n",
        "imagePasteMode": "path",
        "triggers": [],
        "builtin": true,
        "enabled": true,
        "order": 9
      },
      {
        "id": "custom-tool",
        "name": "Custom Tool",
        "shortLabel": "Custom",
        "icon": "cli-custom",
        "command": "custom",
        "args": [],
        "resumeArgs": null,
        "env": null,
        "detectBin": "custom",
        "fileRefTemplate": "{{relPath}} ",
        "lineRefTemplate": "{{relPath}}:{{startLine}}-{{endLine}} ",
        "newlineSequence": "\\n",
        "imagePasteMode": "path",
        "triggers": [],
        "builtin": false,
        "enabled": true,
        "order": 99
      }
    ]"#;
    fs::write(cfg_dir.join("presets.json"), raw)
        .map_err(|err| AppError::new(crate::error::ErrorCode::ConfigIoError, err.to_string()))?;

    let loaded = svc.list_presets()?;
    assert!(!loaded.iter().any(|p| p.id == "retired-tool"));
    assert!(loaded.iter().any(|p| p.id == "custom-tool"));
    assert!(loaded.iter().any(|p| p.id == "claude"));
    assert!(loaded.iter().any(|p| p.id == "codex"));
    assert!(loaded.iter().any(|p| p.id == "antigravity"));
    assert!(loaded.iter().any(|p| p.id == "opencode"));
    assert!(loaded.iter().any(|p| p.id == "shell"));

    let _ = fs::remove_dir_all(&cfg_dir);
    Ok(())
}
