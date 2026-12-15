use std::collections::HashMap;
use std::fs;
use std::path::Path;
use std::sync::{mpsc, Arc, Mutex};
use std::time::Duration;

use aiter_lib::contracts::{
    DetectStatus, PtyExitEvent, PtyOscCwdEvent, PtySpawnRequest, PtyStatusEvent,
};
use aiter_lib::services::env_probe::{detect_executable_three_state, EnvService};
use aiter_lib::services::install_recipes::resolve_install_command;
use aiter_lib::services::pty_runner::{PtyEventSink, PtyOutputSink};
use aiter_lib::services::pty_service::{PortablePtyManager, PtyManager};

enum TerminalEvent {
    CursorPosition,
    Exit(PtyExitEvent),
}

struct Output {
    bytes: Mutex<Vec<u8>>,
    events: mpsc::Sender<TerminalEvent>,
}

impl PtyOutputSink for Output {
    fn send(&self, chunk: Vec<u8>) -> bool {
        self.bytes.lock().is_ok_and(|mut buf| {
            // ConPTY can request the terminal cursor before running the first command.
            const QUERY: &[u8] = b"\x1b[6n";
            let start = buf.len().saturating_sub(QUERY.len() - 1);
            buf.extend(chunk);
            for _ in buf[start..].windows(QUERY.len()).filter(|w| *w == QUERY) {
                let _ = self.events.send(TerminalEvent::CursorPosition);
            }
            true
        })
    }
}

struct Exit(mpsc::Sender<TerminalEvent>);
impl PtyEventSink for Exit {
    fn on_status(&self, _: PtyStatusEvent) {}
    fn on_osc_cwd(&self, _: PtyOscCwdEvent) {}
    fn on_exit(&self, event: PtyExitEvent) {
        let _ = self.0.send(TerminalEvent::Exit(event));
    }
}

fn run_fixture(root: &Path, code: i32) -> Result<(), Box<dyn std::error::Error>> {
    let bin = root.join("test tools");
    let cwd = root.join("中文 & install");
    fs::create_dir(&bin)?;
    fs::create_dir(&cwd)?;
    #[cfg(unix)]
    let (npm, cli) = {
        use std::os::unix::fs::PermissionsExt;
        let npm = bin.join("npm");
        fs::write(&npm, format!("#!/bin/sh\nprintf '%s\\n' \"$@\" > args\n[ -t 0 ] && [ -t 1 ] || exit 9\nprintf 'installer-output\\n'\nif [ {code} = 0 ]; then /usr/bin/touch '{}/codex' && /bin/chmod +x '{}/codex'; fi\nexit {code}\n", bin.display(), bin.display()))?;
        fs::set_permissions(&npm, fs::Permissions::from_mode(0o700))?;
        (npm, bin.join("codex"))
    };
    #[cfg(windows)]
    let (npm, cli) = {
        let npm = bin.join("npm.cmd");
        fs::write(&npm, format!("@echo off\r\n(echo %~1&echo %~2&echo %~3)>args\r\necho installer-output\r\nif {code} EQU 0 >\"%~dp0codex.cmd\" echo @exit /b 0\r\nexit /b {code}\r\n"))?;
        (npm, bin.join("codex.cmd"))
    };
    let search = bin.to_string_lossy().into_owned();
    // The test must never execute a globally installed package manager.
    let (exe, _) = resolve_install_command("codex-npm", &search)?;
    assert_eq!(fs::canonicalize(exe)?, fs::canonicalize(npm)?);
    let manager = PortablePtyManager::new(EnvService::new(), root.join("integration"));
    let req = PtySpawnRequest {
        window_label: "test".into(),
        pane_id: None,
        cwd: Some(cwd.display().to_string()),
        preset_id: None,
        install_recipe_id: Some("codex-npm".into()),
        command: None,
        args: None,
        env: Some(HashMap::from([("PATH".into(), search.clone())])),
        triggers: None,
        ssh_host_id: None,
        ssh_remote_dir: None,
        cols: 80,
        rows: 24,
        pixel_width: None,
        pixel_height: None,
    };
    let (tx, rx) = mpsc::channel();
    let output = Arc::new(Output {
        bytes: Mutex::default(),
        events: tx.clone(),
    });
    let session = manager.spawn(&req, None, output.clone(), Arc::new(Exit(tx)))?;
    let deadline = std::time::Instant::now() + Duration::from_secs(15);
    let result = loop {
        match rx.recv_timeout(deadline.saturating_duration_since(std::time::Instant::now())) {
            Ok(TerminalEvent::CursorPosition) => {
                let _ = manager.write(&session.pty_id, b"\x1b[1;1R");
            }
            Ok(TerminalEvent::Exit(event)) => break Ok(event),
            Err(err) => break Err(err),
        }
    };
    manager.kill(&session.pty_id)?;
    let exit = result?;
    assert_eq!(exit.pty_id, session.pty_id);
    assert_eq!(exit.exit_code, Some(code));
    let bytes = output.bytes.lock().map_err(|_| "output lock")?;
    assert!(String::from_utf8_lossy(&bytes).contains("installer-output"));
    assert_eq!(
        fs::read_to_string(cwd.join("args"))?
            .lines()
            .collect::<Vec<_>>(),
        ["install", "-g", "@openai/codex"]
    );
    assert_eq!(cli.exists(), code == 0);
    let expected = if code == 0 {
        DetectStatus::InPath
    } else {
        DetectStatus::NotInstalled
    };
    assert_eq!(
        detect_executable_three_state("codex", &search, &search).status,
        expected
    );
    Ok(())
}

#[test]
fn installer_reports_its_own_exit_and_rescans_the_shim() -> Result<(), Box<dyn std::error::Error>> {
    #[cfg(windows)]
    if std::env::var_os("AITER_TEST_PACKAGED_RUNNER").is_none() {
        // Match the installed layout, where the console helper lives next to the host.
        let bundle = tempfile::tempdir()?;
        let host = bundle.path().join("fixture-host.exe");
        fs::copy(std::env::current_exe()?, &host)?;
        fs::copy(
            env!("CARGO_BIN_EXE_aiter-ctl"),
            bundle.path().join("aiter-ctl.exe"),
        )?;
        let status = std::process::Command::new(host)
            .args([
                "--exact",
                "installer_reports_its_own_exit_and_rescans_the_shim",
                "--nocapture",
            ])
            .env("AITER_TEST_PACKAGED_RUNNER", "1")
            .status()?;
        assert!(status.success());
        return Ok(());
    }
    for code in [0, 7] {
        run_fixture(tempfile::tempdir()?.path(), code)?;
    }
    #[cfg(windows)]
    for code in [259, -2_147_467_259] {
        run_fixture(tempfile::tempdir()?.path(), code)?;
    }
    Ok(())
}
