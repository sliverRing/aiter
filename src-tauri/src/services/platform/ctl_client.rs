use std::time::Duration;

use serde_json::{json, Value};

use crate::services::omni::cli_args::{is_omni_cli_subcommand, parse_omni_cli_args};
use crate::services::omni::client::{resolve_endpoint, send_raw_ctl_json, OmniCallContext};
use crate::services::platform::resolve_app_data_dir;

const CTL_REQUEST_TIMEOUT: Duration = crate::services::omni::OMNI_CALL_TIMEOUT;

fn print_help() {
    println!(
        "Usage:
  aiter ctl whoami
  aiter ctl snapshot [--window <lbl>] [--focused-only]
  aiter ctl context [--window <lbl>] [--no-git] [--no-diagnostics]
  aiter ctl pane read <paneId> [--tail <n>] [--since <cursor>] [--grep <text>]
  aiter ctl pane send <paneId> <text...> [--no-submit] [--signal <SIGINT|EOF|SIGTSTP>]
  aiter ctl pane wait <paneId> [--until <idle|waiting|exited|pattern>] [--pattern <text>] [--timeout <sec>]
  aiter ctl pane spawn [--preset <id>] [--direction <horizontal|vertical>] [--cwd <dir>] [--worktree <branch>] [--role <name>] [--prompt <text>]
  aiter ctl pane close <paneId>
  aiter ctl window <focus|sidebar|open> [...]
  aiter ctl tab <create|switch|rename|close> [...]
  aiter ctl glass <open|diff|preview|mode> [...]
  aiter ctl ui ask <title> [--kind <confirm|choice|text_input>] [--option <id:label>] [--timeout <sec>]
  aiter ctl ui review <path> [--base <ref>] [--summary <text>] [--diff] [--timeout <sec>]
  aiter ctl ui notify <title> [--body <text>] [--level <info|success|warning|error>] [--os]
  aiter ctl peek <path[:line]>
  aiter ctl diff <path>
  aiter ctl split [--worktree <branch>] [--preset <id>] [--direction <horizontal|vertical>]
  aiter ctl board update <taskId> --version <n> [--status <todo|review|done|cancelled>]
  aiter ctl status
  aiter ctl notify [--title <title>] <message>"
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
    let mut payload = if is_omni_cli_subcommand(sub) {
        let parsed = parse_omni_cli_args(args)?;
        json!({ "action": parsed.action, "params": parsed.params })
    } else {
        match sub {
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
        }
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

pub fn run_ctl_cli(args: &[String]) -> i32 {
    if args.first().map(String::as_str) == Some("askpass") {
        return crate::services::ssh_askpass::redeem_askpass_from_env();
    }
    if args.is_empty() || matches!(args[0].as_str(), "-h" | "--help" | "help") {
        print_help();
        return 0;
    }

    let endpoint = match resolve_endpoint(&resolve_app_data_dir()) {
        Ok(ep) => ep,
        Err(msg) => {
            eprintln!("aiter ctl: {msg}");
            return 1;
        }
    };
    let ctx = OmniCallContext::from_env_and_overrides(None, None);

    let mut payload = match build_ctl_request_json(
        args,
        &endpoint.token,
        ctx.caller_window.as_deref(),
        ctx.caller_pane_id.as_deref(),
    ) {
        Ok(p) => p,
        Err(msg) => {
            eprintln!("aiter ctl: {msg}");
            return 1;
        }
    };
    if let (Some(obj), Some(cwd)) = (payload.as_object_mut(), ctx.caller_cwd.as_deref()) {
        obj.insert("callerCwd".to_string(), json!(cwd));
    }

    match send_raw_ctl_json(&endpoint, &payload, CTL_REQUEST_TIMEOUT) {
        Ok(data) => {
            if !data.is_null() {
                if let Ok(pretty) = serde_json::to_string_pretty(&data) {
                    println!("{pretty}");
                } else {
                    println!("{data}");
                }
            }
            0
        }
        Err(err) => {
            eprintln!("aiter ctl: {err}");
            1
        }
    }
}
