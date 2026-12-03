use std::sync::atomic::{AtomicBool, AtomicI64, Ordering};
use std::sync::Arc;

use tauri::{Emitter, Manager, RunEvent, WindowEvent};

use crate::contracts::{
    FsChangedEvent, GitStatusChangedEvent, IdeBridgeActionEvent, PeerBeamItem,
    PeerLinkStatusSnapshot, SavedWindowEntry, WorkspaceKind,
};
use crate::services::config_service::ConfigService;
use crate::services::db::DbManager;
use crate::services::env_probe::EnvService;
use crate::services::fs_watcher::{FsWatchEventSink, FsWatcherManager};
use crate::services::history::HistoryService;
use crate::services::ide_bridge::IdeBridgeEventSink;
use crate::services::lsp_manager::LspManager;
use crate::services::peer_link::{PeerLinkEventSink, PeerLinkService};
use crate::services::platform::{
    self, secret_store::default_secret_store, OpenTarget, PlatformState,
};
use crate::services::pty_service::{PortablePtyManager, PtyManager};
use crate::services::ssh_service::SshHostService;
use crate::services::ssh_tunnel::SshTunnelManager;
use crate::services::window_chrome::configure_window_chrome;
use crate::services::window_registry::WindowRegistry;

pub mod commands;
pub mod contracts;
pub mod error;
pub mod services;
pub mod shell;

pub(crate) mod lib_helpers {
    use std::path::PathBuf;

    pub fn resolved_home_dir() -> PathBuf {
        crate::services::platform::resolve_home_dir_path()
    }
}

pub fn handle_menu_event_id(id: &str) -> Option<&'static str> {
    match id {
        "file.open-project" => Some("auto"),
        _ => None,
    }
}

fn find_target_workspace_window(app: &tauri::AppHandle) -> Option<tauri::WebviewWindow> {
    let windows = app.webview_windows();
    windows
        .values()
        .find(|w| {
            w.is_focused().unwrap_or(false)
                && w.label() != shell::quick_terminal::QUICK_TERMINAL_LABEL
                && !w.label().starts_with("peek-")
        })
        .cloned()
        .or_else(|| app.get_webview_window("main"))
        .or_else(|| {
            windows.into_values().find(|w| {
                w.label() != shell::quick_terminal::QUICK_TERMINAL_LABEL
                    && !w.label().starts_with("peek-")
            })
        })
}

fn handle_menu_event(app: &tauri::AppHandle, event: &tauri::menu::MenuEvent) {
    let id = event.id().as_ref();
    if id == "app.quit" {
        quit_application(app);
        return;
    }
    if id == "file.new-scratch-terminal" {
        let _ = shell::quick_terminal::open_scratch_window(app, None);
        return;
    }
    if id == "file.new-db-workbench" {
        let _ = shell::quick_terminal::open_db_workbench_window(app);
        return;
    }
    if id == "file.new-ssh-workbench" {
        let _ = shell::quick_terminal::open_ssh_workbench_window(app, None);
        return;
    }
    if id == "file.close-active" || id == "window.close-window" {
        let action = if id == "window.close-window" {
            "window"
        } else {
            "active"
        };
        if let Some(win) = app
            .webview_windows()
            .into_values()
            .find(|w| w.is_focused().unwrap_or(false))
        {
            if win.label() == shell::quick_terminal::QUICK_TERMINAL_LABEL {
                shell::quick_terminal::hide_quick_terminal(app);
            } else if win.label().starts_with("peek-") && action == "window" {
                let _ = win.close();
            } else {
                let _ = app.emit_to(win.label(), "menu-close-action", action);
            }
        }
        return;
    }
    if id == "app.settings" || id == "help.command-palette" || id == "help.shortcuts" {
        let evt = match id {
            "app.settings" => "menu-settings",
            "help.shortcuts" => "menu-shortcuts-modal",
            _ => "menu-command-palette",
        };
        if let Some(window) = find_target_workspace_window(app) {
            let _ = window.set_focus();
            let _ = app.emit_to(window.label(), evt, ());
        }
        return;
    }
    let Some(mode) = handle_menu_event_id(id) else {
        return;
    };
    if let Some(window) = find_target_workspace_window(app) {
        let _ = app.emit_to(window.label(), "menu-open-project", mode);
    } else {
        let _ = shell::quick_terminal::ensure_or_show_main_window_for_open(app, mode);
    }
}

pub(crate) struct TauriFsWatchSink {
    pub app: tauri::AppHandle,
}

impl FsWatchEventSink for TauriFsWatchSink {
    fn on_fs_changed(&self, window_label: &str, event: FsChangedEvent) {
        let _ = self.app.emit_to(window_label, "fs-changed", event);
    }

    fn on_git_status_changed(&self, window_label: &str, event: GitStatusChangedEvent) {
        let _ = self.app.emit_to(window_label, "git-status-changed", event);
    }
}

struct TauriIdeBridgeSink {
    app: tauri::AppHandle,
}

impl IdeBridgeEventSink for TauriIdeBridgeSink {
    fn emit_action(&self, target_window_label: Option<&str>, event: IdeBridgeActionEvent) {
        let resolved = target_window_label
            .and_then(|lbl| {
                self.app
                    .get_webview_window(lbl)
                    .map(|w| w.label().to_string())
            })
            .or_else(|| {
                self.app
                    .webview_windows()
                    .values()
                    .find(|w| w.is_focused().unwrap_or(false) && !w.label().starts_with("peek-"))
                    .map(|w| w.label().to_string())
            })
            .or_else(|| {
                self.app
                    .get_webview_window("main")
                    .map(|w| w.label().to_string())
            });
        if let Some(lbl) = resolved {
            let _ = self.app.emit_to(&lbl, "ide-bridge-action", event);
        }
    }
}

struct TauriPeerLinkSink {
    app: tauri::AppHandle,
}

impl PeerLinkEventSink for TauriPeerLinkSink {
    fn on_snapshot(&self, snapshot: PeerLinkStatusSnapshot) {
        let _ = self.app.emit("peer-link-updated", snapshot);
    }

    fn on_latency(&self, node_id: &str, rtt_ms: u32) {
        let _ = self.app.emit(
            "peer-link-latency",
            contracts::PeerLatencyUpdate {
                node_id: node_id.to_owned(),
                rtt_ms,
            },
        );
    }

    fn on_paired(&self, window: &str, scope: contracts::PeerCapabilityScope) {
        let _ = self.app.emit_to(window, "peer-link-paired", scope);
    }

    fn on_beam_received(&self, item: PeerBeamItem) {
        let _ = self.app.emit("peer-beam-received", item);
    }

    fn on_beam_progress(&self, progress: &contracts::PeerBeamProgress) {
        let _ = self.app.emit("peer-beam-progress", progress);
    }
}

pub struct AppState {
    pub env_service: EnvService,
    pub pty_manager: Arc<dyn PtyManager>,
    pub config_service: ConfigService,
    pub history_service: HistoryService,
    pub fs_watcher: FsWatcherManager,
    pub lsp_manager: Arc<LspManager>,
    pub ssh_service: Arc<SshHostService>,
    pub ssh_tunnel_manager: Arc<SshTunnelManager>,
    pub db_manager: Arc<DbManager>,
    pub peer_link: Arc<PeerLinkService>,
    pub window_registry: WindowRegistry,
    pub app_quitting: AtomicBool,
    pub login_startup: platform::login_startup::LoginStartup,
    pub(crate) background_login: AtomicBool,
    pub last_window_sync_ms: AtomicI64,
    pub platform: PlatformState,
    pub ctl_server: shell::ctl_server::CtlServerHandle,
    pub ide_bridge: services::ide_bridge::IdeBridgeHandle,
    pub omni_mirror: Arc<services::omni::WorkspaceMirrorRegistry>,
    pub omni_dialogue: Arc<services::omni::OmniDialogueBroker>,
    pub omni_bus: Arc<services::omni::OmniAgentBus>,
}

pub(crate) fn collect_open_workspace_windows(
    app_handle: &tauri::AppHandle,
) -> Vec<SavedWindowEntry> {
    let state = app_handle.state::<AppState>();
    let mut entries: Vec<SavedWindowEntry> = app_handle
        .webview_windows()
        .into_iter()
        .filter(|(lbl, _)| {
            lbl != shell::quick_terminal::QUICK_TERMINAL_LABEL && !lbl.starts_with("peek-")
        })
        .filter_map(|(lbl, win)| {
            let (kind, project_root, remote_host_id) =
                state.window_registry.window_remote_snapshot(&lbl);
            if kind == WorkspaceKind::Welcome {
                return None;
            }
            let (x, y, width, height, maximized) = shell::tray::capture_window_geometry(&win);
            Some(SavedWindowEntry {
                window_label: lbl.clone(),
                workspace_kind: kind,
                project_root: (kind == WorkspaceKind::LocalProject)
                    .then_some(project_root.clone())
                    .flatten(),
                scratch_cwd: (kind == WorkspaceKind::ScratchHome)
                    .then(|| state.window_registry.window_scratch_cwd(&lbl))
                    .flatten(),
                remote_host_id: (kind == WorkspaceKind::RemoteSftp)
                    .then_some(remote_host_id)
                    .flatten(),
                remote_root: (kind == WorkspaceKind::RemoteSftp)
                    .then_some(project_root)
                    .flatten(),
                focused: win.is_focused().unwrap_or(false),
                x,
                y,
                width,
                height,
                maximized,
            })
        })
        .collect();
    entries.sort_by(|a, b| {
        let a_main = a.window_label == "main";
        let b_main = b.window_label == "main";
        b_main
            .cmp(&a_main)
            .then_with(|| a.window_label.cmp(&b.window_label))
    });
    entries
}

fn session_for_save(app_handle: &tauri::AppHandle) -> Option<Vec<SavedWindowEntry>> {
    let state = app_handle.state::<AppState>();
    let entries = collect_open_workspace_windows(app_handle);
    if state.background_login.load(Ordering::Acquire) {
        if entries.is_empty() {
            return None;
        }
        state.background_login.store(false, Ordering::Release);
    }
    Some(entries)
}

fn save_quit_session(app_handle: &tauri::AppHandle) {
    let state = app_handle.state::<AppState>();
    if !state.app_quitting.swap(true, Ordering::SeqCst) {
        let seq = state.history_service.next_window_session_seq();
        if let Some(entries) = session_for_save(app_handle) {
            let _ = state
                .history_service
                .save_window_session_ordered(seq, entries, true);
        }
    }
}

pub fn quit_application(app_handle: &tauri::AppHandle) {
    save_quit_session(app_handle);
    app_handle.exit(0);
}

pub(crate) fn sync_live_window_session(app_handle: &tauri::AppHandle) {
    let state = app_handle.state::<AppState>();
    if state.app_quitting.load(Ordering::SeqCst) {
        return;
    }
    let Some(entries) = session_for_save(app_handle) else {
        return;
    };
    let seq = state.history_service.next_window_session_seq();
    let hist = state.history_service.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let _ = hist.save_window_session_ordered(seq, entries, false);
    });
}

fn cleanup_window_resources(window: &tauri::Window) {
    let label = window.label().to_string();
    commands::project::close_orphan_peek_windows(window.app_handle(), &label);
    let state = window.state::<AppState>();
    state.fs_watcher.unwatch_window(&label);
    state.window_registry.remove_window(&label);
    state.omni_mirror.remove_window(&label);
    state.omni_dialogue.cancel_window(&label);
    state.omni_bus.remove_window(&label);
    state.ide_bridge.remove_window(&label);
    state
        .ide_bridge
        .sync_open_workspaces(&state.window_registry.list_local_project_roots());
    if !state.app_quitting.load(Ordering::SeqCst) {
        sync_live_window_session(window.app_handle());
    }
    let pty_mgr = Arc::clone(&state.pty_manager);
    let lsp_mgr = Arc::clone(&state.lsp_manager);
    let label_for_lsp = label.clone();
    tauri::async_runtime::spawn_blocking(move || {
        pty_mgr.kill_by_window(&label);
        lsp_mgr.detach_window(&label_for_lsp);
    });
}

fn open_launch_targets(app_handle: &tauri::AppHandle, targets: Vec<OpenTarget>) {
    if targets.is_empty() {
        let _ = shell::quick_terminal::ensure_or_show_main_window(app_handle);
        return;
    }
    let windows = app_handle.webview_windows();
    let can_boot_main = windows.contains_key("main")
        || windows.keys().all(|label| {
            label == shell::quick_terminal::QUICK_TERMINAL_LABEL || label.starts_with("peek-")
        });
    if can_boot_main
        && app_handle
            .state::<AppState>()
            .platform
            .enqueue_pending_if_unbooted(targets.clone())
    {
        if !windows.contains_key("main") {
            let _ = shell::quick_terminal::build_workspace_window(
                app_handle,
                "main",
                "Aiter",
                "index.html",
            );
        }
        return;
    }
    let handle = app_handle.clone();
    tauri::async_runtime::spawn_blocking(move || {
        for target in targets {
            match target {
                OpenTarget::Scratch => {
                    let _ = shell::quick_terminal::open_scratch_window(&handle, None);
                }
                OpenTarget::Project(path) => {
                    let path_str = path.to_string_lossy().to_string();
                    let _ = commands::project::open_project_from_external(&handle, &path_str);
                }
                OpenTarget::Ssh(host) => {
                    let focus_host = (!host.trim().is_empty()).then_some(host.as_str());
                    let _ = shell::quick_terminal::open_ssh_workbench_window(&handle, focus_host);
                }
            }
        }
    });
}

fn handle_app_run_event(app_handle: &tauri::AppHandle, event: &RunEvent) {
    match event {
        RunEvent::ExitRequested { code, api, .. } => {
            if shell::tray::should_prevent_exit_to_tray(app_handle, *code) {
                api.prevent_exit();
                return;
            }
            save_quit_session(app_handle);
        }
        RunEvent::Exit => {
            save_quit_session(app_handle);
            let state = app_handle.state::<AppState>();
            state.pty_manager.kill_all();
            state.lsp_manager.stop_all();
            state.db_manager.disconnect_all();
            state.peer_link.shutdown_runtime();
            state.ssh_tunnel_manager.stop_all();
            state.fs_watcher.unwatch_all();
            state.window_registry.clear_all();
            state.ctl_server.shutdown();
            state.omni_dialogue.cancel_all();
            state.ide_bridge.shutdown();
        }
        #[cfg(target_os = "macos")]
        RunEvent::Opened { urls } => {
            let targets: Vec<OpenTarget> = urls
                .iter()
                .filter_map(|url| platform::parse_open_url(url.as_str()))
                .collect();
            if !targets.is_empty() {
                open_launch_targets(app_handle, targets);
            }
        }
        #[cfg(target_os = "macos")]
        RunEvent::Reopen {
            has_visible_windows: false,
            ..
        } => {
            let _ = shell::quick_terminal::ensure_or_show_main_window(app_handle);
        }
        _ => {}
    }
}

fn setup_app(
    app: &mut tauri::App,
    env_service: EnvService,
    background_login: bool,
) -> Result<(), Box<dyn std::error::Error>> {
    let data_dir = app.path().app_data_dir()?;
    #[cfg(windows)]
    services::windows_git_runtime::ensure_runtime_extracted_async(
        app.path().resource_dir().ok(),
        env_service.clone(),
    );
    let pty_manager = Arc::new(PortablePtyManager::new(
        env_service.clone(),
        data_dir.join("shell-integration"),
    ));
    let config_service = ConfigService::new(data_dir.clone());
    let history_service = HistoryService::new(data_dir.clone())?;
    let saved_settings = config_service.get_settings().unwrap_or_default();
    shell::menu::sync_app_menu(app.handle(), saved_settings.locale)?;
    let platform_state = PlatformState::from_settings(&saved_settings);
    let lsp_manager = Arc::new(LspManager::new(saved_settings.lsp_idle_timeout_secs));
    let secret_store = default_secret_store();
    let ssh_service = Arc::new(SshHostService::new(
        data_dir.clone(),
        Arc::clone(&secret_store),
    ));
    let ssh_tunnel_manager = Arc::new(SshTunnelManager::new(Arc::clone(&ssh_service)));
    let peer_link = PeerLinkService::new(
        &data_dir,
        Arc::clone(&secret_store),
        history_service.clone(),
        Arc::new(TauriPeerLinkSink {
            app: app.handle().clone(),
        }),
    );
    let login_startup = platform::login_startup::LoginStartup::new(data_dir.clone());
    let db_manager = Arc::new(
        DbManager::new(data_dir, secret_store, Arc::clone(&ssh_tunnel_manager))
            .with_env_service(Arc::new(env_service.clone())),
    );
    let raw_args: Vec<String> = std::env::args().collect();
    let cli_targets = platform::parse_cli_args(&raw_args);
    if !cli_targets.is_empty() {
        platform_state.enqueue_pending_if_unbooted(cli_targets);
    }
    platform::spawn_startup_temp_cleanup();
    let ctl_server = shell::ctl_server::start_ctl_server(app.handle().clone())
        .unwrap_or_else(|_| shell::ctl_server::CtlServerHandle::disabled());
    let ide_bridge = services::ide_bridge::IdeBridgeHandle::start(Arc::new(TauriIdeBridgeSink {
        app: app.handle().clone(),
    }))
    .unwrap_or_else(|_| services::ide_bridge::IdeBridgeHandle::disabled());
    app.manage(AppState {
        env_service,
        pty_manager,
        config_service,
        history_service,
        fs_watcher: FsWatcherManager::default(),
        lsp_manager,
        ssh_service,
        ssh_tunnel_manager,
        db_manager,
        peer_link,
        window_registry: WindowRegistry::new_with_main(),
        app_quitting: AtomicBool::new(false),
        login_startup,
        background_login: AtomicBool::new(background_login),
        last_window_sync_ms: AtomicI64::new(0),
        platform: platform_state,
        ctl_server,
        ide_bridge,
        omni_mirror: Arc::new(services::omni::WorkspaceMirrorRegistry::default()),
        omni_dialogue: Arc::new(services::omni::OmniDialogueBroker::new()),
        omni_bus: Arc::new(services::omni::OmniAgentBus::new()),
    });
    let _ = shell::tray::sync_tray(
        app.handle(),
        saved_settings.tray_enabled,
        saved_settings.locale,
    );
    let _ = shell::hotkey::sync_quick_terminal_hotkey(
        app.handle(),
        saved_settings.quick_terminal_enabled,
        &saved_settings.quick_terminal_hotkey,
    );
    if let Some(window) = app.get_webview_window("main") {
        configure_window_chrome(&window);
    }
    Ok(())
}

#[allow(clippy::too_many_lines)]
#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let env_service = EnvService::new();
    env_service.warm_up();

    let background_login =
        platform::login_startup::is_background_login(&std::env::args().collect::<Vec<_>>());
    let mut context = tauri::generate_context!();
    shell::quick_terminal::configure_initial_main_window(&mut context, background_login);
    let builder = tauri::Builder::default();
    #[cfg(target_os = "macos")]
    let builder = builder.activate_ignoring_other_apps(!background_login);
    #[cfg(not(target_os = "macos"))]
    let (ready_tx, ready_rx) = tokio::sync::watch::channel(false);
    #[cfg(not(target_os = "macos"))]
    let builder = builder.plugin(tauri_plugin_single_instance::init(move |app, argv, cwd| {
        if platform::login_startup::is_background_login(&argv) {
            return;
        }
        let targets = platform::parse_cli_args_from(&argv, std::path::Path::new(&cwd));
        let handle = app.clone();
        let mut ready = ready_rx.clone();
        tauri::async_runtime::spawn(async move {
            if ready.wait_for(|v| *v).await.is_ok() {
                tauri::async_runtime::spawn_blocking(move || open_launch_targets(&handle, targets));
            }
        });
    }));
    let builder = builder
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(|app, _shortcut, event| {
                    if event.state() == tauri_plugin_global_shortcut::ShortcutState::Pressed {
                        let _ = shell::quick_terminal::toggle_quick_terminal(app);
                    }
                })
                .build(),
        )
        .plugin(tauri_plugin_opener::init())
        .invoke_handler(tauri::generate_handler![
            commands::pty::pty_spawn,
            commands::pty::pty_write,
            commands::pty::pty_write_batch,
            commands::pty::pty_resize,
            commands::pty::pty_kill,
            commands::pty::pty_ack,
            commands::pty::pty_read_tail,
            commands::pty::pty_export_text,
            commands::pty::pty_export_bytes,
            commands::env::env_get_summary,
            commands::env::env_plan_path_register,
            commands::env::env_list_path_registrations,
            commands::env::env_apply_path_register,
            commands::env::env_undo_path_register,
            commands::window::window_set_vibrancy,
            commands::window::window_notify,
            commands::window::window_detach_peek,
            commands::window::window_take_peek_payload,
            commands::window::window_emit_peek_inject,
            commands::window::window_emit_peek_closed,
            commands::fs::fs_read_dir,
            commands::fs::fs_fuzzy_search,
            commands::fs::fs_create_entry,
            commands::fs::fs_rename_entry,
            commands::fs::fs_trash_entry,
            commands::fs::fs_reveal_in_os,
            commands::fs::fs_read_file,
            commands::fs::fs_read_file_chunk,
            commands::fs::fs_write_file,
            commands::fs::fs_search_content,
            commands::fs::fs_replace_content,
            commands::fs::fs_read_image_preview,
            commands::fs::fs_format_file,
            commands::lsp::lsp_detect,
            commands::lsp::lsp_start,
            commands::lsp::lsp_rpc_send,
            commands::lsp::lsp_stop,
            commands::git::git_status,
            commands::git::git_diff_file,
            commands::git::git_discard_file,
            commands::git::git_stage_files,
            commands::git::git_unstage_files,
            commands::git::git_apply_hunk,
            commands::git::git_commit,
            commands::git::git_sync,
            commands::git::git_branches,
            commands::git::git_checkout,
            commands::git::git_stash_list,
            commands::git::git_stash_action,
            commands::git::git_log,
            commands::git::git_commit_diff,
            commands::git::git_worktree_create,
            commands::git::git_worktree_remove,
            commands::clipboard::clipboard_save_image,
            commands::preset::presets_list,
            commands::preset::presets_save,
            commands::preset::presets_detect,
            commands::preset::presets_install_recipes,
            commands::preset::presets_reset_builtins,
            commands::snippet::snippets_list,
            commands::snippet::snippets_save,
            commands::settings::settings_get,
            commands::settings::settings_save,
            commands::settings::settings_inspect_background_media,
            commands::settings::settings_read_background_bytes,
            commands::project::project_list_recent,
            commands::project::project_get_config,
            commands::project::project_save_config,
            commands::project::project_remove_recent,
            commands::project::window_register_project,
            commands::project::window_open_project,
            commands::project::window_close_cleanup,
            commands::project::window_close_check_return_welcome,
            commands::history::history_windows_restore_plan,
            commands::history::history_heartbeat_ack,
            commands::history::history_ai_sessions_scan,
            commands::history::history_ai_session_read,
            commands::history::history_ai_session_toggle_pin,
            commands::history::history_ai_session_bind_latest,
            commands::history::history_command_record,
            commands::history::history_commands_search,
            commands::history::history_command_delete,
            commands::history::history_draft_record,
            commands::history::history_drafts_search,
            commands::history::history_draft_delete,
            commands::history::history_hot_exit_save,
            commands::history::history_hot_exit_load,
            commands::history::history_hot_exit_clear,
            commands::platform::window_get_boot_context,
            commands::platform::window_open_scratch,
            commands::platform::window_mark_scratch,
            commands::platform::window_open_db_workbench,
            commands::platform::window_mark_db_workbench,
            commands::platform::window_open_ssh_workbench,
            commands::platform::window_mark_ssh_workbench,
            commands::platform::window_set_title,
            commands::platform::platform_get_status,
            commands::platform::platform_quick_terminal_toggle,
            commands::platform::platform_quick_terminal_hide,
            commands::platform::platform_quick_terminal_promote,
            commands::platform::platform_install_cli,
            commands::platform::platform_uninstall_cli,
            commands::platform::platform_install_finder_action,
            commands::platform::platform_uninstall_finder_action,
            commands::platform::ide_bridge_sync_context,
            commands::omni::omni_mirror_sync,
            commands::omni::omni_workspace_snapshot,
            commands::omni::omni_dialogue_reply,
            commands::omni::omni_review_reply,
            commands::remote::ssh_hosts_list,
            commands::remote::ssh_host_save,
            commands::remote::ssh_host_patch_prefs,
            commands::remote::ssh_discover_project_hosts,
            commands::remote::ssh_host_delete,
            commands::remote::ssh_host_test,
            commands::remote::docker_list_containers,
            commands::remote::window_open_remote_sftp,
            commands::remote::sftp_bind_window_host,
            commands::remote::sftp_upload,
            commands::remote::sftp_upload_temp_image,
            commands::remote::sftp_download,
            commands::remote::sftp_set_root,
            commands::remote::sftp_host_stats,
            commands::remote::window_emit_remote_send_to_ai,
            commands::remote::ssh_tunnel_acquire,
            commands::remote::ssh_tunnel_release,
            commands::remote::ssh_tunnel_status,
            commands::remote::ssh_tunnel_reconnect_host,
            commands::db::db_connections_list,
            commands::db::db_connection_save,
            commands::db::db_connection_delete,
            commands::db::db_connection_test,
            commands::db::db_parse_uri,
            commands::db::db_discover_project_sources,
            commands::db::db_import_competitor_scan,
            commands::db::db_driver_status,
            commands::db::db_driver_install,
            commands::db::db_connect,
            commands::db::db_disconnect,
            commands::db::db_session_status,
            commands::db::db_prod_unlock,
            commands::db::db_prod_relock,
            commands::db::db_schema_tree,
            commands::db::db_table_page,
            commands::db::db_query_exec,
            commands::db::db_query_cancel,
            commands::db::db_preview_mutations,
            commands::db::db_apply_mutations,
            commands::db::db_redis_scan,
            commands::db::db_redis_get,
            commands::db::db_redis_update,
            commands::db::db_redis_delete,
            commands::db::db_redis_exec,
            commands::db::db_query_history_search,
            commands::db::db_query_history_toggle_favorite,
            commands::db::db_query_history_delete,
            commands::db::db_ddl_preview,
            commands::db::db_schema_diff,
            commands::db::db_export_data,
            commands::db::db_import_data,
            commands::db::db_transfer_cancel,
            commands::db::db_mcp_status,
            commands::peer_link::peer_link_get_status,
            commands::peer_link::peer_link_set_enabled,
            commands::peer_link::peer_link_open_pin,
            commands::peer_link::peer_link_connect_and_pair,
            commands::peer_link::peer_link_respond_pairing,
            commands::peer_link::peer_link_update_grant,
            commands::peer_link::peer_link_revoke_peer,
            commands::peer_link::peer_link_send_beam,
            commands::peer_link::peer_link_respond_beam,
            commands::platform::platform_get_login_startup,
            commands::platform::platform_set_login_startup,
            commands::platform::platform_take_login_startup_offer,
            commands::platform::platform_open_login_settings,
            commands::peer_link::peer_link_check_accessibility,
            commands::peer_link::peer_link_toggle_kvm_lock,
            commands::peer_link::peer_link_set_protected_corner,
            commands::peer_link::peer_link_panic_disconnect,
            commands::peer_link::peer_link_reveal_beam,
            commands::peer_link::peer_link_connect_peer,
            commands::peer_link::peer_link_cancel_beam,
            commands::peer_link::peer_link_get_beam_text,
        ])
        .on_menu_event(|app, event| handle_menu_event(app, &event))
        .on_window_event(|window, event| {
            let lbl = window.label();
            // 主窗口可能在读取上次的窗口清单前就收到焦点或尺寸事件。
            let is_open_workspace = || {
                lbl != shell::quick_terminal::QUICK_TERMINAL_LABEL
                    && !lbl.starts_with("peek-")
                    && window
                        .try_state::<AppState>()
                        .is_some_and(|state| state.window_registry.is_open_workspace(lbl))
            };
            match event {
                WindowEvent::Destroyed => cleanup_window_resources(window),
                WindowEvent::Focused(true) if is_open_workspace() => {
                    sync_live_window_session(window.app_handle());
                }
                WindowEvent::Moved(_) | WindowEvent::Resized(_) if is_open_workspace() => {
                    let now_ms = chrono::Utc::now().timestamp_millis();
                    let state = window.state::<AppState>();
                    let prev = state.last_window_sync_ms.load(Ordering::Relaxed);
                    if now_ms.saturating_sub(prev) >= 800 {
                        state.last_window_sync_ms.store(now_ms, Ordering::Relaxed);
                        sync_live_window_session(window.app_handle());
                    }
                }
                _ => {}
            }
        })
        .setup(move |app| {
            setup_app(app, env_service, background_login)?;
            #[cfg(not(target_os = "macos"))]
            let _ = ready_tx.send(true);
            Ok(())
        });

    match builder.build(context) {
        Ok(app) => app.run(|app_handle, event| handle_app_run_event(app_handle, &event)),
        Err(err) => eprintln!("Fatal Tauri build error: {err}"),
    }
}
