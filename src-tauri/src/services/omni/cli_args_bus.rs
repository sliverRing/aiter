use serde_json::json;

use super::cli_args::{take_flag_u64, take_flag_value, ParsedOmniCliCommand};

pub(super) fn parse_agent_args(args: &[String]) -> Result<ParsedOmniCliCommand, String> {
    let verb = args.first().map_or("", String::as_str);
    let rest = args.get(1..).unwrap_or(&[]);
    match verb {
        "register" => parse_agent_register(rest),
        "send" => parse_agent_send(rest),
        "inbox" => parse_agent_inbox(rest),
        other => Err(format!("Unknown `ctl agent` subcommand: {other}")),
    }
}

fn parse_agent_register(args: &[String]) -> Result<ParsedOmniCliCommand, String> {
    let mut role: Option<String> = None;
    let mut capabilities: Vec<String> = Vec::new();
    let mut summary: Option<String> = None;
    let mut pane_id: Option<String> = None;
    let mut idx = 0usize;
    while idx < args.len() {
        match args[idx].as_str() {
            "--cap" => capabilities.push(take_flag_value(args, &mut idx, "--cap")?),
            "--summary" => summary = Some(take_flag_value(args, &mut idx, "--summary")?),
            "--pane" => pane_id = Some(take_flag_value(args, &mut idx, "--pane")?),
            "--json" => {}
            val if val.starts_with('-') => {
                return Err(format!("Unknown agent register flag: {val}"))
            }
            val => {
                if role.is_none() {
                    role = Some(val.to_string());
                } else {
                    return Err(format!(
                        "Unexpected argument `{val}` for `ctl agent register`"
                    ));
                }
            }
        }
        idx += 1;
    }
    let role = role.ok_or_else(|| "Missing <role> for `ctl agent register`".to_string())?;
    Ok(ParsedOmniCliCommand {
        action: "omni_agent_register".to_string(),
        params: json!({
            "role": role,
            "capabilities": capabilities,
            "summary": summary,
            "paneId": pane_id,
        }),
    })
}

fn parse_agent_send(args: &[String]) -> Result<ParsedOmniCliCommand, String> {
    let mut to: Option<String> = None;
    let mut kind: Option<String> = None;
    let mut paths: Vec<String> = Vec::new();
    let mut reply_to: Option<String> = None;
    let mut wake: Option<bool> = None;
    let mut wait_reply: Option<u64> = None;
    let mut body_parts: Vec<String> = Vec::new();
    let mut idx = 0usize;
    while idx < args.len() {
        match args[idx].as_str() {
            "--kind" => kind = Some(take_flag_value(args, &mut idx, "--kind")?),
            "--path" => paths.push(take_flag_value(args, &mut idx, "--path")?),
            "--reply-to" => reply_to = Some(take_flag_value(args, &mut idx, "--reply-to")?),
            "--wake" => wake = Some(true),
            "--no-wake" => wake = Some(false),
            "--wait-reply" => wait_reply = Some(take_flag_u64(args, &mut idx, "--wait-reply")?),
            "--json" => {}
            val if val.starts_with('-') => return Err(format!("Unknown agent send flag: {val}")),
            val => {
                if to.is_none() {
                    to = Some(val.to_string());
                } else {
                    body_parts.push(val.to_string());
                }
            }
        }
        idx += 1;
    }
    let to = to.ok_or_else(|| "Missing <to> for `ctl agent send`".to_string())?;
    if body_parts.is_empty() {
        return Err("Missing <body> for `ctl agent send`".to_string());
    }
    Ok(ParsedOmniCliCommand {
        action: "omni_agent_send".to_string(),
        params: json!({
            "to": to,
            "body": body_parts.join(" "),
            "kind": kind,
            "paths": paths,
            "inReplyTo": reply_to,
            "wakeIfIdle": wake,
            "waitForReplySec": wait_reply,
        }),
    })
}

fn parse_agent_inbox(args: &[String]) -> Result<ParsedOmniCliCommand, String> {
    let mut unread_only = true;
    let mut ack_ids: Vec<String> = Vec::new();
    let mut wait: Option<u64> = None;
    let mut pane_id: Option<String> = None;
    let mut idx = 0usize;
    while idx < args.len() {
        match args[idx].as_str() {
            "--all" => unread_only = false,
            "--ack" => ack_ids.push(take_flag_value(args, &mut idx, "--ack")?),
            "--wait" => wait = Some(take_flag_u64(args, &mut idx, "--wait")?),
            "--pane" => pane_id = Some(take_flag_value(args, &mut idx, "--pane")?),
            "--json" => {}
            other => return Err(format!("Unknown agent inbox flag: {other}")),
        }
        idx += 1;
    }
    Ok(ParsedOmniCliCommand {
        action: "omni_agent_inbox".to_string(),
        params: json!({
            "unreadOnly": unread_only,
            "ackIds": ack_ids,
            "waitTimeoutSec": wait,
            "paneId": pane_id,
        }),
    })
}

pub(super) fn parse_board_args(args: &[String]) -> Result<ParsedOmniCliCommand, String> {
    let verb = args.first().map_or("", String::as_str);
    if !matches!(verb, "list" | "post" | "claim" | "update") {
        return Err(format!("Unknown `ctl board` subcommand: {verb}"));
    }
    let rest = args.get(1..).unwrap_or(&[]);
    let mut window_label: Option<String> = None;
    let mut status: Option<String> = None;
    let mut desc: Option<String> = None;
    let mut summary: Option<String> = None;
    let mut files: Vec<String> = Vec::new();
    let mut version: Option<u64> = None;
    let mut positional: Vec<String> = Vec::new();
    let mut idx = 0usize;
    while idx < rest.len() {
        match rest[idx].as_str() {
            "--window" => window_label = Some(take_flag_value(rest, &mut idx, "--window")?),
            "--status" => status = Some(take_flag_value(rest, &mut idx, "--status")?),
            "--desc" => desc = Some(take_flag_value(rest, &mut idx, "--desc")?),
            "--summary" => summary = Some(take_flag_value(rest, &mut idx, "--summary")?),
            "--file" => files.push(take_flag_value(rest, &mut idx, "--file")?),
            "--version" => version = Some(take_flag_u64(rest, &mut idx, "--version")?),
            "--json" => {}
            val if val.starts_with('-') => return Err(format!("Unknown board flag: {val}")),
            val => positional.push(val.to_string()),
        }
        idx += 1;
    }
    let task_id = matches!(verb, "claim" | "update")
        .then(|| {
            positional
                .first()
                .cloned()
                .ok_or_else(|| format!("Missing <taskId> for `ctl board {verb}`"))
        })
        .transpose()?;
    let title = if verb == "post" {
        if positional.is_empty() {
            return Err("Missing <title> for `ctl board post`".to_string());
        }
        Some(positional.join(" "))
    } else {
        None
    };
    Ok(ParsedOmniCliCommand {
        action: "omni_board_task".to_string(),
        params: json!({
            "action": verb,
            "windowLabel": window_label,
            "taskId": task_id,
            "title": title,
            "description": desc,
            "status": status,
            "resultSummary": summary,
            "changedFiles": if files.is_empty() { None } else { Some(files) },
            "expectedVersion": version,
        }),
    })
}

pub(super) fn parse_lease_args(args: &[String]) -> Result<ParsedOmniCliCommand, String> {
    let verb = args.first().map_or("", String::as_str);
    if !matches!(verb, "list" | "acquire" | "release") {
        return Err(format!("Unknown `ctl lease` subcommand: {verb}"));
    }
    let rest = args.get(1..).unwrap_or(&[]);
    let mut window_label: Option<String> = None;
    let mut lease_id: Option<String> = None;
    let mut ttl: Option<u64> = None;
    let mut globs: Vec<String> = Vec::new();
    let mut idx = 0usize;
    while idx < rest.len() {
        match rest[idx].as_str() {
            "--window" => window_label = Some(take_flag_value(rest, &mut idx, "--window")?),
            "--id" => lease_id = Some(take_flag_value(rest, &mut idx, "--id")?),
            "--ttl" => ttl = Some(take_flag_u64(rest, &mut idx, "--ttl")?),
            "--json" => {}
            val if val.starts_with('-') => return Err(format!("Unknown lease flag: {val}")),
            val => globs.push(val.to_string()),
        }
        idx += 1;
    }
    if verb == "acquire" && globs.is_empty() {
        return Err("Missing <glob...> for `ctl lease acquire`".to_string());
    }
    Ok(ParsedOmniCliCommand {
        action: "omni_file_lease".to_string(),
        params: json!({
            "action": verb,
            "windowLabel": window_label,
            "globs": globs,
            "leaseId": lease_id,
            "ttlSec": ttl,
        }),
    })
}
