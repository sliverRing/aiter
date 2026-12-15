use super::cli_mount::{prepare_omni_cli_mount, CliMountInput, MountStatus};
use std::{
    collections::HashMap,
    path::Path,
    process::{Command, Stdio},
    time::Duration,
};
use uuid::Uuid;

fn check_opencode_connection(
    root: &Path,
    env: &HashMap<String, String>,
    overlay: &HashMap<String, String>,
) -> Result<(), Box<dyn std::error::Error>> {
    // One-shot list commands exit before the asynchronous catalog is ready.
    let port = std::net::TcpListener::bind("127.0.0.1:0")?
        .local_addr()?
        .port();
    let mut server = Command::new("opencode")
        .current_dir(root)
        .env_clear()
        .envs(env)
        .envs(overlay)
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .args([
            "serve",
            "--hostname",
            "127.0.0.1",
            "--port",
            &port.to_string(),
        ])
        .spawn()?;
    let mut connected = false;
    for _ in 0..10 {
        std::thread::sleep(Duration::from_millis(600));
        let Ok(out) = Command::new("opencode")
            .current_dir(root)
            .env_clear()
            .envs(env)
            .args([
                "api",
                "mcp.list",
                "--server",
                &format!("http://127.0.0.1:{port}"),
            ])
            .output()
        else {
            break;
        };
        if let Ok(status) = serde_json::from_slice::<serde_json::Value>(&out.stdout) {
            if status["data"][0]["name"] == "aiter"
                && status["data"][0]["status"]["status"] == "connected"
            {
                connected = true;
                break;
            }
        }
    }
    let _ = server.kill();
    server.wait()?;
    assert!(connected, "OpenCode did not connect to the pane sidecar");
    Ok(())
}

#[test]
#[ignore = "requires local OpenCode, Codex and cargo build --bin aiter-mcp"]
fn native_cli_mounts_use_distinct_panes() -> Result<(), Box<dyn std::error::Error>> {
    let tmp = tempfile::tempdir()?;
    let root = tmp.path();
    let mcp = std::env::current_exe()?
        .ancestors()
        .find(|path| path.ends_with("debug") || path.ends_with("release"))
        .ok_or("no build profile dir")?
        .join(format!("aiter-mcp{}", std::env::consts::EXE_SUFFIX));
    assert!(mcp.is_file());
    let env = HashMap::from([
        ("PATH".to_string(), std::env::var("PATH")?),
        ("OPENCODE_PASSWORD".into(), Uuid::new_v4().to_string()),
        ("HOME".into(), root.display().to_string()),
        ("USERPROFILE".into(), root.display().to_string()),
        (
            "XDG_CONFIG_HOME".into(),
            root.join("config").display().to_string(),
        ),
        (
            "XDG_CACHE_HOME".into(),
            root.join("cache").display().to_string(),
        ),
        (
            "XDG_DATA_HOME".into(),
            root.join("data").display().to_string(),
        ),
        (
            "XDG_STATE_HOME".into(),
            root.join("state").display().to_string(),
        ),
        ("CODEX_HOME".into(), root.display().to_string()),
        ("AITER_DATA_DIR".into(), root.display().to_string()),
        ("OPENCODE_DISABLE_MODELS_FETCH".into(), "true".into()),
        ("OPENCODE_DISABLE_AUTOUPDATE".into(), "true".into()),
    ]);
    for cli in ["opencode", "codex"] {
        for pane in ["test-left", "test-right"] {
            let patch = prepare_omni_cli_mount(
                &CliMountInput {
                    cwd: root.to_str(),
                    project_root: root.to_str(),
                    pty_id: pane,
                    preset_id: Some(cli),
                    command: Some(cli),
                    window_label: "test",
                    pane_id: Some(pane),
                    req_env: None,
                    base_env: &env,
                    mcp_bin: Some(&mcp),
                    temp_root: root,
                },
                &[],
            );
            assert_eq!(patch.status, MountStatus::Prepared);
            let run = |args: &[&str]| -> Result<String, Box<dyn std::error::Error>> {
                let out = std::process::Command::new(cli)
                    .current_dir(root)
                    .env_clear()
                    .envs(&env)
                    .envs(&patch.extra_env)
                    .args(&patch.extra_args)
                    .args(args)
                    .output()?;
                assert!(
                    out.status.success(),
                    "{cli}: {}",
                    String::from_utf8_lossy(&out.stderr)
                );
                Ok(String::from_utf8(out.stdout)?)
            };
            if cli == "codex" {
                let out = run(&["mcp", "get", "aiter"])?;
                assert!(out.contains(pane) && out.contains("740"), "{out}");
            } else {
                let conf = run(&["debug", "config"])?;
                assert!(conf.contains(pane) && conf.contains("740000"), "{conf}");
                check_opencode_connection(root, &env, &patch.extra_env)?;
            }
        }
    }
    Ok(())
}
