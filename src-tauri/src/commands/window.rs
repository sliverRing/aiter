#![allow(clippy::needless_pass_by_value)]

use std::collections::hash_map::DefaultHasher;
use std::hash::{Hash, Hasher};
use std::path::PathBuf;

use tauri::{
    AppHandle, Emitter, Manager, State, Theme, TitleBarStyle, WebviewUrl, WebviewWindowBuilder,
};

use crate::contracts::{
    PeekDetachedClosedEvent, PeekInjectEvent, PeekOpenFileEvent, PeekViewMode, SkinMode,
    VibrancyMaterial,
};
use crate::error::{AppError, ErrorCode};
use crate::services::{
    fs_service::resolve_safe_path, notify_service, vibrancy::set_window_vibrancy,
    window_chrome::configure_window_chrome,
};
use crate::AppState;

#[tauri::command]
pub fn window_set_vibrancy(
    app: AppHandle,
    window_label: String,
    material: VibrancyMaterial,
    enabled: bool,
    mode: SkinMode,
) -> Result<(), AppError> {
    let window = app.get_webview_window(&window_label).ok_or_else(|| {
        AppError::with_param(
            ErrorCode::WindowNotFound,
            "Target window not found",
            "windowLabel",
            &window_label,
        )
    })?;
    set_window_vibrancy(&window, material, enabled, mode)
}

#[tauri::command]
pub async fn window_notify(title: String, body: String) -> Result<(), AppError> {
    tauri::async_runtime::spawn_blocking(move || {
        notify_service::send_native_notification(&title, &body)
    })
    .await
    .map_err(|err| AppError::new(ErrorCode::InternalError, err.to_string()))?
}

#[tauri::command]
pub async fn window_detach_peek(
    app: AppHandle,
    state: State<'_, AppState>,
    project_root: String,
    rel_path: String,
    mode: PeekViewMode,
    line: Option<u32>,
    source_window_label: String,
) -> Result<String, AppError> {
    let (canon_root, target) = resolve_safe_path(&project_root, &rel_path, false)?;
    let norm_root = canon_root.to_string_lossy().to_string();
    let norm_rel = target
        .strip_prefix(&canon_root)
        .unwrap_or(&target)
        .to_string_lossy()
        .replace('\\', "/");

    let mut hasher = DefaultHasher::new();
    norm_root.hash(&mut hasher);
    let label = format!("peek-{:x}", hasher.finish());

    if let Ok(mut sources) = state.peek_sources.lock() {
        sources.insert(label.clone(), source_window_label.clone());
    }

    if let Some(existing) = app.get_webview_window(&label) {
        let _ = app.emit_to(
            &label,
            "peek-open-file",
            PeekOpenFileEvent {
                project_root: norm_root,
                rel_path: norm_rel,
                mode,
                line,
                source_window_label: Some(source_window_label),
            },
        );
        let _ = existing.show();
        let _ = existing.unminimize();
        let _ = existing.set_focus();
        return Ok(label);
    }

    let mode_str = match mode {
        PeekViewMode::Code => "code",
        PeekViewMode::Diff => "diff",
    };
    let line_part = line.map_or_else(String::new, |ln| format!("&line={ln}"));
    let url_str = format!(
        "index.html?peek=1&project={}&file={}&mode={mode_str}{line_part}&sourceWindow={}",
        encode_query_val(&norm_root),
        encode_query_val(&norm_rel),
        encode_query_val(&source_window_label),
    );
    let builder = WebviewWindowBuilder::new(&app, &label, WebviewUrl::App(PathBuf::from(url_str)))
        .title(format!("{norm_rel} — Aiter"))
        .inner_size(760.0, 680.0)
        .min_inner_size(460.0, 360.0)
        .transparent(true)
        .hidden_title(true)
        .title_bar_style(TitleBarStyle::Overlay)
        .theme(Some(Theme::Dark));
    #[cfg(target_os = "macos")]
    let builder = builder
        .accept_first_mouse(true)
        .traffic_light_position(tauri::LogicalPosition::new(14.0, 20.0));
    let win = builder
        .build()
        .map_err(|err| AppError::new(ErrorCode::InternalError, err.to_string()))?;

    let app_handle = app.clone();
    let peek_label = label.clone();
    win.on_window_event(move |event| {
        if let tauri::WindowEvent::Destroyed = event {
            let source_label = app_handle
                .state::<AppState>()
                .peek_sources
                .lock()
                .ok()
                .and_then(|mut map| map.remove(&peek_label))
                .unwrap_or_else(|| source_window_label.clone());
            let _ = app_handle.emit_to(
                &source_label,
                "peek-detached-closed",
                PeekDetachedClosedEvent {
                    window_label: peek_label.clone(),
                    rel_path: None,
                    mode: None,
                },
            );
        }
    });

    let win_chrome = win.clone();
    let _ = app.run_on_main_thread(move || configure_window_chrome(&win_chrome));
    Ok(label)
}

#[tauri::command]
pub fn window_emit_peek_inject(
    app: AppHandle,
    target_window_label: String,
    payload: PeekInjectEvent,
) -> Result<(), AppError> {
    app.emit_to(&target_window_label, "peek-inject", payload)
        .map_err(|err| AppError::new(ErrorCode::WindowNotFound, err.to_string()))
}

#[tauri::command]
pub fn window_emit_peek_closed(
    app: AppHandle,
    target_window_label: String,
    payload: PeekDetachedClosedEvent,
) -> Result<(), AppError> {
    let _ = app.emit_to(&target_window_label, "peek-detached-closed", payload);
    Ok(())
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
