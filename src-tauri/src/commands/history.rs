#![allow(clippy::needless_pass_by_value)]

use tauri::{Emitter, Manager, State};

use crate::contracts::{
    ActiveAiSessionLocation, AiSessionBindRequest, AiSessionDeleteResult, AiSessionDetail,
    AiSessionSummary, CommandHistoryEntry, DraftHistoryEntry, HistoryScope, HotExitState,
    OmniActionEvent, SessionCliKind, WindowRestorePlan,
};
use crate::error::{AppError, ErrorCode};
use crate::services::history::AiSessionQuery;
use crate::services::platform::resolve_home_dir;
use crate::AppState;

#[tauri::command]
pub async fn history_windows_restore_plan(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
) -> Result<WindowRestorePlan, AppError> {
    let svc = state.history_service.clone();
    let plan =
        tauri::async_runtime::spawn_blocking(move || svc.begin_boot_and_build_restore_plan())
            .await
            .map_err(|err| AppError::new(ErrorCode::ConfigIoError, err.to_string()))??;

    if !plan.quarantined {
        let primary = plan
            .windows
            .iter()
            .find(|w| w.focused)
            .or_else(|| plan.windows.first());
        if let (Some(entry), Some(main_win)) =
            (primary, tauri::Manager::get_webview_window(&app, "main"))
        {
            if let (Some(w), Some(h)) = (entry.width, entry.height) {
                if w >= 520 && h >= 360 {
                    let _ = main_win.set_size(tauri::Size::Logical(tauri::LogicalSize::new(
                        f64::from(w),
                        f64::from(h),
                    )));
                }
            }
            if let (Some(x), Some(y)) = (entry.x, entry.y) {
                if (-10_000..=20_000).contains(&x) && (-10_000..=20_000).contains(&y) {
                    let _ = main_win.set_position(tauri::Position::Logical(
                        tauri::LogicalPosition::new(f64::from(x), f64::from(y)),
                    ));
                }
            }
            if entry.maximized {
                let _ = main_win.maximize();
            }
        }
    }

    Ok(plan)
}

#[tauri::command]
pub async fn history_heartbeat_ack(state: State<'_, AppState>) -> Result<(), AppError> {
    let svc = state.history_service.clone();
    tauri::async_runtime::spawn_blocking(move || svc.ack_boot_heartbeat())
        .await
        .map_err(|err| AppError::new(ErrorCode::ConfigIoError, err.to_string()))?
}

#[tauri::command]
pub async fn history_ai_sessions_scan(
    state: State<'_, AppState>,
    scope: HistoryScope,
    project_root: Option<String>,
    cli_type: Option<SessionCliKind>,
    query: String,
    limit: Option<u32>,
) -> Result<Vec<AiSessionSummary>, AppError> {
    let svc = state.history_service.clone();
    let env_service = state.env_service.clone();
    let home = resolve_home_dir();
    tauri::async_runtime::spawn_blocking(move || {
        let path_env = env_service.get_or_probe().env_map.get("PATH").cloned();
        svc.scan_and_list_ai_sessions(&AiSessionQuery {
            home_dir: std::path::Path::new(&home),
            scope,
            project_root: project_root.as_deref(),
            path_env: path_env.as_deref(),
            cli_filter: cli_type,
            query: &query,
            limit: limit.unwrap_or(50),
        })
    })
    .await
    .map_err(|err| AppError::new(ErrorCode::ConfigIoError, err.to_string()))?
}

#[tauri::command]
pub async fn history_ai_session_read(
    state: State<'_, AppState>,
    id: String,
) -> Result<AiSessionDetail, AppError> {
    let svc = state.history_service.clone();
    tauri::async_runtime::spawn_blocking(move || svc.read_ai_session_detail(&id))
        .await
        .map_err(|err| AppError::new(ErrorCode::ConfigIoError, err.to_string()))?
}

#[tauri::command]
pub async fn history_ai_session_toggle_pin(
    state: State<'_, AppState>,
    id: String,
) -> Result<AiSessionSummary, AppError> {
    let svc = state.history_service.clone();
    tauri::async_runtime::spawn_blocking(move || svc.toggle_pin_ai_session(&id))
        .await
        .map_err(|err| AppError::new(ErrorCode::ConfigIoError, err.to_string()))?
}

#[tauri::command]
pub async fn history_ai_sessions_active(
    state: State<'_, AppState>,
) -> Result<Vec<ActiveAiSessionLocation>, AppError> {
    Ok(state
        .omni_mirror
        .list_active_ai_sessions(state.pty_manager.as_ref()))
}

#[tauri::command]
pub async fn history_ai_session_focus_active(
    app: tauri::AppHandle,
    window_label: String,
    tab_id: String,
    pane_id: String,
) -> Result<bool, AppError> {
    let Some(win) = app.get_webview_window(&window_label) else {
        return Ok(false);
    };
    let _ = win.unminimize();
    let _ = win.show();
    let _ = win.set_focus();
    let event = OmniActionEvent {
        kind: "tab_switch".to_string(),
        tab_id: Some(tab_id),
        pane_id: Some(pane_id),
        ..OmniActionEvent::default()
    };
    app.emit_to(&window_label, "omni-action", event)
        .map_err(|err| AppError::new(ErrorCode::InternalError, err.to_string()))?;
    Ok(true)
}

#[tauri::command]
pub async fn history_ai_session_delete(
    state: State<'_, AppState>,
    id: String,
) -> Result<AiSessionDeleteResult, AppError> {
    let svc = state.history_service.clone();
    let (cli_type, session_id) = {
        let lookup_svc = svc.clone();
        let lookup_id = id.clone();
        tauri::async_runtime::spawn_blocking(move || {
            lookup_svc.lookup_ai_session_identity(&lookup_id)
        })
        .await
        .map_err(|err| AppError::new(ErrorCode::ConfigIoError, err.to_string()))??
    };
    if state
        .omni_mirror
        .find_active_ai_session(state.pty_manager.as_ref(), cli_type, &session_id)
        .is_some()
    {
        return Err(AppError::new(
            ErrorCode::InvalidInput,
            "Session is currently open in an active pane",
        ));
    }
    let env_service = state.env_service.clone();
    let home = resolve_home_dir();
    tauri::async_runtime::spawn_blocking(move || {
        let path_env = env_service.get_or_probe().env_map.get("PATH").cloned();
        svc.delete_ai_session(std::path::Path::new(&home), path_env.as_deref(), &id)
    })
    .await
    .map_err(|err| AppError::new(ErrorCode::ConfigIoError, err.to_string()))?
}

#[tauri::command]
pub async fn history_ai_session_bind_latest(
    window: tauri::Window,
    state: State<'_, AppState>,
    req: AiSessionBindRequest,
) -> Result<Option<AiSessionSummary>, AppError> {
    let svc = state.history_service.clone();
    let home = resolve_home_dir();
    let runtime_root = crate::services::platform::resolve_app_data_dir().join("runtime");
    let ptys = state.pty_manager.clone();
    let mirrors = state.omni_mirror.clone();
    if let Some(pty) = req.pty_id.as_deref() {
        ptys.authorize_window(pty, window.label())?;
    }
    tauri::async_runtime::spawn_blocking(move || {
        let Some(found) =
            svc.bind_latest_ai_session(std::path::Path::new(&home), &runtime_root, &req)?
        else {
            return Ok(None);
        };
        let owner = req
            .pty_id
            .as_deref()
            .and_then(|pty| ptys.inspect_runtime(pty));
        if mirrors
            .list_active_ai_sessions(ptys.as_ref())
            .iter()
            .any(|loc| {
                loc.cli_type == Some(found.cli_type)
                    && loc.session_id == found.session_id
                    && !owner.as_ref().is_some_and(|rt| {
                        rt.window_label == loc.window_label
                            && rt.pane_id.as_ref() == Some(&loc.pane_id)
                    })
            })
        {
            return Ok(None);
        }
        if let Some(pty) = req.pty_id.as_deref() {
            if !svc.claim_ai_session(&found, pty, |id| {
                ptys.inspect_runtime(id)
                    .is_some_and(|rt| rt.status != crate::contracts::PaneStatus::Exited)
            })? {
                return Ok(None);
            }
        }
        Ok(Some(found))
    })
    .await
    .map_err(|err| AppError::new(ErrorCode::ConfigIoError, err.to_string()))?
}

#[tauri::command]
pub async fn history_command_record(
    state: State<'_, AppState>,
    project_root: Option<String>,
    cwd: Option<String>,
    command: String,
    exit_code: Option<i32>,
    duration_ms: Option<u32>,
) -> Result<(), AppError> {
    let svc = state.history_service.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let _ = svc.record_command(
            project_root.as_deref(),
            cwd.as_deref(),
            &command,
            exit_code,
            duration_ms,
        )?;
        Ok(())
    })
    .await
    .map_err(|err| AppError::new(ErrorCode::ConfigIoError, err.to_string()))?
}

#[tauri::command]
pub async fn history_commands_search(
    state: State<'_, AppState>,
    query: String,
    project_root: Option<String>,
    failed_only: bool,
    limit: Option<u32>,
) -> Result<Vec<CommandHistoryEntry>, AppError> {
    let svc = state.history_service.clone();
    tauri::async_runtime::spawn_blocking(move || {
        svc.search_commands(
            &query,
            project_root.as_deref(),
            failed_only,
            limit.unwrap_or(50),
        )
    })
    .await
    .map_err(|err| AppError::new(ErrorCode::ConfigIoError, err.to_string()))?
}

#[tauri::command]
pub async fn history_command_delete(
    state: State<'_, AppState>,
    id: String,
) -> Result<(), AppError> {
    let svc = state.history_service.clone();
    tauri::async_runtime::spawn_blocking(move || svc.delete_command(&id))
        .await
        .map_err(|err| AppError::new(ErrorCode::ConfigIoError, err.to_string()))?
}

#[tauri::command]
pub async fn history_draft_record(
    state: State<'_, AppState>,
    project_root: Option<String>,
    prompt_text: String,
    target_mode: String,
) -> Result<(), AppError> {
    let svc = state.history_service.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let _ = svc.record_draft(project_root.as_deref(), &prompt_text, &target_mode)?;
        Ok(())
    })
    .await
    .map_err(|err| AppError::new(ErrorCode::ConfigIoError, err.to_string()))?
}

#[tauri::command]
pub async fn history_drafts_search(
    state: State<'_, AppState>,
    query: String,
    project_root: Option<String>,
    limit: Option<u32>,
) -> Result<Vec<DraftHistoryEntry>, AppError> {
    let svc = state.history_service.clone();
    tauri::async_runtime::spawn_blocking(move || {
        svc.search_drafts(&query, project_root.as_deref(), limit.unwrap_or(30))
    })
    .await
    .map_err(|err| AppError::new(ErrorCode::ConfigIoError, err.to_string()))?
}

#[tauri::command]
pub async fn history_draft_delete(state: State<'_, AppState>, id: String) -> Result<(), AppError> {
    let svc = state.history_service.clone();
    tauri::async_runtime::spawn_blocking(move || svc.delete_draft(&id))
        .await
        .map_err(|err| AppError::new(ErrorCode::ConfigIoError, err.to_string()))?
}

#[tauri::command]
pub async fn history_hot_exit_save(
    window: tauri::Window,
    state: State<'_, AppState>,
    project_root: String,
    hot_exit: HotExitState,
) -> Result<(), AppError> {
    if state
        .window_registry
        .window_remote_snapshot(window.label())
        .0
        == crate::contracts::WorkspaceKind::RemoteSftp
    {
        return Err(AppError::new(
            ErrorCode::InvalidInput,
            "Hot exit state cannot be saved from a Remote SFTP workspace",
        ));
    }
    let svc = state.history_service.clone();
    tauri::async_runtime::spawn_blocking(move || svc.save_hot_exit(&project_root, &hot_exit))
        .await
        .map_err(|err| AppError::new(ErrorCode::ConfigIoError, err.to_string()))?
}

#[tauri::command]
pub async fn history_hot_exit_load(
    state: State<'_, AppState>,
    project_root: String,
) -> Result<Option<HotExitState>, AppError> {
    let svc = state.history_service.clone();
    tauri::async_runtime::spawn_blocking(move || svc.load_hot_exit(&project_root))
        .await
        .map_err(|err| AppError::new(ErrorCode::ConfigIoError, err.to_string()))?
}

#[tauri::command]
pub async fn history_hot_exit_clear(
    state: State<'_, AppState>,
    project_root: String,
) -> Result<(), AppError> {
    let svc = state.history_service.clone();
    tauri::async_runtime::spawn_blocking(move || svc.clear_hot_exit(&project_root))
        .await
        .map_err(|err| AppError::new(ErrorCode::ConfigIoError, err.to_string()))?
}
