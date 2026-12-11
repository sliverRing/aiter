use std::collections::BTreeSet;
use std::time::Duration;

use serde_json::Value;
use uuid::Uuid;

use crate::contracts::{
    OmniContextInspectResult, OmniListPresetsResult, OmniLspQueryEvent, OmniLspQueryKind,
    OmniLspQueryResult,
};
use crate::services::git_service;

use super::dispatcher::{
    non_empty_arg, opt_bool_default, require_non_empty_arg, to_json_value, OmniDispatcher,
    OmniHostBridge, OmniRequestMeta,
};

const MAX_GIT_PATHS: usize = 200;
const MAX_LSP_QUERY_PATHS: usize = 25;
const DEFAULT_LSP_CHANGED_LIMIT: usize = 10;
const DEFAULT_LSP_TIMEOUT_SECS: u64 = 12;
const MIN_LSP_TIMEOUT_SECS: u64 = 3;
const MAX_LSP_TIMEOUT_SECS: u64 = 30;

fn parse_paths_arg(params: &Value, key: &str, limit: usize) -> Vec<String> {
    let Some(arr) = params.get(key).and_then(Value::as_array) else {
        return Vec::new();
    };
    let mut seen = BTreeSet::new();
    let mut out = Vec::new();
    for item in arr {
        let Some(raw) = item.as_str().map(str::trim).filter(|s| !s.is_empty()) else {
            continue;
        };
        let clean = raw.replace('\\', "/");
        if seen.insert(clean.clone()) {
            out.push(clean);
            if out.len() >= limit {
                break;
            }
        }
    }
    out
}

fn parse_lsp_timeout_secs(params: &Value) -> u64 {
    params
        .get("timeoutSec")
        .and_then(Value::as_u64)
        .map_or(DEFAULT_LSP_TIMEOUT_SECS, |s| {
            s.clamp(MIN_LSP_TIMEOUT_SECS, MAX_LSP_TIMEOUT_SECS)
        })
}

fn parse_positive_u32(params: &Value, key: &str) -> Result<u32, String> {
    let val = params
        .get(key)
        .and_then(Value::as_u64)
        .and_then(|v| u32::try_from(v).ok())
        .filter(|v| *v >= 1)
        .ok_or_else(|| format!("INVALID_INPUT: `{key}` (>= 1) is required"))?;
    Ok(val)
}

pub(super) struct HeadlessLspRequest<'a> {
    pub(super) window_label: &'a str,
    pub(super) project_root: &'a str,
    pub(super) kind: OmniLspQueryKind,
    pub(super) paths: Vec<String>,
    pub(super) path: Option<String>,
    pub(super) line: Option<u32>,
    pub(super) column: Option<u32>,
    pub(super) start_if_stopped: bool,
    pub(super) timeout_secs: u64,
}

impl OmniDispatcher {
    pub(super) fn handle_list_presets(
        host: &dyn OmniHostBridge,
        params: &Value,
    ) -> Result<Value, String> {
        let installed_only = opt_bool_default(params, "installedOnly", false);
        let enabled_only = opt_bool_default(params, "enabledOnly", true);
        let mut presets = host.list_presets();
        presets.retain(|p| (!enabled_only || p.enabled) && (!installed_only || p.installed));
        to_json_value(&OmniListPresetsResult { presets })
    }

    pub(super) fn handle_shared_context(
        &self,
        host: &dyn OmniHostBridge,
        params: &Value,
        meta: &OmniRequestMeta,
    ) -> Result<Value, String> {
        let action = non_empty_arg(params, "action").unwrap_or_else(|| "list".to_string());
        let window_label = self.resolve_target_window(
            host,
            non_empty_arg(params, "windowLabel").as_deref(),
            meta,
        )?;
        self.ensure_same_window(
            host,
            &window_label,
            meta,
            meta.caller_pane_id.as_deref(),
            "Accessing shared context",
        )?;
        match action.as_str() {
            "list" => {
                let prefix = non_empty_arg(params, "prefix");
                let res = self
                    .bus
                    .shared_context_list(&window_label, prefix.as_deref())?;
                to_json_value(&res)
            }
            "get" => {
                let key = require_non_empty_arg(params, "key")?;
                let res = self.bus.shared_context_get(&window_label, &key)?;
                to_json_value(&res)
            }
            "set" => {
                let key = require_non_empty_arg(params, "key")?;
                let value = params
                    .get("value")
                    .and_then(Value::as_str)
                    .ok_or_else(|| "INVALID_INPUT: `value` string is required".to_string())?
                    .to_string();
                let ttl_secs = params.get("ttlSec").and_then(Value::as_u64);
                let caller = if meta.is_external_token {
                    None
                } else {
                    self.mirror.resolve_whoami_with_pids(
                        self.pty_manager.as_ref(),
                        meta.caller_window.as_deref(),
                        meta.caller_pane_id.as_deref(),
                        meta.caller_cwd.as_deref(),
                        &meta.caller_pids,
                    )
                };
                let (pane_id, role) =
                    caller.map_or_else(|| ("external".to_string(), None), |c| (c.pane_id, c.role));
                let res = self.bus.shared_context_set(
                    &window_label,
                    &key,
                    value,
                    &pane_id,
                    role,
                    ttl_secs,
                )?;
                to_json_value(&res)
            }
            "delete" => {
                let key = require_non_empty_arg(params, "key")?;
                let res = self.bus.shared_context_delete(&window_label, &key)?;
                to_json_value(&res)
            }
            other => Err(format!(
                "INVALID_INPUT: Unsupported shared context action `{other}`"
            )),
        }
    }

    pub(super) fn query_window_lsp(
        &self,
        host: &dyn OmniHostBridge,
        req: HeadlessLspRequest<'_>,
        meta: &OmniRequestMeta,
    ) -> Result<OmniLspQueryResult, String> {
        let _wait_guard = self.acquire_blocking_wait()?;
        let cancel_guard = self.register_request_cancel(meta.mcp_request_id.as_deref());
        if cancel_guard
            .flag()
            .load(std::sync::atomic::Ordering::Acquire)
        {
            return Err("CANCELLED: Request cancelled by caller".to_string());
        }
        let timeout = Duration::from_secs(req.timeout_secs);
        let timeout_ms = u32::try_from(timeout.as_millis()).unwrap_or(30_000);
        let request_id = format!("lsp-{}", &Uuid::new_v4().simple().to_string()[..12]);
        let rx = self
            .dialogue
            .register_lsp_query(&request_id, req.window_label)
            .map_err(|e| format!("{:?}: {}", e.code, e.message))?;
        if let Some(ref ext) = meta.mcp_request_id {
            self.dialogue.bind_external_id(ext, &request_id);
        }

        let event = OmniLspQueryEvent {
            request_id: request_id.clone(),
            window_label: req.window_label.to_string(),
            project_root: req.project_root.to_string(),
            kind: req.kind,
            paths: req.paths,
            path: req.path,
            line: req.line,
            column: req.column,
            start_if_stopped: req.start_if_stopped,
            timeout_ms,
        };
        if let Err(err) = host.emit_omni_lsp_query(req.window_label, event) {
            self.dialogue.finish_lsp_query_timeout(&request_id);
            return Err(err);
        }

        let res = if let Ok(reply) = rx.recv_timeout(timeout) {
            reply
        } else {
            self.dialogue.finish_lsp_query_timeout(&request_id);
            OmniLspQueryResult {
                request_id,
                timed_out: true,
                ..Default::default()
            }
        };
        Ok(res)
    }

    pub(super) fn handle_lsp_inspect(
        &self,
        host: &dyn OmniHostBridge,
        params: &Value,
        meta: &OmniRequestMeta,
    ) -> Result<Value, String> {
        let action = non_empty_arg(params, "action").unwrap_or_else(|| "diagnostics".to_string());
        let target_label = self.resolve_target_window(
            host,
            non_empty_arg(params, "windowLabel").as_deref(),
            meta,
        )?;
        self.ensure_same_window(
            host,
            &target_label,
            meta,
            non_empty_arg(params, "paneId")
                .as_deref()
                .or(meta.caller_pane_id.as_deref()),
            "inspect context",
        )?;
        self.ensure_same_window(
            host,
            &target_label,
            meta,
            None,
            "Inspecting LSP diagnostics",
        )?;
        let project_root = self.resolve_window_project_root_or_err(host, &target_label)?;
        let start_if_stopped = opt_bool_default(params, "startIfStopped", true);
        let timeout_secs = parse_lsp_timeout_secs(params);

        let result = match action.as_str() {
            "diagnostics" => {
                let mut paths = parse_paths_arg(params, "paths", MAX_LSP_QUERY_PATHS);
                if paths.is_empty() {
                    if let Some(single) = non_empty_arg(params, "path") {
                        paths.push(single.replace('\\', "/"));
                    }
                }
                if paths.is_empty() {
                    let env_map = &self.env_service.get_or_probe().env_map;
                    if let Ok(git) = git_service::get_status_with_env(&project_root, Some(env_map))
                    {
                        let mut changed: Vec<String> = git.entries.keys().cloned().collect();
                        changed.sort();
                        changed.truncate(DEFAULT_LSP_CHANGED_LIMIT);
                        paths = changed;
                    }
                }
                if paths.is_empty() {
                    return Err(
                        "INVALID_INPUT: `paths` is required when workspace has no changed files"
                            .to_string(),
                    );
                }
                self.query_window_lsp(
                    host,
                    HeadlessLspRequest {
                        window_label: &target_label,
                        project_root: &project_root,
                        kind: OmniLspQueryKind::Diagnostics,
                        paths,
                        path: None,
                        line: None,
                        column: None,
                        start_if_stopped,
                        timeout_secs,
                    },
                    meta,
                )?
            }
            "definition" | "references" => {
                let rel_path = require_non_empty_arg(params, "path")?.replace('\\', "/");
                let line = parse_positive_u32(params, "line")?;
                let column = parse_positive_u32(params, "column")?;
                let kind = if action == "definition" {
                    OmniLspQueryKind::Definition
                } else {
                    OmniLspQueryKind::References
                };
                self.query_window_lsp(
                    host,
                    HeadlessLspRequest {
                        window_label: &target_label,
                        project_root: &project_root,
                        kind,
                        paths: Vec::new(),
                        path: Some(rel_path),
                        line: Some(line),
                        column: Some(column),
                        start_if_stopped,
                        timeout_secs,
                    },
                    meta,
                )?
            }
            other => {
                return Err(format!("INVALID_INPUT: Unsupported LSP action `{other}`"));
            }
        };

        if let Some(ref err_msg) = result.error {
            if result.diagnostics.is_empty() && result.locations.is_empty() {
                return Err(format!("LSP_ERROR: {err_msg}"));
            }
        }
        to_json_value(&result)
    }

    fn collect_context_git_status(
        &self,
        project_root: Option<&str>,
        include_git: bool,
    ) -> ContextGitStatus {
        if !include_git {
            return ContextGitStatus::default();
        }
        let Some(root) = project_root else {
            return ContextGitStatus {
                is_repo: Some(false),
                reason: Some("no_project_root: Current window has no local project root".into()),
                ..Default::default()
            };
        };
        let env_map = &self.env_service.get_or_probe().env_map;
        match git_service::get_status_with_env(root, Some(env_map)) {
            Ok(git) if git.is_repo => {
                let mut paths: Vec<String> = git.entries.keys().cloned().collect();
                paths.sort();
                paths.truncate(MAX_GIT_PATHS);
                ContextGitStatus {
                    is_repo: Some(true),
                    reason: None,
                    branch: git.branch,
                    staged_count: Some(git.staged_entries.len()),
                    unstaged_count: Some(git.unstaged_entries.len()),
                    changed_paths: paths,
                }
            }
            Ok(_) => ContextGitStatus {
                is_repo: Some(false),
                reason: Some("not_a_git_repository: Project root is not a Git repository".into()),
                ..Default::default()
            },
            Err(err) => ContextGitStatus {
                reason: Some(format!("git_status_unavailable: {}", err.message)),
                ..Default::default()
            },
        }
    }

    pub(super) fn handle_context_inspect(
        &self,
        host: &dyn OmniHostBridge,
        params: &Value,
        meta: &OmniRequestMeta,
    ) -> Result<Value, String> {
        let target_label = self.resolve_target_window(
            host,
            non_empty_arg(params, "windowLabel").as_deref(),
            meta,
        )?;
        self.ensure_same_window(
            host,
            &target_label,
            meta,
            non_empty_arg(params, "paneId")
                .as_deref()
                .or(meta.caller_pane_id.as_deref()),
            "inspect context",
        )?;
        let include_diag = opt_bool_default(params, "includeDiagnostics", true);
        let include_git = opt_bool_default(params, "includeGit", true);
        let explicit_paths = parse_paths_arg(params, "paths", MAX_LSP_QUERY_PATHS);
        let start_if_stopped = opt_bool_default(params, "startIfStopped", true);
        let lsp_timeout_secs = parse_lsp_timeout_secs(params);

        let snap = self.mirror.build_workspace_snapshot(
            self.pty_manager.as_ref(),
            None,
            Some(&target_label),
            false,
        );
        let win = snap.windows.into_iter().next();
        let project_root = win
            .as_ref()
            .and_then(|w| w.project_root.clone())
            .or_else(|| host.resolve_window_project_root(&target_label));
        let glass = win.map_or_default(|w| w.glass);

        let git_ctx = self.collect_context_git_status(project_root.as_deref(), include_git);

        let diagnostics = if !include_diag {
            Vec::new()
        } else if !explicit_paths.is_empty() {
            if let Some(ref root) = project_root {
                self.query_window_lsp(
                    host,
                    HeadlessLspRequest {
                        window_label: &target_label,
                        project_root: root,
                        kind: OmniLspQueryKind::Diagnostics,
                        paths: explicit_paths,
                        path: None,
                        line: None,
                        column: None,
                        start_if_stopped,
                        timeout_secs: lsp_timeout_secs,
                    },
                    meta,
                )
                .map_or(glass.diagnostics, |res| res.diagnostics)
            } else {
                glass.diagnostics
            }
        } else {
            glass.diagnostics
        };

        let result = OmniContextInspectResult {
            window_label: target_label,
            project_root,
            active_file: glass.active_file,
            selection: glass.selection,
            selected_text: glass.selected_text,
            diagnostics,
            git_is_repo: git_ctx.is_repo,
            git_status_reason: git_ctx.reason,
            git_branch: git_ctx.branch,
            git_staged_count: git_ctx.staged_count,
            git_unstaged_count: git_ctx.unstaged_count,
            git_changed_paths: git_ctx.changed_paths,
        };
        to_json_value(&result)
    }
}

#[derive(Default)]
struct ContextGitStatus {
    is_repo: Option<bool>,
    reason: Option<String>,
    branch: Option<String>,
    staged_count: Option<usize>,
    unstaged_count: Option<usize>,
    changed_paths: Vec<String>,
}
