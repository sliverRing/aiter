use std::collections::HashMap;
use std::fs;
use std::path::Path;
use std::sync::{Arc, Mutex};

use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::{Emitter, Manager, RunEvent, WindowEvent};

use crate::services::config_service::ConfigService;
use crate::services::env_probe::EnvService;
use crate::services::fs_watcher::FsWatcherManager;
use crate::services::pty_service::{PortablePtyManager, PtyManager};
use crate::services::window_chrome::configure_window_chrome;

pub mod commands;
pub mod contracts;
pub mod error;
pub mod services;

fn install_app_menu(app: &tauri::App) -> tauri::Result<()> {
    let menu = Menu::default(app.handle())?;
    if let Some(file_submenu) = menu
        .items()?
        .into_iter()
        .filter_map(|item| item.as_submenu().cloned())
        .find(|sub| sub.text().ok().as_deref() == Some("File"))
    {
        let open_item = MenuItem::with_id(
            app,
            "file.open-project",
            "Open Project...",
            true,
            Some("CmdOrCtrl+O"),
        )?;
        let open_new_win_item = MenuItem::with_id(
            app,
            "file.open-project-new-window",
            "Open Project in New Window...",
            true,
            Some("CmdOrCtrl+Shift+O"),
        )?;
        let separator = PredefinedMenuItem::separator(app)?;
        file_submenu.prepend_items(&[&open_item, &open_new_win_item, &separator])?;
    }
    app.set_menu(menu)?;
    Ok(())
}

pub const LEGACY_APP_DATA_DIR_NAME: &str = "com.aicli.desktop";

fn copy_dir_non_destructive(src: &Path, dst: &Path) {
    let Ok(entries) = fs::read_dir(src) else {
        return;
    };
    if fs::create_dir_all(dst).is_err() {
        return;
    }
    for entry in entries.flatten() {
        let src_path = entry.path();
        let dst_path = dst.join(entry.file_name());
        if src_path.is_dir() {
            copy_dir_non_destructive(&src_path, &dst_path);
        } else if src_path.is_file() && !dst_path.exists() {
            let _ = fs::copy(&src_path, &dst_path);
        }
    }
}

pub fn migrate_legacy_app_data(target_dir: &Path) {
    if target_dir.join("settings.json").exists() || target_dir.join("projects.json").exists() {
        return;
    }
    let Some(parent) = target_dir.parent() else {
        return;
    };
    let legacy_dir = parent.join(LEGACY_APP_DATA_DIR_NAME);
    if !legacy_dir.is_dir() || legacy_dir == target_dir {
        return;
    }
    if fs::create_dir_all(target_dir).is_err() {
        return;
    }
    for file_name in [
        "settings.json",
        "projects.json",
        "presets.json",
        "snippets.json",
    ] {
        let src = legacy_dir.join(file_name);
        let dst = target_dir.join(file_name);
        if src.is_file() && !dst.exists() {
            let _ = fs::copy(&src, &dst);
        }
    }
    let src_themes = legacy_dir.join("themes");
    if src_themes.is_dir() {
        copy_dir_non_destructive(&src_themes, &target_dir.join("themes"));
    }
}

pub fn handle_menu_event_id(id: &str) -> Option<&'static str> {
    match id {
        "file.open-project" => Some("auto"),
        "file.open-project-new-window" => Some("new-window"),
        _ => None,
    }
}

fn handle_menu_event(app: &tauri::AppHandle, event: &tauri::menu::MenuEvent) {
    let Some(mode) = handle_menu_event_id(event.id().as_ref()) else {
        return;
    };
    let windows = app.webview_windows();
    let target = windows
        .values()
        .find(|w| w.is_focused().unwrap_or(false))
        .cloned()
        .or_else(|| app.get_webview_window("main"))
        .or_else(|| windows.into_values().next());
    if let Some(window) = target {
        let _ = app.emit_to(window.label(), "menu-open-project", mode);
    }
}

pub struct AppState {
    pub env_service: EnvService,
    pub pty_manager: Arc<dyn PtyManager>,
    pub config_service: ConfigService,
    pub fs_watcher: FsWatcherManager,
    pub window_projects: Mutex<HashMap<String, String>>,
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let env_service = EnvService::new();
    env_service.warm_up();
    let pty_manager: Arc<dyn PtyManager> = Arc::new(PortablePtyManager::new(env_service.clone()));

    let builder = tauri::Builder::default()
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .invoke_handler(tauri::generate_handler![
            commands::pty::pty_spawn,
            commands::pty::pty_write,
            commands::pty::pty_write_batch,
            commands::pty::pty_resize,
            commands::pty::pty_kill,
            commands::pty::pty_read_tail,
            commands::env::env_get_summary,
            commands::window::window_set_vibrancy,
            commands::window::window_notify,
            commands::window::window_detach_peek,
            commands::window::window_emit_peek_inject,
            commands::window::window_emit_peek_closed,
            commands::fs::fs_read_dir,
            commands::fs::fs_fuzzy_search,
            commands::fs::fs_create_entry,
            commands::fs::fs_rename_entry,
            commands::fs::fs_trash_entry,
            commands::fs::fs_reveal_in_os,
            commands::fs::fs_read_file,
            commands::fs::fs_write_file,
            commands::git::git_status,
            commands::git::git_diff_file,
            commands::git::git_discard_file,
            commands::clipboard::clipboard_save_image,
            commands::preset::presets_list,
            commands::preset::presets_save,
            commands::preset::presets_detect,
            commands::snippet::snippets_list,
            commands::snippet::snippets_save,
            commands::settings::settings_get,
            commands::settings::settings_save,
            commands::project::project_list_recent,
            commands::project::project_get_config,
            commands::project::project_save_config,
            commands::project::project_remove_recent,
            commands::project::window_register_project,
            commands::project::window_open_project,
            commands::project::window_close_cleanup,
        ])
        .on_menu_event(|app, event| handle_menu_event(app, &event))
        .on_window_event(|window, event| {
            if matches!(event, WindowEvent::Destroyed) {
                let label = window.label().to_string();
                let state = window.state::<AppState>();
                state.fs_watcher.unwatch_window(&label);
                if let Ok(mut map) = state.window_projects.lock() {
                    map.remove(&label);
                }
                let pty_mgr = Arc::clone(&state.pty_manager);
                tauri::async_runtime::spawn_blocking(move || pty_mgr.kill_by_window(&label));
            }
        })
        .setup(move |app| {
            install_app_menu(app)?;
            let data_dir = app.path().app_data_dir()?;
            migrate_legacy_app_data(&data_dir);
            let config_service = ConfigService::new(data_dir);
            std::thread::spawn(|| {
                let _ = crate::services::clipboard_service::cleanup_stale_clips(
                    &std::env::temp_dir(),
                    std::time::Duration::from_secs(24 * 3600),
                );
            });
            app.manage(AppState {
                env_service,
                pty_manager,
                config_service,
                fs_watcher: FsWatcherManager::default(),
                window_projects: Mutex::new(HashMap::new()),
            });
            if let Some(window) = app.get_webview_window("main") {
                configure_window_chrome(&window);
            }
            Ok(())
        });

    let app = match builder.build(tauri::generate_context!()) {
        Ok(app) => app,
        Err(err) => {
            eprintln!("Fatal Tauri build error: {err}");
            return;
        }
    };

    app.run(|app_handle, event| {
        if matches!(event, RunEvent::Exit) {
            app_handle.state::<AppState>().pty_manager.kill_all();
        }
    });
}

#[cfg(test)]
mod tests {
    use std::fs;
    use std::path::PathBuf;

    use super::{migrate_legacy_app_data, LEGACY_APP_DATA_DIR_NAME};

    fn temp_base(name: &str) -> PathBuf {
        let dir =
            std::env::temp_dir().join(format!("aiter_lib_test_{name}_{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        let _ = fs::create_dir_all(&dir);
        dir
    }

    #[test]
    fn migrates_legacy_data_non_destructively() -> Result<(), Box<dyn std::error::Error>> {
        let root = temp_base("migrate");
        let legacy = root.join(LEGACY_APP_DATA_DIR_NAME);
        let target = root.join("com.sliver.aiter.desktop");
        fs::create_dir_all(legacy.join("themes"))?;
        fs::write(legacy.join("settings.json"), r#"{"skinId":"crt-hacker"}"#)?;
        fs::write(legacy.join("projects.json"), r#"{"recentOrder":[]}"#)?;
        fs::write(legacy.join("themes").join("custom.json"), "{}")?;

        migrate_legacy_app_data(&target);

        assert_eq!(
            fs::read_to_string(target.join("settings.json"))?,
            r#"{"skinId":"crt-hacker"}"#
        );
        assert!(target.join("projects.json").is_file());
        assert!(target.join("themes").join("custom.json").is_file());

        // Second run must not overwrite newer target files.
        fs::write(target.join("settings.json"), r#"{"skinId":"obsidian-pro"}"#)?;
        migrate_legacy_app_data(&target);
        assert_eq!(
            fs::read_to_string(target.join("settings.json"))?,
            r#"{"skinId":"obsidian-pro"}"#
        );

        let _ = fs::remove_dir_all(&root);
        Ok(())
    }
}
