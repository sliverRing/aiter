use serde_json::{json, Value};

fn print_help() {
    println!(
        "Usage:\n  aiter ctl peek <path[:line]>\n  aiter ctl diff <path>\n  aiter ctl split [--worktree <branch>] [--preset <id>] [--direction <horizontal|vertical>]\n  aiter ctl status\n  aiter ctl notify [--title <title>] <message>"
    );
}

fn parse_path_and_line(raw: &str) -> (String, Option<u32>) {
    if let Some((path, suffix)) = raw.rsplit_once(':') {
        if !path.is_empty() {
            if let Ok(line) = suffix.parse::<u32>() {
                return (path.to_string(), Some(line));
            }
        }
    }
    (raw.to_string(), None)
}

pub fn build_ctl_request_json(
    args: &[String],
    token: &str,
    window_label: Option<&str>,
    pane_id: Option<&str>,
) -> Result<Value, String> {
    let sub = args.first().map_or("", String::as_str);
    let rest = args.get(1..).unwrap_or(&[]);
    let mut payload = match sub {
        "peek" => {
            let target = rest
                .first()
                .ok_or_else(|| "Missing path for `ctl peek`".to_string())?;
            let (path, line) = parse_path_and_line(target);
            json!({ "action": "peek", "path": path, "line": line })
        }
        "diff" => {
            let path = rest
                .first()
                .ok_or_else(|| "Missing path for `ctl diff`".to_string())?;
            json!({ "action": "diff", "path": path })
        }
        "status" => json!({ "action": "status" }),
        "split" => parse_split_args(rest)?,
        "notify" => parse_notify_args(rest)?,
        other => return Err(format!("Unknown ctl subcommand: {other}")),
    };
    if let Some(obj) = payload.as_object_mut() {
        obj.insert("token".to_string(), json!(token));
        if let Some(w) = window_label.filter(|s| !s.is_empty()) {
            obj.insert("windowLabel".to_string(), json!(w));
        }
        if let Some(p) = pane_id.filter(|s| !s.is_empty()) {
            obj.insert("paneId".to_string(), json!(p));
        }
    }
    Ok(payload)
}

fn parse_split_args(args: &[String]) -> Result<Value, String> {
    let mut direction = None;
    let mut preset_id = None;
    let mut worktree_branch = None;
    let mut idx = 0usize;
    while idx < args.len() {
        match args[idx].as_str() {
            "--worktree" => {
                idx += 1;
                worktree_branch = args.get(idx).cloned();
                if worktree_branch.is_none() {
                    return Err("Missing value for --worktree".to_string());
                }
            }
            "--preset" => {
                idx += 1;
                preset_id = args.get(idx).cloned();
                if preset_id.is_none() {
                    return Err("Missing value for --preset".to_string());
                }
            }
            "--direction" => {
                idx += 1;
                direction = args.get(idx).cloned();
                if direction.is_none() {
                    return Err("Missing value for --direction".to_string());
                }
            }
            unknown => return Err(format!("Unknown split flag: {unknown}")),
        }
        idx += 1;
    }
    Ok(json!({
        "action": "split",
        "direction": direction,
        "presetId": preset_id,
        "worktreeBranch": worktree_branch,
    }))
}

fn parse_notify_args(args: &[String]) -> Result<Value, String> {
    let mut title = None;
    let mut parts = Vec::new();
    let mut idx = 0usize;
    while idx < args.len() {
        if args[idx] == "--title" {
            idx += 1;
            title = args.get(idx).cloned();
            if title.is_none() {
                return Err("Missing value for --title".to_string());
            }
        } else {
            parts.push(args[idx].clone());
        }
        idx += 1;
    }
    let message = parts.join(" ");
    if message.trim().is_empty() {
        return Err("Missing message for `ctl notify`".to_string());
    }
    Ok(json!({ "action": "notify", "title": title, "message": message }))
}

enum CtlCliAction {
    Exit(i32),
    Send { sock: String, line: String },
}

fn prepare_ctl_cli(args: &[String]) -> CtlCliAction {
    if args.first().map(String::as_str) == Some("askpass") {
        return CtlCliAction::Exit(crate::services::ssh_askpass::redeem_askpass_from_env());
    }
    if args.is_empty() || matches!(args[0].as_str(), "-h" | "--help" | "help") {
        print_help();
        return CtlCliAction::Exit(0);
    }
    let Ok(sock) = std::env::var("AITER_CTL_SOCKET") else {
        eprintln!("aiter ctl: AITER_CTL_SOCKET is not set (run inside an Aiter terminal pane)");
        return CtlCliAction::Exit(1);
    };
    if sock.trim().is_empty() {
        eprintln!("aiter ctl: AITER_CTL_SOCKET is not set (run inside an Aiter terminal pane)");
        return CtlCliAction::Exit(1);
    }
    let Ok(token) = std::env::var("AITER_CTL_TOKEN") else {
        eprintln!("aiter ctl: AITER_CTL_TOKEN is not set");
        return CtlCliAction::Exit(1);
    };
    let window_label = std::env::var("AITER_WINDOW_LABEL").ok();
    let pane_id = std::env::var("AITER_PANE_ID").ok();

    match build_ctl_request_json(args, &token, window_label.as_deref(), pane_id.as_deref()) {
        Ok(payload) => CtlCliAction::Send {
            sock,
            line: payload.to_string(),
        },
        Err(msg) => {
            eprintln!("aiter ctl: {msg}");
            CtlCliAction::Exit(1)
        }
    }
}

fn handle_ctl_reply(reply: &str) -> i32 {
    match serde_json::from_str::<Value>(reply.trim()) {
        Ok(v) if v.get("ok").and_then(Value::as_bool) == Some(true) => {
            if let Some(data) = v.get("data") {
                if !data.is_null() {
                    println!("{data}");
                }
            }
            0
        }
        Ok(v) => {
            let err = v
                .get("error")
                .and_then(Value::as_str)
                .unwrap_or("ctl request failed");
            eprintln!("aiter ctl: {err}");
            1
        }
        Err(_) => {
            eprintln!("aiter ctl: malformed response");
            1
        }
    }
}

#[cfg(unix)]
pub fn run_ctl_cli(args: &[String]) -> i32 {
    use std::io::{BufRead, BufReader, Write};
    use std::os::unix::net::UnixStream;

    let (sock, line) = match prepare_ctl_cli(args) {
        CtlCliAction::Exit(code) => return code,
        CtlCliAction::Send { sock, line } => (sock, line),
    };
    let mut stream = match UnixStream::connect(&sock) {
        Ok(s) => s,
        Err(e) => {
            eprintln!("aiter ctl: cannot connect to {sock}: {e}");
            return 1;
        }
    };
    if stream.write_all(line.as_bytes()).is_err()
        || stream.write_all(b"\n").is_err()
        || stream.flush().is_err()
    {
        eprintln!("aiter ctl: write failed");
        return 1;
    }
    let mut reply = String::new();
    if BufReader::new(&stream).read_line(&mut reply).is_err() {
        eprintln!("aiter ctl: no response");
        return 1;
    }
    handle_ctl_reply(&reply)
}

#[cfg(windows)]
pub fn run_ctl_cli(args: &[String]) -> i32 {
    let (sock, line) = match prepare_ctl_cli(args) {
        CtlCliAction::Exit(code) => return code,
        CtlCliAction::Send { sock, line } => (sock, line),
    };
    match crate::shell::windows_pipe::send_pipe_request(std::path::Path::new(&sock), &line) {
        Ok(reply) if reply.trim().is_empty() => {
            eprintln!("aiter ctl: no response");
            1
        }
        Ok(reply) => handle_ctl_reply(&reply),
        Err(err) => {
            eprintln!("aiter ctl: {err}");
            1
        }
    }
}

#[cfg(not(any(unix, windows)))]
pub fn run_ctl_cli(args: &[String]) -> i32 {
    if args.first().map(String::as_str) == Some("askpass") {
        return crate::services::ssh_askpass::redeem_askpass_from_env();
    }
    eprintln!("aiter ctl is not supported on this platform");
    1
}
