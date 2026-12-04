pub mod ansi;
pub mod ansi_line;
pub mod ansi_osc7501;
pub mod clipboard_service;
pub mod config_io;
pub mod config_service;
pub mod db;
pub mod docker_service;
pub mod env_probe;
pub mod fs_format;
pub mod fs_fuzzy;
pub mod fs_media;
pub mod fs_provider;
pub mod fs_search;
pub mod fs_service;
pub mod fs_watcher;
pub mod git_ops;
pub mod git_service;
pub mod git_sync;
pub mod git_worktree_merge;
pub mod history;
pub mod ide_bridge;
pub mod install_recipes;
pub mod lsp_manager;
pub mod notify_service;
pub mod omni;
#[cfg(not(windows))]
pub mod path_register;
#[cfg(windows)]
#[path = "path_register_windows.rs"]
pub mod path_register;
pub mod peer_link;
pub mod platform;
pub mod presets_builtin;
pub(crate) mod pty_command_blocks;
pub(crate) mod pty_launch;
pub mod pty_runner;
pub mod pty_screen;
pub mod pty_service;
pub mod sftp_provider;
pub mod sftp_subsystem;
pub mod shell_integration;
pub mod snippets_builtin;
pub mod ssh_askpass;
pub mod ssh_discovery;
pub mod ssh_service;
pub mod ssh_tunnel;
#[cfg(unix)]
pub mod unix_pgid;
pub mod vibrancy;
pub mod window_chrome;
pub mod window_registry;
#[cfg(any(windows, test))]
pub mod windows_git_runtime;
#[cfg(windows)]
pub mod windows_job;
#[cfg(windows)]
mod windows_path;
#[cfg(any(windows, test))]
pub mod windows_shell;
