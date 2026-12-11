use serde_json::{json, Value};

use super::cli_args_bus::{
    parse_agent_args, parse_board_args, parse_lease_args, parse_lsp_args, parse_presets_args,
    parse_shared_context_args, parse_worktree_args,
};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ParsedOmniCliCommand {
    pub action: String,
    pub params: Value,
}

pub(super) fn take_flag_value(
    args: &[String],
    idx: &mut usize,
    flag: &str,
) -> Result<String, String> {
    *idx += 1;
    args.get(*idx)
        .cloned()
        .ok_or_else(|| format!("Missing value for {flag}"))
}

pub(super) fn take_flag_u64(args: &[String], idx: &mut usize, flag: &str) -> Result<u64, String> {
    let raw = take_flag_value(args, idx, flag)?;
    raw.parse::<u64>()
        .map_err(|_| format!("Invalid integer for {flag}: {raw}"))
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

#[must_use]
pub fn is_omni_cli_subcommand(sub: &str) -> bool {
    matches!(
        sub,
        "whoami"
            | "snapshot"
            | "context"
            | "pane"
            | "window"
            | "tab"
            | "glass"
            | "ui"
            | "agent"
            | "board"
            | "lease"
            | "presets"
            | "shared"
            | "worktree"
            | "lsp"
    )
}

pub fn parse_omni_cli_args(args: &[String]) -> Result<ParsedOmniCliCommand, String> {
    let sub = args.first().map_or("", String::as_str);
    let rest = args.get(1..).unwrap_or(&[]);
    match sub {
        "whoami" => parse_whoami_args(rest),
        "snapshot" => parse_snapshot_args(rest),
        "context" => parse_context_args(rest),
        "pane" => parse_pane_args(rest),
        "window" => parse_window_args(rest),
        "tab" => parse_tab_args(rest),
        "glass" => parse_glass_args(rest),
        "ui" => parse_ui_args(rest),
        "agent" => parse_agent_args(rest),
        "board" => parse_board_args(rest),
        "lease" => parse_lease_args(rest),
        "presets" => parse_presets_args(rest),
        "shared" => parse_shared_context_args(rest),
        "worktree" => parse_worktree_args(rest),
        "lsp" => parse_lsp_args(rest),
        other => Err(format!("Unknown ctl subcommand: {other}")),
    }
}

fn parse_whoami_args(args: &[String]) -> Result<ParsedOmniCliCommand, String> {
    for flag in args {
        if flag != "--json" {
            return Err(format!("Unknown whoami flag: {flag}"));
        }
    }
    Ok(ParsedOmniCliCommand {
        action: "omni_whoami".to_string(),
        params: json!({}),
    })
}

fn parse_snapshot_args(args: &[String]) -> Result<ParsedOmniCliCommand, String> {
    let mut window_label: Option<String> = None;
    let mut include_all = false;
    let mut idx = 0usize;
    while idx < args.len() {
        match args[idx].as_str() {
            "--window" => window_label = Some(take_flag_value(args, &mut idx, "--window")?),
            "--focused-only" => include_all = false,
            "--all-windows" => include_all = true,
            "--json" => {}
            other => return Err(format!("Unknown snapshot flag: {other}")),
        }
        idx += 1;
    }
    Ok(ParsedOmniCliCommand {
        action: "omni_workspace_snapshot".to_string(),
        params: json!({
            "windowLabel": window_label,
            "includeAllWindows": include_all,
        }),
    })
}

fn parse_context_args(args: &[String]) -> Result<ParsedOmniCliCommand, String> {
    let mut window_label: Option<String> = None;
    let mut include_git = true;
    let mut include_diag = true;
    let mut start_if_stopped = true;
    let mut paths: Vec<String> = Vec::new();
    let mut idx = 0usize;
    while idx < args.len() {
        match args[idx].as_str() {
            "--window" => window_label = Some(take_flag_value(args, &mut idx, "--window")?),
            "--path" => paths.push(take_flag_value(args, &mut idx, "--path")?),
            "--no-git" => include_git = false,
            "--no-diagnostics" => include_diag = false,
            "--no-start" => start_if_stopped = false,
            "--json" => {}
            other => return Err(format!("Unknown context flag: {other}")),
        }
        idx += 1;
    }
    Ok(ParsedOmniCliCommand {
        action: "omni_context_inspect".to_string(),
        params: json!({
            "windowLabel": window_label,
            "paths": paths,
            "includeGit": include_git,
            "includeDiagnostics": include_diag,
            "startIfStopped": start_if_stopped,
        }),
    })
}

fn parse_pane_args(args: &[String]) -> Result<ParsedOmniCliCommand, String> {
    let verb = args.first().map_or("", String::as_str);
    let rest = args.get(1..).unwrap_or(&[]);
    match verb {
        "read" => parse_pane_read(rest),
        "send" => parse_pane_send(rest),
        "wait" => parse_pane_wait(rest),
        "spawn" => parse_pane_spawn(rest),
        "hydrate" => parse_pane_hydrate(rest),
        "close" => parse_pane_close(rest),
        other => Err(format!("Unknown `ctl pane` subcommand: {other}")),
    }
}

fn parse_pane_hydrate(args: &[String]) -> Result<ParsedOmniCliCommand, String> {
    let mut pane_id: Option<String> = None;
    let mut wait_ready = true;
    let mut timeout: Option<u64> = None;
    let mut idx = 0usize;
    while idx < args.len() {
        match args[idx].as_str() {
            "--no-wait" => wait_ready = false,
            "--timeout" => timeout = Some(take_flag_u64(args, &mut idx, "--timeout")?),
            "--json" => {}
            val if val.starts_with('-') => return Err(format!("Unknown pane hydrate flag: {val}")),
            val => {
                if pane_id.is_none() {
                    pane_id = Some(val.to_string());
                } else {
                    return Err(format!(
                        "Unexpected argument `{val}` for `ctl pane hydrate`"
                    ));
                }
            }
        }
        idx += 1;
    }
    let pane_id = pane_id.ok_or_else(|| "Missing <paneId> for `ctl pane hydrate`".to_string())?;
    Ok(ParsedOmniCliCommand {
        action: "omni_pane_hydrate".to_string(),
        params: json!({
            "paneId": pane_id,
            "waitReady": wait_ready,
            "timeoutSec": timeout,
        }),
    })
}

fn parse_pane_close(args: &[String]) -> Result<ParsedOmniCliCommand, String> {
    let mut pane_id: Option<String> = None;
    let mut remove_worktree = false;
    for arg in args {
        if arg == "--json" {
            continue;
        }
        if arg == "--remove-worktree" {
            remove_worktree = true;
            continue;
        }
        if arg.starts_with('-') {
            return Err(format!("Unknown pane close flag: {arg}"));
        }
        if pane_id.is_none() {
            pane_id = Some(arg.clone());
        } else {
            return Err(format!("Unexpected argument `{arg}` for `ctl pane close`"));
        }
    }
    let pane_id = pane_id.ok_or_else(|| "Missing <paneId> for `ctl pane close`".to_string())?;
    Ok(ParsedOmniCliCommand {
        action: "omni_pane_close".to_string(),
        params: json!({
            "paneId": pane_id,
            "removeWorktree": remove_worktree,
        }),
    })
}

fn parse_pane_read(args: &[String]) -> Result<ParsedOmniCliCommand, String> {
    let mut pane_id: Option<String> = None;
    let mut tail: Option<u64> = None;
    let mut since: Option<u64> = None;
    let mut grep: Option<String> = None;
    let mut context_lines: Option<u64> = None;
    let mut last_command = false;
    let mut recent_commands: Option<u64> = None;
    let mut command_id: Option<String> = None;
    let mut idx = 0usize;
    while idx < args.len() {
        match args[idx].as_str() {
            "--tail" => tail = Some(take_flag_u64(args, &mut idx, "--tail")?),
            "--since" => since = Some(take_flag_u64(args, &mut idx, "--since")?),
            "--grep" => grep = Some(take_flag_value(args, &mut idx, "--grep")?),
            "--context" => context_lines = Some(take_flag_u64(args, &mut idx, "--context")?),
            "--last-command" => last_command = true,
            "--recent-commands" => {
                recent_commands = Some(take_flag_u64(args, &mut idx, "--recent-commands")?);
            }
            "--command-id" => {
                command_id = Some(take_flag_value(args, &mut idx, "--command-id")?);
            }
            "--json" => {}
            val if val.starts_with('-') => return Err(format!("Unknown pane read flag: {val}")),
            val => {
                if pane_id.is_none() {
                    pane_id = Some(val.to_string());
                } else {
                    return Err(format!("Unexpected argument `{val}` for `ctl pane read`"));
                }
            }
        }
        idx += 1;
    }
    let pane_id = pane_id.ok_or_else(|| "Missing <paneId> for `ctl pane read`".to_string())?;
    Ok(ParsedOmniCliCommand {
        action: "omni_pane_read".to_string(),
        params: json!({
            "paneId": pane_id,
            "tailLines": tail,
            "sinceCursor": since,
            "grep": grep,
            "contextLines": context_lines,
            "lastCommand": last_command,
            "recentCommands": recent_commands,
            "commandId": command_id,
        }),
    })
}

fn parse_pane_send(args: &[String]) -> Result<ParsedOmniCliCommand, String> {
    let mut pane_id: Option<String> = None;
    let mut submit = true;
    let mut signal: Option<String> = None;
    let mut wait_until: Option<String> = None;
    let mut pattern: Option<String> = None;
    let mut timeout: Option<u64> = None;
    let mut parts: Vec<String> = Vec::new();
    let mut after_double_dash = false;
    let mut idx = 0usize;
    while idx < args.len() {
        let cur = args[idx].as_str();
        if !after_double_dash && cur == "--" {
            after_double_dash = true;
            idx += 1;
            continue;
        }
        if !after_double_dash {
            match cur {
                "--no-submit" => submit = false,
                "--signal" => signal = Some(take_flag_value(args, &mut idx, "--signal")?),
                "--until" => wait_until = Some(take_flag_value(args, &mut idx, "--until")?),
                "--pattern" => pattern = Some(take_flag_value(args, &mut idx, "--pattern")?),
                "--timeout" => timeout = Some(take_flag_u64(args, &mut idx, "--timeout")?),
                "--json" => {}
                val if val.starts_with('-') => {
                    return Err(format!("Unknown pane send flag: {val}"))
                }
                val => {
                    if pane_id.is_none() {
                        pane_id = Some(val.to_string());
                    } else {
                        parts.push(val.to_string());
                    }
                }
            }
        } else if pane_id.is_none() {
            pane_id = Some(cur.to_string());
        } else {
            parts.push(cur.to_string());
        }
        idx += 1;
    }
    let pane_id = pane_id.ok_or_else(|| "Missing <paneId> for `ctl pane send`".to_string())?;
    let text = if parts.is_empty() {
        None
    } else {
        Some(parts.join(" "))
    };
    if signal.is_none() && text.is_none() {
        return Err("Missing <text> or --signal for `ctl pane send`".to_string());
    }
    Ok(ParsedOmniCliCommand {
        action: "omni_pane_send".to_string(),
        params: json!({
            "paneId": pane_id,
            "text": text,
            "submit": submit,
            "signal": signal,
            "waitUntil": wait_until,
            "pattern": pattern,
            "timeoutSec": timeout,
        }),
    })
}

fn parse_pane_wait(args: &[String]) -> Result<ParsedOmniCliCommand, String> {
    let mut pane_id: Option<String> = None;
    let mut until: Option<String> = None;
    let mut pattern: Option<String> = None;
    let mut command_id: Option<String> = None;
    let mut since_cursor: Option<u64> = None;
    let mut timeout: Option<u64> = None;
    let mut idx = 0usize;
    while idx < args.len() {
        match args[idx].as_str() {
            "--until" => until = Some(take_flag_value(args, &mut idx, "--until")?),
            "--pattern" => pattern = Some(take_flag_value(args, &mut idx, "--pattern")?),
            "--command-id" => {
                command_id = Some(take_flag_value(args, &mut idx, "--command-id")?);
            }
            "--since" => since_cursor = Some(take_flag_u64(args, &mut idx, "--since")?),
            "--timeout" => timeout = Some(take_flag_u64(args, &mut idx, "--timeout")?),
            "--json" => {}
            val if val.starts_with('-') => return Err(format!("Unknown pane wait flag: {val}")),
            val => {
                if pane_id.is_none() {
                    pane_id = Some(val.to_string());
                } else {
                    return Err(format!("Unexpected argument `{val}` for `ctl pane wait`"));
                }
            }
        }
        idx += 1;
    }
    let pane_id = pane_id.ok_or_else(|| "Missing <paneId> for `ctl pane wait`".to_string())?;
    Ok(ParsedOmniCliCommand {
        action: "omni_pane_wait".to_string(),
        params: json!({
            "paneId": pane_id,
            "until": until,
            "pattern": pattern,
            "commandId": command_id,
            "sinceCursor": since_cursor,
            "timeoutSec": timeout,
        }),
    })
}

fn parse_pane_spawn(args: &[String]) -> Result<ParsedOmniCliCommand, String> {
    let mut preset_id: Option<String> = None;
    let mut direction: Option<String> = None;
    let mut cwd: Option<String> = None;
    let mut worktree: Option<String> = None;
    let mut role: Option<String> = None;
    let mut prompt: Option<String> = None;
    let mut target: Option<String> = None;
    let mut command: Option<String> = None;
    let mut wait_until: Option<String> = None;
    let mut pattern: Option<String> = None;
    let mut timeout: Option<u64> = None;
    let mut wait_ready: Option<bool> = None;
    let mut idx = 0usize;
    while idx < args.len() {
        match args[idx].as_str() {
            "--preset" => preset_id = Some(take_flag_value(args, &mut idx, "--preset")?),
            "--direction" => direction = Some(take_flag_value(args, &mut idx, "--direction")?),
            "--cwd" => cwd = Some(take_flag_value(args, &mut idx, "--cwd")?),
            "--worktree" => worktree = Some(take_flag_value(args, &mut idx, "--worktree")?),
            "--role" => role = Some(take_flag_value(args, &mut idx, "--role")?),
            "--prompt" => prompt = Some(take_flag_value(args, &mut idx, "--prompt")?),
            "--target" => target = Some(take_flag_value(args, &mut idx, "--target")?),
            "--command" => command = Some(take_flag_value(args, &mut idx, "--command")?),
            "--until" => wait_until = Some(take_flag_value(args, &mut idx, "--until")?),
            "--pattern" => pattern = Some(take_flag_value(args, &mut idx, "--pattern")?),
            "--timeout" => timeout = Some(take_flag_u64(args, &mut idx, "--timeout")?),
            "--no-wait-ready" => wait_ready = Some(false),
            "--json" => {}
            other => return Err(format!("Unknown pane spawn flag: {other}")),
        }
        idx += 1;
    }
    Ok(ParsedOmniCliCommand {
        action: "omni_pane_spawn".to_string(),
        params: json!({
            "presetId": preset_id,
            "direction": direction,
            "cwd": cwd,
            "worktreeBranch": worktree,
            "role": role,
            "initialPrompt": prompt,
            "targetPaneId": target,
            "command": command,
            "waitUntil": wait_until,
            "pattern": pattern,
            "timeoutSec": timeout,
            "waitReady": wait_ready,
        }),
    })
}

fn parse_window_args(args: &[String]) -> Result<ParsedOmniCliCommand, String> {
    let verb = args.first().map_or("", String::as_str);
    let rest = args.get(1..).unwrap_or(&[]);
    let mut window_label: Option<String> = None;
    let mut sidebar_tab: Option<String> = None;
    let mut idx = 0usize;
    while idx < rest.len() {
        match rest[idx].as_str() {
            "--window" => window_label = Some(take_flag_value(rest, &mut idx, "--window")?),
            "--json" => {}
            val if val.starts_with('-') => return Err(format!("Unknown window flag: {val}")),
            val => {
                if verb == "sidebar" && sidebar_tab.is_none() {
                    sidebar_tab = Some(val.to_string());
                } else {
                    return Err(format!("Unexpected argument `{val}` for `ctl window`"));
                }
            }
        }
        idx += 1;
    }
    if verb == "sidebar" && sidebar_tab.is_none() {
        return Err("Missing <tree|git|search|db> for `ctl window sidebar`".to_string());
    }
    if !matches!(verb, "focus" | "sidebar" | "open") {
        return Err(format!("Unknown `ctl window` subcommand: {verb}"));
    }
    Ok(ParsedOmniCliCommand {
        action: "omni_window_control".to_string(),
        params: json!({
            "action": verb,
            "windowLabel": window_label,
            "sidebarTab": sidebar_tab,
        }),
    })
}

fn parse_tab_args(args: &[String]) -> Result<ParsedOmniCliCommand, String> {
    let verb = args.first().map_or("", String::as_str);
    let rest = args.get(1..).unwrap_or(&[]);
    let mut tab_id: Option<String> = None;
    let mut pane_id: Option<String> = None;
    let mut title: Option<String> = None;
    let mut preset_id: Option<String> = None;
    let mut positionals: Vec<String> = Vec::new();
    let mut idx = 0usize;
    while idx < rest.len() {
        match rest[idx].as_str() {
            "--tab" => tab_id = Some(take_flag_value(rest, &mut idx, "--tab")?),
            "--pane" => pane_id = Some(take_flag_value(rest, &mut idx, "--pane")?),
            "--title" => title = Some(take_flag_value(rest, &mut idx, "--title")?),
            "--preset" => preset_id = Some(take_flag_value(rest, &mut idx, "--preset")?),
            "--json" => {}
            val if val.starts_with('-') => return Err(format!("Unknown tab flag: {val}")),
            val => positionals.push(val.to_string()),
        }
        idx += 1;
    }
    match verb {
        "create" => {}
        "zoom" => {
            if pane_id.is_none() {
                pane_id = positionals.first().cloned();
            }
        }
        "switch" | "close" => {
            if tab_id.is_none() {
                tab_id = positionals.first().cloned();
            }
            if tab_id.is_none() {
                return Err(format!("Missing <tabId> for `ctl tab {verb}`"));
            }
        }
        "rename" => {
            if title.is_none() && !positionals.is_empty() {
                title = Some(positionals.join(" "));
            }
            if title.is_none() {
                return Err("Missing <title> for `ctl tab rename`".to_string());
            }
        }
        other => return Err(format!("Unknown `ctl tab` subcommand: {other}")),
    }
    Ok(ParsedOmniCliCommand {
        action: "omni_tab_control".to_string(),
        params: json!({
            "action": verb,
            "tabId": tab_id,
            "paneId": pane_id,
            "title": title,
            "presetId": preset_id,
        }),
    })
}

fn parse_glass_args(args: &[String]) -> Result<ParsedOmniCliCommand, String> {
    let verb = args.first().map_or("", String::as_str);
    let rest = args.get(1..).unwrap_or(&[]);
    let mut title: Option<String> = None;
    let mut end_line: Option<u64> = None;
    let mut base_ref: Option<String> = None;
    let mut window_label: Option<String> = None;
    let mut positionals: Vec<String> = Vec::new();
    let mut idx = 0usize;
    while idx < rest.len() {
        match rest[idx].as_str() {
            "--title" => title = Some(take_flag_value(rest, &mut idx, "--title")?),
            "--end-line" => end_line = Some(take_flag_u64(rest, &mut idx, "--end-line")?),
            "--base" => base_ref = Some(take_flag_value(rest, &mut idx, "--base")?),
            "--window" => window_label = Some(take_flag_value(rest, &mut idx, "--window")?),
            "--json" => {}
            val if val.starts_with('-') => return Err(format!("Unknown glass flag: {val}")),
            val => positionals.push(val.to_string()),
        }
        idx += 1;
    }
    let mut params = json!({ "action": verb, "title": title, "windowLabel": window_label });
    if let Some(obj) = params.as_object_mut() {
        match verb {
            "open" => {
                let raw = positionals
                    .first()
                    .ok_or_else(|| "Missing <path[:line]> for `ctl glass open`".to_string())?;
                let (path, line) = parse_path_and_line(raw);
                obj.insert("path".to_string(), json!(path));
                obj.insert("startLine".to_string(), json!(line));
                obj.insert("endLine".to_string(), json!(end_line));
            }
            "diff" => {
                let path = positionals
                    .first()
                    .ok_or_else(|| "Missing <path> for `ctl glass diff`".to_string())?;
                obj.insert("path".to_string(), json!(path));
                obj.insert("baseRef".to_string(), json!(base_ref));
            }
            "preview" => {
                let md = if positionals.is_empty() {
                    return Err("Missing <markdown> for `ctl glass preview`".to_string());
                } else {
                    positionals.join(" ")
                };
                obj.insert("markdown".to_string(), json!(md));
            }
            "mode" => {
                let pres = positionals
                    .first()
                    .ok_or_else(|| "Missing presentation mode for `ctl glass mode`".to_string())?;
                obj.insert("presentation".to_string(), json!(pres));
            }
            other => return Err(format!("Unknown `ctl glass` subcommand: {other}")),
        }
    }
    Ok(ParsedOmniCliCommand {
        action: "omni_glass_control".to_string(),
        params,
    })
}

fn parse_ui_args(args: &[String]) -> Result<ParsedOmniCliCommand, String> {
    let verb = args.first().map_or("", String::as_str);
    let rest = args.get(1..).unwrap_or(&[]);
    match verb {
        "ask" => parse_ui_ask_args(rest),
        "review" => parse_ui_review_args(rest),
        "notify" => parse_ui_notify_args(rest),
        other => Err(format!("Unknown `ctl ui` subcommand: {other}")),
    }
}

fn parse_ui_ask_args(args: &[String]) -> Result<ParsedOmniCliCommand, String> {
    let mut body: Option<String> = None;
    let mut kind: Option<String> = None;
    let mut options: Vec<Value> = Vec::new();
    let mut default_id: Option<String> = None;
    let mut free_text = false;
    let mut context_file: Option<String> = None;
    let mut pane_id: Option<String> = None;
    let mut window_label: Option<String> = None;
    let mut timeout: Option<u64> = None;
    let mut parts: Vec<String> = Vec::new();
    let mut idx = 0usize;
    while idx < args.len() {
        match args[idx].as_str() {
            "--body" => body = Some(take_flag_value(args, &mut idx, "--body")?),
            "--kind" => kind = Some(take_flag_value(args, &mut idx, "--kind")?),
            "--option" => {
                let raw = take_flag_value(args, &mut idx, "--option")?;
                let (id, label) = raw
                    .split_once(':')
                    .map_or((raw.as_str(), raw.as_str()), |(a, b)| (a.trim(), b.trim()));
                options.push(json!({ "id": id, "label": label }));
            }
            "--default" => default_id = Some(take_flag_value(args, &mut idx, "--default")?),
            "--free-text" => free_text = true,
            "--context-file" => {
                context_file = Some(take_flag_value(args, &mut idx, "--context-file")?);
            }
            "--pane" => pane_id = Some(take_flag_value(args, &mut idx, "--pane")?),
            "--window" => window_label = Some(take_flag_value(args, &mut idx, "--window")?),
            "--timeout" => timeout = Some(take_flag_u64(args, &mut idx, "--timeout")?),
            "--json" => {}
            val if val.starts_with('-') => return Err(format!("Unknown ui ask flag: {val}")),
            val => parts.push(val.to_string()),
        }
        idx += 1;
    }
    if parts.is_empty() {
        return Err("Missing <title> for `ctl ui ask`".to_string());
    }
    Ok(ParsedOmniCliCommand {
        action: "omni_ui_ask".to_string(),
        params: json!({
            "title": parts.join(" "),
            "body": body,
            "kind": kind,
            "options": options,
            "defaultOptionId": default_id,
            "allowFreeText": free_text,
            "contextFile": context_file,
            "paneId": pane_id,
            "windowLabel": window_label,
            "timeoutSec": timeout,
        }),
    })
}

fn parse_ui_review_args(args: &[String]) -> Result<ParsedOmniCliCommand, String> {
    let mut paths: Vec<String> = Vec::new();
    let mut scope: Option<String> = None;
    let mut worktree_branch: Option<String> = None;
    let mut base_ref: Option<String> = None;
    let mut summary: Option<String> = None;
    let mut diff_mode: Option<bool> = None;
    let mut window_label: Option<String> = None;
    let mut timeout: Option<u64> = None;
    let mut idx = 0usize;
    while idx < args.len() {
        match args[idx].as_str() {
            "--scope" => scope = Some(take_flag_value(args, &mut idx, "--scope")?),
            "--worktree" => {
                worktree_branch = Some(take_flag_value(args, &mut idx, "--worktree")?);
            }
            "--base" => base_ref = Some(take_flag_value(args, &mut idx, "--base")?),
            "--summary" => summary = Some(take_flag_value(args, &mut idx, "--summary")?),
            "--diff" => diff_mode = Some(true),
            "--window" => window_label = Some(take_flag_value(args, &mut idx, "--window")?),
            "--timeout" => timeout = Some(take_flag_u64(args, &mut idx, "--timeout")?),
            "--json" => {}
            val if val.starts_with('-') => return Err(format!("Unknown ui review flag: {val}")),
            val => paths.push(val.to_string()),
        }
        idx += 1;
    }
    if paths.is_empty() && scope.is_none() && worktree_branch.is_none() {
        return Err("Missing <path>, --scope, or --worktree for `ctl ui review`".to_string());
    }
    Ok(ParsedOmniCliCommand {
        action: "omni_ui_review".to_string(),
        params: json!({
            "path": paths.first().cloned(),
            "paths": paths,
            "scope": scope,
            "worktreeBranch": worktree_branch,
            "baseRef": base_ref,
            "summary": summary,
            "diffMode": diff_mode.unwrap_or(base_ref.is_some() || worktree_branch.is_some() || scope.is_some()),
            "windowLabel": window_label,
            "timeoutSec": timeout,
        }),
    })
}

fn parse_ui_notify_args(args: &[String]) -> Result<ParsedOmniCliCommand, String> {
    let mut body: Option<String> = None;
    let mut level: Option<String> = None;
    let mut pane_id: Option<String> = None;
    let mut window_label: Option<String> = None;
    let mut os_notify = false;
    let mut step_current: Option<u32> = None;
    let mut step_total: Option<u32> = None;
    let mut parts: Vec<String> = Vec::new();
    let mut idx = 0usize;
    while idx < args.len() {
        match args[idx].as_str() {
            "--body" => body = Some(take_flag_value(args, &mut idx, "--body")?),
            "--level" => level = Some(take_flag_value(args, &mut idx, "--level")?),
            "--pane" => pane_id = Some(take_flag_value(args, &mut idx, "--pane")?),
            "--window" => window_label = Some(take_flag_value(args, &mut idx, "--window")?),
            "--os" => os_notify = true,
            "--step" => {
                let raw = take_flag_value(args, &mut idx, "--step")?;
                let (cur_raw, tot_raw) = raw
                    .split_once('/')
                    .ok_or_else(|| format!("Invalid --step `{raw}`; expected <cur>/<total>"))?;
                let cur = cur_raw
                    .trim()
                    .parse::<u32>()
                    .map_err(|_| format!("Invalid step current `{cur_raw}`"))?;
                let tot = tot_raw
                    .trim()
                    .parse::<u32>()
                    .map_err(|_| format!("Invalid step total `{tot_raw}`"))?;
                step_current = Some(cur);
                step_total = Some(tot);
            }
            "--json" => {}
            val if val.starts_with('-') => return Err(format!("Unknown ui notify flag: {val}")),
            val => parts.push(val.to_string()),
        }
        idx += 1;
    }
    if parts.is_empty() {
        return Err("Missing <title> for `ctl ui notify`".to_string());
    }
    Ok(ParsedOmniCliCommand {
        action: "omni_ui_notify".to_string(),
        params: json!({
            "title": parts.join(" "),
            "body": body,
            "level": level,
            "paneId": pane_id,
            "windowLabel": window_label,
            "osNotify": os_notify,
            "stepCurrent": step_current,
            "stepTotal": step_total,
        }),
    })
}
