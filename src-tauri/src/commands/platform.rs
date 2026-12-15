#![allow(clippy::needless_pass_by_value)]

use tauri::{AppHandle, State};

use crate::contracts::{
    CliInstallStatus, FinderActionStatus, IdeContextSyncRequest, PlatformStatus, WindowBootContext,
    WindowOpenDbWorkbenchResult, WindowOpenScratchResult, WindowOpenSshWorkbenchResult,
};
use crate::error::{AppError, ErrorCode};
use crate::services::platform::{cli_installer, resolve_home_dir, OpenTarget};
use crate::shell::quick_terminal;
use crate::AppState;

#[tauri::command]
pub async fn window_get_boot_context(
    app: AppHandle,
    window: tauri::Window,
    state: State<'_, AppState>,
    _window_label: Option<String>,
) -> Result<WindowBootContext, AppError> {
    let window_label = window.label();
    let home_dir = resolve_home_dir();
    let (pending_project_path, pending_scratch, pending_ssh_host) = if window_label == "main" {
        let mut pending = state.platform.take_pending_and_mark_booted().into_iter();
        let first = pending.next();
        let rest: Vec<OpenTarget> = pending.collect();
        if !rest.is_empty() {
            let app_clone = app.clone();
            tauri::async_runtime::spawn_blocking(move || {
                for target in rest {
                    match target {
                        OpenTarget::Scratch => {
                            let _ = quick_terminal::open_scratch_window(&app_clone, None);
                        }
                        OpenTarget::Project(path) => {
                            let path_str = path.to_string_lossy().to_string();
                            let _ = crate::commands::project::open_or_focus_project_window(
                                &app_clone, &path_str, None,
                            );
                        }
                        OpenTarget::Ssh(host) => {
                            use tauri::Emitter;
                            let _ = app_clone.emit_to("main", "open-ssh-host", host);
                        }
                    }
                }
            });
        }
        match first {
            Some(OpenTarget::Project(path)) => {
                (Some(path.to_string_lossy().to_string()), false, None)
            }
            Some(OpenTarget::Scratch) => (None, true, None),
            Some(OpenTarget::Ssh(host)) => (None, false, Some(host)),
            None => (None, false, None),
        }
    } else {
        (None, false, None)
    };

    Ok(WindowBootContext {
        home_dir,
        pending_project_path,
        pending_scratch,
        pending_ssh_host,
    })
}

// WebView2 must leave the IPC callback before waiting for window creation.
// Keep singleton locks and UI waits off async workers, retaining the original
// synchronous command dispatch on platforms without WebView2.
macro_rules! window_command {
    (fn $name:ident($($arg:ident: $ty:ty),* $(,)?) -> $result:ty $body:block) => {
        #[cfg(windows)]
        #[tauri::command]
        pub async fn $name($($arg: $ty),*) -> $result {
            tauri::async_runtime::spawn_blocking(move || $body)
                .await
                .map_err(|err| AppError::new(ErrorCode::InternalError, err.to_string()))?
        }

        #[cfg(not(windows))]
        #[tauri::command]
        pub fn $name($($arg: $ty),*) -> $result $body
    };
}

window_command! {
    fn window_open_scratch(
        app: AppHandle,
        cwd: Option<String>,
    ) -> Result<WindowOpenScratchResult, AppError> {
        quick_terminal::open_scratch_window(&app, cwd.as_deref())
    }
}

#[tauri::command]
pub fn window_mark_scratch(
    app: AppHandle,
    window: tauri::Window,
    state: State<'_, AppState>,
    _window_label: Option<String>,
    cwd: Option<String>,
) -> Result<(), AppError> {
    let label = window.label();
    let (cur_kind, _) = state.window_registry.window_snapshot(label);
    if label.starts_with("peek-") || cur_kind == crate::contracts::WorkspaceKind::RemoteSftp {
        return Err(AppError::new(
            ErrorCode::InvalidInput,
            "Restricted window cannot switch into Scratch workspace",
        ));
    }
    state
        .window_registry
        .set_kind(label, crate::contracts::WorkspaceKind::ScratchHome);
    state.ide_bridge.remove_window(label);
    if cwd.is_some() {
        state.window_registry.set_scratch_cwd(label, cwd.as_deref());
    }
    crate::sync_live_window_session(&app);
    Ok(())
}

window_command! {
    fn window_open_db_workbench(app: AppHandle) -> Result<WindowOpenDbWorkbenchResult, AppError> {
        quick_terminal::open_db_workbench_window(&app)
    }
}

#[tauri::command]
pub fn window_mark_db_workbench(
    app: AppHandle,
    window: tauri::Window,
    state: State<'_, AppState>,
    _window_label: Option<String>,
) -> Result<(), AppError> {
    state.window_registry.set_kind(
        window.label(),
        crate::contracts::WorkspaceKind::DatabaseWorkbench,
    );
    state.ide_bridge.remove_window(window.label());
    crate::sync_live_window_session(&app);
    Ok(())
}

window_command! {
    fn window_open_ssh_workbench(
        app: AppHandle,
        focus_host_id: Option<String>,
    ) -> Result<WindowOpenSshWorkbenchResult, AppError> {
        quick_terminal::open_ssh_workbench_window(&app, focus_host_id.as_deref())
    }
}

#[tauri::command]
pub fn window_mark_ssh_workbench(
    app: AppHandle,
    window: tauri::Window,
    state: State<'_, AppState>,
    _window_label: Option<String>,
) -> Result<(), AppError> {
    state.window_registry.set_kind(
        window.label(),
        crate::contracts::WorkspaceKind::SshWorkbench,
    );
    state.ide_bridge.remove_window(window.label());
    crate::sync_live_window_session(&app);
    Ok(())
}

#[tauri::command]
pub fn window_set_title(
    app: AppHandle,
    window: tauri::Window,
    _window_label: Option<String>,
    title: String,
) -> Result<(), AppError> {
    use tauri::Manager;
    let label = window.label();
    let win = app.get_webview_window(label).ok_or_else(|| {
        AppError::with_param(
            ErrorCode::WindowNotFound,
            "Target window not found",
            "windowLabel",
            label,
        )
    })?;
    let _ = win.set_title(&title);
    Ok(())
}

#[tauri::command]
pub async fn platform_get_status(state: State<'_, AppState>) -> Result<PlatformStatus, AppError> {
    let (active, error) = state.platform.hotkey_status();
    let env_service = state.env_service.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let path_env = env_service.get_or_probe().env_map.get("PATH").cloned();
        PlatformStatus {
            cli: cli_installer::detect_cli_status(path_env.as_deref()),
            finder_action: cli_installer::detect_finder_action_status(),
            quick_terminal_hotkey_active: active,
            quick_terminal_hotkey_error: error,
        }
    })
    .await
    .map_err(|err| AppError::new(ErrorCode::FsError, err.to_string()))
}

window_command! {
    fn platform_quick_terminal_toggle(app: AppHandle) -> Result<bool, AppError> {
        quick_terminal::toggle_quick_terminal(&app)
    }
}

#[tauri::command]
pub fn platform_quick_terminal_hide(app: AppHandle) -> Result<(), AppError> {
    quick_terminal::hide_quick_terminal(&app);
    Ok(())
}

window_command! {
    fn platform_quick_terminal_promote(
        app: AppHandle,
        cwd: Option<String>,
    ) -> Result<WindowOpenScratchResult, AppError> {
        quick_terminal::promote_quick_terminal(&app, cwd.as_deref())
    }
}

#[tauri::command]
pub async fn platform_install_cli(
    state: State<'_, AppState>,
) -> Result<CliInstallStatus, AppError> {
    let env_service = state.env_service.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let path_env = env_service.get_or_probe().env_map.get("PATH").cloned();
        cli_installer::install_cli(path_env.as_deref())
    })
    .await
    .map_err(|err| AppError::new(ErrorCode::FsError, err.to_string()))?
}

#[tauri::command]
pub async fn platform_uninstall_cli(
    state: State<'_, AppState>,
) -> Result<CliInstallStatus, AppError> {
    let env_service = state.env_service.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let path_env = env_service.get_or_probe().env_map.get("PATH").cloned();
        cli_installer::uninstall_cli(path_env.as_deref())
    })
    .await
    .map_err(|err| AppError::new(ErrorCode::FsError, err.to_string()))?
}

#[tauri::command]
pub async fn platform_install_finder_action() -> Result<FinderActionStatus, AppError> {
    tauri::async_runtime::spawn_blocking(cli_installer::install_finder_action)
        .await
        .map_err(|err| AppError::new(ErrorCode::FsError, err.to_string()))?
}

#[tauri::command]
pub async fn platform_uninstall_finder_action() -> Result<FinderActionStatus, AppError> {
    tauri::async_runtime::spawn_blocking(cli_installer::uninstall_finder_action)
        .await
        .map_err(|err| AppError::new(ErrorCode::FsError, err.to_string()))?
}

#[tauri::command]
pub async fn ide_bridge_sync_context(
    window: tauri::Window,
    state: State<'_, AppState>,
    mut req: IdeContextSyncRequest,
) -> Result<(), AppError> {
    use tauri::Manager;
    req.window_label = window.label().to_string();
    let revision = state.ide_bridge.begin_sync(&req.window_label)?;
    tauri::async_runtime::spawn_blocking(move || {
        let state = window.state::<AppState>();
        state
            .ide_bridge
            .sync_context(req, revision, &state.window_registry)
    })
    .await
    .map_err(|err| AppError::new(ErrorCode::InternalError, err.to_string()))?
}

#[tauri::command]
pub async fn platform_get_login_startup(
    app: AppHandle,
) -> Result<crate::contracts::LoginStartupStatus, AppError> {
    use tauri::Manager;
    tauri::async_runtime::spawn_blocking(move || app.state::<AppState>().login_startup.status())
        .await
        .map_err(|e| AppError::new(ErrorCode::InternalError, e.to_string()))?
}

#[tauri::command]
pub async fn platform_set_login_startup(
    app: AppHandle,
    enabled: bool,
) -> Result<crate::contracts::LoginStartupStatus, AppError> {
    use tauri::{Emitter, Manager};
    tauri::async_runtime::spawn_blocking(move || {
        let status = app.state::<AppState>().login_startup.set_enabled(enabled)?;
        let _ = app.emit("login-startup-changed", status);
        Ok(status)
    })
    .await
    .map_err(|e| AppError::new(ErrorCode::InternalError, e.to_string()))?
}

#[tauri::command]
pub async fn platform_take_login_startup_offer(app: AppHandle) -> Result<bool, AppError> {
    use tauri::Manager;
    tauri::async_runtime::spawn_blocking(move || app.state::<AppState>().login_startup.take_offer())
        .await
        .map_err(|e| AppError::new(ErrorCode::InternalError, e.to_string()))?
}

#[tauri::command]
pub async fn platform_open_login_settings() -> Result<(), AppError> {
    crate::services::platform::login_startup::open_settings()
}
