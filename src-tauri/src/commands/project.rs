#![allow(clippy::needless_pass_by_value)]

use std::path::PathBuf;
use std::sync::Arc;

use tauri::{AppHandle, Manager, State, Theme, TitleBarStyle, WebviewUrl, WebviewWindowBuilder};
use uuid::Uuid;

use crate::contracts::{
    ProjectConfig, ProjectConfigPatch, ProjectSummary, WindowOpenProjectResult,
};
use crate::error::{AppError, ErrorCode};
use crate::services::window_chrome::configure_window_chrome;
use crate::AppState;

#[tauri::command]
pub async fn project_list_recent(
    state: State<'_, AppState>,
) -> Result<Vec<ProjectSummary>, AppError> {
    let cfg = state.config_service.clone();
    tauri::async_runtime::spawn_blocking(move || cfg.list_recent_projects())
        .await
        .map_err(|err| AppError::new(ErrorCode::ConfigIoError, err.to_string()))?
}

#[tauri::command]
pub async fn project_get_config(
    state: State<'_, AppState>,
    project_root: String,
) -> Result<ProjectConfig, AppError> {
    let cfg = state.config_service.clone();
    tauri::async_runtime::spawn_blocking(move || cfg.get_project(&project_root))
        .await
        .map_err(|err| AppError::new(ErrorCode::ConfigIoError, err.to_string()))?
}

#[tauri::command]
pub async fn project_save_config(
    state: State<'_, AppState>,
    project_root: String,
    patch: ProjectConfigPatch,
) -> Result<ProjectConfig, AppError> {
    let cfg = state.config_service.clone();
    tauri::async_runtime::spawn_blocking(move || cfg.save_project_patch(&project_root, patch))
        .await
        .map_err(|err| AppError::new(ErrorCode::ConfigIoError, err.to_string()))?
}

#[tauri::command]
pub async fn project_remove_recent(
    state: State<'_, AppState>,
    project_root: String,
) -> Result<(), AppError> {
    let cfg = state.config_service.clone();
    tauri::async_runtime::spawn_blocking(move || cfg.remove_recent_project(&project_root))
        .await
        .map_err(|err| AppError::new(ErrorCode::ConfigIoError, err.to_string()))?
}

#[tauri::command]
pub async fn window_register_project(
    app: AppHandle,
    state: State<'_, AppState>,
    window_label: String,
    project_root: Option<String>,
) -> Result<Option<ProjectConfig>, AppError> {
    let Some(root) = project_root.filter(|s| !s.trim().is_empty()) else {
        if let Ok(mut map) = state.window_projects.lock() {
            map.remove(&window_label);
        }
        state.fs_watcher.unwatch_window(&window_label);
        return Ok(None);
    };

    let cfg_svc = state.config_service.clone();
    let cfg = tauri::async_runtime::spawn_blocking(move || cfg_svc.open_project(&root))
        .await
        .map_err(|err| AppError::new(ErrorCode::ConfigIoError, err.to_string()))??;

    if let Ok(mut map) = state.window_projects.lock() {
        map.insert(window_label.clone(), cfg.path.clone());
    }
    state
        .fs_watcher
        .watch_project(&app, &window_label, &cfg.path);
    if let Some(win) = app.get_webview_window(&window_label) {
        let _ = win.set_title(&format!("AICLI — {}", cfg.name));
    }
    Ok(Some(cfg))
}

#[tauri::command]
pub async fn window_open_project(
    app: AppHandle,
    state: State<'_, AppState>,
    project_root: String,
    replace_window_label: Option<String>,
) -> Result<WindowOpenProjectResult, AppError> {
    let cfg_svc = state.config_service.clone();
    let cfg = tauri::async_runtime::spawn_blocking(move || cfg_svc.open_project(&project_root))
        .await
        .map_err(|err| AppError::new(ErrorCode::ConfigIoError, err.to_string()))??;

    let existing_label = state.window_projects.lock().ok().and_then(|map| {
        map.iter()
            .find(|(lbl, path)| {
                *path == &cfg.path && replace_window_label.as_deref() != Some(lbl.as_str())
            })
            .map(|(lbl, _)| lbl.clone())
    });

    if let Some(label) = existing_label {
        if let Some(win) = app.get_webview_window(&label) {
            let _ = win.show();
            let _ = win.unminimize();
            let _ = win.set_focus();
            return Ok(WindowOpenProjectResult {
                window_label: label,
                created: false,
                project_root: cfg.path,
            });
        }
    }

    if let Some(target_label) = replace_window_label {
        if let Some(win) = app.get_webview_window(&target_label) {
            if let Ok(mut map) = state.window_projects.lock() {
                map.insert(target_label.clone(), cfg.path.clone());
            }
            state
                .fs_watcher
                .watch_project(&app, &target_label, &cfg.path);
            let _ = win.set_title(&format!("AICLI — {}", cfg.name));
            return Ok(WindowOpenProjectResult {
                window_label: target_label,
                created: false,
                project_root: cfg.path,
            });
        }
    }

    let new_label = format!("project-{}", Uuid::new_v4().simple());
    let encoded_path = encode_query_component(&cfg.path);
    let url = WebviewUrl::App(PathBuf::from(format!("index.html?project={encoded_path}")));
    let builder = WebviewWindowBuilder::new(&app, &new_label, url)
        .title(format!("AICLI — {}", cfg.name))
        .inner_size(1240.0, 820.0)
        .min_inner_size(820.0, 540.0)
        .transparent(true)
        .hidden_title(true)
        .title_bar_style(TitleBarStyle::Overlay)
        .theme(Some(Theme::Dark));
    #[cfg(target_os = "macos")]
    let builder = builder
        .accept_first_mouse(true)
        .traffic_light_position(tauri::LogicalPosition::new(14.0, 22.0));
    let win = builder
        .build()
        .map_err(|err| AppError::new(ErrorCode::InternalError, err.to_string()))?;

    if let Ok(mut map) = state.window_projects.lock() {
        map.insert(new_label.clone(), cfg.path.clone());
    }
    let win_chrome = win.clone();
    let _ = app.run_on_main_thread(move || configure_window_chrome(&win_chrome));

    Ok(WindowOpenProjectResult {
        window_label: new_label,
        created: true,
        project_root: cfg.path,
    })
}

#[tauri::command]
pub async fn window_close_cleanup(
    state: State<'_, AppState>,
    window_label: String,
) -> Result<(), AppError> {
    state.fs_watcher.unwatch_window(&window_label);
    if let Ok(mut map) = state.window_projects.lock() {
        map.remove(&window_label);
    }
    let pty_manager = Arc::clone(&state.pty_manager);
    tauri::async_runtime::spawn_blocking(move || pty_manager.kill_by_window(&window_label))
        .await
        .map_err(|err| AppError::new(ErrorCode::PtyKillFailed, err.to_string()))?;
    Ok(())
}

fn encode_query_component(raw: &str) -> String {
    use std::fmt::Write;
    let mut out = String::with_capacity(raw.len());
    for byte in raw.bytes() {
        if matches!(byte, b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~') {
            out.push(char::from(byte));
        } else {
            let _ = write!(out, "%{byte:02X}");
        }
    }
    out
}
