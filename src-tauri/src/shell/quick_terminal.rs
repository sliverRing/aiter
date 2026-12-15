use std::path::{Path, PathBuf};
use std::time::Duration;

#[cfg(target_os = "macos")]
use tauri::TitleBarStyle;
use tauri::{
    AppHandle, Emitter, LogicalPosition, LogicalSize, Manager, Theme, WebviewUrl, WebviewWindow,
    WebviewWindowBuilder, WindowEvent,
};
use uuid::Uuid;

use crate::contracts::{
    WindowOpenDbWorkbenchResult, WindowOpenScratchResult, WindowOpenSshWorkbenchResult,
    WorkspaceKind,
};
use crate::error::{AppError, ErrorCode};
use crate::services::platform::{encode_query_component, resolve_home_dir};
use crate::services::window_chrome::configure_window_chrome;
use crate::AppState;

pub const QUICK_TERMINAL_LABEL: &str = "quick-terminal";
#[cfg(not(target_os = "macos"))]
pub const DEFAULT_DARK_WINDOW_BG: tauri::window::Color = tauri::window::Color(31, 36, 46, 255);
#[cfg(not(target_os = "macos"))]
pub const DEFAULT_LIGHT_WINDOW_BG: tauri::window::Color = tauri::window::Color(245, 245, 247, 255);

/// `WebView2` creation must not wait inside a Windows menu, tray or hotkey callback.
/// See `WebviewWindowBuilder::new` and tauri-apps/wry#583.
pub(crate) fn dispatch_window_event<A: Clone + Send + 'static, T>(
    app: &A,
    action: impl FnOnce(&A) -> Result<T, AppError> + Send + 'static,
) {
    let run = move |app: &A| {
        if let Err(error) = action(app) {
            eprintln!("Native window action failed: {error}");
        }
    };
    #[cfg(windows)]
    {
        let handle = app.clone();
        tauri::async_runtime::spawn_blocking(move || run(&handle));
    }
    #[cfg(not(windows))]
    run(app);
}

pub fn configure_initial_main_window<R: tauri::Runtime>(
    context: &mut tauri::Context<R>,
    background_login: bool,
) {
    if let Some(main) = context
        .config_mut()
        .app
        .windows
        .iter_mut()
        .find(|w| w.label == "main")
    {
        if background_login {
            main.create = false;
        }
        #[cfg(not(target_os = "macos"))]
        {
            main.background_color = Some(DEFAULT_DARK_WINDOW_BG);
        }
    }
}

pub fn build_workspace_window(
    app: &AppHandle,
    label: &str,
    title: &str,
    relative_url: &str,
) -> Result<WebviewWindow, AppError> {
    let url = WebviewUrl::App(PathBuf::from(relative_url));
    let builder = WebviewWindowBuilder::new(app, label, url)
        .title(title)
        .inner_size(1240.0, 820.0)
        .min_inner_size(820.0, 540.0)
        .theme(Some(Theme::Dark));
    #[cfg(target_os = "macos")]
    let builder = builder
        .transparent(true)
        .hidden_title(true)
        .title_bar_style(TitleBarStyle::Overlay)
        .accept_first_mouse(true)
        .traffic_light_position(LogicalPosition::new(14.0, 22.0));
    #[cfg(not(target_os = "macos"))]
    let builder = builder
        .decorations(false)
        .shadow(true)
        .background_color(DEFAULT_DARK_WINDOW_BG);
    let win = builder
        .build()
        .map_err(|err| AppError::new(ErrorCode::InternalError, err.to_string()))?;

    let win_chrome = win.clone();
    let _ = app.run_on_main_thread(move || configure_window_chrome(&win_chrome));
    Ok(win)
}

fn position_quick_terminal(
    app: &AppHandle,
    win: &WebviewWindow,
    apply_settings_size: Option<(u32, u32)>,
    fallback_size: (u32, u32),
) {
    let monitor = app
        .cursor_position()
        .ok()
        .and_then(|pt| app.monitor_from_point(pt.x, pt.y).ok().flatten())
        .or_else(|| win.current_monitor().ok().flatten())
        .or_else(|| app.primary_monitor().ok().flatten());
    let scale = monitor.as_ref().map_or(1.0, tauri::Monitor::scale_factor);

    let (cur_w, cur_h) = if let Some((w, h)) = apply_settings_size {
        let _ = win.set_size(LogicalSize::new(f64::from(w), f64::from(h)));
        (f64::from(w), f64::from(h))
    } else if let Ok(phys) = win.inner_size() {
        (
            f64::from(phys.width) / scale,
            f64::from(phys.height) / scale,
        )
    } else {
        (f64::from(fallback_size.0), f64::from(fallback_size.1))
    };

    if let Some(mon) = monitor {
        let pos = mon.position();
        let size = mon.size();
        let origin_x = f64::from(pos.x) / scale;
        let origin_y = f64::from(pos.y) / scale;
        let screen_w = f64::from(size.width) / scale;
        let screen_h = f64::from(size.height) / scale;
        let max_x = (origin_x + screen_w - cur_w - 16.0).max(origin_x + 16.0);
        let target_x = (origin_x + (screen_w - cur_w) / 2.0).clamp(origin_x + 16.0, max_x);
        let max_y = (origin_y + screen_h - cur_h - 16.0).max(origin_y + 48.0);
        let target_y = (origin_y + 72.0).min(max_y);
        let _ = win.set_position(LogicalPosition::new(target_x, target_y));
    }
}

pub fn toggle_quick_terminal(app: &AppHandle) -> Result<bool, AppError> {
    toggle_quick_terminal_inner(app, false)
}

pub fn toggle_quick_terminal_from_tray(app: &AppHandle) -> Result<bool, AppError> {
    toggle_quick_terminal_inner(app, true)
}

fn toggle_quick_terminal_inner(app: &AppHandle, from_tray: bool) -> Result<bool, AppError> {
    // On Windows all callers run on workers. Serialize lookup + creation per singleton
    // without ever waiting on the WebView2 event thread.
    #[cfg(windows)]
    static TOGGLE: std::sync::Mutex<()> = std::sync::Mutex::new(());
    #[cfg(windows)]
    let _toggle = TOGGLE
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    let platform = &app.state::<AppState>().platform;
    let tray_saw_visible = platform.take_tray_opened_while_qt_visible();
    let fallback_size = platform.quick_terminal_size();

    if let Some(existing) = app.get_webview_window(QUICK_TERMINAL_LABEL) {
        let visible = existing.is_visible().unwrap_or(false);
        let focused = existing.is_focused().unwrap_or(false);
        if visible && focused {
            let _ = existing.hide();
            return Ok(false);
        }
        if from_tray
            && !visible
            && (tray_saw_visible || platform.was_blur_hidden_within(Duration::from_millis(450)))
        {
            platform.clear_quick_terminal_blur_hide();
            return Ok(false);
        }
        if from_tray && visible {
            let _ = existing.hide();
            return Ok(false);
        }
        platform.clear_quick_terminal_blur_hide();
        let apply_size = platform
            .take_quick_terminal_size_dirty()
            .then_some(fallback_size);
        position_quick_terminal(app, &existing, apply_size, fallback_size);
        let _ = existing.show();
        let _ = existing.unminimize();
        let _ = existing.set_focus();
        let _ = app.emit_to(QUICK_TERMINAL_LABEL, "quick-terminal-shown", ());
        return Ok(true);
    }

    platform.clear_quick_terminal_blur_hide();
    let _ = platform.take_quick_terminal_size_dirty();

    let url = WebviewUrl::App(PathBuf::from("index.html?quick=1"));
    let builder = WebviewWindowBuilder::new(app, QUICK_TERMINAL_LABEL, url)
        .title("Aiter Quick Terminal")
        .inner_size(f64::from(fallback_size.0), f64::from(fallback_size.1))
        .min_inner_size(520.0, 260.0)
        .decorations(false)
        .always_on_top(true)
        .visible_on_all_workspaces(true)
        .skip_taskbar(true)
        .resizable(true)
        .theme(Some(Theme::Dark));
    #[cfg(target_os = "macos")]
    let builder = builder.transparent(true).accept_first_mouse(true);
    #[cfg(not(target_os = "macos"))]
    let builder = builder
        .shadow(true)
        .background_color(DEFAULT_DARK_WINDOW_BG);
    let win = builder
        .build()
        .map_err(|err| AppError::new(ErrorCode::InternalError, err.to_string()))?;

    let win_chrome = win.clone();
    let _ = app.run_on_main_thread(move || configure_window_chrome(&win_chrome));
    position_quick_terminal(app, &win, Some(fallback_size), fallback_size);
    let _ = win.set_focus();

    let app_handle = app.clone();
    let win_clone = win.clone();
    win.on_window_event(move |event| match event {
        WindowEvent::Focused(false) => {
            let plat = &app_handle.state::<AppState>().platform;
            if plat.hide_on_blur() {
                plat.mark_quick_terminal_blur_hidden();
                let _ = win_clone.hide();
            }
        }
        WindowEvent::CloseRequested { api, .. } => {
            api.prevent_close();
            let _ = win_clone.hide();
        }
        _ => {}
    });

    Ok(true)
}

pub fn hide_quick_terminal(app: &AppHandle) {
    if let Some(win) = app.get_webview_window(QUICK_TERMINAL_LABEL) {
        let _ = win.hide();
    }
}

pub fn destroy_quick_terminal(app: &AppHandle) {
    if let Some(win) = app.get_webview_window(QUICK_TERMINAL_LABEL) {
        let _ = win.destroy();
    }
}

pub fn open_scratch_window(
    app: &AppHandle,
    initial_cwd: Option<&str>,
) -> Result<WindowOpenScratchResult, AppError> {
    let home_dir = resolve_home_dir();
    let valid_cwd = initial_cwd
        .map(str::trim)
        .filter(|s| !s.is_empty() && Path::new(s).is_dir());
    let label = format!("scratch-{}", Uuid::new_v4().simple());
    let url = valid_cwd.map_or_else(
        || "index.html?scratch=1".to_string(),
        |cwd| format!("index.html?scratch=1&cwd={}", encode_query_component(cwd)),
    );
    let _win = build_workspace_window(app, &label, "Aiter — ~", &url)?;
    app.state::<AppState>()
        .window_registry
        .set_kind(&label, WorkspaceKind::ScratchHome);
    crate::sync_live_window_session(app);
    Ok(WindowOpenScratchResult {
        window_label: label,
        home_dir,
    })
}

pub fn open_db_workbench_window(app: &AppHandle) -> Result<WindowOpenDbWorkbenchResult, AppError> {
    #[cfg(windows)]
    static OPEN: std::sync::Mutex<()> = std::sync::Mutex::new(());
    #[cfg(windows)]
    let _open = OPEN
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    let state = app.state::<AppState>();
    if let Some(existing) = state
        .window_registry
        .find_live_db_workbench_window(|lbl| app.get_webview_window(lbl).is_some())
    {
        if let Some(win) = app.get_webview_window(&existing) {
            let _ = win.show();
            let _ = win.unminimize();
            let _ = win.set_focus();
            return Ok(WindowOpenDbWorkbenchResult {
                window_label: existing,
            });
        }
    }
    let label = format!("db-{}", Uuid::new_v4().simple());
    let _win = build_workspace_window(app, &label, "Aiter — Database", "index.html?dbWorkbench=1")?;
    state
        .window_registry
        .set_kind(&label, WorkspaceKind::DatabaseWorkbench);
    crate::sync_live_window_session(app);
    Ok(WindowOpenDbWorkbenchResult {
        window_label: label,
    })
}

pub fn open_ssh_workbench_window(
    app: &AppHandle,
    focus_host_id: Option<&str>,
) -> Result<WindowOpenSshWorkbenchResult, AppError> {
    #[cfg(windows)]
    static OPEN: std::sync::Mutex<()> = std::sync::Mutex::new(());
    #[cfg(windows)]
    let _open = OPEN
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    let state = app.state::<AppState>();
    let clean_host = focus_host_id.map(str::trim).filter(|s| !s.is_empty());
    if let Some(existing) = state
        .window_registry
        .find_live_ssh_workbench_window(|lbl| app.get_webview_window(lbl).is_some())
    {
        if let Some(win) = app.get_webview_window(&existing) {
            let _ = win.show();
            let _ = win.unminimize();
            let _ = win.set_focus();
            if let Some(host_id) = clean_host {
                let _ = app.emit_to(&existing, "open-ssh-host", host_id.to_string());
            }
            return Ok(WindowOpenSshWorkbenchResult {
                window_label: existing,
                created: false,
            });
        }
    }
    let label = format!("ssh-{}", Uuid::new_v4().simple());
    let url = clean_host.map_or_else(
        || "index.html?sshWorkbench=1".to_string(),
        |hid| {
            format!(
                "index.html?sshWorkbench=1&focusHost={}",
                encode_query_component(hid)
            )
        },
    );
    let _win = build_workspace_window(app, &label, "Aiter — SSH", &url)?;
    state
        .window_registry
        .set_kind(&label, WorkspaceKind::SshWorkbench);
    crate::sync_live_window_session(app);
    Ok(WindowOpenSshWorkbenchResult {
        window_label: label,
        created: true,
    })
}

pub fn promote_quick_terminal(
    app: &AppHandle,
    cwd: Option<&str>,
) -> Result<WindowOpenScratchResult, AppError> {
    hide_quick_terminal(app);
    open_scratch_window(app, cwd)
}

pub fn ensure_or_show_main_window(app: &AppHandle) -> Result<String, AppError> {
    let windows = app.webview_windows();
    if let Some(win) = windows
        .values()
        .find(|w| w.label() != QUICK_TERMINAL_LABEL && !w.label().starts_with("peek-"))
    {
        let label = win.label().to_string();
        let _ = win.show();
        let _ = win.unminimize();
        let _ = win.set_focus();
        return Ok(label);
    }
    let label = "main".to_string();
    let state = app.state::<AppState>();
    let url = if state
        .background_login
        .load(std::sync::atomic::Ordering::Acquire)
    {
        "index.html"
    } else {
        "index.html?welcome=1"
    };
    let _win = build_workspace_window(app, &label, "Aiter", url)?;
    app.state::<AppState>()
        .window_registry
        .set_kind(&label, WorkspaceKind::Welcome);
    Ok(label)
}

pub fn ensure_or_show_main_window_for_open(
    app: &AppHandle,
    mode: &str,
) -> Result<String, AppError> {
    let windows = app.webview_windows();
    if let Some(win) = windows
        .values()
        .find(|w| w.label() != QUICK_TERMINAL_LABEL && !w.label().starts_with("peek-"))
    {
        let label = win.label().to_string();
        let _ = win.show();
        let _ = win.unminimize();
        let _ = win.set_focus();
        let _ = app.emit_to(&label, "menu-open-project", mode);
        return Ok(label);
    }
    let label = "main".to_string();
    let url = format!("index.html?openProject={}", encode_query_component(mode));
    let _win = build_workspace_window(app, &label, "Aiter", &url)?;
    app.state::<AppState>()
        .window_registry
        .set_kind(&label, WorkspaceKind::Welcome);
    Ok(label)
}

#[cfg(test)]
mod tests {
    use super::dispatch_window_event;
    use std::{sync::mpsc, thread, time::Duration};

    #[test]
    fn window_event_leaves_the_callback_thread_only_on_windows() {
        let caller = thread::current().id();
        let (tx, rx) = mpsc::channel();
        dispatch_window_event(&tx, |sender| {
            let _ = sender.send(thread::current().id());
            Ok(())
        });
        let observed = rx.recv_timeout(Duration::from_secs(5));
        assert!(observed.is_ok_and(|worker| (worker != caller) == cfg!(windows)));
    }
}
