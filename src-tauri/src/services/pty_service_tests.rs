use std::collections::HashMap;
use std::path::Path;
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use crate::contracts::{PtyExitEvent, PtyOscCwdEvent, PtySpawnRequest, PtyStatusEvent};
use crate::error::AppError;
use crate::services::env_probe::EnvService;
use crate::services::pty_runner::{PtyEventSink, PtyOutputSink};
use crate::services::pty_service::{export_terminal_text, PortablePtyManager, PtyManager};

struct TestOutputSink {
    chunks: Arc<Mutex<Vec<u8>>>,
}

impl PtyOutputSink for TestOutputSink {
    fn send(&self, chunk: Vec<u8>) -> bool {
        if let Ok(mut guard) = self.chunks.lock() {
            guard.extend_from_slice(&chunk);
            return true;
        }
        false
    }
}

// portable-pty starts ConPTY with INHERIT_CURSOR. Act as the terminal before
// submitting input, otherwise ConPTY waits for a cursor report and eats the command.
#[cfg(windows)]
fn answer_initial_cursor_query(
    manager: &PortablePtyManager,
    id: &str,
    output: &Mutex<Vec<u8>>,
) -> Result<(), Box<dyn std::error::Error>> {
    const QUERY: &[u8] = b"\x1b[6n";
    let deadline = Instant::now() + Duration::from_secs(10);
    while Instant::now() < deadline {
        if output
            .lock()
            .map_err(|_| "output lock")?
            .windows(QUERY.len())
            .any(|w| w == QUERY)
        {
            manager.write(id, b"\x1b[1;1R")?;
            return Ok(());
        }
        thread::sleep(Duration::from_millis(10));
    }
    Err("Timed out waiting for ConPTY cursor query".into())
}

struct TestEventSink;
impl PtyEventSink for TestEventSink {
    fn on_status(&self, _event: PtyStatusEvent) {}
    fn on_osc_cwd(&self, _event: PtyOscCwdEvent) {}
    fn on_exit(&self, _event: PtyExitEvent) {}
}

#[test]
fn exports_terminal_text_and_rejects_empty_path() -> Result<(), AppError> {
    assert!(export_terminal_text("   ", "hello").is_err());
    let dir = std::env::temp_dir().join(format!("aiter_export_test_{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    let file = dir.join("out.log");
    export_terminal_text(&file.to_string_lossy(), "line1\nline2\n")?;
    assert_eq!(
        std::fs::read_to_string(&file).unwrap_or_default(),
        "line1\nline2\n"
    );
    let _ = std::fs::remove_dir_all(&dir);
    Ok(())
}

fn isolated_shell_env(root: &Path) -> HashMap<String, String> {
    let path = root.display().to_string();
    HashMap::from([("HOME".into(), path.clone()), ("ZDOTDIR".into(), path)])
}

#[test]
fn windows_shells_open_interactively_and_keep_the_prompt_after_a_cli() -> std::io::Result<()> {
    let root = tempfile::tempdir()?;
    let shell_request = PtySpawnRequest {
        install_recipe_id: None,
        window_label: "main".into(),
        pane_id: None,
        cwd: None,
        preset_id: None,
        command: None,
        args: None,
        env: Some(HashMap::from([
            ("AITER_EXTRA_PATH_DIR".into(), r"C:\项目 A & B".into()),
            ("COLORFGBG".into(), "15;0".into()),
        ])),
        triggers: None,
        ssh_host_id: None,
        ssh_remote_dir: None,
        cols: 80,
        rows: 24,
        pixel_width: None,
        pixel_height: None,
    };
    let cli_request = PtySpawnRequest {
        command: Some(r"C:\CLI Tools\工具.cmd".into()),
        ..shell_request.clone()
    };
    for (shell, keep_open) in [
        (r"C:\Windows\System32\CMD.EXE", "/k"),
        ("powershell.exe", "-NoExit"),
        ("pwsh.exe", "-NoExit"),
    ] {
        let build = |req, args: &[String]| {
            super::build_spawn_command(root.path(), shell, &HashMap::new(), req, root.path(), args)
        };
        let plain = build(&shell_request, &[])?;
        assert!(
            plain.get_argv().iter().any(|arg| arg == keep_open),
            "{shell} did not receive interactive shell integration switches"
        );
        let plain_joined = plain
            .get_argv()
            .iter()
            .map(|s| s.to_string_lossy())
            .collect::<Vec<_>>()
            .join(" ");
        if keep_open == "/k" {
            assert!(!plain_joined.contains("%PATH%"));
            assert_eq!(
                plain.get_env("PATH").and_then(|s| s.to_str()),
                Some(r"C:\项目 A & B")
            );
            assert_eq!(
                plain.get_env("COLORFGBG").and_then(|s| s.to_str()),
                Some("15;0")
            );
        } else {
            assert!(plain_joined.contains("AITER_EXTRA_PATH_DIR"), "{shell}");
        }
        assert!(plain_joined.contains("9;9;"), "{shell}");
        let mut args = ["中文 a b", "", "a\"b", "%PATH%", "!name!", "末尾\\", "a&b"]
            .map(str::to_owned)
            .to_vec();
        args.push("🎶中文".repeat(3000));
        let launch = build(&cli_request, &args)?;
        assert!(
            launch.get_argv().iter().any(|arg| arg == keep_open),
            "{shell}"
        );
        let mut payload = String::new();
        for index in 0.. {
            let key = format!("AITER_PTY_ARGV_{index}");
            let Some(part) = launch.get_env(&key).and_then(|s| s.to_str()) else {
                break;
            };
            assert!(part.encode_utf16().count() < 8191);
            payload.push_str(part);
        }
        let (program, actual): (String, Vec<String>) = serde_json::from_str(&payload)?;
        assert_eq!(Some(&program), cli_request.command.as_ref());
        assert_eq!(actual, args);
    }
    let bash = super::build_spawn_command(
        root.path(),
        r"C:\Program Files\Git\bin\BASH.EXE",
        &HashMap::new(),
        &shell_request,
        root.path(),
        &[],
    )?;
    assert_eq!(bash.get_argv()[1], "--rcfile");
    #[cfg(windows)]
    assert_eq!(
        bash.get_env("CHERE_INVOKING"),
        Some(std::ffi::OsStr::new("1"))
    );
    Ok(())
}

#[cfg(windows)]
#[test]
fn canonical_local_project_becomes_a_drive_path_for_the_terminal() -> std::io::Result<()> {
    let root = tempfile::tempdir()?;
    let project = root.path().join("项目 A & B");
    std::fs::create_dir(&project)?;
    let canonical = std::fs::canonicalize(&project)?;
    let cwd = PortablePtyManager::resolve_cwd(canonical.to_str());
    assert!(
        matches!(cwd.components().next(), Some(std::path::Component::Prefix(p)) if matches!(p.kind(), std::path::Prefix::Disk(_)))
    );
    assert_eq!(std::fs::canonicalize(cwd)?, canonical);
    Ok(())
}

#[test]
fn spawns_pty_captures_output_and_cleans_up() -> Result<(), Box<dyn std::error::Error>> {
    let root = tempfile::tempdir()?;
    let manager = PortablePtyManager::new(EnvService::new(), root.path().join("integration"));
    let output = Arc::new(Mutex::new(Vec::new()));
    let resp = manager.spawn(
        &PtySpawnRequest {
            install_recipe_id: None,
            window_label: "main".to_string(),
            pane_id: None,
            cwd: None,
            preset_id: None,
            command: None,
            args: None,
            env: Some(isolated_shell_env(root.path())),
            triggers: None,
            ssh_host_id: None,
            ssh_remote_dir: None,
            cols: 80,
            rows: 24,
            pixel_width: None,
            pixel_height: None,
        },
        None,
        Arc::new(TestOutputSink {
            chunks: Arc::clone(&output),
        }),
        Arc::new(TestEventSink),
    )?;

    #[cfg(windows)]
    answer_initial_cursor_query(&manager, &resp.pty_id, &output)?;
    manager.write(&resp.pty_id, b"echo aiter_m0_ok\r")?;

    let deadline = Instant::now() + Duration::from_secs(4);
    let mut found = false;
    while Instant::now() < deadline {
        let tail = manager.read_tail(&resp.pty_id, 50)?;
        if tail.lines.iter().any(|l| l.contains("aiter_m0_ok")) {
            found = true;
            break;
        }
        if let Ok(raw) = output.lock() {
            if String::from_utf8_lossy(&raw).contains("aiter_m0_ok") {
                found = true;
                break;
            }
        }
        thread::sleep(Duration::from_millis(50));
    }

    assert!(found);
    manager.kill(&resp.pty_id)?;
    Ok(())
}

#[test]
fn spawn_command_sets_terminal_defaults_before_request_overrides() -> std::io::Result<()> {
    use std::ffi::OsStr;

    let integration = tempfile::tempdir()?;
    let env_map = HashMap::from([("PATH".to_string(), "/usr/bin".to_string())]);
    let base_req = PtySpawnRequest {
        install_recipe_id: None,
        window_label: "main".to_string(),
        pane_id: None,
        cwd: None,
        preset_id: Some("codex".to_string()),
        command: Some("codex".to_string()),
        args: None,
        env: Some(HashMap::from([(
            "COLORFGBG".to_string(),
            "15;0".to_string(),
        )])),
        triggers: None,
        ssh_host_id: None,
        ssh_remote_dir: None,
        cols: 80,
        rows: 24,
        pixel_width: None,
        pixel_height: None,
    };
    let default_cmd = super::build_spawn_command(
        integration.path(),
        "/bin/zsh",
        &env_map,
        &base_req,
        Path::new("/tmp"),
        &[],
    )?;
    assert_eq!(
        default_cmd.get_env("TERM"),
        Some(OsStr::new("xterm-256color"))
    );
    assert_eq!(
        default_cmd.get_env("COLORTERM"),
        Some(OsStr::new("truecolor"))
    );
    assert_eq!(
        default_cmd.get_env("TERM_PROGRAM"),
        Some(OsStr::new("Aiter"))
    );
    assert_eq!(
        default_cmd.get_env("FORCE_HYPERLINK"),
        Some(OsStr::new("1"))
    );
    assert_eq!(default_cmd.get_env("COLORFGBG"), Some(OsStr::new("15;0")));

    let override_req = PtySpawnRequest {
        env: Some(HashMap::from([
            ("TERM".to_string(), "screen-256color".to_string()),
            ("FORCE_HYPERLINK".to_string(), "0".to_string()),
            ("ZDOTDIR".to_string(), "/custom profile".to_string()),
        ])),
        ..base_req
    };
    let override_cmd = super::build_spawn_command(
        integration.path(),
        "/bin/zsh",
        &env_map,
        &override_req,
        Path::new("/tmp"),
        &[],
    )?;
    assert_eq!(
        override_cmd.get_env("TERM"),
        Some(OsStr::new("screen-256color"))
    );
    assert_eq!(
        override_cmd.get_env("FORCE_HYPERLINK"),
        Some(OsStr::new("0"))
    );
    assert_eq!(
        override_cmd.get_env("AITER_ORIG_ZDOTDIR"),
        Some(OsStr::new("/custom profile"))
    );
    Ok(())
}

#[test]
fn reaps_natural_exit_reports_exit_code_and_rejects_dead_targets(
) -> Result<(), Box<dyn std::error::Error>> {
    struct CapturingEventSink {
        exits: Arc<Mutex<Vec<PtyExitEvent>>>,
    }
    impl PtyEventSink for CapturingEventSink {
        fn on_status(&self, _event: PtyStatusEvent) {}
        fn on_osc_cwd(&self, _event: PtyOscCwdEvent) {}
        fn on_exit(&self, event: PtyExitEvent) {
            if let Ok(mut guard) = self.exits.lock() {
                guard.push(event);
            }
        }
    }

    let root = tempfile::tempdir()?;
    let manager = PortablePtyManager::new(EnvService::new(), root.path().join("integration"));
    let output = Arc::new(Mutex::new(Vec::new()));
    let exits = Arc::new(Mutex::new(Vec::new()));
    let resp = manager.spawn(
        &PtySpawnRequest {
            install_recipe_id: None,
            window_label: "main".to_string(),
            pane_id: None,
            cwd: None,
            preset_id: None,
            command: None,
            args: None,
            env: Some(isolated_shell_env(root.path())),
            triggers: None,
            ssh_host_id: None,
            ssh_remote_dir: None,
            cols: 80,
            rows: 24,
            pixel_width: None,
            pixel_height: None,
        },
        None,
        Arc::new(TestOutputSink {
            chunks: Arc::clone(&output),
        }),
        Arc::new(CapturingEventSink {
            exits: Arc::clone(&exits),
        }),
    )?;

    #[cfg(windows)]
    answer_initial_cursor_query(&manager, &resp.pty_id, &output)?;
    assert!(manager.write("missing-pty", b"exit 42\r").is_err());
    manager.write(&resp.pty_id, b"exit 42\r")?;

    let deadline = Instant::now() + Duration::from_secs(5);
    let mut exit_evt = None;
    while Instant::now() < deadline {
        if let Ok(guard) = exits.lock() {
            if let Some(found) = guard.iter().find(|e| e.pty_id == resp.pty_id) {
                exit_evt = Some(found.clone());
                break;
            }
        }
        thread::sleep(Duration::from_millis(40));
    }

    let exit_evt = exit_evt.ok_or_else(|| {
        AppError::new(
            crate::error::ErrorCode::InternalError,
            "Timed out waiting for natural PTY exit",
        )
    })?;
    assert_eq!(exit_evt.exit_code, Some(42));
    assert_eq!(exit_evt.signal, None);
    assert!(manager.read_tail(&resp.pty_id, 10).is_err());
    Ok(())
}

#[test]
fn pty_stream_state_caps_partial_line_overwrites_cr_and_includes_tail() {
    use crate::services::pty_runner::{PtyStreamState, MAX_PARTIAL_LINE_BYTES};

    let state = PtyStreamState::new();
    state.append_clean_text("line1\n50%");
    state.append_clean_text("\r100%");
    let (lines, total) = state.tail(10);
    assert_eq!(lines, vec!["line1", "100%"]);
    assert_eq!(total, 2);

    let huge = format!("\r{}", "a".repeat(MAX_PARTIAL_LINE_BYTES + 500));
    state.append_clean_text(&huge);
    let (tail_after, _) = state.tail(1);
    assert_eq!(tail_after.len(), 1);
    assert_eq!(tail_after[0].len(), MAX_PARTIAL_LINE_BYTES);
}

#[test]
fn build_spawn_command_preserves_colorfgbg_and_sets_aiter_colorfgbg() -> std::io::Result<()> {
    use std::ffi::OsStr;

    let integration = tempfile::tempdir()?;
    let env_map = HashMap::from([("PATH".to_string(), "/usr/bin".to_string())]);
    let light_req = PtySpawnRequest {
        install_recipe_id: None,
        window_label: "main".to_string(),
        pane_id: None,
        cwd: None,
        preset_id: Some("codex".to_string()),
        command: Some("codex".to_string()),
        args: None,
        env: Some(HashMap::from([(
            "COLORFGBG".to_string(),
            "0;15".to_string(),
        )])),
        triggers: None,
        ssh_host_id: None,
        ssh_remote_dir: None,
        cols: 80,
        rows: 24,
        pixel_width: None,
        pixel_height: None,
    };
    let light_cmd = super::build_spawn_command(
        integration.path(),
        "/bin/zsh",
        &env_map,
        &light_req,
        Path::new("/tmp"),
        &[],
    )?;
    assert_eq!(light_cmd.get_env("COLORFGBG"), Some(OsStr::new("0;15")));
    assert_eq!(
        light_cmd.get_env("AITER_COLORFGBG"),
        Some(OsStr::new("0;15"))
    );

    let dark_req = PtySpawnRequest {
        env: Some(HashMap::from([(
            "COLORFGBG".to_string(),
            "15;0".to_string(),
        )])),
        ..light_req
    };
    let dark_cmd = super::build_spawn_command(
        integration.path(),
        "/bin/zsh",
        &env_map,
        &dark_req,
        Path::new("/tmp"),
        &[],
    )?;
    assert_eq!(dark_cmd.get_env("COLORFGBG"), Some(OsStr::new("15;0")));
    assert_eq!(
        dark_cmd.get_env("AITER_COLORFGBG"),
        Some(OsStr::new("15;0"))
    );
    Ok(())
}

#[test]
fn matches_windows_cmd_bat_and_exe_cli_wrappers_for_hooks_and_theme() {
    use super::matches_cli_binary_name;

    assert!(matches_cli_binary_name(
        Some(r"C:\Users\alice\AppData\Roaming\npm\claude.cmd"),
        "claude"
    ));
    assert!(matches_cli_binary_name(
        Some(r"C:\Users\alice\AppData\Local\agy\bin\AGY.BAT"),
        "agy"
    ));
    assert!(matches_cli_binary_name(
        Some(r"D:\Tools\opencode.exe"),
        "opencode"
    ));
    assert!(!matches_cli_binary_name(
        Some(r"D:\Tools\claude.txt"),
        "claude"
    ));
}

#[test]
fn authorizes_pty_operations_only_for_owning_window() -> Result<(), Box<dyn std::error::Error>> {
    let root = tempfile::tempdir()?;
    let manager = PortablePtyManager::new(EnvService::new(), root.path().join("integration"));
    let output = Arc::new(Mutex::new(Vec::new()));
    let resp = manager.spawn(
        &PtySpawnRequest {
            install_recipe_id: None,
            window_label: "win-alpha".into(),
            pane_id: None,
            cwd: None,
            preset_id: None,
            command: None,
            args: None,
            env: Some(isolated_shell_env(root.path())),
            triggers: None,
            ssh_host_id: None,
            ssh_remote_dir: None,
            cols: 80,
            rows: 24,
            pixel_width: None,
            pixel_height: None,
        },
        None,
        Arc::new(TestOutputSink { chunks: output }),
        Arc::new(TestEventSink),
    )?;
    manager.authorize_window(&resp.pty_id, "win-alpha")?;
    let mismatch = manager.authorize_window(&resp.pty_id, "win-beta");
    assert!(matches!(
        mismatch,
        Err(ref err) if err.code == crate::error::ErrorCode::PathOutOfBounds
    ));
    assert!(manager
        .authorize_window_if_present("missing-pty", "win-beta")
        .is_ok());
    manager.kill(&resp.pty_id)?;
    Ok(())
}
