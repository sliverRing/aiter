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
    window: tauri::Window,
    state: State<'_, AppState>,
    project_root: String,
    patch: ProjectConfigPatch,
) -> Result<ProjectConfig, AppError> {
    if state
        .window_registry
        .window_remote_snapshot(window.label())
        .0
        == WorkspaceKind::RemoteSftp
    {
        return Err(AppError::new(
            ErrorCode::InvalidInput,
            "Project config cannot be saved from a Remote SFTP workspace",
        ));
    }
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
    let orphan_labels = state.window_registry.take_orphan_peeks(owner_label);
    for label in orphan_labels {
        if let Some(peek_win) = app.get_webview_window(&label) {
            let _ = peek_win.close();
        }
    }
}

#[tauri::command]
pub async fn window_register_project(
    app: AppHandle,
    window: tauri::Window,
    state: State<'_, AppState>,
    _window_label: Option<String>,
    project_root: Option<String>,
) -> Result<Option<ProjectConfig>, AppError> {
    let window_label = window.label().to_string();
    let Some(root) = project_root.filter(|s| !s.trim().is_empty()) else {
        state
            .window_registry
            .set_kind(&window_label, WorkspaceKind::Welcome);
        state.fs_watcher.unwatch_window(&window_label);
        if let Some(win) = app.get_webview_window(&window_label) {
            let _ = win.set_title("Aiter");
        }
        crate::sync_live_window_session(&app);
        return Ok(None);
    };

    let cfg_svc = state.config_service.clone();
    let cfg = tauri::async_runtime::spawn_blocking(move || cfg_svc.open_project(&root))
        .await
        .map_err(|err| AppError::new(ErrorCode::ConfigIoError, err.to_string()))??;

    state
        .window_registry
        .register_local_project(&window_label, &cfg.path);
    state
        .ide_bridge
        .sync_open_workspaces(&state.window_registry.list_local_project_roots());
    let path_env = state
        .env_service
        .get_or_probe()
        .env_map
        .get("PATH")
        .cloned();
    state.fs_watcher.watch_project(
        &window_label,
        &cfg.path,
        path_env,
        Arc::new(crate::TauriFsWatchSink { app: app.clone() }),
    );
    if let Some(win) = app.get_webview_window(&window_label) {
        let _ = win.set_title(&format!("Aiter — {}", cfg.name));
    }
    crate::sync_live_window_session(&app);
    Ok(Some(cfg))
}

fn find_live_project_window(
    app: &AppHandle,
    canonical_path: &str,
    ignore_label: Option<&str>,
) -> Option<String> {
    app.state::<AppState>()
        .window_registry
        .find_live_project_window(canonical_path, ignore_label, |lbl| {
            app.get_webview_window(lbl).is_some()
        })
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

    let welcome_label = state
        .window_registry
        .find_live_welcome_window(|lbl| app.get_webview_window(lbl).is_some());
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
            state
                .window_registry
                .register_local_project(&target_label, &cfg.path);
            let path_env = state
                .env_service
                .get_or_probe()
                .env_map
                .get("PATH")
                .cloned();
            state.fs_watcher.watch_project(
                &target_label,
                &cfg.path,
                path_env,
                Arc::new(crate::TauriFsWatchSink { app: app.clone() }),
            );
            let _ = win.set_title(&format!("Aiter — {}", cfg.name));
            crate::sync_live_window_session(app);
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

    state
        .window_registry
        .register_local_project(&new_label, &cfg.path);
    crate::sync_live_window_session(app);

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
    window: tauri::Window,
    state: State<'_, AppState>,
    _window_label: Option<String>,
) -> Result<(), AppError> {
    let window_label = window.label().to_string();
    close_orphan_peek_windows(&app, &window_label);
    state.fs_watcher.unwatch_window(&window_label);
    state.window_registry.remove_window(&window_label);
    state.ide_bridge.remove_window(&window_label);
    crate::sync_live_window_session(&app);
    let pty_manager = Arc::clone(&state.pty_manager);
    tauri::async_runtime::spawn_blocking(move || pty_manager.kill_by_window(&window_label))
        .await
        .map_err(|err| AppError::new(ErrorCode::PtyKillFailed, err.to_string()))?;
    Ok(())
}

#[tauri::command]
pub fn window_close_check_return_welcome(
    app: AppHandle,
    window: tauri::Window,
    state: State<'_, AppState>,
    _window_label: Option<String>,
) -> Result<bool, AppError> {
    let window_label = window.label();
    let (kind, _) = state.window_registry.window_snapshot(window_label);
    if kind == WorkspaceKind::Welcome {
        return Ok(false);
    }
    let has_other_window = app.webview_windows().keys().any(|lbl| {
        lbl != window_label
            && lbl != crate::services::platform::quick_terminal::QUICK_TERMINAL_LABEL
            && !lbl.starts_with("peek-")
    });
    Ok(!has_other_window)
}
