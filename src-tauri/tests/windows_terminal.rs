#![cfg(windows)]

use std::fs;
use std::io::{self, Read, Write};
use std::path::Path;
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use aiter_lib::services::windows_shell::WindowsShell;
use portable_pty::{native_pty_system, CommandBuilder, PtySize};

#[derive(serde::Deserialize)]
struct Capture {
    cwd: String,
    args: Vec<String>,
    bootstrap: bool,
    tty: bool,
    size: [u16; 2],
    input: String,
}

fn wait_for(path: &Path) -> io::Result<()> {
    let deadline = Instant::now() + Duration::from_secs(15);
    while !path.exists() {
        if Instant::now() >= deadline {
            return Err(io::Error::new(
                io::ErrorKind::TimedOut,
                path.display().to_string(),
            ));
        }
        thread::sleep(Duration::from_millis(25));
    }
    Ok(())
}

fn read_capture(path: &Path) -> io::Result<Capture> {
    wait_for(path)?;
    Ok(serde_json::from_slice(&fs::read(path)?)?)
}

// ConPTY and PSReadLine can ask the terminal for its cursor position on startup.
fn drain_console(mut reader: impl Read, writer: &Mutex<Box<dyn Write + Send>>) -> io::Result<()> {
    const QUERY: &[u8] = b"\x1b[6n";
    let mut buffer = [0; 4096];
    let mut matched = 0;
    let mut remaining = 2048;
    loop {
        let n = reader.read(&mut buffer)?;
        if n == 0 {
            return Ok(());
        }
        let take = remaining.min(n);
        if take > 0 {
            eprintln!("ConPTY: {:?}", String::from_utf8_lossy(&buffer[..take]));
            remaining -= take;
        }
        for &byte in &buffer[..n] {
            if byte == QUERY[matched] {
                matched += 1;
                if matched == QUERY.len() {
                    writer
                        .lock()
                        .unwrap_or_else(std::sync::PoisonError::into_inner)
                        .write_all(b"\x1b[1;1R")?;
                    matched = 0;
                }
            } else {
                matched = usize::from(byte == QUERY[0]);
            }
        }
    }
}

fn run_session(
    command: CommandBuilder,
    project: &Path,
) -> Result<(Capture, Capture), Box<dyn std::error::Error>> {
    let pair = native_pty_system().openpty(PtySize::default())?;
    let writer = Arc::new(Mutex::new(pair.master.take_writer()?));
    let reader = pair.master.try_clone_reader()?;
    let terminal_input = writer.clone();
    let drain = thread::spawn(move || drain_console(reader, &terminal_input));
    let mut child = pair.slave.spawn_command(command)?;
    drop(pair.slave);
    let send = |input: &[u8]| -> io::Result<()> {
        let mut guard = writer
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        guard.write_all(input)?;
        guard.flush()
    };
    let result = (|| -> io::Result<(Capture, Capture)> {
        wait_for(&project.join("ready"))?;
        send(b"hello Aiter\r")?;
        let initial = read_capture(&project.join("initial"))?;
        for (cols, rows) in [(96, 30), (132, 42), (103, 35)] {
            pair.master
                .resize(PtySize {
                    cols,
                    rows,
                    ..PtySize::default()
                })
                .map_err(|error| io::Error::other(error.to_string()))?;
        }
        send(b"node.exe capture.cjs returned\r")?;
        Ok((initial, read_capture(&project.join("returned"))?))
    })();
    child.kill()?;
    child.wait()?;
    drop(writer);
    drop(pair.master);
    let _ = drain.join();
    Ok(result?)
}

#[test]
fn native_conpty_runs_cli_arguments_and_returns_to_the_same_shell(
) -> Result<(), Box<dyn std::error::Error>> {
    let temp = tempfile::tempdir()?;
    let project = temp.path().join("项目 A & B");
    fs::create_dir(&project)?;
    let runner = project.join("Aiter 工具 !.exe");
    fs::copy(env!("CARGO_BIN_EXE_aiter-ctl"), &runner)?;
    let recorder = project.join("capture.cjs");
    fs::write(
        &recorder,
        r"
const fs = require('node:fs');
const path = require('node:path');
const [name, ...args] = process.argv.slice(2);
const dir = process.env.AITER_TEST_OUTPUT;
function record(input) {
    const file = path.join(dir, name);
    fs.writeFileSync(file + '.tmp', JSON.stringify({ cwd: process.cwd(), args, input,
        size: process.stdout.getWindowSize(),
        tty: Boolean(process.stdin.isTTY && process.stdout.isTTY),
        bootstrap: Object.keys(process.env).some(key => key.startsWith('AITER_PTY_')) }));
    fs.renameSync(file + '.tmp', file);
}
if (name === 'initial') {
    require('node:readline').createInterface({input: process.stdin, terminal: false})
        .once('line', line => { record(line); process.exit(0); });
    fs.writeFileSync(path.join(dir, 'ready'), '');
} else { record(''); }
",
    )?;
    fs::write(
        project.join("fixture-cli.cmd"),
        "@echo off\r\nnode.exe \"%~dp0capture.cjs\" %*\r\n",
    )?;
    let shims = project.join("shims");
    fs::create_dir(&shims)?;
    fs::write(shims.join("fixture-cli"), "#!/bin/sh\n")?;
    let path = std::env::join_paths([shims, project.clone()].into_iter().chain(
        std::env::split_paths(&std::env::var_os("PATH").unwrap_or_default()),
    ))?;
    let expected = [
        "a b",
        "",
        "中文",
        "a\"b",
        "%PATH%",
        "!var!",
        "x&y",
        "尾部 \\",
    ]
    .map(str::to_owned);
    for (shell, kind) in [
        ("cmd.exe", WindowsShell::Cmd),
        ("powershell.exe", WindowsShell::PowerShell),
    ] {
        for program in ["node.exe", "fixture-cli"] {
            eprintln!("Testing {shell} / {program}");
            let mut args = Vec::new();
            if program == "node.exe" {
                args.push(recorder.display().to_string());
            }
            args.push("initial".into());
            args.extend_from_slice(&expected);
            let launch = kind.prepare_cli(program, &args, &runner);
            let mut command = CommandBuilder::new(shell);
            command.cwd(&project);
            command.args(&launch.argv);
            command.env("PATH", &path);
            command.env("AITER_TEST_OUTPUT", &project);
            for (key, value) in launch.extra_env {
                command.env(key, value);
            }
            let (initial, returned) = run_session(command, &project)?;
            assert_eq!(initial.args, expected, "{shell} / {program}");
            assert!(initial.tty && returned.tty, "{shell} / {program}");
            assert_eq!(returned.size, [103, 35], "{shell} / {program}");
            assert_eq!(initial.input, "hello Aiter");
            assert!(!initial.bootstrap);
            assert!(!returned.bootstrap);
            assert_eq!(fs::canonicalize(initial.cwd)?, fs::canonicalize(&project)?);
            assert_eq!(fs::canonicalize(returned.cwd)?, fs::canonicalize(&project)?);
            fs::remove_file(project.join("initial"))?;
            fs::remove_file(project.join("returned"))?;
            fs::remove_file(project.join("ready"))?;
        }
    }
    Ok(())
}
