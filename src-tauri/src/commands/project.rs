#![allow(clippy::needless_pass_by_value)]

use std::sync::Arc;

use tauri::{AppHandle, Emitter, Manager, State};
use uuid::Uuid;

use crate::contracts::{
    ProjectConfig, ProjectConfigPatch, ProjectSummary, WindowOpenProjectResult, WorkspaceKind,
};
use crate::error::{AppError, ErrorCode};
use crate::services::platform::encode_query_component;
use crate::services::platform::quick_terminal::build_workspace_window;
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

pub fn close_orphan_peek_windows(app: &AppHandle, owner_label: &str) {
    let state = app.state::<AppState>();
    let orphan_labels: Vec<String> = state
        .peek_sources
        .lock()
        .ok()
        .map(|mut sources| {
            let matched: Vec<String> = sources
                .iter()
                .filter(|(_, src)| src.as_str() == owner_label)
                .map(|(lbl, _)| lbl.clone())
                .collect();
            for lbl in &matched {
                sources.remove(lbl);
            }
            matched
        })
        .unwrap_or_default();
    for label in orphan_labels {
        if let Some(peek_win) = app.get_webview_window(&label) {
            let _ = peek_win.close();
        }
    }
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
        if let Ok(mut kinds) = state.window_kinds.lock() {
            kinds.insert(window_label.clone(), WorkspaceKind::Welcome);
        }
        state.fs_watcher.unwatch_window(&window_label);
        if let Some(win) = app.get_webview_window(&window_label) {
            let _ = win.set_title("Aiter");
        }
        return Ok(None);
    };

    let cfg_svc = state.config_service.clone();
    let cfg = tauri::async_runtime::spawn_blocking(move || cfg_svc.open_project(&root))
        .await
        .map_err(|err| AppError::new(ErrorCode::ConfigIoError, err.to_string()))??;

    if let Ok(mut map) = state.window_projects.lock() {
        map.insert(window_label.clone(), cfg.path.clone());
    }
    if let Ok(mut kinds) = state.window_kinds.lock() {
        kinds.insert(window_label.clone(), WorkspaceKind::LocalProject);
    }
    state
        .fs_watcher
        .watch_project(&app, &window_label, &cfg.path);
    if let Some(win) = app.get_webview_window(&window_label) {
        let _ = win.set_title(&format!("Aiter — {}", cfg.name));
    }
    Ok(Some(cfg))
}

fn find_live_project_window(
    app: &AppHandle,
    canonical_path: &str,
    ignore_label: Option<&str>,
) -> Option<String> {
    let state = app.state::<AppState>();
    let mut found = None;
    if let Ok(mut map) = state.window_projects.lock() {
        let mut dead = Vec::new();
        for (lbl, path) in map.iter() {
            if app.get_webview_window(lbl).is_none() {
                dead.push(lbl.clone());
                continue;
            }
            if found.is_none() && path == canonical_path && ignore_label != Some(lbl.as_str()) {
                found = Some(lbl.clone());
            }
        }
        if !dead.is_empty() {
            if let Ok(mut kinds) = state.window_kinds.lock() {
                for lbl in &dead {
                    kinds.remove(lbl);
                }
            }
            for lbl in dead {
                map.remove(&lbl);
            }
        }
    }
    found
}

pub fn open_project_from_external(
    app: &AppHandle,
    project_root: &str,
) -> Result<WindowOpenProjectResult, AppError> {
    let state = app.state::<AppState>();
    let cfg = state.config_service.open_project(project_root)?;
    if let Some(label) = find_live_project_window(app, &cfg.path, None) {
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

    let welcome_label = {
        let kinds = state.window_kinds.lock().ok();
        let projects = state.window_projects.lock().ok();
        kinds.and_then(|k| {
            k.iter()
                .find(|(lbl, kind)| {
                    **kind == WorkspaceKind::Welcome
                        && projects.as_ref().is_none_or(|p| !p.contains_key(*lbl))
                        && app.get_webview_window(lbl).is_some()
                })
                .map(|(lbl, _)| lbl.clone())
        })
    };
    if let Some(label) = welcome_label {
        if let Some(win) = app.get_webview_window(&label) {
            let _ = win.show();
            let _ = win.unminimize();
            let _ = win.set_focus();
            let _ = app.emit_to(&label, "open-project-path", cfg.path.clone());
            return Ok(WindowOpenProjectResult {
                window_label: label,
                created: false,
                project_root: cfg.path,
            });
        }
    }

    open_or_focus_project_window(app, &cfg.path, None)
}

pub fn open_or_focus_project_window(
    app: &AppHandle,
    project_root: &str,
    replace_window_label: Option<String>,
) -> Result<WindowOpenProjectResult, AppError> {
    let state = app.state::<AppState>();
    let cfg = state.config_service.open_project(project_root)?;

    if let Some(label) = find_live_project_window(app, &cfg.path, replace_window_label.as_deref()) {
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
            close_orphan_peek_windows(app, &target_label);
            if let Ok(mut map) = state.window_projects.lock() {
                map.insert(target_label.clone(), cfg.path.clone());
            }
            if let Ok(mut kinds) = state.window_kinds.lock() {
                kinds.insert(target_label.clone(), WorkspaceKind::LocalProject);
            }
            state
                .fs_watcher
                .watch_project(app, &target_label, &cfg.path);
            let _ = win.set_title(&format!("Aiter — {}", cfg.name));
            return Ok(WindowOpenProjectResult {
                window_label: target_label,
                created: false,
                project_root: cfg.path,
            });
        }
    }

    let new_label = format!("project-{}", Uuid::new_v4().simple());
    let encoded_path = encode_query_component(&cfg.path);
    let url = format!("index.html?project={encoded_path}");
    let _win = build_workspace_window(app, &new_label, &format!("Aiter — {}", cfg.name), &url)?;

    if let Ok(mut map) = state.window_projects.lock() {
        map.insert(new_label.clone(), cfg.path.clone());
    }
    if let Ok(mut kinds) = state.window_kinds.lock() {
        kinds.insert(new_label.clone(), WorkspaceKind::LocalProject);
    }

    Ok(WindowOpenProjectResult {
        window_label: new_label,
        created: true,
        project_root: cfg.path,
    })
}

#[tauri::command]
pub async fn window_open_project(
    app: AppHandle,
    project_root: String,
    replace_window_label: Option<String>,
) -> Result<WindowOpenProjectResult, AppError> {
    tauri::async_runtime::spawn_blocking(move || {
        open_or_focus_project_window(&app, &project_root, replace_window_label)
    })
    .await
    .map_err(|err| AppError::new(ErrorCode::ConfigIoError, err.to_string()))?
}

#[tauri::command]
pub async fn window_close_cleanup(
    app: AppHandle,
    state: State<'_, AppState>,
    window_label: String,
) -> Result<(), AppError> {
    close_orphan_peek_windows(&app, &window_label);
    state.fs_watcher.unwatch_window(&window_label);
    if let Ok(mut map) = state.window_projects.lock() {
        map.remove(&window_label);
    }
    if let Ok(mut kinds) = state.window_kinds.lock() {
        kinds.remove(&window_label);
    }
    let pty_manager = Arc::clone(&state.pty_manager);
    tauri::async_runtime::spawn_blocking(move || pty_manager.kill_by_window(&window_label))
        .await
        .map_err(|err| AppError::new(ErrorCode::PtyKillFailed, err.to_string()))?;
    Ok(())
}
