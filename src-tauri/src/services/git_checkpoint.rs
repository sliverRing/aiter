use std::collections::HashMap;
use std::fs;
use std::hash::BuildHasher;
use std::path::{Path, PathBuf};
use std::process::Stdio;

use chrono::Utc;
use uuid::Uuid;

use crate::contracts::{
    GitFileStatus, TurnCheckpoint, TurnCheckpointCreateResult, TurnCheckpointDiffEntry,
    TurnCheckpointPreview,
};
use crate::error::{AppError, ErrorCode};
use crate::services::fs_service::resolve_safe_path;
use crate::services::git_service::{
    git_command, resolve_git_bin, resolve_repo_prefix_with_env, resolve_repo_toplevel_with_env,
};
use crate::services::history::HistoryService;

const MAX_CHECKPOINT_STATUS_ENTRIES: usize = 5_000;
const MAX_CHECKPOINT_UNTRACKED_BYTES: u64 = 50 * 1024 * 1024;

struct TempIndexGuard {
    path: PathBuf,
}

impl TempIndexGuard {
    fn new() -> Self {
        let file = format!("aiter-idx-{}-{}.idx", std::process::id(), Uuid::new_v4());
        Self {
            path: std::env::temp_dir().join(file),
        }
    }
}

impl Drop for TempIndexGuard {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.path);
    }
}

struct ResolvedCheckpointRepo {
    canon_root: PathBuf,
    repo_root: PathBuf,
    rel_prefix: String,
    git_bin: String,
}

impl ResolvedCheckpointRepo {
    fn pathspec(&self) -> &str {
        let trimmed = self.rel_prefix.trim_end_matches('/');
        if trimmed.is_empty() {
            "."
        } else {
            trimmed
        }
    }
}

fn require_git_root<S: BuildHasher>(
    project_root: &str,
    env_map: Option<&HashMap<String, String, S>>,
) -> Result<ResolvedCheckpointRepo, AppError> {
    let (canon_root, _) = resolve_safe_path(project_root, "", true)?;
    let path_env = env_map.and_then(|m| m.get("PATH").map(String::as_str));
    let git_bin = resolve_git_bin(path_env);
    let rel_prefix = resolve_repo_prefix_with_env(&git_bin, &canon_root, env_map)
        .ok_or_else(|| AppError::new(ErrorCode::GitError, "Project is not a git repository"))?;
    let raw_top = resolve_repo_toplevel_with_env(&git_bin, &canon_root, env_map)
        .unwrap_or_else(|| canon_root.clone());
    let repo_root = fs::canonicalize(&raw_top).unwrap_or(raw_top);
    Ok(ResolvedCheckpointRepo {
        canon_root,
        repo_root,
        rel_prefix,
        git_bin,
    })
}

fn resolve_git_dir<S: BuildHasher>(
    git_bin: &str,
    canon_root: &Path,
    env_map: Option<&HashMap<String, String, S>>,
) -> Result<PathBuf, AppError> {
    let out = git_command(git_bin, canon_root, env_map)
        .args(["rev-parse", "--git-dir"])
        .stdin(Stdio::null())
        .output()
        .map_err(|e| AppError::new(ErrorCode::GitError, e.to_string()))?;
    if !out.status.success() {
        return Err(AppError::new(
            ErrorCode::GitError,
            "Cannot locate .git directory",
        ));
    }
    let raw = String::from_utf8_lossy(&out.stdout).trim().to_string();
    let candidate = PathBuf::from(raw);
    Ok(if candidate.is_absolute() {
        candidate
    } else {
        canon_root.join(candidate)
    })
}

fn current_head_info<S: BuildHasher>(
    git_bin: &str,
    canon_root: &Path,
    env_map: Option<&HashMap<String, String, S>>,
) -> (Option<String>, Option<String>) {
    let oid_out = git_command(git_bin, canon_root, env_map)
        .args(["rev-parse", "HEAD"])
        .stdin(Stdio::null())
        .output()
        .ok()
        .filter(|o| o.status.success())
        .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string())
        .filter(|s| !s.is_empty());
    let subject = if oid_out.is_some() {
        git_command(git_bin, canon_root, env_map)
            .args(["log", "-1", "--pretty=%s"])
            .stdin(Stdio::null())
            .output()
            .ok()
            .filter(|o| o.status.success())
            .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string())
            .filter(|s| !s.is_empty())
    } else {
        None
    };
    (oid_out, subject)
}

fn check_worktree_fuse<S: BuildHasher>(
    repo: &ResolvedCheckpointRepo,
    env_map: Option<&HashMap<String, String, S>>,
) -> Result<(u32, Option<String>), AppError> {
    let out = git_command(&repo.git_bin, &repo.canon_root, env_map)
        .args(["status", "--porcelain=v1", "-z", "-uall", "--", "."])
        .stdin(Stdio::null())
        .output()
        .map_err(|e| AppError::new(ErrorCode::GitError, e.to_string()))?;
    if !out.status.success() {
        return Err(AppError::new(ErrorCode::GitError, "git status failed"));
    }
    let mut dirty_count = 0usize;
    let mut untracked_bytes = 0u64;
    let mut iter = out.stdout.split(|&b| b == 0);
    while let Some(rec) = iter.next() {
        if rec.len() < 4 {
            continue;
        }
        dirty_count += 1;
        if dirty_count > MAX_CHECKPOINT_STATUS_ENTRIES {
            return Ok((0, Some("too_many_dirty_files".to_string())));
        }
        if rec[0] == b'R' || rec[0] == b'C' {
            let _ = iter.next();
        }
        if &rec[..2] == b"??" {
            let rel_from_repo = String::from_utf8_lossy(&rec[3..]).to_string();
            if let Ok(meta) = fs::metadata(repo.repo_root.join(rel_from_repo)) {
                untracked_bytes = untracked_bytes.saturating_add(meta.len());
                if untracked_bytes > MAX_CHECKPOINT_UNTRACKED_BYTES {
                    return Ok((0, Some("untracked_too_large".to_string())));
                }
            }
        }
    }
    Ok((u32::try_from(dirty_count).unwrap_or(u32::MAX), None))
}

fn write_worktree_snapshot<S: BuildHasher>(
    repo: &ResolvedCheckpointRepo,
    env_map: Option<&HashMap<String, String, S>>,
) -> Result<String, AppError> {
    let git_dir = resolve_git_dir(&repo.git_bin, &repo.repo_root, env_map)?;
    let guard = TempIndexGuard::new();
    let real_index = git_dir.join("index");
    if real_index.is_file() {
        let _ = fs::copy(&real_index, &guard.path);
    }

    let add_out = git_command(&repo.git_bin, &repo.repo_root, env_map)
        .args(["add", "-A", "--", repo.pathspec()])
        .env("GIT_INDEX_FILE", &guard.path)
        .stdin(Stdio::null())
        .output()
        .map_err(|e| AppError::new(ErrorCode::GitError, e.to_string()))?;
    if !add_out.status.success() {
        let err_msg = String::from_utf8_lossy(&add_out.stderr).trim().to_string();
        return Err(AppError::new(ErrorCode::GitError, err_msg));
    }

    let tree_out = git_command(&repo.git_bin, &repo.repo_root, env_map)
        .args(["write-tree"])
        .env("GIT_INDEX_FILE", &guard.path)
        .stdin(Stdio::null())
        .output()
        .map_err(|e| AppError::new(ErrorCode::GitError, e.to_string()))?;
    if !tree_out.status.success() {
        let err_msg = String::from_utf8_lossy(&tree_out.stderr).trim().to_string();
        return Err(AppError::new(ErrorCode::GitError, err_msg));
    }
    Ok(String::from_utf8_lossy(&tree_out.stdout).trim().to_string())
}

fn diff_trees<S: BuildHasher>(
    repo: &ResolvedCheckpointRepo,
    base_tree: &str,
    target_tree: &str,
    env_map: Option<&HashMap<String, String, S>>,
) -> Result<Vec<TurnCheckpointDiffEntry>, AppError> {
    let out = git_command(&repo.git_bin, &repo.repo_root, env_map)
        .args([
            "diff-tree",
            "-r",
            "--no-renames",
            "--name-status",
            "-z",
            base_tree,
            target_tree,
            "--",
            repo.pathspec(),
        ])
        .stdin(Stdio::null())
        .output()
        .map_err(|e| AppError::new(ErrorCode::GitError, e.to_string()))?;
    if !out.status.success() {
        let msg = String::from_utf8_lossy(&out.stderr).trim().to_string();
        return Err(AppError::new(ErrorCode::GitError, msg));
    }
    let mut entries = Vec::new();
    let mut iter = out.stdout.split(|&b| b == 0);
    while let Some(code_bytes) = iter.next() {
        if code_bytes.is_empty() {
            continue;
        }
        let code = String::from_utf8_lossy(code_bytes);
        let status = match code.chars().next() {
            Some('A') => GitFileStatus::Added,
            Some('D') => GitFileStatus::Deleted,
            Some('R') => {
                let _ = iter.next();
                GitFileStatus::Renamed
            }
            _ => GitFileStatus::Modified,
        };
        if let Some(path_bytes) = iter.next() {
            let full_rel = String::from_utf8_lossy(path_bytes).replace('\\', "/");
            let scoped_rel = if repo.rel_prefix.is_empty() {
                full_rel
            } else {
                full_rel
                    .strip_prefix(&repo.rel_prefix)
                    .unwrap_or(&full_rel)
                    .to_string()
            };
            if !scoped_rel.is_empty() {
                entries.push(TurnCheckpointDiffEntry {
                    rel_path: scoped_rel,
                    status,
                });
            }
        }
    }
    Ok(entries)
}

fn verify_checkpoint_workspace(
    checkpoint: &TurnCheckpoint,
    canon_root: &Path,
) -> Result<(), AppError> {
    let cp_canon = fs::canonicalize(&checkpoint.project_root)
        .unwrap_or_else(|_| PathBuf::from(&checkpoint.project_root));
    if cp_canon != canon_root {
        return Err(AppError::new(
            ErrorCode::PathOutOfBounds,
            "Checkpoint belongs to a different workspace",
        ));
    }
    Ok(())
}

pub fn create_checkpoint<S: BuildHasher>(
    history: &HistoryService,
    project_root: &str,
    pane_id: &str,
    env_map: Option<&HashMap<String, String, S>>,
) -> Result<TurnCheckpointCreateResult, AppError> {
    let repo = require_git_root(project_root, env_map)?;
    let (dirty_count, skipped) = check_worktree_fuse(&repo, env_map)?;
    if let Some(reason) = skipped {
        return Ok(TurnCheckpointCreateResult {
            checkpoint: None,
            skipped_reason: Some(reason),
        });
    }
    let tree_oid = write_worktree_snapshot(&repo, env_map)?;
    let (head_oid, head_subject) = current_head_info(&repo.git_bin, &repo.repo_root, env_map);
    let cp = TurnCheckpoint {
        id: Uuid::new_v4().to_string(),
        project_root: repo.canon_root.to_string_lossy().to_string(),
        pane_id: pane_id.to_string(),
        tree_oid,
        head_oid,
        created_at: Utc::now().to_rfc3339(),
        summary: head_subject.unwrap_or_else(|| "Working tree snapshot".to_string()),
        file_count: dirty_count,
    };
    history.insert_turn_checkpoint(&cp)?;
    Ok(TurnCheckpointCreateResult {
        checkpoint: Some(cp),
        skipped_reason: None,
    })
}

pub fn preview_checkpoint_restore<S: BuildHasher>(
    history: &HistoryService,
    project_root: &str,
    checkpoint_id: &str,
    env_map: Option<&HashMap<String, String, S>>,
) -> Result<TurnCheckpointPreview, AppError> {
    let checkpoint = history.get_turn_checkpoint(checkpoint_id)?;
    let repo = require_git_root(project_root, env_map)?;
    verify_checkpoint_workspace(&checkpoint, &repo.canon_root)?;
    let (head_now, head_commit_summary) =
        current_head_info(&repo.git_bin, &repo.repo_root, env_map);
    let head_moved = checkpoint.head_oid.is_some() && checkpoint.head_oid != head_now;
    let cur_tree = write_worktree_snapshot(&repo, env_map)?;
    let changes = diff_trees(&repo, &checkpoint.tree_oid, &cur_tree, env_map)?;
    Ok(TurnCheckpointPreview {
        checkpoint,
        head_moved,
        head_commit_summary: head_moved.then_some(head_commit_summary).flatten(),
        changes,
    })
}

pub fn restore_checkpoint<S: BuildHasher>(
    history: &HistoryService,
    project_root: &str,
    checkpoint_id: &str,
    env_map: Option<&HashMap<String, String, S>>,
) -> Result<TurnCheckpointPreview, AppError> {
    let preview = preview_checkpoint_restore(history, project_root, checkpoint_id, env_map)?;
    let repo = require_git_root(project_root, env_map)?;
    let root_str = repo.canon_root.to_string_lossy().to_string();
    for entry in &preview.changes {
        if matches!(entry.status, GitFileStatus::Added | GitFileStatus::Renamed) {
            if let Ok((_, abs_path)) = resolve_safe_path(&root_str, &entry.rel_path, false) {
                if abs_path.is_file() && trash::delete(&abs_path).is_err() {
                    let _ = fs::remove_file(&abs_path);
                }
            }
        }
    }
    let guard = TempIndexGuard::new();
    let read_out = git_command(&repo.git_bin, &repo.repo_root, env_map)
        .args(["read-tree", &preview.checkpoint.tree_oid])
        .env("GIT_INDEX_FILE", &guard.path)
        .stdin(Stdio::null())
        .output()
        .map_err(|e| AppError::new(ErrorCode::GitError, e.to_string()))?;
    if !read_out.status.success() {
        let msg = String::from_utf8_lossy(&read_out.stderr).trim().to_string();
        return Err(AppError::new(ErrorCode::GitError, msg));
    }
    let checkout_out = if repo.rel_prefix.is_empty() {
        git_command(&repo.git_bin, &repo.repo_root, env_map)
            .args(["checkout-index", "-a", "-f"])
            .env("GIT_INDEX_FILE", &guard.path)
            .stdin(Stdio::null())
            .output()
            .map_err(|e| AppError::new(ErrorCode::GitError, e.to_string()))?
    } else {
        let ls_out = git_command(&repo.git_bin, &repo.repo_root, env_map)
            .args(["ls-files", "-z", "--", &repo.rel_prefix])
            .env("GIT_INDEX_FILE", &guard.path)
            .stdin(Stdio::null())
            .output()
            .map_err(|e| AppError::new(ErrorCode::GitError, e.to_string()))?;
        let mut child = git_command(&repo.git_bin, &repo.repo_root, env_map)
            .args(["checkout-index", "-f", "-z", "--stdin"])
            .env("GIT_INDEX_FILE", &guard.path)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|e| AppError::new(ErrorCode::GitError, e.to_string()))?;
        if let Some(mut stdin) = child.stdin.take() {
            use std::io::Write as _;
            let _ = stdin.write_all(&ls_out.stdout);
        }
        child
            .wait_with_output()
            .map_err(|e| AppError::new(ErrorCode::GitError, e.to_string()))?
    };
    if !checkout_out.status.success() {
        let msg = String::from_utf8_lossy(&checkout_out.stderr)
            .trim()
            .to_string();
        return Err(AppError::new(ErrorCode::GitError, msg));
    }
    Ok(preview)
}

#[cfg(test)]
#[path = "git_checkpoint_tests.rs"]
mod tests;
