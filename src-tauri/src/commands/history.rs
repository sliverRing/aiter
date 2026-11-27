#![allow(clippy::needless_pass_by_value)]

use tauri::State;

use crate::contracts::{
    AiSessionBindRequest, AiSessionDetail, AiSessionSummary, CommandHistoryEntry,
    DraftHistoryEntry, HistoryScope, HotExitState, NamedLayoutTemplate, ProjectLastLayout,
    SavedWindowEntry, SessionCliKind, WindowRestorePlan, WorkspaceSnapshotRecord,
};
use crate::error::{AppError, ErrorCode};
use crate::services::history::AiSessionQuery;
use crate::services::platform::resolve_home_dir;
use crate::AppState;

#[tauri::command]
pub async fn history_windows_save(
    state: State<'_, AppState>,
    windows: Vec<SavedWindowEntry>,
    clean_quit: bool,
) -> Result<(), AppError> {
    let svc = state.history_service.clone();
    tauri::async_runtime::spawn_blocking(move || svc.save_window_session(windows, clean_quit))
        .await
        .map_err(|err| AppError::new(ErrorCode::ConfigIoError, err.to_string()))?
}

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
pub async fn history_snapshots_list(
    state: State<'_, AppState>,
    project_root: String,
) -> Result<Vec<WorkspaceSnapshotRecord>, AppError> {
    let svc = state.history_service.clone();
    tauri::async_runtime::spawn_blocking(move || svc.list_snapshots(&project_root))
        .await
        .map_err(|err| AppError::new(ErrorCode::ConfigIoError, err.to_string()))?
}

#[tauri::command]
pub async fn history_snapshot_save(
    state: State<'_, AppState>,
    project_root: String,
    label: Option<String>,
    pinned: bool,
    layout: ProjectLastLayout,
) -> Result<WorkspaceSnapshotRecord, AppError> {
    let svc = state.history_service.clone();
    tauri::async_runtime::spawn_blocking(move || {
        svc.save_snapshot(&project_root, label.as_deref(), pinned, &layout)
    })
    .await
    .map_err(|err| AppError::new(ErrorCode::ConfigIoError, err.to_string()))?
}

#[tauri::command]
pub async fn history_snapshot_toggle_pin(
    state: State<'_, AppState>,
    snapshot_id: String,
) -> Result<WorkspaceSnapshotRecord, AppError> {
    let svc = state.history_service.clone();
    tauri::async_runtime::spawn_blocking(move || svc.toggle_pin_snapshot(&snapshot_id))
        .await
        .map_err(|err| AppError::new(ErrorCode::ConfigIoError, err.to_string()))?
}

#[tauri::command]
pub async fn history_snapshot_delete(
    state: State<'_, AppState>,
    snapshot_id: String,
) -> Result<(), AppError> {
    let svc = state.history_service.clone();
    tauri::async_runtime::spawn_blocking(move || svc.delete_snapshot(&snapshot_id))
        .await
        .map_err(|err| AppError::new(ErrorCode::ConfigIoError, err.to_string()))?
}

#[tauri::command]
pub async fn history_layouts_list(
    state: State<'_, AppState>,
    project_root: Option<String>,
) -> Result<Vec<NamedLayoutTemplate>, AppError> {
    let svc = state.history_service.clone();
    tauri::async_runtime::spawn_blocking(move || svc.list_layout_templates(project_root.as_deref()))
        .await
        .map_err(|err| AppError::new(ErrorCode::ConfigIoError, err.to_string()))?
}

#[tauri::command]
pub async fn history_layout_save(
    state: State<'_, AppState>,
    name: String,
    project_root: Option<String>,
    layout: ProjectLastLayout,
) -> Result<NamedLayoutTemplate, AppError> {
    let svc = state.history_service.clone();
    tauri::async_runtime::spawn_blocking(move || {
        svc.save_layout_template(&name, project_root.as_deref(), &layout)
    })
    .await
    .map_err(|err| AppError::new(ErrorCode::ConfigIoError, err.to_string()))?
}

#[tauri::command]
pub async fn history_layout_delete(
    state: State<'_, AppState>,
    template_id: String,
) -> Result<(), AppError> {
    let svc = state.history_service.clone();
    tauri::async_runtime::spawn_blocking(move || svc.delete_layout_template(&template_id))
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
pub async fn history_ai_session_bind_latest(
    state: State<'_, AppState>,
    req: AiSessionBindRequest,
) -> Result<Option<AiSessionSummary>, AppError> {
    let svc = state.history_service.clone();
    let home = resolve_home_dir();
    let temp_root = std::env::temp_dir();
    tauri::async_runtime::spawn_blocking(move || {
        svc.bind_latest_ai_session(std::path::Path::new(&home), &temp_root, &req)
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
