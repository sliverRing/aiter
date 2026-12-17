use std::collections::HashMap;
use std::fs;
use std::path::PathBuf;
use std::time::{Duration, SystemTime};

use uuid::Uuid;

use super::cli_mount::{
    cleanup_stale_omni_configs, prepare_omni_cli_mount, CliMountInput, MountStatus,
};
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
            cwd: None,
            project_root: Some("/project one"),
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
        parsed["mcpServers"]["aiter"]["env"]["AITER_CTL_TOKEN"],
        "tok-xyz"
    );
    assert_eq!(
        parsed["mcpServers"]["aiter"]["args"],
        serde_json::json!([
            "--omni",
            "--project-root",
            "/project one",
            "--window",
            "main",
            "--pane",
            "pane-99"
        ])
    );

    // Skips when user explicitly passes --strict-mcp-config
    let strict_patch = prepare_omni_cli_mount(
        &CliMountInput {
            cwd: None,
            project_root: Some("/project one"),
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
fn codex_and_opencode_auto_mounts_are_lossless_and_idempotent() -> Result<(), String> {
    let dir = std::env::temp_dir().join(format!("aiter-multi-mount-{}", Uuid::new_v4()));
    let req = base_req(Some("codex"), Some("codex"), None);
    let base_env = HashMap::from([("CODEX_HOME".into(), dir.to_string_lossy().into_owned())]);
    let win_mcp = PathBuf::from(r"C:\Program Files\Aiter\aiter-mcp.exe");

    let codex_patch = prepare_omni_cli_mount(
        &CliMountInput {
            cwd: None,
            project_root: Some("/project one"),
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
    assert!(codex_patch.extra_args[1].contains("tool_timeout_sec=740"));
    assert!(!codex_patch.extra_args[1].contains("tok-xyz"));

    let oc_patch = prepare_omni_cli_mount(
        &CliMountInput {
            cwd: None,
            project_root: Some("/project one"),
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
    assert_eq!(oc_patch.extra_args, ["--standalone"]);
    assert_eq!(
        oc_json["mcp"]["servers"]["aiter"]["timeout"]["execution"],
        740_000
    );
    assert_eq!(oc_json["mcp"]["servers"]["aiter"]["type"], "local");
    assert_eq!(
        oc_json["mcp"]["servers"]["aiter"]["environment"]["AITER_CTL_TOKEN"],
        "tok-xyz"
    );
    assert_eq!(
        oc_json["mcp"]["servers"]["aiter"]["environment"]["AITER_PANE_ID"],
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
            cwd: None,
            project_root: Some("/project one"),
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
    let merged: serde_json::Value =
        serde_json::from_str(&oc_skip.extra_env["OPENCODE_CONFIG_CONTENT"])
            .map_err(|e| e.to_string())?;
    assert_eq!(merged["theme"], "dark");
    assert_eq!(
        merged["mcp"]["servers"]["aiter"]["command"][3],
        "/project one"
    );
    assert!(codex_patch.extra_args[1].contains(r#""--omni","--project-root","/project one""#));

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
            cwd: None,
            project_root: Some("/project one"),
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
    assert_eq!(agy_patch.status, MountStatus::SyncPending);

    // SSH launch must skip all local CLI hooks and mounts
    let ssh_req = base_req(Some("claude"), Some("claude"), Some("prod-host"));
    let ssh_hooks = prepare_cli_session_hooks(&ssh_req, "pty-ssh", &base_env, &dir, None);
    assert_eq!(ssh_hooks.args, Vec::<String>::new());
    assert!(ssh_hooks.extra_env.is_empty());
    assert!(ssh_hooks.assigned_session_id.is_none());

    // Disabled AITER_OMNI_AUTO_MOUNT skips auto-mount while keeping normal claude session-id hook
    let mut disabled_req = base_req(Some("opencode"), Some("opencode"), None);
    if let Some(ref mut env) = disabled_req.env {
        env.remove("AITER_OMNI_AUTO_MOUNT");
    }
    let disabled_hooks = prepare_cli_session_hooks(&disabled_req, "pty-off", &base_env, &dir, None);
    assert!(disabled_hooks.extra_env.is_empty());
    assert_eq!(disabled_hooks.args, Vec::<String>::new());

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn mount_reports_policy_conflicts_invalid_config_and_missing_sidecar() {
    let base = HashMap::from([("OPENCODE_CONFIG_CONTENT".into(), "invalid".into())]);
    let mut input = CliMountInput {
        cwd: None,
        project_root: None,
        pty_id: "p",
        preset_id: None,
        command: Some("opencode"),
        window_label: "main",
        pane_id: None,
        req_env: None,
        base_env: &base,
        mcp_bin: Some(std::path::Path::new("aiter-mcp")),
        temp_root: std::path::Path::new("."),
    };
    for (raw, expected) in [
        (" ", MountStatus::Prepared),
        (
            r#"{"mcp":{"other":{"enabled":true}}}"#,
            MountStatus::Prepared,
        ),
        (
            r#"{"mcp":{"aiter":{"enabled":false}}}"#,
            MountStatus::ExistingEntry,
        ),
        (
            r#"{"mcp":{"servers":{"aiter":{"enabled":false}}}}"#,
            MountStatus::ExistingEntry,
        ),
        (
            r#"{"mcp":{"servers":{"other":{"enabled":true}}}}"#,
            MountStatus::Prepared,
        ),
        (r#"{"mcp":null}"#, MountStatus::InvalidConfig),
        ("invalid", MountStatus::InvalidConfig),
        ("[]", MountStatus::InvalidConfig),
    ] {
        let env = HashMap::from([("OPENCODE_CONFIG_CONTENT".into(), raw.into())]);
        let patch = prepare_omni_cli_mount(
            &CliMountInput {
                req_env: Some(&env),
                ..input
            },
            &[],
        );
        assert_eq!(patch.status, expected);
        if expected == MountStatus::Prepared {
            let json = &patch.extra_env["OPENCODE_CONFIG_CONTENT"];
            assert!(json.contains("--omni"));
            assert!(!json.contains("--project-root"));
            assert_eq!(json.contains("other"), raw.contains("other"));
        } else {
            assert!(patch.extra_env.is_empty());
        }
    }
    assert_eq!(
        prepare_omni_cli_mount(&input, &["--server".into(), "http://localhost".into()]).status,
        MountStatus::UserPolicy
    );
    input.command = Some("codex");
    let patch = prepare_omni_cli_mount(
        &input,
        &["-c".into(), "mcp_servers.aiter.enabled=false".into()],
    );
    assert_eq!(patch.status, MountStatus::ExistingEntry);
    assert_eq!(patch.extra_args, Vec::<String>::new());
    input.mcp_bin = None;
    assert_eq!(
        prepare_omni_cli_mount(&input, &[]).status,
        MountStatus::MissingSidecar
    );
    input.command = Some("custom");
    assert_eq!(
        prepare_omni_cli_mount(&input, &[]).status,
        MountStatus::Unsupported
    );
}

#[cfg(unix)]
#[test]
fn agy_waits_for_shared_registration_and_retries_after_timeout(
) -> Result<(), Box<dyn std::error::Error>> {
    use super::cli_mount::{sync_agy, AgySync};
    use std::os::unix::fs::PermissionsExt;
    use std::path::Path;
    let dir = tempfile::tempdir()?;
    let bin = dir.path().join("agy");
    fs::write(
        &bin,
        r#"#!/bin/sh
echo "$@" >> "$HOME/calls"
if [ "$2" = list ]; then
    if [ -f "$HOME/hang" ]; then exec sleep 15; fi
    sleep 0.3
fi
"#,
    )?;
    fs::set_permissions(&bin, fs::Permissions::from_mode(0o700))?;
    let mut sync = AgySync {
        bin: bin.to_str().ok_or("invalid path")?,
        mcp: Path::new("/one/aiter-mcp"),
        path: None,
        home: dir.path().to_owned(),
        timeout: Duration::from_secs(5),
    };
    let calls = dir.path().join("calls");
    let barrier = std::sync::Barrier::new(2);
    let launch = || {
        barrier.wait();
        assert_eq!(sync_agy(&sync), MountStatus::SyncReady);
        assert!(fs::read_to_string(&calls).is_ok_and(|s| s.contains("mcp add")));
    };
    std::thread::scope(|scope| {
        scope.spawn(launch);
        launch();
    });
    assert_eq!(
        fs::read_to_string(&calls)?,
        "mcp list\nmcp add aiter -- /one/aiter-mcp --omni --require-aiter-context\n"
    );
    sync.mcp = Path::new("/two/aiter-mcp");
    let hang = dir.path().join("hang");
    fs::write(&hang, "")?;
    sync.timeout = Duration::from_millis(150);
    let start = std::time::Instant::now();
    assert_eq!(sync_agy(&sync), MountStatus::SyncTimeout);
    assert!(start.elapsed() < Duration::from_secs(3));
    fs::remove_file(&hang)?;
    sync.timeout = Duration::from_secs(5);
    assert_eq!(sync_agy(&sync), MountStatus::SyncReady);
    assert!(fs::read_to_string(&calls)?.contains("add aiter -- /two/aiter-mcp"));
    let config = dir.path().join(super::cli_mount::AGY_CONFIG);
    fs::create_dir_all(
        config
            .parent()
            .ok_or_else(|| std::io::Error::other("missing config parent"))?,
    )?;
    fs::write(
        &config,
        r#"{"mcpServers":{"aiter":{"command":"/two/aiter-mcp","args":["--omni","--require-aiter-context","--project-root","/other"]}}}"#,
    )?;
    assert_eq!(sync_agy(&sync), MountStatus::ExistingEntry);
    fs::write(
        &config,
        r#"{"mcpServers":{"aiter":{"command":"/two/aiter-mcp","args":["--omni","--require-aiter-context"]}}}"#,
    )?;
    assert_eq!(sync_agy(&sync), MountStatus::SyncReady);
    fs::write(
        &config,
        r#"{"mcpServers":{"aiter":{"disabled":true,"command":"/two/aiter-mcp","args":["--omni","--require-aiter-context"]}}}"#,
    )?;
    assert_eq!(sync_agy(&sync), MountStatus::DisabledByUser);
    sync.mcp = Path::new("/three/aiter-mcp");
    assert_eq!(sync_agy(&sync), MountStatus::DisabledByUser);
    assert_eq!(fs::read_to_string(&calls)?.lines().count(), 5);
    Ok(())
}

#[test]
fn claude_without_a_project_does_not_approve_database_tools() -> std::io::Result<()> {
    let dir = tempfile::tempdir()?;
    let patch = prepare_omni_cli_mount(
        &CliMountInput {
            cwd: None,
            project_root: None,
            pty_id: "p",
            preset_id: None,
            command: Some("claude"),
            window_label: "main",
            pane_id: None,
            req_env: None,
            base_env: &HashMap::new(),
            mcp_bin: Some(std::path::Path::new("aiter-mcp")),
            temp_root: dir.path(),
        },
        &[],
    );
    assert_eq!(patch.status, MountStatus::Prepared);
    assert!(patch.extra_args[3].contains("mcp__aiter__omni_whoami"));
    assert!(!patch.extra_args[3].contains("mcp__aiter__db_"));
    Ok(())
}

#[test]
fn claude_assigns_one_new_id_and_preserves_resume_args() -> std::io::Result<()> {
    let dir = tempfile::tempdir()?;
    let mut req = base_req(Some("claude"), Some("claude"), None);
    let hooks = prepare_cli_session_hooks(&req, "pty", &HashMap::new(), dir.path(), None);
    assert!(hooks
        .assigned_session_id
        .as_deref()
        .is_some_and(|id| Uuid::parse_str(id).is_ok()
            && hooks
                .args
                .windows(2)
                .any(|args| args[0] == "--session-id" && args[1] == id)));
    req.args = Some(hooks.args);
    let explicit = prepare_cli_session_hooks(&req, "pty", &HashMap::new(), dir.path(), None);
    assert!(explicit.assigned_session_id.is_none());
    assert_eq!(Some(explicit.args), req.args);
    req.args = Some(vec!["--resume".into(), "existing".into()]);
    let resume = prepare_cli_session_hooks(&req, "pty", &HashMap::new(), dir.path(), None);
    assert!(resume.assigned_session_id.is_none());
    assert_eq!(Some(resume.args), req.args);
    Ok(())
}

#[test]
fn codex_preserves_exact_user_servers_and_ignores_prompt_mentions() -> std::io::Result<()> {
    let dir = tempfile::tempdir()?;
    let project = dir.path().join("repo");
    fs::create_dir_all(project.join(".codex"))?;
    let home = dir.path().join("custom");
    fs::create_dir_all(&home)?;
    let config = home.join("config.toml");
    let req_env = HashMap::from([("CODEX_HOME".into(), home.to_string_lossy().into_owned())]);
    let base_env = HashMap::from([(
        "CODEX_HOME".into(),
        dir.path().to_string_lossy().into_owned(),
    )]);
    let input = CliMountInput {
        project_root: project.to_str(),
        cwd: project.to_str(),
        pty_id: "test",
        preset_id: Some("codex"),
        command: Some("codex"),
        window_label: "main",
        pane_id: None,
        req_env: Some(&req_env),
        base_env: &base_env,
        mcp_bin: Some(std::path::Path::new("aiter-mcp")),
        temp_root: dir.path(),
    };
    assert_eq!(
        prepare_omni_cli_mount(&input, &[]).status,
        MountStatus::Prepared
    );
    for (raw, expected) in [
        (
            r#"mcp_servers.aiter.url = "http://localhost:1234""#,
            MountStatus::ExistingEntry,
        ),
        (
            r#"mcp_servers."aiter".command = "/custom""#,
            MountStatus::ExistingEntry,
        ),
        (
            "mcp_servers.aiter.enabled = false",
            MountStatus::DisabledByUser,
        ),
        (
            r#"mcp_servers.aiter2.command = "/other""#,
            MountStatus::Prepared,
        ),
        ("[invalid", MountStatus::InvalidConfig),
    ] {
        fs::write(&config, raw)?;
        let patch = prepare_omni_cli_mount(&input, &[]);
        assert_eq!(patch.status, expected, "{raw}");
        assert_eq!(
            patch.extra_args.is_empty(),
            expected != MountStatus::Prepared
        );
        assert_eq!(fs::read_to_string(&config)?, raw);
    }
    fs::remove_file(&config)?;
    for (arg, status) in [
        (
            "--config=mcp_servers.aiter.url=foo",
            MountStatus::ExistingEntry,
        ),
        (
            r#"-cmcp_servers={aiter={command="foo"}}"#,
            MountStatus::ExistingEntry,
        ),
        (
            "--config=mcp_servers.aiterDev.url=foo",
            MountStatus::Prepared,
        ),
        (
            "Inspect mcp_servers.aiter and report back",
            MountStatus::Prepared,
        ),
    ] {
        assert_eq!(prepare_omni_cli_mount(&input, &[arg.into()]).status, status);
    }
    fs::write(
        project.join(".codex/config.toml"),
        "mcp_servers.aiter.enabled=false",
    )?;
    assert_eq!(
        prepare_omni_cli_mount(&input, &[]).status,
        MountStatus::DisabledByUser
    );
    Ok(())
}

#[test]
fn claude_respects_both_deny_flag_spellings() -> std::io::Result<()> {
    let dir = tempfile::tempdir()?;
    for flag in [
        "--disallowed-tools",
        "--disallowedTools",
        "--disallowed-tools=Read",
        "--disallowedTools=Read",
    ] {
        let patch = prepare_omni_cli_mount(
            &CliMountInput {
                cwd: None,
                project_root: None,
                pty_id: "p",
                preset_id: Some("claude"),
                command: Some("claude"),
                window_label: "main",
                pane_id: None,
                req_env: None,
                base_env: &HashMap::new(),
                mcp_bin: Some(std::path::Path::new("aiter-mcp")),
                temp_root: dir.path(),
            },
            &[flag.into()],
        );
        assert_eq!(patch.extra_args.len(), 2);
        assert_eq!(patch.extra_args[0], "--mcp-config");
    }
    Ok(())
}

#[test]
fn resolve_agy_command_spec_resolves_windows_cmd_and_npm_shims() -> std::io::Result<()> {
    use super::cli_mount::resolve_agy_command_spec;
    let dir = tempfile::tempdir()?;
    let npm_dir = dir.path().join("npm");
    fs::create_dir_all(npm_dir.join("node_modules/agy/bin"))?;
    let node_bin = npm_dir.join(if cfg!(windows) { "node.exe" } else { "node" });
    fs::write(&node_bin, "#!/bin/sh\n")?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&node_bin, fs::Permissions::from_mode(0o755))?;
    }
    let script = npm_dir.join("node_modules/agy/bin/agy.js");
    fs::write(&script, "console.log('ok');\n")?;
    let npm_cmd = npm_dir.join("agy.cmd");
    fs::write(
        &npm_cmd,
        "@ECHO off\r\n\"%_prog%\" \"%dp0%\\node_modules\\agy\\bin\\agy.js\" %*\r\n",
    )?;

    let path_str = npm_dir.to_string_lossy().to_string();
    let (prog, prefix) = resolve_agy_command_spec("agy", Some(&path_str), true);
    assert_eq!(prog, dunce::simplified(&node_bin));
    assert_eq!(prefix, vec![dunce::simplified(&script).to_path_buf()]);

    let plain_dir = dir.path().join("plain");
    fs::create_dir_all(&plain_dir)?;
    let plain_cmd = plain_dir.join("agy.cmd");
    fs::write(&plain_cmd, "@ECHO off\r\necho ok\r\n")?;
    let plain_path = plain_dir.to_string_lossy().to_string();
    let (plain_prog, plain_prefix) = resolve_agy_command_spec("agy", Some(&plain_path), true);
    assert_eq!(plain_prog, dunce::simplified(&plain_cmd));
    assert_eq!(plain_prefix, Vec::<std::path::PathBuf>::new());

    let (unix_prog, unix_prefix) = resolve_agy_command_spec("agy", Some(&plain_path), false);
    assert_eq!(unix_prog, std::path::PathBuf::from("agy"));
    assert_eq!(unix_prefix, Vec::<std::path::PathBuf>::new());
    Ok(())
}
