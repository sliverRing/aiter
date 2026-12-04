use std::collections::{BTreeSet, HashMap};
use std::sync::{OnceLock, RwLock};

use chrono::Utc;
use regex::Regex;

use crate::contracts::{
    ActiveAiSessionLocation, OmniCommandBlock, OmniPaneMirrorInput, OmniPaneMode,
    OmniPaneReadResult, OmniPaneSnapshot, OmniWhoamiResponse, OmniWindowMirrorSyncRequest,
    OmniWindowSnapshot, OmniWorkspaceSnapshot, PaneStatus, SessionCliKind, SshEnvTag,
};
use crate::error::{AppError, ErrorCode};
use crate::services::history::redact::redact_secrets;
use crate::services::platform::normalize_path_key;
use crate::services::pty_command_blocks::filter_grep_with_context;
use crate::services::pty_service::{PtyManager, PtyRuntimeSnapshot};
use crate::services::ssh_service::SshHostService;

const MAX_SELECTED_TEXT_BYTES: usize = 32 * 1024;
const MAX_DIAGNOSTICS: usize = 200;
const SPAWNED_PANE_GRACE_MS: i64 = 5_000;

static PROMPT_SECRET_RE: OnceLock<Option<Regex>> = OnceLock::new();

#[derive(Default)]
struct MirrorState {
    windows: HashMap<String, OmniWindowMirrorSyncRequest>,
    pane_roles: HashMap<String, String>,
    human_inputs: HashMap<String, i64>,
    ai_spawned_panes: HashMap<String, HashMap<String, i64>>,
    last_ai_send_cursors: HashMap<String, (u64, i64)>,
}

#[derive(Default)]
pub struct WorkspaceMirrorRegistry {
    inner: RwLock<MirrorState>,
}

fn truncate_utf8_bytes(input: &str, max_bytes: usize) -> String {
    if input.len() <= max_bytes {
        return input.to_string();
    }
    let mut end = max_bytes;
    while end > 0 && !input.is_char_boundary(end) {
        end -= 1;
    }
    input[..end].to_string()
}

fn redact_pane_line(line: &str) -> String {
    let mut out = redact_secrets(line);
    let prompt_re = PROMPT_SECRET_RE.get_or_init(|| {
        Regex::new(r"(?i)(?:password|passphrase|passcode|pin)(?:\s+for\s+[^:]+)?\s*:\s*\S+").ok()
    });
    if let Some(re) = prompt_re.as_ref() {
        out = re
            .replace_all(&out, |caps: &regex::Captures<'_>| {
                let matched = caps.get(0).map_or("", |m| m.as_str());
                matched.find(':').map_or_else(
                    || "[REDACTED]".to_string(),
                    |colon| format!("{}: [REDACTED]", &matched[..colon]),
                )
            })
            .into_owned();
    }
    out
}

fn merge_ports(mirror_ports: &[u16], runtime_ports: &[u16]) -> Vec<u16> {
    let mut merged = BTreeSet::new();
    for &p in mirror_ports {
        merged.insert(p);
    }
    for &p in runtime_ports {
        merged.insert(p);
    }
    merged.into_iter().collect()
}

fn synthesize_pane_snapshot(
    pane: crate::contracts::OmniPaneMirrorInput,
    pty_manager: &dyn PtyManager,
    ssh_env_map: &HashMap<String, SshEnvTag>,
    pane_roles: &HashMap<String, String>,
    human_inputs: &HashMap<String, i64>,
) -> OmniPaneSnapshot {
    let runtime: Option<PtyRuntimeSnapshot> = pane
        .pty_id
        .as_deref()
        .and_then(|id| pty_manager.inspect_runtime(id));
    let merged_ports = runtime.as_ref().map_or_else(
        || merge_ports(&pane.active_ports, &[]),
        |rt| merge_ports(&pane.active_ports, &rt.detected_ports),
    );
    let live_cwd = runtime
        .as_ref()
        .and_then(|rt| rt.live_cwd.clone())
        .or(pane.live_cwd);
    let auth_ssh_tag = pane
        .ssh_host_id
        .as_deref()
        .and_then(|id| ssh_env_map.get(id).copied());
    let is_prod_locked =
        pane.ssh_env_tag == Some(SshEnvTag::Prod) || auth_ssh_tag == Some(SshEnvTag::Prod);
    let human_ts = match (
        pane.human_last_input_at_ms,
        human_inputs.get(&pane.pane_id).copied(),
    ) {
        (Some(a), Some(b)) => Some(a.max(b)),
        (a, b) => a.or(b),
    };

    let status = runtime.as_ref().map_or(pane.status, |rt| {
        if rt.status != crate::contracts::PaneStatus::Exited
            && matches!(
                pane.status,
                crate::contracts::PaneStatus::Attention | crate::contracts::PaneStatus::Waiting
            )
        {
            pane.status
        } else {
            rt.status
        }
    });

    OmniPaneSnapshot {
        pane_id: pane.pane_id.clone(),
        tab_id: pane.tab_id,
        mode: pane.mode,
        pty_id: pane.pty_id,
        title: pane.title,
        preset_id: pane.preset_id,
        ai_session_id: pane.ai_session_id,
        status,
        live_cwd,
        worktree_root: pane.worktree_root,
        worktree_branch: pane.worktree_branch,
        ssh_host_id: pane.ssh_host_id,
        ssh_env_tag: auth_ssh_tag.or(pane.ssh_env_tag),
        docker_container_id: pane.docker_container_id,
        active_ports: merged_ports,
        exit_code: pane.exit_code,
        unread_attention: pane.unread_attention,
        attention_kind: pane.attention_kind,
        human_last_input_at_ms: human_ts,
        human_locked: pane.human_locked,
        pid: runtime.as_ref().and_then(|rt| rt.pid),
        last_command_exit_code: runtime.as_ref().and_then(|rt| rt.last_command_exit_code),
        buffer_cursor: runtime.as_ref().map_or(0, |rt| rt.buffer_cursor),
        is_prod_locked,
        role: pane_roles.get(&pane.pane_id).cloned(),
    }
}

impl WorkspaceMirrorRegistry {
    pub fn sync_window(&self, mut req: OmniWindowMirrorSyncRequest) -> Vec<String> {
        if let Some(selected) = req.glass.selected_text.take() {
            req.glass.selected_text = Some(truncate_utf8_bytes(&selected, MAX_SELECTED_TEXT_BYTES));
        }
        if req.glass.diagnostics.len() > MAX_DIAGNOSTICS {
            req.glass.diagnostics.truncate(MAX_DIAGNOSTICS);
        }

        let Ok(mut guard) = self.inner.write() else {
            return Vec::new();
        };
        let now_ms = Utc::now().timestamp_millis();
        let present_ids: BTreeSet<String> = req.panes.iter().map(|p| p.pane_id.clone()).collect();
        let removed_pane_ids: Vec<String> =
            guard.windows.get(&req.window_label).map_or_default(|prev| {
                prev.panes
                    .iter()
                    .filter(|p| !present_ids.contains(&p.pane_id))
                    .map(|p| p.pane_id.clone())
                    .collect()
            });
        for pid in &removed_pane_ids {
            guard.pane_roles.remove(pid);
            guard.human_inputs.remove(pid);
            guard.last_ai_send_cursors.remove(pid);
        }
        for pane in &req.panes {
            if let Some(ts) = pane.human_last_input_at_ms {
                let entry = guard.human_inputs.entry(pane.pane_id.clone()).or_insert(ts);
                if ts > *entry {
                    *entry = ts;
                }
            }
        }
        if let Some(spawned) = guard.ai_spawned_panes.get_mut(&req.window_label) {
            spawned.retain(|pane_id, ts| {
                present_ids.contains(pane_id) || now_ms.saturating_sub(*ts) <= SPAWNED_PANE_GRACE_MS
            });
            if spawned.is_empty() {
                guard.ai_spawned_panes.remove(&req.window_label);
            }
        }
        guard.windows.insert(req.window_label.clone(), req);
        removed_pane_ids
    }

    pub fn remove_window(&self, window_label: &str) {
        let Ok(mut guard) = self.inner.write() else {
            return;
        };
        guard.ai_spawned_panes.remove(window_label);
        if let Some(removed) = guard.windows.remove(window_label) {
            for pane in removed.panes {
                guard.pane_roles.remove(&pane.pane_id);
                guard.human_inputs.remove(&pane.pane_id);
                guard.last_ai_send_cursors.remove(&pane.pane_id);
            }
        }
    }

    pub fn register_ai_spawned_pane(&self, window_label: &str, pane_id: &str) {
        let Ok(mut guard) = self.inner.write() else {
            return;
        };
        guard
            .ai_spawned_panes
            .entry(window_label.to_string())
            .or_default()
            .insert(pane_id.to_string(), Utc::now().timestamp_millis());
    }

    pub fn unregister_ai_spawned_pane(&self, window_label: &str, pane_id: &str) {
        let Ok(mut guard) = self.inner.write() else {
            return;
        };
        if let Some(map) = guard.ai_spawned_panes.get_mut(window_label) {
            map.remove(pane_id);
            if map.is_empty() {
                guard.ai_spawned_panes.remove(window_label);
            }
        }
        guard.last_ai_send_cursors.remove(pane_id);
    }

    pub fn record_ai_send_cursor(&self, pane_id: &str, cursor: u64, now_ms: i64) {
        if let Ok(mut guard) = self.inner.write() {
            guard
                .last_ai_send_cursors
                .insert(pane_id.to_string(), (cursor, now_ms));
        }
    }

    #[must_use]
    pub fn recent_ai_send_cursor(
        &self,
        pane_id: &str,
        now_ms: i64,
        max_age_ms: i64,
    ) -> Option<u64> {
        let guard = self.inner.read().ok()?;
        let (cursor, ts) = guard.last_ai_send_cursors.get(pane_id).copied()?;
        (now_ms.saturating_sub(ts) <= max_age_ms).then_some(cursor)
    }

    #[must_use]
    pub fn count_ai_spawned_panes(&self, window_label: &str) -> usize {
        let Ok(guard) = self.inner.read() else {
            return 0;
        };
        guard
            .ai_spawned_panes
            .get(window_label)
            .map_or(0, HashMap::len)
    }

    pub fn try_reserve_ai_spawned_pane(
        &self,
        window_label: &str,
        pane_id: &str,
        max: usize,
    ) -> bool {
        let Ok(mut guard) = self.inner.write() else {
            return false;
        };
        let entry = guard
            .ai_spawned_panes
            .entry(window_label.to_string())
            .or_default();
        if entry.len() >= max && !entry.contains_key(pane_id) {
            return false;
        }
        entry.insert(pane_id.to_string(), Utc::now().timestamp_millis());
        true
    }

    #[must_use]
    pub fn is_ai_spawned_pane(&self, window_label: &str, pane_id: &str) -> bool {
        let Ok(guard) = self.inner.read() else {
            return false;
        };
        guard
            .ai_spawned_panes
            .get(window_label)
            .is_some_and(|map| map.contains_key(pane_id))
    }

    #[must_use]
    pub fn find_pane_owner(&self, pane_id: &str) -> Option<(String, OmniPaneMirrorInput)> {
        let guard = self.inner.read().ok()?;
        for (lbl, win) in &guard.windows {
            if let Some(pane) = win.panes.iter().find(|p| p.pane_id == pane_id) {
                return Some((lbl.clone(), pane.clone()));
            }
        }
        None
    }

    pub fn set_pane_role(&self, pane_id: &str, role: Option<String>) {
        let Ok(mut guard) = self.inner.write() else {
            return;
        };
        match role.map(|r| r.trim().to_string()).filter(|r| !r.is_empty()) {
            Some(clean) => {
                guard.pane_roles.insert(pane_id.to_string(), clean);
            }
            None => {
                guard.pane_roles.remove(pane_id);
            }
        }
    }

    #[must_use]
    pub fn is_human_active_in_pane(&self, pane_id: &str, now_ms: i64, window_ms: i64) -> bool {
        let Ok(guard) = self.inner.read() else {
            return false;
        };
        let locked = guard
            .windows
            .values()
            .flat_map(|w| w.panes.iter())
            .any(|p| p.pane_id == pane_id && p.human_locked);
        if locked {
            return true;
        }
        let Some(&last_ts) = guard.human_inputs.get(pane_id) else {
            return false;
        };
        now_ms.saturating_sub(last_ts) <= window_ms && last_ts.saturating_sub(now_ms) <= 5_000
    }

    #[must_use]
    pub fn latest_window_human_input_ms(&self, window_label: &str) -> Option<i64> {
        let guard = self.inner.read().ok()?;
        let win = guard.windows.get(window_label)?;
        win.panes
            .iter()
            .filter_map(|p| {
                let mirror_ts = p.human_last_input_at_ms;
                let map_ts = guard.human_inputs.get(&p.pane_id).copied();
                match (mirror_ts, map_ts) {
                    (Some(a), Some(b)) => Some(a.max(b)),
                    (a, b) => a.or(b),
                }
            })
            .max()
    }

    #[must_use]
    pub fn build_workspace_snapshot(
        &self,
        pty_manager: &dyn PtyManager,
        ssh_service: Option<&SshHostService>,
        window_filter: Option<&str>,
        include_all_windows: bool,
    ) -> OmniWorkspaceSnapshot {
        let (mirrors, pane_roles, human_inputs) = {
            let Ok(guard) = self.inner.read() else {
                return OmniWorkspaceSnapshot {
                    generated_at_ms: Utc::now().timestamp_millis(),
                    focused_window_label: None,
                    windows: Vec::new(),
                };
            };
            (
                guard.windows.values().cloned().collect::<Vec<_>>(),
                guard.pane_roles.clone(),
                guard.human_inputs.clone(),
            )
        };

        let filter_label = window_filter.map(str::trim).filter(|s| !s.is_empty());
        let mut selected_mirrors: Vec<OmniWindowMirrorSyncRequest> = if let Some(lbl) = filter_label
        {
            mirrors
                .into_iter()
                .filter(|w| w.window_label == lbl)
                .collect()
        } else if !include_all_windows {
            let focused = mirrors
                .iter()
                .find(|w| w.window_focused)
                .or_else(|| mirrors.first())
                .cloned();
            focused.into_iter().collect()
        } else {
            mirrors
        };
        selected_mirrors.sort_by(|a, b| a.window_label.cmp(&b.window_label));

        let needs_ssh_lookup = selected_mirrors
            .iter()
            .flat_map(|w| w.panes.iter())
            .any(|p| p.ssh_host_id.is_some());
        let ssh_env_map: HashMap<String, SshEnvTag> = if needs_ssh_lookup {
            ssh_service
                .and_then(|svc| svc.list_hosts().ok())
                .unwrap_or_default()
                .into_iter()
                .filter_map(|h| h.env_tag.map(|tag| (h.id, tag)))
                .collect()
        } else {
            HashMap::new()
        };

        let focused_window_label = selected_mirrors
            .iter()
            .find(|w| w.window_focused)
            .map(|w| w.window_label.clone());

        let windows = selected_mirrors
            .into_iter()
            .map(|win| {
                let panes = win
                    .panes
                    .into_iter()
                    .map(|pane| {
                        synthesize_pane_snapshot(
                            pane,
                            pty_manager,
                            &ssh_env_map,
                            &pane_roles,
                            &human_inputs,
                        )
                    })
                    .collect();

                OmniWindowSnapshot {
                    window_label: win.window_label,
                    workspace_kind: win.workspace_kind,
                    project_root: win.project_root,
                    window_focused: win.window_focused,
                    sidebar_view: win.sidebar_view,
                    sidebar_collapsed: win.sidebar_collapsed,
                    active_tab_id: win.active_tab_id,
                    tabs: win.tabs,
                    panes,
                    glass: win.glass,
                    synced_at_ms: win.synced_at_ms,
                }
            })
            .collect();

        OmniWorkspaceSnapshot {
            generated_at_ms: Utc::now().timestamp_millis(),
            focused_window_label,
            windows,
        }
    }

    #[must_use]
    pub fn resolve_whoami(
        &self,
        pty_manager: &dyn PtyManager,
        caller_window: Option<&str>,
        caller_pane_id: Option<&str>,
        fallback_cwd: Option<&str>,
    ) -> Option<OmniWhoamiResponse> {
        self.resolve_whoami_with_pids(
            pty_manager,
            caller_window,
            caller_pane_id,
            fallback_cwd,
            &[],
        )
    }

    #[must_use]
    pub fn resolve_whoami_with_pids(
        &self,
        pty_manager: &dyn PtyManager,
        caller_window: Option<&str>,
        caller_pane_id: Option<&str>,
        fallback_cwd: Option<&str>,
        caller_pids: &[u32],
    ) -> Option<OmniWhoamiResponse> {
        let snapshot = self.build_workspace_snapshot(pty_manager, None, None, true);
        let win_filter = caller_window.map(str::trim).filter(|s| !s.is_empty());

        if let Some(pane_id) = caller_pane_id.map(str::trim).filter(|s| !s.is_empty()) {
            for win in &snapshot.windows {
                if win_filter.is_some_and(|w| w != win.window_label) {
                    continue;
                }
                if let Some(pane) = win.panes.iter().find(|p| p.pane_id == pane_id) {
                    return Some(to_whoami_response(win, pane));
                }
            }
        }

        for &pid in caller_pids {
            for win in &snapshot.windows {
                if win_filter.is_some_and(|w| w != win.window_label) {
                    continue;
                }
                if let Some(pane) = win.panes.iter().find(|p| p.pid == Some(pid)) {
                    return Some(to_whoami_response(win, pane));
                }
            }
        }

        let target_cwd = fallback_cwd
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(normalize_path_key)?;

        let mut exact_fallback: Option<(&OmniWindowSnapshot, &OmniPaneSnapshot)> = None;
        for win in &snapshot.windows {
            let focused_id = win
                .active_tab_id
                .as_deref()
                .and_then(|tid| win.tabs.iter().find(|t| t.id == tid))
                .map(|t| t.focused_pane_id.as_str());
            for pane in &win.panes {
                let Some(cwd) = pane.live_cwd.as_deref() else {
                    continue;
                };
                if normalize_path_key(cwd) != target_cwd {
                    continue;
                }
                let is_non_shell = pane.preset_id.as_deref().is_some_and(|id| id != "shell");
                if focused_id == Some(pane.pane_id.as_str()) && is_non_shell {
                    return Some(to_whoami_response(win, pane));
                }
                if exact_fallback.is_none() || is_non_shell {
                    exact_fallback = Some((win, pane));
                }
            }
        }
        if let Some((win, pane)) = exact_fallback {
            return Some(to_whoami_response(win, pane));
        }

        for win in &snapshot.windows {
            let Some(root) = win.project_root.as_deref() else {
                continue;
            };
            let root_key = normalize_path_key(root);
            let matches_root = target_cwd == root_key
                || target_cwd
                    .strip_prefix(&root_key)
                    .is_some_and(|rest| rest.starts_with('/'));
            if !matches_root {
                continue;
            }
            let focused_id = win
                .active_tab_id
                .as_deref()
                .and_then(|tid| win.tabs.iter().find(|t| t.id == tid))
                .map(|t| t.focused_pane_id.as_str());
            let pane = focused_id
                .and_then(|fid| win.panes.iter().find(|p| p.pane_id == fid))
                .or_else(|| win.panes.first());
            if let Some(pane) = pane {
                return Some(to_whoami_response(win, pane));
            }
        }

        None
    }

    pub fn read_pane_buffer(
        &self,
        pty_manager: &dyn PtyManager,
        pane_id: &str,
        tail_lines: usize,
        since_cursor: Option<u64>,
        grep: Option<&str>,
    ) -> Result<OmniPaneReadResult, AppError> {
        self.read_pane_buffer_with_query(
            pty_manager,
            pane_id,
            &PaneReadQuery {
                tail_lines,
                since_cursor,
                grep,
                context_lines: 0,
                last_command: false,
                recent_commands: 0,
            },
        )
    }

    pub fn read_pane_buffer_with_query(
        &self,
        pty_manager: &dyn PtyManager,
        pane_id: &str,
        query: &PaneReadQuery<'_>,
    ) -> Result<OmniPaneReadResult, AppError> {
        let pty_id = {
            let guard = self
                .inner
                .read()
                .map_err(|_| AppError::new(ErrorCode::InternalError, "Mirror lock poisoned"))?;
            guard
                .windows
                .values()
                .flat_map(|w| w.panes.iter())
                .find(|p| p.pane_id == pane_id)
                .and_then(|p| p.pty_id.clone())
        }
        .ok_or_else(|| {
            AppError::new(
                ErrorCode::PtyNotFound,
                format!("No active PTY attached to pane {pane_id}"),
            )
        })?;

        let recent_commands: Vec<OmniCommandBlock> = if query.recent_commands > 0 {
            pty_manager
                .recent_commands(&pty_id, query.recent_commands)?
                .into_iter()
                .map(redact_command_block)
                .collect()
        } else {
            Vec::new()
        };

        if query.last_command {
            if let Some(cmd_slice) = pty_manager.read_last_command(&pty_id, query.tail_lines)? {
                let redacted: Vec<String> = cmd_slice
                    .lines
                    .into_iter()
                    .map(|line| redact_pane_line(&line))
                    .collect();
                let lines = filter_grep_with_context(redacted, query.grep, query.context_lines);
                return Ok(OmniPaneReadResult {
                    pane_id: pane_id.to_string(),
                    pty_id: cmd_slice.pty_id,
                    lines,
                    next_cursor: cmd_slice.next_cursor,
                    truncated: cmd_slice.truncated,
                    total_buffered: cmd_slice.total_buffered,
                    command: Some(redact_command_block(cmd_slice.command)),
                    recent_commands,
                });
            }
        }

        let slice = pty_manager.read_lines_since(&pty_id, query.tail_lines, query.since_cursor)?;
        let redacted: Vec<String> = slice
            .lines
            .into_iter()
            .map(|line| redact_pane_line(&line))
            .collect();
        let lines = filter_grep_with_context(redacted, query.grep, query.context_lines);

        Ok(OmniPaneReadResult {
            pane_id: pane_id.to_string(),
            pty_id: slice.pty_id,
            lines,
            next_cursor: slice.next_cursor,
            truncated: slice.truncated,
            total_buffered: slice.total_buffered,
            command: None,
            recent_commands,
        })
    }

    #[must_use]
    pub fn list_active_ai_sessions(
        &self,
        pty_manager: &dyn PtyManager,
    ) -> Vec<ActiveAiSessionLocation> {
        let Ok(guard) = self.inner.read() else {
            return Vec::new();
        };
        let mut out = Vec::new();
        for (window_label, win) in &guard.windows {
            for pane in &win.panes {
                let Some(sid) = pane
                    .ai_session_id
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                else {
                    continue;
                };
                let running = match pane.mode {
                    OmniPaneMode::Terminal => {
                        let Some(pty_id) = pane.pty_id.as_deref() else {
                            continue;
                        };
                        let live = pty_manager
                            .inspect_runtime(pty_id)
                            .map_or(pane.status != PaneStatus::Exited, |rt| {
                                rt.status != PaneStatus::Exited
                            });
                        if !live {
                            continue;
                        }
                        true
                    }
                    OmniPaneMode::ResumeSkeleton => false,
                    OmniPaneMode::Launcher | OmniPaneMode::Workbench => continue,
                };
                out.push(ActiveAiSessionLocation {
                    cli_type: preset_id_to_cli_kind(pane.preset_id.as_deref()),
                    session_id: sid.to_string(),
                    window_label: window_label.clone(),
                    tab_id: pane.tab_id.clone(),
                    pane_id: pane.pane_id.clone(),
                    running,
                });
            }
        }
        out
    }

    #[must_use]
    pub fn find_active_ai_session(
        &self,
        pty_manager: &dyn PtyManager,
        cli_type: SessionCliKind,
        session_id: &str,
    ) -> Option<ActiveAiSessionLocation> {
        let needle = session_id.trim();
        if needle.is_empty() {
            return None;
        }
        self.list_active_ai_sessions(pty_manager)
            .into_iter()
            .find(|loc| {
                loc.session_id == needle && loc.cli_type.is_none_or(|kind| kind == cli_type)
            })
    }
}

fn preset_id_to_cli_kind(preset_id: Option<&str>) -> Option<SessionCliKind> {
    match preset_id?.trim().to_ascii_lowercase().as_str() {
        "claude" => Some(SessionCliKind::Claude),
        "codex" => Some(SessionCliKind::Codex),
        "antigravity" | "agy" => Some(SessionCliKind::Antigravity),
        "opencode" => Some(SessionCliKind::Opencode),
        _ => None,
    }
}

#[derive(Debug, Clone, Copy, Default)]
pub struct PaneReadQuery<'a> {
    pub tail_lines: usize,
    pub since_cursor: Option<u64>,
    pub grep: Option<&'a str>,
    pub context_lines: usize,
    pub last_command: bool,
    pub recent_commands: usize,
}

fn redact_command_block(mut block: OmniCommandBlock) -> OmniCommandBlock {
    block.cmdline = block.cmdline.map(|c| redact_pane_line(&c));
    block
}

fn to_whoami_response(win: &OmniWindowSnapshot, pane: &OmniPaneSnapshot) -> OmniWhoamiResponse {
    OmniWhoamiResponse {
        window_label: win.window_label.clone(),
        workspace_kind: win.workspace_kind,
        project_root: win.project_root.clone(),
        tab_id: Some(pane.tab_id.clone()),
        pane_id: pane.pane_id.clone(),
        pty_id: pane.pty_id.clone(),
        preset_id: pane.preset_id.clone(),
        live_cwd: pane.live_cwd.clone(),
        worktree_branch: pane.worktree_branch.clone(),
        role: pane.role.clone(),
        held_leases: Vec::new(),
        available_presets: Vec::new(),
    }
}

#[cfg(test)]
#[path = "mirror_tests.rs"]
mod tests;
