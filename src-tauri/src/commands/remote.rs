#![allow(clippy::needless_pass_by_value)]

use std::sync::Arc;

use tauri::{AppHandle, Emitter, Manager, State};
use uuid::Uuid;

use crate::contracts::{
    DockerContainerInfo, RemoteSendToAiEvent, SftpTransferResult, SshHostConfig,
    SshHostSaveRequest, SshHostStats, SshHostTestResult, SshTunnelAcquireRequest, SshTunnelInfo,
    WindowOpenRemoteSftpResult,
};
use crate::error::{AppError, ErrorCode};
use crate::services::docker_service;
use crate::services::platform::encode_query_component;
use crate::services::platform::quick_terminal::build_workspace_window;
use crate::services::sftp_provider::{normalize_remote_root, SftpFsProvider};
use crate::AppState;

#[tauri::command]
pub async fn ssh_hosts_list(state: State<'_, AppState>) -> Result<Vec<SshHostConfig>, AppError> {
    let svc = Arc::clone(&state.ssh_service);
    tauri::async_runtime::spawn_blocking(move || svc.list_hosts())
        .await
        .map_err(|err| AppError::new(ErrorCode::SshError, err.to_string()))?
}

#[tauri::command]
pub async fn ssh_host_save(
    state: State<'_, AppState>,
    req: SshHostSaveRequest,
) -> Result<SshHostConfig, AppError> {
    let svc = Arc::clone(&state.ssh_service);
    tauri::async_runtime::spawn_blocking(move || svc.save_host(req))
        .await
        .map_err(|err| AppError::new(ErrorCode::SshError, err.to_string()))?
}

#[tauri::command]
pub async fn ssh_host_delete(state: State<'_, AppState>, host_id: String) -> Result<(), AppError> {
    let svc = Arc::clone(&state.ssh_service);
    tauri::async_runtime::spawn_blocking(move || svc.delete_host(&host_id))
        .await
        .map_err(|err| AppError::new(ErrorCode::SshError, err.to_string()))?
}

#[tauri::command]
pub async fn ssh_host_test(
    state: State<'_, AppState>,
    host_id: String,
) -> Result<SshHostTestResult, AppError> {
    let svc = Arc::clone(&state.ssh_service);
    let env_svc = state.env_service.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let env_map = env_svc.get_or_probe().env_map;
        svc.test_host_with_env(&host_id, Some(&env_map))
    })
    .await
    .map_err(|err| AppError::new(ErrorCode::SshError, err.to_string()))?
}

#[tauri::command]
pub async fn docker_list_containers(
    state: State<'_, AppState>,
) -> Result<Vec<DockerContainerInfo>, AppError> {
    let env_svc = state.env_service.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let resolved = env_svc.get_or_probe();
        docker_service::list_running_containers(&resolved.env_map)
    })
    .await
    .map_err(|err| AppError::new(ErrorCode::InternalError, err.to_string()))
}

#[tauri::command]
pub async fn window_open_remote_sftp(
    app: AppHandle,
    state: State<'_, AppState>,
    host_id: String,
    remote_root: Option<String>,
) -> Result<WindowOpenRemoteSftpResult, AppError> {
    let svc = Arc::clone(&state.ssh_service);
    let env_svc = state.env_service.clone();
    let host = tauri::async_runtime::spawn_blocking(move || svc.find_host(&host_id))
        .await
        .map_err(|err| AppError::new(ErrorCode::SshError, err.to_string()))??;

    let resolved_root = normalize_remote_root(
        remote_root
            .as_deref()
            .filter(|s| !s.trim().is_empty())
            .or_else(|| {
                host.default_remote_dir
                    .as_deref()
                    .filter(|s| !s.trim().is_empty())
            })
            .unwrap_or("/"),
    );

    if let Some(existing_label) = state
        .window_registry
        .find_live_remote_window(&host.id, |lbl| app.get_webview_window(lbl).is_some())
    {
        if let Some(win) = app.get_webview_window(&existing_label) {
            let _ = win.show();
            let _ = win.unminimize();
            let _ = win.set_focus();
            return Ok(WindowOpenRemoteSftpResult {
                window_label: existing_label,
                host_id: host.id,
                host_name: host.name,
                remote_root: resolved_root,
                env_tag: host.env_tag,
            });
        }
    }

    let label = format!("sftp-{}", Uuid::new_v4().simple());
    let env_map = tauri::async_runtime::spawn_blocking(move || env_svc.get_or_probe().env_map)
        .await
        .map_err(|err| AppError::new(ErrorCode::SshError, err.to_string()))?;
    let provider = Arc::new(SftpFsProvider::new_with_env(
        host.id.clone(),
        &resolved_root,
        Arc::clone(&state.ssh_service),
        Some(env_map),
    ));

    let env_param = match host.env_tag {
        Some(crate::contracts::SshEnvTag::Dev) => "dev",
        Some(crate::contracts::SshEnvTag::Staging) => "staging",
        Some(crate::contracts::SshEnvTag::Prod) => "prod",
        None => "",
    };
    let url = format!(
        "index.html?remoteSftp=1&hostId={}&hostName={}&root={}&envTag={}",
        encode_query_component(&host.id),
        encode_query_component(&host.name),
        encode_query_component(&resolved_root),
        encode_query_component(env_param),
    );
    let title = format!("Aiter SFTP — {} ({resolved_root})", host.name);
    state
        .window_registry
        .register_remote_sftp(&label, &host.id, provider);
    if let Err(err) = build_workspace_window(&app, &label, &title, &url) {
        state.window_registry.remove_window(&label);
        return Err(err);
    }
    crate::sync_live_window_session(&app);

    Ok(WindowOpenRemoteSftpResult {
        window_label: label,
        host_id: host.id,
        host_name: host.name,
        remote_root: resolved_root,
        env_tag: host.env_tag,
    })
}

#[tauri::command]
pub async fn sftp_upload(
    window: tauri::Window,
    state: State<'_, AppState>,
    local_path: String,
    remote_rel_dir: String,
) -> Result<SftpTransferResult, AppError> {
    let provider = state
        .window_registry
        .get_sftp_provider(window.label())
        .ok_or_else(|| {
            AppError::new(
                ErrorCode::SftpError,
                "Active window is not a Remote SFTP workspace",
            )
        })?;
    tauri::async_runtime::spawn_blocking(move || {
        provider.upload_local_file(&local_path, &remote_rel_dir)
    })
    .await
    .map_err(|err| AppError::new(ErrorCode::SftpError, err.to_string()))?
}

#[tauri::command]
pub async fn sftp_download(
    window: tauri::Window,
    state: State<'_, AppState>,
    remote_rel_path: String,
    local_dest_path: String,
) -> Result<SftpTransferResult, AppError> {
    let provider = state
        .window_registry
        .get_sftp_provider(window.label())
        .ok_or_else(|| {
            AppError::new(
                ErrorCode::SftpError,
                "Active window is not a Remote SFTP workspace",
            )
        })?;
    tauri::async_runtime::spawn_blocking(move || {
        provider.download_remote_file(&remote_rel_path, &local_dest_path)
    })
    .await
    .map_err(|err| AppError::new(ErrorCode::SftpError, err.to_string()))?
}

#[tauri::command]
pub fn sftp_set_root(
    app: AppHandle,
    window: tauri::Window,
    state: State<'_, AppState>,
    new_root: String,
) -> Result<String, AppError> {
    let updated = state
        .window_registry
        .update_remote_sftp_root(window.label(), &new_root)?;
    crate::sync_live_window_session(&app);
    Ok(updated)
}

#[tauri::command]
pub async fn sftp_host_stats(
    window: tauri::Window,
    state: State<'_, AppState>,
) -> Result<SshHostStats, AppError> {
    let provider = state
        .window_registry
        .get_sftp_provider(window.label())
        .ok_or_else(|| {
            AppError::new(
                ErrorCode::SftpError,
                "Active window is not a Remote SFTP workspace",
            )
        })?;
    tauri::async_runtime::spawn_blocking(move || provider.sample_host_stats())
        .await
        .map_err(|err| AppError::new(ErrorCode::SftpError, err.to_string()))?
}

#[tauri::command]
pub fn window_emit_remote_send_to_ai(
    app: AppHandle,
    state: State<'_, AppState>,
    source_host_name: String,
    rel_path: String,
    text: String,
) -> Result<bool, AppError> {
    let targets = state
        .window_registry
        .list_live_local_window_labels(|lbl| app.get_webview_window(lbl).is_some());
    let Some(target_label) = targets.first() else {
        return Ok(false);
    };
    let payload = RemoteSendToAiEvent {
        source_host_name,
        rel_path,
        text,
    };
    app.emit_to(target_label, "remote-send-to-local-ai", payload)
        .map_err(|err| AppError::new(ErrorCode::WindowNotFound, err.to_string()))?;
    if let Some(win) = app.get_webview_window(target_label) {
        let _ = win.show();
        let _ = win.set_focus();
    }
    Ok(true)
}

#[tauri::command]
pub async fn ssh_tunnel_acquire(
    state: State<'_, AppState>,
    req: SshTunnelAcquireRequest,
) -> Result<SshTunnelInfo, AppError> {
    let mgr = Arc::clone(&state.ssh_tunnel_manager);
    let env_svc = state.env_service.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let env_map = env_svc.get_or_probe().env_map;
        mgr.acquire_with_env(&req, Some(env_map))
    })
    .await
    .map_err(|err| AppError::new(ErrorCode::TunnelError, err.to_string()))?
}

#[tauri::command]
pub async fn ssh_tunnel_release(
    state: State<'_, AppState>,
    tunnel_id: String,
) -> Result<bool, AppError> {
    let mgr = Arc::clone(&state.ssh_tunnel_manager);
    tauri::async_runtime::spawn_blocking(move || mgr.release(&tunnel_id))
        .await
        .map_err(|err| AppError::new(ErrorCode::TunnelError, err.to_string()))?
}

#[tauri::command]
pub fn ssh_tunnel_status(state: State<'_, AppState>) -> Result<Vec<SshTunnelInfo>, AppError> {
    Ok(state.ssh_tunnel_manager.list_status())
}

#[tauri::command]
pub async fn ssh_tunnel_reconnect_host(
    state: State<'_, AppState>,
    host_id: String,
) -> Result<Vec<SshTunnelInfo>, AppError> {
    let mgr = Arc::clone(&state.ssh_tunnel_manager);
    tauri::async_runtime::spawn_blocking(move || mgr.reconnect_for_host(&host_id))
        .await
        .map_err(|err| AppError::new(ErrorCode::TunnelError, err.to_string()))
}
