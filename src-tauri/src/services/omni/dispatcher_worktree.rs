use std::collections::{BTreeSet, HashMap};
use std::time::Duration;

use serde_json::Value;

use crate::contracts::{
    OmniActionEvent, OmniPaneHydrateResult, OmniPaneMode, OmniWorktreeMergeCheckResult,
};
use crate::services::git_worktree_merge;
use crate::services::platform::normalize_path_key;

use super::dispatcher::{
    non_empty_arg, opt_bool_default, require_non_empty_arg, to_json_value, OmniDispatcher,
    OmniHostBridge, OmniRequestMeta,
};

const MAX_REVIEW_PATHS: usize = 50;

pub(super) struct ResolvedReviewSpec {
    pub(super) primary_path: String,
    pub(super) paths: Vec<String>,
    pub(super) scope_label: Option<String>,
    pub(super) worktree_root: Option<String>,
    pub(super) base_ref: Option<String>,
    pub(super) diff_mode: bool,
}

fn parse_non_empty_string_array(params: &Value, key: &str, max_items: usize) -> Vec<String> {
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
            if out.len() >= max_items {
                break;
            }
        }
    }
    out
}

impl OmniDispatcher {
    pub(super) fn resolve_window_project_root_or_err(
        &self,
        host: &dyn OmniHostBridge,
        window_label: &str,
    ) -> Result<String, String> {
        host.resolve_window_project_root(window_label)
            .or_else(|| {
                self.mirror
                    .build_workspace_snapshot(
                        self.pty_manager.as_ref(),
                        None,
                        Some(window_label),
                        false,
                    )
                    .windows
                    .into_iter()
                    .next()
                    .and_then(|w| w.project_root)
            })
            .filter(|p| !p.trim().is_empty())
            .ok_or_else(|| {
                "INVALID_INPUT: Operation requires an open local project workspace".to_string()
            })
    }

    pub(super) fn hydrate_skeleton_pane(
        &self,
        host: &dyn OmniHostBridge,
        window_label: &str,
        pane_id: &str,
        timeout: Duration,
    ) -> Result<(bool, Option<String>), String> {
        host.emit_omni_action(
            window_label,
            OmniActionEvent {
                kind: "pane_hydrate".to_string(),
                pane_id: Some(pane_id.to_string()),
                ..Default::default()
            },
        )?;
        Ok(self.wait_for_pane_ready(pane_id, true, timeout))
    }

    pub(super) fn handle_pane_hydrate(
        &self,
        host: &dyn OmniHostBridge,
        params: &Value,
        meta: &OmniRequestMeta,
    ) -> Result<Value, String> {
        let pane_id = require_non_empty_arg(params, "paneId")?;
        let (win, pane) = self
            .find_pane_snapshot(&pane_id)
            .ok_or_else(|| format!("PANE_NOT_FOUND: Pane `{pane_id}` does not exist"))?;
        self.ensure_same_window(
            host,
            &win.window_label,
            meta,
            Some(&pane_id),
            "Hydrating suspended pane",
        )?;

        if pane
            .pty_id
            .as_deref()
            .is_some_and(|id| !id.trim().is_empty())
        {
            return to_json_value(&OmniPaneHydrateResult {
                window_label: win.window_label,
                pane_id,
                pty_id: pane.pty_id,
                mode: pane.mode,
                ready: true,
                already_hydrated: true,
            });
        }
        if pane.mode != OmniPaneMode::ResumeSkeleton {
            return Err(format!(
                "PANE_NOT_HYDRATABLE: Pane `{pane_id}` is in `{:?}` mode without an active PTY",
                pane.mode
            ));
        }

        let wait_ready = opt_bool_default(params, "waitReady", true);
        let default_ms = self
            .spawn_ready_timeout
            .saturating_mul(3)
            .max(Duration::from_millis(10));
        let wait_timeout = if !wait_ready {
            Duration::ZERO
        } else if let Some(secs) = params.get("timeoutSec").and_then(Value::as_u64) {
            Duration::from_secs(secs.clamp(1, 60))
        } else {
            default_ms
        };

        let (ready, pty_id) =
            self.hydrate_skeleton_pane(host, &win.window_label, &pane_id, wait_timeout)?;
        let fresh_mode = self
            .find_pane_snapshot(&pane_id)
            .map_or(pane.mode, |(_, p)| p.mode);

        to_json_value(&OmniPaneHydrateResult {
            window_label: win.window_label,
            pane_id,
            pty_id,
            mode: fresh_mode,
            ready,
            already_hydrated: false,
        })
    }

    fn request_worktree_merge_l2(
        &self,
        host: &dyn OmniHostBridge,
        window_label: &str,
        check: &OmniWorktreeMergeCheckResult,
        remove_worktree: bool,
        external_id: Option<&str>,
    ) -> Result<(), String> {
        let (title, body) = if host.prefer_zh() {
            let clean_note = if remove_worktree {
                "并在合并成功后清理对应 Worktree 目录"
            } else {
                "保留对应 Worktree 目录"
            };
            (
                format!("合并 Worktree 分支 `{}`", check.source_branch),
                format!(
                    "确认将 `{}`（领先 {} 个提交，涉及 {} 个文件）合并入 `{}`，{clean_note}？",
                    check.source_branch,
                    check.ahead_count,
                    check.changed_files.len(),
                    check.base_branch
                ),
            )
        } else {
            let clean_note = if remove_worktree {
                "and remove the linked worktree afterwards"
            } else {
                "keeping the linked worktree intact"
            };
            (
                format!("Merge worktree branch `{}`", check.source_branch),
                format!(
                    "Merge `{}` ({} commit(s) ahead, {} file(s)) into `{}`, {clean_note}?",
                    check.source_branch,
                    check.ahead_count,
                    check.changed_files.len(),
                    check.base_branch
                ),
            )
        };
        self.request_l2_confirmation(
            host,
            window_label,
            &format!("l2:worktree_merge:{window_label}:{}", check.source_branch),
            None,
            &title,
            &body,
            external_id,
        )
    }

    fn list_window_worktrees(
        &self,
        window_label: &str,
        project_root: &str,
        base_branch: Option<&str>,
    ) -> Result<Value, String> {
        let env_map = &self.env_service.get_or_probe().env_map;
        let mut list = git_worktree_merge::inspect_worktrees_with_env(
            project_root,
            base_branch,
            Some(env_map),
        )
        .map_err(|e| format!("{:?}: {}", e.code, e.message))?;

        let snap = self.mirror.build_workspace_snapshot(
            self.pty_manager.as_ref(),
            None,
            Some(window_label),
            false,
        );
        let mut by_root: HashMap<String, Vec<String>> = HashMap::new();
        let mut by_branch: HashMap<String, Vec<String>> = HashMap::new();
        for pane in snap.windows.into_iter().flat_map(|w| w.panes.into_iter()) {
            if let Some(ref root) = pane.worktree_root {
                by_root
                    .entry(normalize_path_key(root))
                    .or_default()
                    .push(pane.pane_id.clone());
            }
            if let Some(ref br) = pane.worktree_branch {
                by_branch.entry(br.clone()).or_default().push(pane.pane_id);
            }
        }
        for wt in &mut list.worktrees {
            let mut ids = by_root
                .remove(&normalize_path_key(&wt.path))
                .unwrap_or_default();
            if ids.is_empty() {
                if let Some(ref br) = wt.branch {
                    if let Some(branch_ids) = by_branch.get(br) {
                        ids.clone_from(branch_ids);
                    }
                }
            }
            wt.pane_ids = ids;
        }
        to_json_value(&list)
    }

    fn merge_window_worktree(
        &self,
        host: &dyn OmniHostBridge,
        window_label: &str,
        project_root: &str,
        params: &Value,
        base_branch: Option<&str>,
        external_id: Option<&str>,
    ) -> Result<Value, String> {
        let branch = require_non_empty_arg(params, "branch")?;
        let remove_worktree = opt_bool_default(params, "removeWorktree", false);
        let env_map = &self.env_service.get_or_probe().env_map;
        let check = git_worktree_merge::check_worktree_merge_with_env(
            project_root,
            &branch,
            base_branch,
            Some(env_map),
        )
        .map_err(|e| format!("{:?}: {}", e.code, e.message))?;

        if check.base_dirty_count > 0 {
            return Err(format!(
                "DIRTY_WORKSPACE: Main repository has {} uncommitted change(s)",
                check.base_dirty_count
            ));
        }
        if check.worktree_dirty_count > 0 {
            return Err(format!(
                "DIRTY_WORKTREE: Worktree `{}` has {} uncommitted change(s)",
                check.source_branch, check.worktree_dirty_count
            ));
        }
        if check.has_conflicts {
            return Err(format!(
                "MERGE_CONFLICT: Cannot merge cleanly ({} conflicted file(s)): {}",
                check.conflict_files.len(),
                check.conflict_files.join(", ")
            ));
        }

        self.request_worktree_merge_l2(host, window_label, &check, remove_worktree, external_id)?;
        let merged = git_worktree_merge::merge_worktree_with_env(
            project_root,
            &branch,
            Some(&check.base_branch),
            remove_worktree,
            Some(env_map),
        )
        .map_err(|e| format!("{:?}: {}", e.code, e.message))?;
        to_json_value(&merged)
    }

    pub(super) fn handle_worktree_manage(
        &self,
        host: &dyn OmniHostBridge,
        params: &Value,
        meta: &OmniRequestMeta,
    ) -> Result<Value, String> {
        let action = non_empty_arg(params, "action").unwrap_or_else(|| "list".to_string());
        let target = self.resolve_target_window(
            host,
            non_empty_arg(params, "windowLabel").as_deref(),
            meta,
        )?;
        self.ensure_same_window(host, &target, meta, None, "Managing git worktrees")?;
        let project_root = self.resolve_window_project_root_or_err(host, &target)?;
        let base_branch = non_empty_arg(params, "baseBranch");

        match action.as_str() {
            "list" => self.list_window_worktrees(&target, &project_root, base_branch.as_deref()),
            "check_merge" => {
                let branch = require_non_empty_arg(params, "branch")?;
                let env_map = &self.env_service.get_or_probe().env_map;
                let check = git_worktree_merge::check_worktree_merge_with_env(
                    &project_root,
                    &branch,
                    base_branch.as_deref(),
                    Some(env_map),
                )
                .map_err(|e| format!("{:?}: {}", e.code, e.message))?;
                to_json_value(&check)
            }
            "merge" => self.merge_window_worktree(
                host,
                &target,
                &project_root,
                params,
                base_branch.as_deref(),
                meta.mcp_request_id.as_deref(),
            ),
            other => Err(format!(
                "INVALID_INPUT: Unsupported worktree action `{other}`"
            )),
        }
    }

    pub(super) fn resolve_review_targets(
        &self,
        host: &dyn OmniHostBridge,
        window_label: &str,
        params: &Value,
    ) -> Result<ResolvedReviewSpec, String> {
        let scope = non_empty_arg(params, "scope");
        let worktree_branch = non_empty_arg(params, "worktreeBranch");
        let base_ref = non_empty_arg(params, "baseRef");
        let explicit_path = non_empty_arg(params, "path");
        let mut paths = parse_non_empty_string_array(params, "paths", MAX_REVIEW_PATHS);
        let default_diff = base_ref.is_some() || worktree_branch.is_some() || scope.is_some();
        let diff_mode = opt_bool_default(params, "diffMode", default_diff);

        if let Some(ref single) = explicit_path {
            if !paths.contains(single) {
                paths.insert(0, single.clone());
            }
        }

        if let Some(ref branch) = worktree_branch {
            let root = self.resolve_window_project_root_or_err(host, window_label)?;
            let env_map = &self.env_service.get_or_probe().env_map;
            let wt_scope = git_worktree_merge::collect_review_scope_files_with_env(
                &root,
                Some(branch),
                base_ref.as_deref(),
                Some(env_map),
            )
            .map_err(|e| format!("{:?}: {}", e.code, e.message))?;
            if paths.is_empty() {
                paths = wt_scope.files;
            }
            let primary_path = paths.first().cloned().ok_or_else(|| {
                format!("INVALID_INPUT: No modified files found in worktree branch `{branch}`")
            })?;
            return Ok(ResolvedReviewSpec {
                primary_path,
                paths,
                scope_label: Some(format!("worktree:{branch}")),
                worktree_root: wt_scope.worktree_root,
                base_ref: wt_scope.base_ref,
                diff_mode: opt_bool_default(params, "diffMode", true),
            });
        }

        if scope.as_deref() == Some("uncommitted") {
            let root = self.resolve_window_project_root_or_err(host, window_label)?;
            let env_map = &self.env_service.get_or_probe().env_map;
            let dirty_scope = git_worktree_merge::collect_review_scope_files_with_env(
                &root,
                None,
                base_ref.as_deref(),
                Some(env_map),
            )
            .map_err(|e| format!("{:?}: {}", e.code, e.message))?;
            if paths.is_empty() {
                paths = dirty_scope.files;
            }
            let primary_path = paths.first().cloned().ok_or_else(|| {
                "INVALID_INPUT: No uncommitted workspace changes found for review".to_string()
            })?;
            return Ok(ResolvedReviewSpec {
                primary_path,
                paths,
                scope_label: Some("uncommitted".to_string()),
                worktree_root: None,
                base_ref: dirty_scope.base_ref,
                diff_mode: opt_bool_default(params, "diffMode", true),
            });
        }

        if let Some(ref sc) = scope {
            if sc != "files" {
                return Err(format!("INVALID_INPUT: Unsupported review scope `{sc}`"));
            }
        }

        let primary_path = paths.first().cloned().ok_or_else(|| {
            "INVALID_INPUT: `path`, `paths`, `worktreeBranch`, or `scope` is required".to_string()
        })?;
        Ok(ResolvedReviewSpec {
            primary_path,
            paths,
            scope_label: None,
            worktree_root: None,
            base_ref,
            diff_mode,
        })
    }
}
