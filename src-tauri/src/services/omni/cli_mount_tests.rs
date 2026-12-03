use std::collections::HashMap;
use std::fs;
use std::path::PathBuf;
use std::time::{Duration, SystemTime};

use uuid::Uuid;

use super::cli_mount::{cleanup_stale_omni_configs, prepare_omni_cli_mount, CliMountInput};
use super::runtime_shims::{ensure_runtime_bin_shims, prepend_dir_to_path_pairs};
use crate::contracts::PtySpawnRequest;
use crate::services::pty_launch::prepare_cli_session_hooks;

fn base_req(
    preset_id: Option<&str>,
    command: Option<&str>,
    ssh_host: Option<&str>,
) -> PtySpawnRequest {
    PtySpawnRequest {
        window_label: "main".to_string(),
        pane_id: Some("pane-99".to_string()),
        cwd: Some("/tmp/repo".to_string()),
        preset_id: preset_id.map(str::to_string),
        install_recipe_id: None,
        command: command.map(str::to_string),
        args: None,
        env: Some(HashMap::from([
            ("AITER_WINDOW_LABEL".to_string(), "main".to_string()),
            ("AITER_PANE_ID".to_string(), "pane-99".to_string()),
            (
                "AITER_CTL_SOCKET".to_string(),
                "/tmp/aiter-ctl-test.sock".to_string(),
            ),
            (
                "AITER_OMNI_HTTP_URL".to_string(),
                "http://127.0.0.1:41234/omni".to_string(),
            ),
            ("AITER_CTL_TOKEN".to_string(), "tok-xyz".to_string()),
            ("AITER_OMNI_AUTO_MOUNT".to_string(), "1".to_string()),
        ])),
        triggers: None,
        ssh_host_id: ssh_host.map(str::to_string),
        ssh_remote_dir: None,
        cols: 80,
        rows: 24,
        pixel_width: None,
        pixel_height: None,
    }
}

#[test]
fn runtime_shims_generates_executable_forwarders_and_prepends_path() -> Result<(), String> {
    let dir = std::env::temp_dir().join(format!("aiter-shims-test-{}", Uuid::new_v4()));
    let ctl = dir.join("bin/aiter-ctl");
    let mcp = dir.join("bin/aiter-mcp");
    let app = dir.join("bin/aiter");

    let bin_dir = ensure_runtime_bin_shims(&dir, Some(&ctl), Some(&mcp), Some(&app))
        .map_err(|e| e.message)?;
    assert_eq!(bin_dir, dir.join("aiter-bin"));
    assert!(bin_dir.join("aiter-ctl").is_file());
    assert!(bin_dir.join("aiter-mcp").is_file());
    assert!(bin_dir.join("aiter").is_file());

    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let dir_mode = fs::metadata(&bin_dir)
            .map_err(|e| e.to_string())?
            .permissions()
            .mode()
            & 0o777;
        assert_eq!(dir_mode, 0o700);
        let ctl_mode = fs::metadata(bin_dir.join("aiter-ctl"))
            .map_err(|e| e.to_string())?
            .permissions()
            .mode()
            & 0o777;
        assert_eq!(ctl_mode, 0o700);
    }

    // Idempotent second call succeeds without error
    let bin_dir_2 = ensure_runtime_bin_shims(&dir, Some(&ctl), Some(&mcp), Some(&app))
        .map_err(|e| e.message)?;
    assert_eq!(bin_dir_2, bin_dir);

    let mut pairs = vec![("PATH".to_string(), "/usr/bin:/bin".to_string())];
    prepend_dir_to_path_pairs(&mut pairs, &bin_dir);
    let first_path = pairs[0].1.clone();
    assert!(first_path.starts_with(&bin_dir.to_string_lossy().to_string()));

    // Deduplicates if already present
    prepend_dir_to_path_pairs(&mut pairs, &bin_dir);
    assert_eq!(pairs[0].1, first_path);

    let _ = fs::remove_dir_all(&dir);
    Ok(())
}

#[test]
fn claude_auto_mount_creates_0600_mcp_config_and_respects_strict_flag() -> Result<(), String> {
    let dir = std::env::temp_dir().join(format!("aiter-claude-mount-{}", Uuid::new_v4()));
    let mcp = PathBuf::from("/Applications/Aiter.app/Contents/MacOS/aiter-mcp");
    let req = base_req(Some("claude"), Some("claude"), None);
    let base_env = HashMap::new();

    let patch = prepare_omni_cli_mount(
        &CliMountInput {
            pty_id: "pty-abc",
            preset_id: req.preset_id.as_deref(),
            command: req.command.as_deref(),
            window_label: &req.window_label,
            pane_id: req.pane_id.as_deref(),
            req_env: req.env.as_ref(),
            base_env: &base_env,
            mcp_bin: Some(&mcp),
            temp_root: &dir,
        },
        &[],
    );

    assert_eq!(patch.extra_args.len(), 4);
    assert_eq!(patch.extra_args[0], "--mcp-config");
    assert_eq!(patch.extra_args[2], "--allowedTools");
    assert!(patch.extra_args[3].contains("mcp__aiter__omni_whoami"));
    assert!(patch.extra_args[3].contains("mcp__aiter__db_list_connections"));
    assert_eq!(patch.temp_files.len(), 1);
    let cfg_path = &patch.temp_files[0];
    assert!(cfg_path.is_file());

    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mode = fs::metadata(cfg_path)
            .map_err(|e| e.to_string())?
            .permissions()
            .mode()
            & 0o777;
        assert_eq!(mode, 0o600);
    }

    let raw = fs::read_to_string(cfg_path).map_err(|e| e.to_string())?;
    let parsed: serde_json::Value = serde_json::from_str(&raw).map_err(|e| e.to_string())?;
    assert_eq!(
        parsed["mcpServers"]["aiter"]["command"],
        "/Applications/Aiter.app/Contents/MacOS/aiter-mcp"
    );
    assert_eq!(
        parsed["mcpServers"]["aiter"]["env"]["AITER_PANE_ID"],
        "pane-99"
    );
    assert_eq!(
        parsed["mcpServers"]["aiter"]["args"],
        serde_json::json!(["--window", "main", "--pane", "pane-99"])
    );

    // Skips when user explicitly passes --strict-mcp-config
    let strict_patch = prepare_omni_cli_mount(
        &CliMountInput {
            pty_id: "pty-strict",
            preset_id: Some("claude"),
            command: Some("claude"),
            window_label: "main",
            pane_id: Some("pane-99"),
            req_env: req.env.as_ref(),
            base_env: &base_env,
            mcp_bin: Some(&mcp),
            temp_root: &dir,
        },
        &["--strict-mcp-config".to_string()],
    );
    assert_eq!(strict_patch.extra_args, Vec::<String>::new());

    // cleanup_stale_omni_configs removes only expired configs when max_age = 0 after brief check, keeps fresh when max_age = 1h
    cleanup_stale_omni_configs(&dir, Duration::from_secs(3600));
    assert!(cfg_path.is_file());
    std::thread::sleep(Duration::from_millis(20));
    let _ = SystemTime::now();
    cleanup_stale_omni_configs(&dir, Duration::from_millis(5));
    assert!(!cfg_path.exists());

    let _ = fs::remove_dir_all(&dir);
    Ok(())
}

#[test]
fn codex_opencode_and_aider_auto_mounts_are_lossless_and_idempotent() -> Result<(), String> {
    let dir = std::env::temp_dir().join(format!("aiter-multi-mount-{}", Uuid::new_v4()));
    let req = base_req(Some("codex"), Some("codex"), None);
    let base_env = HashMap::new();
    let win_mcp = PathBuf::from(r"C:\Program Files\Aiter\aiter-mcp.exe");

    let codex_patch = prepare_omni_cli_mount(
        &CliMountInput {
            pty_id: "pty-codex",
            preset_id: Some("codex"),
            command: Some("codex"),
            window_label: "main",
            pane_id: Some("pane-99"),
            req_env: req.env.as_ref(),
            base_env: &base_env,
            mcp_bin: Some(&win_mcp),
            temp_root: &dir,
        },
        &[],
    );
    assert_eq!(codex_patch.extra_args.len(), 2);
    assert_eq!(codex_patch.extra_args[0], "-c");
    assert!(
        codex_patch.extra_args[1].contains(r#"command="C:\\Program Files\\Aiter\\aiter-mcp.exe""#)
    );
    assert!(codex_patch.extra_args[1].contains("mcp_servers.aiter={"));
    assert!(codex_patch.extra_args[1].contains("env_vars=["));
    assert!(codex_patch.extra_args[1].contains(r#"default_tools_approval_mode="approve""#));
    assert!(!codex_patch.extra_args[1].contains("tok-xyz"));

    let oc_patch = prepare_omni_cli_mount(
        &CliMountInput {
            pty_id: "pty-oc",
            preset_id: Some("opencode"),
            command: Some("opencode"),
            window_label: "main",
            pane_id: Some("pane-99"),
            req_env: req.env.as_ref(),
            base_env: &base_env,
            mcp_bin: Some(&PathBuf::from("/usr/local/bin/aiter-mcp")),
            temp_root: &dir,
        },
        &[],
    );
    let oc_json: serde_json::Value = serde_json::from_str(
        oc_patch
            .extra_env
            .get("OPENCODE_CONFIG_CONTENT")
            .ok_or("missing OPENCODE_CONFIG_CONTENT")?,
    )
    .map_err(|e| e.to_string())?;
    assert_eq!(oc_json["mcp"]["aiter"]["type"], "local");
    assert!(oc_json["mcp"]["aiter"]["environment"]
        .get("AITER_CTL_TOKEN")
        .is_none());
    assert_eq!(
        oc_json["mcp"]["aiter"]["environment"]["AITER_PANE_ID"],
        "pane-99"
    );

    // Preserves existing user OPENCODE_CONFIG_CONTENT
    let mut user_base = HashMap::new();
    user_base.insert(
        "OPENCODE_CONFIG_CONTENT".to_string(),
        "{\"theme\":\"dark\"}".to_string(),
    );
    let oc_skip = prepare_omni_cli_mount(
        &CliMountInput {
            pty_id: "pty-oc2",
            preset_id: Some("opencode"),
            command: Some("opencode"),
            window_label: "main",
            pane_id: Some("pane-99"),
            req_env: req.env.as_ref(),
            base_env: &user_base,
            mcp_bin: Some(&PathBuf::from("/usr/local/bin/aiter-mcp")),
            temp_root: &dir,
        },
        &[],
    );
    assert!(oc_skip.extra_env.is_empty());

    // Aider brief < 25 lines and --read flag
    let aider_patch = prepare_omni_cli_mount(
        &CliMountInput {
            pty_id: "pty-aider",
            preset_id: Some("aider"),
            command: Some("aider"),
            window_label: "main",
            pane_id: Some("pane-99"),
            req_env: req.env.as_ref(),
            base_env: &base_env,
            mcp_bin: None,
            temp_root: &dir,
        },
        &[],
    );
    assert_eq!(aider_patch.extra_args.len(), 2);
    assert_eq!(aider_patch.extra_args[0], "--read");
    let brief_text = fs::read_to_string(&aider_patch.extra_args[1]).map_err(|e| e.to_string())?;
    assert!(brief_text.lines().count() < 25);

    let _ = fs::remove_dir_all(&dir);
    Ok(())
}

#[test]
fn agy_triggers_sync_and_ssh_or_disabled_mount_skips_all_hooks() {
    let dir = std::env::temp_dir().join(format!("aiter-agy-ssh-{}", Uuid::new_v4()));
    let mcp = PathBuf::from("/tmp/aiter-mcp");
    let base_env = HashMap::new();

    let agy_req = base_req(Some("antigravity"), Some("agy"), None);
    let agy_patch = prepare_omni_cli_mount(
        &CliMountInput {
            pty_id: "pty-agy",
            preset_id: agy_req.preset_id.as_deref(),
            command: agy_req.command.as_deref(),
            window_label: &agy_req.window_label,
            pane_id: agy_req.pane_id.as_deref(),
            req_env: agy_req.env.as_ref(),
            base_env: &base_env,
            mcp_bin: Some(&mcp),
            temp_root: &dir,
        },
        &[],
    );
    assert!(agy_patch.trigger_agy_sync);

    // SSH launch must skip all local CLI hooks and mounts
    let ssh_req = base_req(Some("claude"), Some("claude"), Some("prod-host"));
    let ssh_hooks = prepare_cli_session_hooks(&ssh_req, "pty-ssh", &base_env, &dir);
    assert_eq!(ssh_hooks.args, Vec::<String>::new());
    assert!(ssh_hooks.extra_env.is_empty());
    assert!(ssh_hooks.assigned_session_id.is_none());

    // Disabled AITER_OMNI_AUTO_MOUNT skips auto-mount while keeping normal claude session-id hook
    let mut disabled_req = base_req(Some("opencode"), Some("opencode"), None);
    if let Some(ref mut env) = disabled_req.env {
        env.remove("AITER_OMNI_AUTO_MOUNT");
    }
    let disabled_hooks = prepare_cli_session_hooks(&disabled_req, "pty-off", &base_env, &dir);
    assert!(disabled_hooks.extra_env.is_empty());
    assert_eq!(disabled_hooks.args, Vec::<String>::new());

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn agy_mcp_config_matches_checks_binary_path_and_context_flag() -> Result<(), String> {
    let dir = std::env::temp_dir().join(format!("aiter-agy-cfg-{}", Uuid::new_v4()));
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let cfg = dir.join("mcp_config.json");
    let mcp = PathBuf::from("/Applications/Aiter.app/Contents/MacOS/aiter-mcp");

    assert!(!super::cli_mount::agy_mcp_config_matches(&cfg, &mcp));

    fs::write(
        &cfg,
        r#"{"mcpServers":{"aiter":{"command":"/Applications/Aiter.app/Contents/MacOS/aiter-mcp","args":["--require-aiter-context"]}}}"#,
    )
    .map_err(|e| e.to_string())?;
    assert!(super::cli_mount::agy_mcp_config_matches(&cfg, &mcp));

    // Stale path or missing --require-aiter-context triggers re-sync
    fs::write(
        &cfg,
        r#"{"mcpServers":{"aiter":{"command":"/old/path/aiter-mcp","args":["--require-aiter-context"]}}}"#,
    )
    .map_err(|e| e.to_string())?;
    assert!(!super::cli_mount::agy_mcp_config_matches(&cfg, &mcp));

    fs::write(
        &cfg,
        r#"{"mcpServers":{"aiter":{"command":"/Applications/Aiter.app/Contents/MacOS/aiter-mcp","args":[]}}}"#,
    )
    .map_err(|e| e.to_string())?;
    assert!(!super::cli_mount::agy_mcp_config_matches(&cfg, &mcp));

    let _ = fs::remove_dir_all(&dir);
    Ok(())
}
