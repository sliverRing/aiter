#![allow(clippy::needless_pass_by_value)]

use std::collections::hash_map::DefaultHasher;
use std::hash::{Hash, Hasher};
use std::path::PathBuf;

#[cfg(target_os = "macos")]
use tauri::TitleBarStyle;
use tauri::{AppHandle, Emitter, Manager, State, Theme, WebviewUrl, WebviewWindowBuilder};

use crate::contracts::{
    HotExitState, PeekDetachedClosedEvent, PeekInjectEvent, PeekOpenFileEvent, PeekViewMode,
    SkinMode, VibrancyMaterial,
};
use crate::error::{AppError, ErrorCode};
use crate::services::platform::canonicalize_clean;
use crate::services::{
    fs_service::resolve_safe_path, notify_service, vibrancy::set_window_vibrancy,
    window_chrome::configure_window_chrome,
};
use crate::AppState;

#[tauri::command]
pub fn window_set_vibrancy(
    app: AppHandle,
    window: tauri::Window,
    _window_label: Option<String>,
    material: VibrancyMaterial,
    enabled: bool,
    mode: SkinMode,
) -> Result<(), AppError> {
    let label = window.label();
    let target = app.get_webview_window(label).ok_or_else(|| {
        AppError::with_param(
            ErrorCode::WindowNotFound,
            "Target window not found",
            "windowLabel",
            label,
        )
    })?;
    set_window_vibrancy(&target, material, enabled, mode)?;
    #[cfg(not(target_os = "macos"))]
    {
        let bg = match mode {
            SkinMode::Dark => crate::shell::quick_terminal::DEFAULT_DARK_WINDOW_BG,
            SkinMode::Light => crate::shell::quick_terminal::DEFAULT_LIGHT_WINDOW_BG,
        };
        let _ = target.set_background_color(Some(bg));
    }
    Ok(())
}

#[tauri::command]
pub async fn window_notify(title: String, body: String) -> Result<(), AppError> {
    tauri::async_runtime::spawn_blocking(move || {
        notify_service::send_native_notification(&title, &body)
    })
    .await
    .map_err(|err| AppError::new(ErrorCode::InternalError, err.to_string()))?
}

fn normalize_detach_target(
    source_window_label: &str,
    project_root: &str,
    rel_path: &str,
) -> Result<(String, String, String), AppError> {
    let (norm_root, norm_rel) = if project_root.trim().is_empty() {
        (String::new(), rel_path.to_string())
    } else if rel_path.trim().is_empty() || rel_path.starts_with("db:") {
        let canon_root = canonicalize_clean(project_root)
            .unwrap_or_else(|_| PathBuf::from(project_root))
            .to_string_lossy()
            .to_string();
        (canon_root, rel_path.to_string())
    } else {
        let (canon_root, target) = resolve_safe_path(project_root, rel_path, false)?;
        let root_str = canon_root.to_string_lossy().to_string();
        let rel_str = target
            .strip_prefix(&canon_root)
            .unwrap_or(&target)
            .to_string_lossy()
            .replace('\\', "/");
        (root_str, rel_str)
    };
    let mut hasher = DefaultHasher::new();
    source_window_label.hash(&mut hasher);
    norm_root.hash(&mut hasher);
    let label = if norm_root.is_empty() {
        format!("peek-scratch-{:x}", hasher.finish())
    } else {
        format!("peek-{:x}", hasher.finish())
    };
    Ok((norm_root, norm_rel, label))
}

#[tauri::command]
#[allow(clippy::too_many_arguments, clippy::too_many_lines)]
pub async fn window_detach_peek(
    window: tauri::Window,
    app: AppHandle,
    state: State<'_, AppState>,
    project_root: String,
    rel_path: String,
    mode: PeekViewMode,
    line: Option<u32>,
    _source_window_label: String,
    initial_state: Option<HotExitState>,
) -> Result<String, AppError> {
    let source_window_label = window.label().to_string();
    let (src_kind, _) = state.window_registry.window_snapshot(&source_window_label);
    if matches!(
        src_kind,
        crate::contracts::WorkspaceKind::RemoteSftp | crate::contracts::WorkspaceKind::SshWorkbench
    ) || project_root.trim().starts_with("sftp://")
    {
        return Err(AppError::new(
            ErrorCode::InvalidInput,
            "Remote SFTP workspaces cannot detach preview windows",
        ));
    }
    if src_kind == crate::contracts::WorkspaceKind::LocalProject && !project_root.trim().is_empty()
    {
        state
            .window_registry
            .authorize_project_root(&source_window_label, &project_root)?;
    }
    let (norm_root, norm_rel, label) =
        normalize_detach_target(&source_window_label, &project_root, &rel_path)?;

    let registry = &state.window_registry;
    let (transfer_id, receipt) = registry.begin_peek_transfer(
        &label,
        PeekOpenFileEvent {
            project_root: norm_root.clone(),
            rel_path: norm_rel,
            mode,
            line,
            transfer_id: uuid::Uuid::new_v4().to_string(),
            state: initial_state,
        },
    )?;
    registry.register_peek_source(&label, &source_window_label);
    registry.bind_peek_provider(&label, &source_window_label, &norm_root);

    if let Some(existing) = app.get_webview_window(&label) {
        if let Err(err) = app.emit_to(&label, "peek-open-file", ()) {
            registry.finish_peek_transfer(&label, &transfer_id, false);
            return Err(AppError::new(ErrorCode::WindowNotFound, err.to_string()));
        }
        let _ = existing.show();
        let _ = existing.unminimize();
        let _ = existing.set_focus();
    } else {
        let url_str = format!(
            "index.html?peek=1&project={}&sourceWindow={}",
            encode_query_val(&norm_root),
            encode_query_val(&source_window_label),
        );
        let builder =
            WebviewWindowBuilder::new(&app, &label, WebviewUrl::App(PathBuf::from(url_str)))
                .title("Aiter")
                .inner_size(920.0, 720.0)
                .min_inner_size(480.0, 380.0)
                .theme(Some(Theme::Dark));
        #[cfg(target_os = "macos")]
        let builder = builder
            .transparent(true)
            .hidden_title(true)
            .title_bar_style(TitleBarStyle::Overlay)
            .accept_first_mouse(true)
            .traffic_light_position(tauri::LogicalPosition::new(14.0, 22.0));
        #[cfg(not(target_os = "macos"))]
        let builder = builder
            .decorations(false)
            .shadow(true)
            .background_color(crate::shell::quick_terminal::DEFAULT_DARK_WINDOW_BG);
        let win = builder.build().map_err(|err| {
            registry.remove_window(&label);
            AppError::new(ErrorCode::InternalError, err.to_string())
        })?;
        let app_handle = app.clone();
        let peek_label = label.clone();
        win.on_window_event(move |event| {
            if let tauri::WindowEvent::Destroyed = event {
                let source_label = app_handle
                    .state::<AppState>()
                    .window_registry
                    .take_peek_source(&peek_label)
                    .unwrap_or_else(|| source_window_label.clone());
                let _ = app_handle.emit_to(
                    &source_label,
                    "peek-detached-closed",
                    PeekDetachedClosedEvent {
                        window_label: peek_label.clone(),
                        rel_path: None,
                        mode: None,
                        state: None,
                    },
                );
            }
        });

        let win_chrome = win.clone();
        let _ = app.run_on_main_thread(move || configure_window_chrome(&win_chrome));
    }
    match tokio::time::timeout(std::time::Duration::from_secs(15), receipt).await {
        Ok(Ok(true)) => Ok(label),
        Ok(_) => Err(AppError::new(
            ErrorCode::WindowNotFound,
            "Preview transfer rejected",
        )),
        Err(_) => {
            registry.finish_peek_transfer(&label, &transfer_id, false);
            Err(AppError::new(
                ErrorCode::Timeout,
                "Preview transfer timed out",
            ))
        }
    }
}

#[tauri::command]
pub fn window_take_peek_payload(
    window: tauri::Window,
    state: State<'_, AppState>,
) -> Result<Option<PeekOpenFileEvent>, AppError> {
    Ok(state.window_registry.take_peek_payload(window.label()))
}

#[tauri::command]
pub fn window_confirm_peek_transfer(
    window: tauri::Window,
    state: State<'_, AppState>,
    transfer_id: String,
    accepted: bool,
) -> Result<(), AppError> {
    state
        .window_registry
        .finish_peek_transfer(window.label(), &transfer_id, accepted);
    Ok(())
}

#[tauri::command]
pub fn window_emit_peek_inject(
    window: tauri::Window,
    app: AppHandle,
    target_window_label: String,
    payload: PeekInjectEvent,
) -> Result<(), AppError> {
    if !window.label().starts_with("peek-") {
        return Err(AppError::new(
            ErrorCode::InvalidInput,
            "Only detached peek windows can emit peek-inject",
        ));
    }
    app.emit_to(&target_window_label, "peek-inject", payload)
        .map_err(|err| AppError::new(ErrorCode::WindowNotFound, err.to_string()))
}

#[tauri::command]
pub fn window_emit_peek_closed(
    window: tauri::Window,
    app: AppHandle,
    target_window_label: String,
    payload: PeekDetachedClosedEvent,
) -> Result<(), AppError> {
    if !window.label().starts_with("peek-") {
        return Err(AppError::new(
            ErrorCode::InvalidInput,
            "Only detached peek windows can emit peek-detached-closed",
        ));
    }
    app.emit_to(&target_window_label, "peek-detached-closed", payload)
        .map_err(|err| AppError::new(ErrorCode::WindowNotFound, err.to_string()))
}

fn encode_query_val(raw: &str) -> String {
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
