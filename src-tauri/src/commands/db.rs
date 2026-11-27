#![allow(clippy::needless_pass_by_value)]

use std::path::PathBuf;
use std::sync::Arc;

use tauri::{AppHandle, Emitter, State};

use crate::contracts::{
    CellMutation, DbConnectionConfig, DbConnectionSaveRequest, DbConnectionTestResult,
    DbDdlPreviewResult, DbDiscoveredSource, DbDriverStatusItem, DbEngine, DbExportRequest,
    DbExportResult, DbImportRequest, DbImportResult, DbImportedConnectionCandidate, DbMcpStatus,
    DbMutationPreview, DbParsedUri, DbQueryExecResult, DbQueryHistoryEntry, DbRedisCommandResult,
    DbRedisKeyDetail, DbRedisScanRequest, DbRedisScanResult, DbRedisUpdateRequest,
    DbSchemaDiffRequest, DbSchemaDiffResult, DbSchemaTree, DbSessionStatus, DbTableDesignSpec,
    ExecOptions, MutationReceipt, QueryResultSet, TablePageRequest,
};
use crate::error::AppError;
use crate::lib_helpers::resolved_home_dir;
use crate::AppState;

#[tauri::command]
pub async fn db_connections_list(
    state: State<'_, AppState>,
    project_root: Option<String>,
) -> Result<Vec<DbConnectionConfig>, AppError> {
    let mgr = Arc::clone(&state.db_manager);
    tauri::async_runtime::spawn_blocking(move || {
        if project_root.as_deref() == Some("*") {
            mgr.list_connections()
        } else {
            mgr.list_connections_scoped(project_root.as_deref())
        }
    })
    .await
    .map_err(|e| AppError::new(crate::error::ErrorCode::InternalError, e.to_string()))?
}

fn authorize_discovered_source_roots(
    window: &tauri::Window,
    state: &AppState,
    req: &DbConnectionSaveRequest,
) -> Result<(), AppError> {
    if req
        .discovered_source_id
        .as_deref()
        .is_some_and(|s| !s.trim().is_empty())
    {
        if req.config.pinned_project_roots.is_empty() {
            return Err(AppError::new(
                crate::error::ErrorCode::PathOutOfBounds,
                "Discovered source requires an authorized project root",
            ));
        }
        for root in &req.config.pinned_project_roots {
            state
                .window_registry
                .authorize_project_root(window.label(), root)?;
        }
    }
    Ok(())
}

#[tauri::command]
pub async fn db_connection_save(
    window: tauri::Window,
    state: State<'_, AppState>,
    req: DbConnectionSaveRequest,
) -> Result<DbConnectionConfig, AppError> {
    authorize_discovered_source_roots(&window, &state, &req)?;
    let mgr = Arc::clone(&state.db_manager);
    tauri::async_runtime::spawn_blocking(move || mgr.save_connection(req))
        .await
        .map_err(|e| AppError::new(crate::error::ErrorCode::InternalError, e.to_string()))?
}

#[tauri::command]
pub async fn db_connection_delete(state: State<'_, AppState>, id: String) -> Result<(), AppError> {
    let mgr = Arc::clone(&state.db_manager);
    tauri::async_runtime::spawn_blocking(move || mgr.delete_connection(&id))
        .await
        .map_err(|e| AppError::new(crate::error::ErrorCode::InternalError, e.to_string()))?
}

#[tauri::command]
pub async fn db_connection_test(
    window: tauri::Window,
    state: State<'_, AppState>,
    req: DbConnectionSaveRequest,
) -> Result<DbConnectionTestResult, AppError> {
    authorize_discovered_source_roots(&window, &state, &req)?;
    let mgr = Arc::clone(&state.db_manager);
    tauri::async_runtime::spawn_blocking(move || mgr.test_connection(&req, None))
        .await
        .map_err(|e| AppError::new(crate::error::ErrorCode::InternalError, e.to_string()))?
}

#[tauri::command]
pub async fn db_parse_uri(
    state: State<'_, AppState>,
    raw: String,
) -> Result<DbParsedUri, AppError> {
    state.db_manager.parse_uri(&raw)
}

#[tauri::command]
pub async fn db_discover_project_sources(
    window: tauri::Window,
    state: State<'_, AppState>,
    project_root: String,
) -> Result<Vec<DbDiscoveredSource>, AppError> {
    state
        .window_registry
        .authorize_project_root(window.label(), &project_root)?;
    let mgr = Arc::clone(&state.db_manager);
    tauri::async_runtime::spawn_blocking(move || Ok(mgr.discover_project_sources(&project_root)))
        .await
        .map_err(|e| AppError::new(crate::error::ErrorCode::InternalError, e.to_string()))?
}

#[tauri::command]
pub async fn db_import_competitor_scan(
    state: State<'_, AppState>,
) -> Result<Vec<DbImportedConnectionCandidate>, AppError> {
    let mgr = Arc::clone(&state.db_manager);
    let home: PathBuf = resolved_home_dir();
    tauri::async_runtime::spawn_blocking(move || Ok(mgr.scan_competitors(&home)))
        .await
        .map_err(|e| AppError::new(crate::error::ErrorCode::InternalError, e.to_string()))?
}

#[tauri::command]
pub async fn db_driver_status(
    state: State<'_, AppState>,
) -> Result<Vec<DbDriverStatusItem>, AppError> {
    let mgr = Arc::clone(&state.db_manager);
    tauri::async_runtime::spawn_blocking(move || mgr.driver_status())
        .await
        .map_err(|e| AppError::new(crate::error::ErrorCode::InternalError, e.to_string()))?
}

#[tauri::command]
pub async fn db_driver_install(
    state: State<'_, AppState>,
    engine: DbEngine,
    source_url_or_path: String,
    expected_sha256: Option<String>,
    version: Option<String>,
) -> Result<DbDriverStatusItem, AppError> {
    let mgr = Arc::clone(&state.db_manager);
    tauri::async_runtime::spawn_blocking(move || {
        mgr.install_driver(
            engine,
            &source_url_or_path,
            expected_sha256.as_deref(),
            version.as_deref(),
        )
    })
    .await
    .map_err(|e| AppError::new(crate::error::ErrorCode::InternalError, e.to_string()))?
}

#[tauri::command]
pub async fn db_connect(
    state: State<'_, AppState>,
    connection_id: String,
) -> Result<DbSessionStatus, AppError> {
    let mgr = Arc::clone(&state.db_manager);
    tauri::async_runtime::spawn_blocking(move || mgr.connect(&connection_id, None))
        .await
        .map_err(|e| AppError::new(crate::error::ErrorCode::InternalError, e.to_string()))?
}

#[tauri::command]
pub async fn db_disconnect(
    state: State<'_, AppState>,
    connection_id: String,
) -> Result<(), AppError> {
    let mgr = Arc::clone(&state.db_manager);
    tauri::async_runtime::spawn_blocking(move || mgr.disconnect(&connection_id))
        .await
        .map_err(|e| AppError::new(crate::error::ErrorCode::InternalError, e.to_string()))?
}

#[tauri::command]
pub fn db_session_status(
    state: State<'_, AppState>,
    connection_id: String,
) -> Result<DbSessionStatus, AppError> {
    Ok(state.db_manager.session_status(&connection_id))
}

#[tauri::command]
pub fn db_prod_unlock(
    state: State<'_, AppState>,
    connection_id: String,
    confirm_name: String,
    duration_secs: Option<u64>,
) -> Result<DbSessionStatus, AppError> {
    state
        .db_manager
        .unlock_prod_session(&connection_id, &confirm_name, duration_secs)
}

#[tauri::command]
pub fn db_prod_relock(
    state: State<'_, AppState>,
    connection_id: String,
) -> Result<DbSessionStatus, AppError> {
    state.db_manager.relock_prod_session(&connection_id)
}

#[tauri::command]
pub async fn db_schema_tree(
    state: State<'_, AppState>,
    connection_id: String,
    target: Option<String>,
) -> Result<DbSchemaTree, AppError> {
    let mgr = Arc::clone(&state.db_manager);
    tauri::async_runtime::spawn_blocking(move || {
        mgr.inspect_schema(&connection_id, target.as_deref(), None)
    })
    .await
    .map_err(|e| AppError::new(crate::error::ErrorCode::InternalError, e.to_string()))?
}

#[tauri::command]
pub async fn db_table_page(
    state: State<'_, AppState>,
    req: TablePageRequest,
) -> Result<QueryResultSet, AppError> {
    let mgr = Arc::clone(&state.db_manager);
    tauri::async_runtime::spawn_blocking(move || mgr.query_table_page(&req, None))
        .await
        .map_err(|e| AppError::new(crate::error::ErrorCode::InternalError, e.to_string()))?
}

#[tauri::command]
pub async fn db_query_exec(
    state: State<'_, AppState>,
    connection_id: String,
    query_id: String,
    sql: String,
    opts: Option<ExecOptions>,
) -> Result<DbQueryExecResult, AppError> {
    let mgr = Arc::clone(&state.db_manager);
    let hist = state.history_service.clone();
    let exec_opts = opts.unwrap_or_default();

    tauri::async_runtime::spawn_blocking(move || {
        let cfg = mgr.get_connection(&connection_id)?;
        match mgr.execute_query(&connection_id, &query_id, &sql, &exec_opts, None) {
            Ok((res, _)) => {
                if !res.requires_unsafe_confirm {
                    let row_count: u64 = res
                        .result_sets
                        .iter()
                        .map(|rs| {
                            u64::try_from(rs.rows.len())
                                .unwrap_or(0)
                                .max(rs.affected_rows)
                        })
                        .sum();
                    let _ = hist.record_db_query(
                        &cfg.id,
                        &cfg.name,
                        cfg.engine,
                        &sql,
                        res.elapsed_ms,
                        row_count,
                        None,
                    );
                }
                Ok(res)
            }
            Err(err) => {
                let _ = hist.record_db_query(
                    &cfg.id,
                    &cfg.name,
                    cfg.engine,
                    &sql,
                    0,
                    0,
                    Some(&err.message),
                );
                Err(err)
            }
        }
    })
    .await
    .map_err(|e| AppError::new(crate::error::ErrorCode::InternalError, e.to_string()))?
}

#[tauri::command]
pub async fn db_query_cancel(
    state: State<'_, AppState>,
    connection_id: String,
    query_id: String,
) -> Result<(), AppError> {
    let mgr = Arc::clone(&state.db_manager);
    tauri::async_runtime::spawn_blocking(move || mgr.cancel_running(&connection_id, &query_id))
        .await
        .map_err(|e| AppError::new(crate::error::ErrorCode::InternalError, e.to_string()))?
}

#[tauri::command]
pub async fn db_preview_mutations(
    state: State<'_, AppState>,
    connection_id: String,
    mutations: Vec<CellMutation>,
) -> Result<DbMutationPreview, AppError> {
    let mgr = Arc::clone(&state.db_manager);
    tauri::async_runtime::spawn_blocking(move || mgr.preview_mutations(&connection_id, &mutations))
        .await
        .map_err(|e| AppError::new(crate::error::ErrorCode::InternalError, e.to_string()))?
}

#[tauri::command]
pub async fn db_apply_mutations(
    state: State<'_, AppState>,
    connection_id: String,
    mutations: Vec<CellMutation>,
) -> Result<MutationReceipt, AppError> {
    let mgr = Arc::clone(&state.db_manager);
    tauri::async_runtime::spawn_blocking(move || {
        mgr.apply_mutations(&connection_id, &mutations, None)
    })
    .await
    .map_err(|e| AppError::new(crate::error::ErrorCode::InternalError, e.to_string()))?
}

#[tauri::command]
pub async fn db_redis_scan(
    state: State<'_, AppState>,
    req: DbRedisScanRequest,
) -> Result<DbRedisScanResult, AppError> {
    let mgr = Arc::clone(&state.db_manager);
    tauri::async_runtime::spawn_blocking(move || mgr.redis_scan(&req, None))
        .await
        .map_err(|e| AppError::new(crate::error::ErrorCode::InternalError, e.to_string()))?
}

#[tauri::command]
pub async fn db_redis_get(
    state: State<'_, AppState>,
    connection_id: String,
    key: String,
) -> Result<DbRedisKeyDetail, AppError> {
    let mgr = Arc::clone(&state.db_manager);
    tauri::async_runtime::spawn_blocking(move || mgr.redis_get(&connection_id, &key, None))
        .await
        .map_err(|e| AppError::new(crate::error::ErrorCode::InternalError, e.to_string()))?
}

#[tauri::command]
pub async fn db_redis_update(
    state: State<'_, AppState>,
    req: DbRedisUpdateRequest,
) -> Result<(), AppError> {
    let mgr = Arc::clone(&state.db_manager);
    tauri::async_runtime::spawn_blocking(move || mgr.redis_update(&req, None))
        .await
        .map_err(|e| AppError::new(crate::error::ErrorCode::InternalError, e.to_string()))?
}

#[tauri::command]
pub async fn db_redis_delete(
    state: State<'_, AppState>,
    connection_id: String,
    key: String,
) -> Result<(), AppError> {
    let mgr = Arc::clone(&state.db_manager);
    tauri::async_runtime::spawn_blocking(move || mgr.redis_delete(&connection_id, &key, None))
        .await
        .map_err(|e| AppError::new(crate::error::ErrorCode::InternalError, e.to_string()))?
}

#[tauri::command]
pub async fn db_redis_exec(
    state: State<'_, AppState>,
    connection_id: String,
    command_line: String,
) -> Result<DbRedisCommandResult, AppError> {
    let mgr = Arc::clone(&state.db_manager);
    tauri::async_runtime::spawn_blocking(move || {
        mgr.redis_exec(&connection_id, &command_line, None)
    })
    .await
    .map_err(|e| AppError::new(crate::error::ErrorCode::InternalError, e.to_string()))?
}

#[tauri::command]
pub async fn db_query_history_search(
    state: State<'_, AppState>,
    query: String,
    connection_id: Option<String>,
    favorites_only: bool,
    limit: Option<u32>,
) -> Result<Vec<DbQueryHistoryEntry>, AppError> {
    let hist = state.history_service.clone();
    let lim = limit.unwrap_or(50);
    tauri::async_runtime::spawn_blocking(move || {
        hist.search_db_queries(&query, connection_id.as_deref(), favorites_only, lim)
    })
    .await
    .map_err(|e| AppError::new(crate::error::ErrorCode::InternalError, e.to_string()))?
}

#[tauri::command]
pub async fn db_query_history_toggle_favorite(
    state: State<'_, AppState>,
    id: String,
) -> Result<bool, AppError> {
    let hist = state.history_service.clone();
    tauri::async_runtime::spawn_blocking(move || hist.toggle_favorite_db_query(&id))
        .await
        .map_err(|e| AppError::new(crate::error::ErrorCode::InternalError, e.to_string()))?
}

#[tauri::command]
pub async fn db_query_history_delete(
    state: State<'_, AppState>,
    id: String,
) -> Result<(), AppError> {
    let hist = state.history_service.clone();
    tauri::async_runtime::spawn_blocking(move || hist.delete_db_query(&id))
        .await
        .map_err(|e| AppError::new(crate::error::ErrorCode::InternalError, e.to_string()))?
}

#[tauri::command]
pub async fn db_ddl_preview(
    state: State<'_, AppState>,
    spec: DbTableDesignSpec,
) -> Result<DbDdlPreviewResult, AppError> {
    let mgr = Arc::clone(&state.db_manager);
    tauri::async_runtime::spawn_blocking(move || mgr.preview_ddl(&spec))
        .await
        .map_err(|e| AppError::new(crate::error::ErrorCode::InternalError, e.to_string()))?
}

#[tauri::command]
pub async fn db_schema_diff(
    state: State<'_, AppState>,
    req: DbSchemaDiffRequest,
) -> Result<DbSchemaDiffResult, AppError> {
    let mgr = Arc::clone(&state.db_manager);
    tauri::async_runtime::spawn_blocking(move || mgr.schema_diff(&req, None))
        .await
        .map_err(|e| AppError::new(crate::error::ErrorCode::InternalError, e.to_string()))?
}

#[tauri::command]
pub async fn db_export_data(
    app: AppHandle,
    window: tauri::Window,
    state: State<'_, AppState>,
    req: DbExportRequest,
) -> Result<DbExportResult, AppError> {
    let mgr = Arc::clone(&state.db_manager);
    let target_label = window.label().to_string();
    tauri::async_runtime::spawn_blocking(move || {
        mgr.export_data(&req, None, |evt| {
            let _ = app.emit_to(&target_label, "db-transfer-progress", evt);
        })
    })
    .await
    .map_err(|e| AppError::new(crate::error::ErrorCode::InternalError, e.to_string()))?
}

#[tauri::command]
pub async fn db_import_data(
    app: AppHandle,
    window: tauri::Window,
    state: State<'_, AppState>,
    req: DbImportRequest,
) -> Result<DbImportResult, AppError> {
    let mgr = Arc::clone(&state.db_manager);
    let target_label = window.label().to_string();
    tauri::async_runtime::spawn_blocking(move || {
        mgr.import_data(&req, None, |evt| {
            let _ = app.emit_to(&target_label, "db-transfer-progress", evt);
        })
    })
    .await
    .map_err(|e| AppError::new(crate::error::ErrorCode::InternalError, e.to_string()))?
}

#[tauri::command]
pub fn db_transfer_cancel(state: State<'_, AppState>, transfer_id: String) -> Result<(), AppError> {
    state.db_manager.cancel_transfer(&transfer_id);
    Ok(())
}

#[tauri::command]
pub fn db_mcp_status(
    state: State<'_, AppState>,
    project_root: Option<String>,
) -> Result<DbMcpStatus, AppError> {
    state.db_manager.mcp_status_scoped(project_root.as_deref())
}
