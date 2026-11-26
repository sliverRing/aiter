use std::collections::HashMap;
use std::fs;
use std::hash::BuildHasher;
use std::io::Write;
use std::path::Path;
use std::process::Stdio;

use crate::contracts::{
    GitBranchItem, GitBranchOverview, GitCommitFileEntry, GitCommitResult, GitDiffResult,
    GitDiffScope, GitFileStatus, GitHunkAction, GitLogEntry, GitStashAction, GitStashItem,
    GitSyncAction, GitSyncResult, GitWorktreeCreateRequest, GitWorktreeCreateResult,
    GitWorktreeItem,
};
use crate::error::{AppError, ErrorCode};
use crate::services::config_io::detect_git_branch_with_path;
use crate::services::fs_service::{decode_text_bytes, resolve_safe_path, MAX_PEEK_READ_BYTES};
use crate::services::git_service::{
    env_map_from_path, git_command, has_head_commit_with_env, path_env_from_map,
    read_git_object_with_env, resolve_git_bin, resolve_repo_prefix_with_env,
    resolve_repo_toplevel_with_env,
};

fn git_err(out: &std::process::Output, fallback: &str) -> AppError {
    let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
    let stdout = String::from_utf8_lossy(&out.stdout).trim().to_string();
    let msg = if !stderr.is_empty() {
        stderr
    } else if !stdout.is_empty() {
        stdout
    } else {
        fallback.to_string()
    };
    AppError::new(ErrorCode::GitError, msg)
}

fn require_repo_context<S: BuildHasher>(
    project_root: &str,
    env_map: Option<&HashMap<String, String, S>>,
) -> Result<(std::path::PathBuf, String, String), AppError> {
    let (canon_root, _) = resolve_safe_path(project_root, "", true)?;
    let git_bin = resolve_git_bin(path_env_from_map(env_map));
    let prefix = resolve_repo_prefix_with_env(&git_bin, &canon_root, env_map)
        .ok_or_else(|| AppError::new(ErrorCode::GitError, "Project is not a git repository"))?;
    Ok((canon_root, git_bin, prefix))
}

fn normalize_rel_paths(
    project_root: &str,
    canon_root: &Path,
    rel_paths: &[String],
) -> Result<Vec<String>, AppError> {
    let mut normalized = Vec::with_capacity(rel_paths.len());
    for raw in rel_paths {
        if raw.trim().is_empty() {
            return Err(AppError::new(
                ErrorCode::InvalidInput,
                "File path cannot be empty",
            ));
        }
        let (_, target) = resolve_safe_path(project_root, raw, false)?;
        let rel = target
            .strip_prefix(canon_root)
            .unwrap_or(&target)
            .to_string_lossy()
            .replace('\\', "/");
        normalized.push(rel);
    }
    Ok(normalized)
}

pub fn stage_files_with_path(
    project_root: &str,
    rel_paths: &[String],
    path_env: Option<&str>,
) -> Result<(), AppError> {
    let env_map = env_map_from_path(path_env);
    stage_files_with_env(project_root, rel_paths, env_map.as_ref())
}

pub fn stage_files_with_env<S: BuildHasher>(
    project_root: &str,
    rel_paths: &[String],
    env_map: Option<&HashMap<String, String, S>>,
) -> Result<(), AppError> {
    let (canon_root, git_bin, _) = require_repo_context(project_root, env_map)?;
    let mut cmd = git_command(&git_bin, &canon_root, env_map);
    if rel_paths.is_empty() {
        cmd.args(["add", "-A", "--", "."]);
    } else {
        let paths = normalize_rel_paths(project_root, &canon_root, rel_paths)?;
        cmd.args(["add", "--"]).args(&paths);
    }
    let out = cmd
        .stdin(Stdio::null())
        .output()
        .map_err(|e| AppError::new(ErrorCode::GitError, e.to_string()))?;
    if !out.status.success() {
        return Err(git_err(&out, "git add failed"));
    }
    Ok(())
}

pub fn unstage_files_with_path(
    project_root: &str,
    rel_paths: &[String],
    path_env: Option<&str>,
) -> Result<(), AppError> {
    let env_map = env_map_from_path(path_env);
    unstage_files_with_env(project_root, rel_paths, env_map.as_ref())
}

pub fn unstage_files_with_env<S: BuildHasher>(
    project_root: &str,
    rel_paths: &[String],
    env_map: Option<&HashMap<String, String, S>>,
) -> Result<(), AppError> {
    let (canon_root, git_bin, _) = require_repo_context(project_root, env_map)?;
    let has_head = has_head_commit_with_env(&git_bin, &canon_root, env_map);
    let mut cmd = git_command(&git_bin, &canon_root, env_map);
    if has_head {
        cmd.args(["reset", "HEAD", "--"]);
    } else {
        cmd.args(["rm", "--cached", "-r", "-f", "--"]);
    }
    if rel_paths.is_empty() {
        cmd.arg(".");
    } else {
        let paths = normalize_rel_paths(project_root, &canon_root, rel_paths)?;
        cmd.args(&paths);
    }
    let out = cmd
        .stdin(Stdio::null())
        .output()
        .map_err(|e| AppError::new(ErrorCode::GitError, e.to_string()))?;
    if !out.status.success() {
        return Err(git_err(&out, "git reset failed"));
    }
    Ok(())
}

pub fn apply_hunk_with_path(
    project_root: &str,
    rel_path: &str,
    patch: &str,
    action: GitHunkAction,
    path_env: Option<&str>,
) -> Result<(), AppError> {
    let env_map = env_map_from_path(path_env);
    apply_hunk_with_env(project_root, rel_path, patch, action, env_map.as_ref())
}

fn validate_patch_headers(
    canon_root: &Path,
    apply_root: &Path,
    patch: &str,
) -> Result<(), AppError> {
    for line in patch.lines() {
        let candidate = line
            .strip_prefix("--- ")
            .or_else(|| line.strip_prefix("+++ "))
            .map(str::trim);
        let Some(raw_hdr) = candidate else {
            continue;
        };
        if raw_hdr == "/dev/null" {
            continue;
        }
        let cleaned = raw_hdr
            .split('\t')
            .next()
            .unwrap_or("")
            .strip_prefix("a/")
            .or_else(|| raw_hdr.split('\t').next().unwrap_or("").strip_prefix("b/"))
            .unwrap_or_else(|| raw_hdr.split('\t').next().unwrap_or(""));
        if cleaned.is_empty()
            || cleaned.starts_with('/')
            || cleaned.starts_with('-')
            || cleaned.contains('\0')
            || cleaned.contains('\\')
        {
            return Err(AppError::new(
                ErrorCode::PathOutOfBounds,
                "Unsafe patch header path",
            ));
        }
        let mut normalized = std::path::PathBuf::from(apply_root);
        for comp in Path::new(cleaned).components() {
            match comp {
                std::path::Component::Normal(seg) => normalized.push(seg),
                std::path::Component::CurDir => {}
                _ => {
                    return Err(AppError::new(
                        ErrorCode::PathOutOfBounds,
                        "Patch header path traverses outside project root",
                    ));
                }
            }
        }
        if !normalized.starts_with(canon_root) {
            return Err(AppError::new(
                ErrorCode::PathOutOfBounds,
                "Patch target lies outside current project root",
            ));
        }
    }
    Ok(())
}

pub fn apply_hunk_with_env<S: BuildHasher>(
    project_root: &str,
    rel_path: &str,
    patch: &str,
    action: GitHunkAction,
    env_map: Option<&HashMap<String, String, S>>,
) -> Result<(), AppError> {
    if rel_path.trim().is_empty() || patch.trim().is_empty() {
        return Err(AppError::new(
            ErrorCode::InvalidInput,
            "Patch and file path cannot be empty",
        ));
    }
    let _ = resolve_safe_path(project_root, rel_path, false)?;
    let (canon_root, git_bin, _) = require_repo_context(project_root, env_map)?;
    let apply_root = resolve_repo_toplevel_with_env(&git_bin, &canon_root, env_map)
        .unwrap_or_else(|| canon_root.clone());
    validate_patch_headers(&canon_root, &apply_root, patch)?;

    let args: &[&str] = match action {
        GitHunkAction::Stage => &[
            "apply",
            "--cached",
            "--unidiff-zero",
            "--whitespace=nowarn",
            "-",
        ],
        GitHunkAction::Unstage => &[
            "apply",
            "--cached",
            "--reverse",
            "--unidiff-zero",
            "--whitespace=nowarn",
            "-",
        ],
        GitHunkAction::Discard => &[
            "apply",
            "--reverse",
            "--unidiff-zero",
            "--whitespace=nowarn",
            "-",
        ],
    };

    let mut child = git_command(&git_bin, &apply_root, env_map)
        .args(args)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| AppError::new(ErrorCode::GitError, e.to_string()))?;

    if let Some(mut stdin) = child.stdin.take() {
        let payload = if patch.ends_with('\n') {
            patch.to_string()
        } else {
            format!("{patch}\n")
        };
        stdin
            .write_all(payload.as_bytes())
            .map_err(|e| AppError::new(ErrorCode::GitError, e.to_string()))?;
    }

    let out = child
        .wait_with_output()
        .map_err(|e| AppError::new(ErrorCode::GitError, e.to_string()))?;
    if !out.status.success() {
        return Err(git_err(&out, "git apply hunk failed"));
    }
    Ok(())
}

pub fn commit_with_path(
    project_root: &str,
    message: &str,
    amend: bool,
    path_env: Option<&str>,
) -> Result<GitCommitResult, AppError> {
    let env_map = env_map_from_path(path_env);
    commit_with_env(project_root, message, amend, env_map.as_ref())
}

pub fn commit_with_env<S: BuildHasher>(
    project_root: &str,
    message: &str,
    amend: bool,
    env_map: Option<&HashMap<String, String, S>>,
) -> Result<GitCommitResult, AppError> {
    let trimmed = message.trim();
    if trimmed.is_empty() {
        return Err(AppError::new(
            ErrorCode::InvalidInput,
            "Commit message cannot be empty",
        ));
    }
    let (canon_root, git_bin, _) = require_repo_context(project_root, env_map)?;
    let mut cmd = git_command(&git_bin, &canon_root, env_map);
    cmd.arg("commit");
    if amend {
        cmd.arg("--amend");
    }
    cmd.args(["-m", trimmed]);
    let out = cmd
        .stdin(Stdio::null())
        .output()
        .map_err(|e| AppError::new(ErrorCode::GitError, e.to_string()))?;
    if !out.status.success() {
        return Err(git_err(&out, "git commit failed"));
    }

    let hash_out = git_command(&git_bin, &canon_root, env_map)
        .args(["rev-parse", "--short", "HEAD"])
        .stdin(Stdio::null())
        .output()
        .ok()
        .filter(|o| o.status.success())
        .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string())
        .unwrap_or_default();

    let summary = String::from_utf8_lossy(&out.stdout)
        .lines()
        .next()
        .unwrap_or("")
        .trim()
        .to_string();

    Ok(GitCommitResult {
        hash: hash_out,
        summary,
    })
}

pub fn sync_with_path(
    project_root: &str,
    action: GitSyncAction,
    path_env: Option<&str>,
) -> Result<GitSyncResult, AppError> {
    let env_map = env_map_from_path(path_env);
    sync_with_env(project_root, action, env_map.as_ref())
}

pub fn sync_with_env<S: BuildHasher>(
    project_root: &str,
    action: GitSyncAction,
    env_map: Option<&HashMap<String, String, S>>,
) -> Result<GitSyncResult, AppError> {
    let (canon_root, git_bin, _) = require_repo_context(project_root, env_map)?;
    let args: &[&str] = match action {
        GitSyncAction::Pull => &["pull"],
        GitSyncAction::Push => &["push"],
        GitSyncAction::Fetch => &["fetch", "--prune"],
    };
    let mut cmd = git_command(&git_bin, &canon_root, env_map);
    cmd.args(args)
        .env("GIT_TERMINAL_PROMPT", "0")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    let child = cmd
        .spawn()
        .map_err(|e| AppError::new(ErrorCode::GitError, e.to_string()))?;
    let timed = crate::services::env_probe::wait_child_with_timeout(
        child,
        std::time::Duration::from_secs(90),
        2 * 1024 * 1024,
    )
    .map_err(|e| AppError::new(ErrorCode::GitError, e.to_string()))?;
    if timed.timed_out {
        return Err(AppError::new(
            ErrorCode::Timeout,
            "Git remote sync timed out after 90s",
        ));
    }
    if !timed.status.is_some_and(|s| s.success()) {
        let stderr = String::from_utf8_lossy(&timed.stderr).trim().to_string();
        return Err(AppError::new(
            ErrorCode::GitError,
            if stderr.is_empty() {
                "git sync failed".to_string()
            } else {
                stderr
            },
        ));
    }
    let stdout = String::from_utf8_lossy(&timed.stdout).trim().to_string();
    let stderr = String::from_utf8_lossy(&timed.stderr).trim().to_string();
    let combined = if stdout.is_empty() { stderr } else { stdout };
    let summary = combined.lines().next().unwrap_or("").trim().to_string();
    Ok(GitSyncResult { action, summary })
}

pub fn list_branches_and_worktrees_with_path(
    project_root: &str,
    path_env: Option<&str>,
) -> Result<GitBranchOverview, AppError> {
    let env_map = env_map_from_path(path_env);
    list_branches_and_worktrees_with_env(project_root, env_map.as_ref())
}

pub fn list_branches_and_worktrees_with_env<S: BuildHasher>(
    project_root: &str,
    env_map: Option<&HashMap<String, String, S>>,
) -> Result<GitBranchOverview, AppError> {
    let (canon_root, git_bin, _) = require_repo_context(project_root, env_map)?;
    let current_branch = detect_git_branch_with_path(&canon_root, path_env_from_map(env_map));

    let branch_out = git_command(&git_bin, &canon_root, env_map)
        .args([
            "for-each-ref",
            "--sort=-committerdate",
            "--format=%(HEAD)%00%(refname:short)%00%(upstream:short)%00%(subject)",
            "refs/heads",
        ])
        .stdin(Stdio::null())
        .output()
        .map_err(|e| AppError::new(ErrorCode::GitError, e.to_string()))?;
    if !branch_out.status.success() {
        return Err(git_err(&branch_out, "git for-each-ref failed"));
    }

    let mut branches = Vec::new();
    for line in String::from_utf8_lossy(&branch_out.stdout).lines() {
        let cols: Vec<&str> = line.split('\0').collect();
        let Some(name) = cols.get(1).map(|s| s.trim()).filter(|s| !s.is_empty()) else {
            continue;
        };
        let is_current = cols.first().is_some_and(|h| h.trim() == "*");
        let upstream = cols
            .get(2)
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());
        let last_commit_subject = cols.get(3).unwrap_or(&"").trim().to_string();
        branches.push(GitBranchItem {
            name: name.to_string(),
            is_current,
            upstream,
            last_commit_subject,
        });
    }

    let wt_out = git_command(&git_bin, &canon_root, env_map)
        .args(["worktree", "list", "--porcelain"])
        .stdin(Stdio::null())
        .output()
        .ok()
        .filter(|o| o.status.success());

    let toplevel = resolve_repo_toplevel_with_env(&git_bin, &canon_root, env_map)
        .and_then(|p| fs::canonicalize(p).ok())
        .unwrap_or_else(|| canon_root.clone());
    let worktrees = wt_out
        .map(|o| parse_worktree_porcelain(&String::from_utf8_lossy(&o.stdout), &toplevel))
        .unwrap_or_default();

    Ok(GitBranchOverview {
        current_branch,
        branches,
        worktrees,
    })
}

fn parse_worktree_porcelain(raw: &str, current_toplevel: &Path) -> Vec<GitWorktreeItem> {
    let mut items = Vec::new();
    let mut cur_path: Option<String> = None;
    let mut cur_branch: Option<String> = None;
    let mut cur_head = String::new();
    let mut cur_bare = false;

    let flush = |items: &mut Vec<GitWorktreeItem>,
                 path_opt: &mut Option<String>,
                 branch_opt: &mut Option<String>,
                 head: &mut String,
                 bare: &mut bool| {
        if let Some(path) = path_opt.take() {
            let is_current = fs::canonicalize(&path)
                .map(|c| c == current_toplevel)
                .unwrap_or(false);
            let head_short = head.chars().take(7).collect();
            items.push(GitWorktreeItem {
                path,
                branch: branch_opt.take(),
                head_short,
                is_current,
                is_bare: *bare,
            });
            head.clear();
            *bare = false;
        }
    };

    for line in raw.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            flush(
                &mut items,
                &mut cur_path,
                &mut cur_branch,
                &mut cur_head,
                &mut cur_bare,
            );
            continue;
        }
        if let Some(rest) = trimmed.strip_prefix("worktree ") {
            cur_path = Some(rest.to_string());
        } else if let Some(rest) = trimmed.strip_prefix("HEAD ") {
            cur_head = rest.to_string();
        } else if let Some(rest) = trimmed.strip_prefix("branch ") {
            let short = rest.strip_prefix("refs/heads/").unwrap_or(rest);
            cur_branch = Some(short.to_string());
        } else if trimmed == "bare" {
            cur_bare = true;
        }
    }
    flush(
        &mut items,
        &mut cur_path,
        &mut cur_branch,
        &mut cur_head,
        &mut cur_bare,
    );
    items
}

pub fn checkout_branch_with_path(
    project_root: &str,
    branch: &str,
    create: bool,
    path_env: Option<&str>,
) -> Result<(), AppError> {
    let env_map = env_map_from_path(path_env);
    checkout_branch_with_env(project_root, branch, create, env_map.as_ref())
}

pub fn checkout_branch_with_env<S: BuildHasher>(
    project_root: &str,
    branch: &str,
    create: bool,
    env_map: Option<&HashMap<String, String, S>>,
) -> Result<(), AppError> {
    let trimmed = branch.trim();
    if trimmed.is_empty() || trimmed.starts_with('-') || trimmed.chars().any(char::is_whitespace) {
        return Err(AppError::new(
            ErrorCode::InvalidInput,
            "Invalid branch name",
        ));
    }
    let (canon_root, git_bin, _) = require_repo_context(project_root, env_map)?;
    let mut cmd = git_command(&git_bin, &canon_root, env_map);
    cmd.arg("checkout");
    if create {
        cmd.arg("-b");
    }
    cmd.arg(trimmed);
    let out = cmd
        .stdin(Stdio::null())
        .output()
        .map_err(|e| AppError::new(ErrorCode::GitError, e.to_string()))?;
    if !out.status.success() {
        return Err(git_err(&out, "git checkout failed"));
    }
    Ok(())
}

pub fn list_stashes_with_path(
    project_root: &str,
    path_env: Option<&str>,
) -> Result<Vec<GitStashItem>, AppError> {
    let env_map = env_map_from_path(path_env);
    list_stashes_with_env(project_root, env_map.as_ref())
}

pub fn list_stashes_with_env<S: BuildHasher>(
    project_root: &str,
    env_map: Option<&HashMap<String, String, S>>,
) -> Result<Vec<GitStashItem>, AppError> {
    let (canon_root, git_bin, _) = require_repo_context(project_root, env_map)?;
    let out = git_command(&git_bin, &canon_root, env_map)
        .args(["stash", "list", "--format=%gd%x00%gs%x00%cr"])
        .stdin(Stdio::null())
        .output()
        .map_err(|e| AppError::new(ErrorCode::GitError, e.to_string()))?;
    if !out.status.success() {
        return Err(git_err(&out, "git stash list failed"));
    }

    let mut items = Vec::new();
    for (idx, line) in String::from_utf8_lossy(&out.stdout).lines().enumerate() {
        let cols: Vec<&str> = line.split('\0').collect();
        let Some(reference) = cols.first().map(|s| s.trim()).filter(|s| !s.is_empty()) else {
            continue;
        };
        let parsed_idx = reference
            .strip_prefix("stash@{")
            .and_then(|s| s.strip_suffix('}'))
            .and_then(|s| s.parse::<u32>().ok())
            .unwrap_or_else(|| u32::try_from(idx).unwrap_or(0));
        items.push(GitStashItem {
            index: parsed_idx,
            reference: reference.to_string(),
            message: cols.get(1).unwrap_or(&"").trim().to_string(),
            relative_time: cols.get(2).unwrap_or(&"").trim().to_string(),
        });
    }
    Ok(items)
}

fn validate_stash_ref(reference: Option<&str>) -> Result<String, AppError> {
    let raw = reference.unwrap_or("").trim();
    let valid = raw
        .strip_prefix("stash@{")
        .and_then(|s| s.strip_suffix('}'))
        .is_some_and(|n| !n.is_empty() && n.chars().all(|c| c.is_ascii_digit()));
    if !valid {
        return Err(AppError::new(
            ErrorCode::InvalidInput,
            "Invalid stash reference",
        ));
    }
    Ok(raw.to_string())
}

pub fn stash_action_with_path(
    project_root: &str,
    action: GitStashAction,
    reference: Option<&str>,
    message: Option<&str>,
    include_untracked: bool,
    path_env: Option<&str>,
) -> Result<String, AppError> {
    let env_map = env_map_from_path(path_env);
    stash_action_with_env(
        project_root,
        action,
        reference,
        message,
        include_untracked,
        env_map.as_ref(),
    )
}

pub fn stash_action_with_env<S: BuildHasher>(
    project_root: &str,
    action: GitStashAction,
    reference: Option<&str>,
    message: Option<&str>,
    include_untracked: bool,
    env_map: Option<&HashMap<String, String, S>>,
) -> Result<String, AppError> {
    let (canon_root, git_bin, _) = require_repo_context(project_root, env_map)?;
    let mut cmd = git_command(&git_bin, &canon_root, env_map);
    cmd.arg("stash");
    match action {
        GitStashAction::Save => {
            cmd.arg("push");
            if include_untracked {
                cmd.arg("-u");
            }
            if let Some(msg) = message.map(str::trim).filter(|m| !m.is_empty()) {
                cmd.args(["-m", msg]);
            }
        }
        GitStashAction::Apply => {
            let ref_str = validate_stash_ref(reference)?;
            cmd.args(["apply", &ref_str]);
        }
        GitStashAction::Pop => {
            let ref_str = validate_stash_ref(reference)?;
            cmd.args(["pop", &ref_str]);
        }
        GitStashAction::Drop => {
            let ref_str = validate_stash_ref(reference)?;
            cmd.args(["drop", &ref_str]);
        }
    }
    let out = cmd
        .stdin(Stdio::null())
        .output()
        .map_err(|e| AppError::new(ErrorCode::GitError, e.to_string()))?;
    if !out.status.success() {
        return Err(git_err(&out, "git stash failed"));
    }
    Ok(String::from_utf8_lossy(&out.stdout)
        .lines()
        .next()
        .unwrap_or("")
        .trim()
        .to_string())
}

fn classify_log_status(code: &str) -> GitFileStatus {
    let first = code.chars().next().unwrap_or('M');
    match first {
        'A' => GitFileStatus::Added,
        'D' => GitFileStatus::Deleted,
        'R' | 'C' => GitFileStatus::Renamed,
        'U' => GitFileStatus::Conflicted,
        _ => GitFileStatus::Modified,
    }
}

pub fn list_log_with_path(
    project_root: &str,
    limit: u32,
    path_env: Option<&str>,
) -> Result<Vec<GitLogEntry>, AppError> {
    let env_map = env_map_from_path(path_env);
    list_log_with_env(project_root, limit, env_map.as_ref())
}

pub fn list_log_with_env<S: BuildHasher>(
    project_root: &str,
    limit: u32,
    env_map: Option<&HashMap<String, String, S>>,
) -> Result<Vec<GitLogEntry>, AppError> {
    let (canon_root, git_bin, repo_prefix) = require_repo_context(project_root, env_map)?;
    if !has_head_commit_with_env(&git_bin, &canon_root, env_map) {
        return Ok(Vec::new());
    }
    let bounded = limit.clamp(1, 50);
    let out = git_command(&git_bin, &canon_root, env_map)
        .args([
            "-c",
            "core.quotepath=false",
            "log",
            "-n",
            &bounded.to_string(),
            "--name-status",
            "--format=__AITER_COMMIT__%x00%H%x00%h%x00%s%x00%an%x00%cr",
            "--",
            ".",
        ])
        .stdin(Stdio::null())
        .output()
        .map_err(|e| AppError::new(ErrorCode::GitError, e.to_string()))?;
    if !out.status.success() {
        return Err(git_err(&out, "git log failed"));
    }

    let mut entries: Vec<GitLogEntry> = Vec::new();
    for line in String::from_utf8_lossy(&out.stdout).lines() {
        if let Some(rest) = line.strip_prefix("__AITER_COMMIT__\0") {
            let cols: Vec<&str> = rest.split('\0').collect();
            let hash = cols.first().unwrap_or(&"").trim().to_string();
            if hash.is_empty() {
                continue;
            }
            entries.push(GitLogEntry {
                hash,
                short_hash: cols.get(1).unwrap_or(&"").trim().to_string(),
                subject: cols.get(2).unwrap_or(&"").trim().to_string(),
                author: cols.get(3).unwrap_or(&"").trim().to_string(),
                relative_date: cols.get(4).unwrap_or(&"").trim().to_string(),
                files: Vec::new(),
            });
            continue;
        }
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let Some(current) = entries.last_mut() else {
            continue;
        };
        let parts: Vec<&str> = trimmed.split('\t').collect();
        if parts.len() < 2 {
            continue;
        }
        let status = classify_log_status(parts[0]);
        let raw_file =
            if (parts[0].starts_with('R') || parts[0].starts_with('C')) && parts.len() >= 3 {
                parts[2]
            } else {
                parts[1]
            }
            .replace('\\', "/");
        let rel_path = if repo_prefix.is_empty() {
            raw_file
        } else {
            let Some(stripped) = raw_file.strip_prefix(&repo_prefix) else {
                continue;
            };
            stripped.to_string()
        };
        if !rel_path.is_empty() {
            current.files.push(GitCommitFileEntry { rel_path, status });
        }
    }
    Ok(entries)
}

pub fn commit_file_diff_with_path(
    project_root: &str,
    commit_hash: &str,
    rel_path: &str,
    path_env: Option<&str>,
) -> Result<GitDiffResult, AppError> {
    let env_map = env_map_from_path(path_env);
    commit_file_diff_with_env(project_root, commit_hash, rel_path, env_map.as_ref())
}

pub fn commit_file_diff_with_env<S: BuildHasher>(
    project_root: &str,
    commit_hash: &str,
    rel_path: &str,
    env_map: Option<&HashMap<String, String, S>>,
) -> Result<GitDiffResult, AppError> {
    let hash = commit_hash.trim();
    if !(4..=40).contains(&hash.len()) || !hash.chars().all(|c| c.is_ascii_hexdigit()) {
        return Err(AppError::new(
            ErrorCode::InvalidInput,
            "Invalid commit hash",
        ));
    }
    if rel_path.trim().is_empty() {
        return Err(AppError::new(
            ErrorCode::InvalidInput,
            "File path cannot be empty",
        ));
    }
    let (canon_root, target_path) = resolve_safe_path(project_root, rel_path, false)?;
    let norm_rel = target_path
        .strip_prefix(&canon_root)
        .unwrap_or(&target_path)
        .to_string_lossy()
        .replace('\\', "/");
    let git_bin = resolve_git_bin(path_env_from_map(env_map));
    let prefix = resolve_repo_prefix_with_env(&git_bin, &canon_root, env_map)
        .ok_or_else(|| AppError::new(ErrorCode::GitError, "Project is not a git repository"))?;

    let parent_spec = format!("{hash}^:{prefix}{norm_rel}");
    let target_spec = format!("{hash}:{prefix}{norm_rel}");
    let raw_orig = read_git_object_with_env(&git_bin, &canon_root, &parent_spec, env_map);
    let raw_mod = read_git_object_with_env(&git_bin, &canon_root, &target_spec, env_map);

    let max_bytes = usize::try_from(MAX_PEEK_READ_BYTES).unwrap_or(2_097_152);
    let orig_trunc = raw_orig.len() > max_bytes;
    let mod_trunc = raw_mod.len() > max_bytes;
    let orig_slice = if orig_trunc {
        &raw_orig[..max_bytes]
    } else {
        &raw_orig
    };
    let mod_slice = if mod_trunc {
        &raw_mod[..max_bytes]
    } else {
        &raw_mod
    };

    let (original_content, orig_bin) = decode_text_bytes(orig_slice, orig_trunc);
    let (modified_content, mod_bin) = decode_text_bytes(mod_slice, mod_trunc);
    let is_binary = orig_bin || mod_bin;

    let status = if raw_orig.is_empty() && !raw_mod.is_empty() {
        GitFileStatus::Added
    } else if !raw_orig.is_empty() && raw_mod.is_empty() {
        GitFileStatus::Deleted
    } else {
        GitFileStatus::Modified
    };

    let unified_patch = if is_binary {
        String::new()
    } else {
        git_command(&git_bin, &canon_root, env_map)
            .args([
                "-c",
                "core.quotepath=false",
                "show",
                "--format=",
                hash,
                "--",
                &norm_rel,
            ])
            .stdin(Stdio::null())
            .stderr(Stdio::null())
            .output()
            .ok()
            .filter(|o| o.status.success())
            .map(|o| String::from_utf8_lossy(&o.stdout).to_string())
            .unwrap_or_default()
    };

    Ok(GitDiffResult {
        rel_path: norm_rel,
        original_content: if is_binary {
            String::new()
        } else {
            original_content
        },
        modified_content: if is_binary {
            String::new()
        } else {
            modified_content
        },
        unified_patch,
        status,
        is_binary,
        scope: GitDiffScope::Head,
    })
}

fn sanitize_worktree_branch_input(raw: &str) -> Result<String, AppError> {
    let trimmed = raw.trim();
    if trimmed.is_empty()
        || trimmed.starts_with('-')
        || trimmed.contains("..")
        || trimmed.contains('\\')
        || trimmed.chars().any(char::is_whitespace)
    {
        return Err(AppError::new(
            ErrorCode::InvalidInput,
            "Invalid git branch name for worktree",
        ));
    }
    Ok(trimmed.to_string())
}

fn sanitize_worktree_folder_name(branch: &str) -> String {
    let mut out = String::with_capacity(branch.len());
    for ch in branch.chars() {
        if ch.is_ascii_alphanumeric() || ch == '-' || ch == '_' {
            out.push(ch);
        } else {
            out.push('-');
        }
    }
    let trimmed = out.trim_matches('-');
    if trimmed.is_empty() {
        "worktree".to_string()
    } else {
        trimmed.to_string()
    }
}

pub fn create_worktree_with_env<S: BuildHasher>(
    req: &GitWorktreeCreateRequest,
    env_map: Option<&HashMap<String, String, S>>,
) -> Result<GitWorktreeCreateResult, AppError> {
    let branch = sanitize_worktree_branch_input(&req.branch_name)?;
    let (canon_root, git_bin, prefix) = require_repo_context(&req.project_root, env_map)?;
    let toplevel =
        resolve_repo_toplevel_with_env(&git_bin, &canon_root, env_map).unwrap_or(canon_root);
    let repo_name = toplevel
        .file_name()
        .and_then(|name| name.to_str())
        .filter(|name| !name.is_empty())
        .unwrap_or("repo");
    let base_dir = toplevel
        .parent()
        .map_or_else(std::env::temp_dir, Path::to_path_buf)
        .join(".aiter-worktrees")
        .join(repo_name);
    fs::create_dir_all(&base_dir)
        .map_err(|err| AppError::new(ErrorCode::GitError, err.to_string()))?;

    let wt_dir = base_dir.join(sanitize_worktree_folder_name(&branch));
    let wt_arg = wt_dir.to_string_lossy().to_string();

    let ref_check = git_command(&git_bin, &toplevel, env_map)
        .args([
            "show-ref",
            "--verify",
            "--quiet",
            &format!("refs/heads/{branch}"),
        ])
        .output()
        .map_err(|err| AppError::new(ErrorCode::GitError, err.to_string()))?;
    let branch_exists = ref_check.status.success();

    let mut args: Vec<String> = vec!["worktree".to_string(), "add".to_string()];
    if !branch_exists {
        args.push("-b".to_string());
        args.push(branch.clone());
    }
    args.push(wt_arg);
    if branch_exists {
        args.push(branch.clone());
    } else if let Some(base_ref) = req
        .base_ref
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty() && !s.starts_with('-'))
    {
        args.push(base_ref.to_string());
    }

    let out = git_command(&git_bin, &toplevel, env_map)
        .args(&args)
        .output()
        .map_err(|err| AppError::new(ErrorCode::GitError, err.to_string()))?;
    if !out.status.success() {
        return Err(git_err(&out, "Failed to create git worktree"));
    }

    let resolved_wt = fs::canonicalize(&wt_dir).unwrap_or(wt_dir);
    let trimmed_prefix = prefix.trim_matches('/');
    let final_path = if trimmed_prefix.is_empty() {
        resolved_wt
    } else {
        let sub = resolved_wt.join(trimmed_prefix);
        if sub.exists() {
            sub
        } else {
            resolved_wt
        }
    };

    Ok(GitWorktreeCreateResult {
        path: final_path.to_string_lossy().to_string(),
        branch,
        created_branch: !branch_exists,
    })
}

pub fn remove_worktree_with_env<S: BuildHasher>(
    project_root: &str,
    worktree_path: &str,
    force: bool,
    env_map: Option<&HashMap<String, String, S>>,
) -> Result<(), AppError> {
    let (canon_root, git_bin, _) = require_repo_context(project_root, env_map)?;
    let target = Path::new(worktree_path.trim());
    let resolved = fs::canonicalize(target).unwrap_or_else(|_| target.to_path_buf());
    let is_aiter_worktree = resolved
        .components()
        .any(|c| c.as_os_str() == ".aiter-worktrees");
    if !is_aiter_worktree {
        return Err(AppError::new(
            ErrorCode::InvalidInput,
            "Only isolated Aiter worktrees can be removed here",
        ));
    }

    let target_str = resolved.to_string_lossy().to_string();
    let mut args = vec!["worktree", "remove"];
    if force {
        args.push("--force");
    }
    args.push(&target_str);

    let out = git_command(&git_bin, &canon_root, env_map)
        .args(args)
        .output()
        .map_err(|err| AppError::new(ErrorCode::GitError, err.to_string()))?;
    if !out.status.success() {
        return Err(git_err(&out, "Failed to remove git worktree"));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use std::fs;
    use std::path::{Path, PathBuf};
    use std::process::Command;

    use crate::contracts::{GitDiffScope, GitFileStatus, GitHunkAction, GitStashAction};
    use crate::error::AppError;
    use crate::services::git_service::{diff_file_with_scope, get_status};

    use super::{
        apply_hunk_with_path, checkout_branch_with_path, commit_file_diff_with_path,
        commit_with_path, list_branches_and_worktrees_with_path, list_log_with_path,
        list_stashes_with_path, stage_files_with_path, stash_action_with_path,
        unstage_files_with_path,
    };

    fn test_repo(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("aiter_gitops_{name}_{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        let _ = fs::create_dir_all(&dir);
        run_git(&dir, &["init"]);
        run_git(&dir, &["config", "user.email", "test@aiter.local"]);
        run_git(&dir, &["config", "user.name", "Aiter Test"]);
        dir
    }

    fn run_git(dir: &PathBuf, args: &[&str]) {
        let ok = Command::new("git")
            .arg("-C")
            .arg(dir)
            .args(args)
            .output()
            .map(|o| o.status.success())
            .unwrap_or(false);
        assert!(ok, "git {args:?} failed");
    }

    fn extract_first_hunk_patch(unified: &str) -> String {
        let mut out = Vec::new();
        let mut seen_hunk = false;
        for line in unified.lines() {
            if line.starts_with("@@ ") {
                if seen_hunk {
                    break;
                }
                seen_hunk = true;
            }
            out.push(line);
        }
        format!("{}\n", out.join("\n"))
    }

    #[test]
    fn supports_dual_zone_stage_unstage_and_hunk_operations() -> Result<(), AppError> {
        let dir = test_repo("hunks");
        let root = dir.to_string_lossy().to_string();
        let initial = (1..=20)
            .map(|i| format!("line {i}"))
            .collect::<Vec<_>>()
            .join("\n")
            + "\n";
        let _ = fs::write(dir.join("app.txt"), &initial);
        run_git(&dir, &["add", "app.txt"]);
        run_git(&dir, &["commit", "-m", "initial"]);

        let modified = (1..=20)
            .map(|i| match i {
                2 => "line 2 edited".to_string(),
                18 => "line 18 edited".to_string(),
                _ => format!("line {i}"),
            })
            .collect::<Vec<_>>()
            .join("\n")
            + "\n";
        let _ = fs::write(dir.join("app.txt"), modified);

        let wt_diff = diff_file_with_scope(&root, "app.txt", GitDiffScope::Worktree, None)?;
        let first_hunk = extract_first_hunk_patch(&wt_diff.unified_patch);
        apply_hunk_with_path(&root, "app.txt", &first_hunk, GitHunkAction::Stage, None)?;

        let snap = get_status(&root)?;
        assert_eq!(
            snap.staged_entries.get("app.txt"),
            Some(&GitFileStatus::Modified)
        );
        assert_eq!(
            snap.unstaged_entries.get("app.txt"),
            Some(&GitFileStatus::Modified)
        );

        let staged_diff = diff_file_with_scope(&root, "app.txt", GitDiffScope::Staged, None)?;
        assert!(staged_diff.original_content.contains("line 2\n"));
        assert!(staged_diff.modified_content.contains("line 2 edited\n"));
        assert!(!staged_diff.modified_content.contains("line 18 edited"));

        let staged_hunk = extract_first_hunk_patch(&staged_diff.unified_patch);
        apply_hunk_with_path(&root, "app.txt", &staged_hunk, GitHunkAction::Unstage, None)?;
        let after_unstage = get_status(&root)?;
        assert!(after_unstage.staged_entries.is_empty());

        stage_files_with_path(&root, &["app.txt".to_string()], None)?;
        assert!(get_status(&root)?.staged_entries.contains_key("app.txt"));
        unstage_files_with_path(&root, &[], None)?;
        assert!(get_status(&root)?.staged_entries.is_empty());

        let wt_after = diff_file_with_scope(&root, "app.txt", GitDiffScope::Worktree, None)?;
        let first_discard = extract_first_hunk_patch(&wt_after.unified_patch);
        apply_hunk_with_path(
            &root,
            "app.txt",
            &first_discard,
            GitHunkAction::Discard,
            None,
        )?;
        let disk = fs::read_to_string(dir.join("app.txt")).unwrap_or_default();
        assert!(disk.contains("line 2\n"));
        assert!(disk.contains("line 18 edited\n"));

        let _ = fs::remove_dir_all(&dir);
        Ok(())
    }

    #[test]
    fn supports_commit_amend_branch_stash_and_log() -> Result<(), AppError> {
        let dir = test_repo("workflow");
        let root = dir.to_string_lossy().to_string();
        let _ = fs::write(dir.join("a.txt"), "v1\n");
        stage_files_with_path(&root, &["a.txt".to_string()], None)?;
        let c1 = commit_with_path(&root, "feat: init", false, None)?;
        assert!(!c1.hash.is_empty());

        let _ = fs::write(dir.join("a.txt"), "v2\n");
        stage_files_with_path(&root, &["a.txt".to_string()], None)?;
        let _ = commit_with_path(&root, "feat: amended init", true, None)?;

        let log = list_log_with_path(&root, 10, None)?;
        assert_eq!(log.len(), 1);
        assert_eq!(log[0].subject, "feat: amended init");
        assert_eq!(log[0].files[0].rel_path, "a.txt");

        let cdiff = commit_file_diff_with_path(&root, &log[0].hash, "a.txt", None)?;
        assert_eq!(cdiff.modified_content, "v2\n");

        checkout_branch_with_path(&root, "feature/demo", true, None)?;
        let overview = list_branches_and_worktrees_with_path(&root, None)?;
        assert_eq!(overview.current_branch.as_deref(), Some("feature/demo"));
        assert!(!overview.worktrees.is_empty());
        assert!(overview.worktrees.iter().any(|w| w.is_current));

        let _ = fs::write(dir.join("wip.txt"), "wip\n");
        stash_action_with_path(
            &root,
            GitStashAction::Save,
            None,
            Some("temp wip"),
            true,
            None,
        )?;
        let stashes = list_stashes_with_path(&root, None)?;
        assert_eq!(stashes.len(), 1);
        assert!(stashes[0].message.contains("temp wip"));
        assert!(!dir.join("wip.txt").exists());

        stash_action_with_path(
            &root,
            GitStashAction::Pop,
            Some("stash@{0}"),
            None,
            false,
            None,
        )?;
        assert!(dir.join("wip.txt").exists());

        let _ = fs::remove_dir_all(&dir);
        Ok(())
    }

    #[test]
    fn propagates_shell_env_map_to_git_subprocesses() -> Result<(), AppError> {
        let dir = test_repo("env_prop");
        let mut env_map = std::collections::HashMap::new();
        env_map.insert("GIT_AUTHOR_NAME".to_string(), "Env Author".to_string());
        env_map.insert(
            "GIT_AUTHOR_EMAIL".to_string(),
            "env-author@aiter.local".to_string(),
        );
        env_map.insert("GIT_COMMITTER_NAME".to_string(), "Env Author".to_string());
        env_map.insert(
            "GIT_COMMITTER_EMAIL".to_string(),
            "env-author@aiter.local".to_string(),
        );

        let _ = fs::write(dir.join("probe.txt"), "ok\n");
        let root = dir.to_string_lossy().to_string();
        super::stage_files_with_env(&root, &["probe.txt".to_string()], Some(&env_map))?;
        super::commit_with_env(&root, "chore: env test", false, Some(&env_map))?;

        let log = super::list_log_with_env(&root, 5, Some(&env_map))?;
        assert_eq!(log.len(), 1);
        assert_eq!(log[0].author, "Env Author");

        let _ = fs::remove_dir_all(&dir);
        Ok(())
    }

    #[test]
    fn rejects_patch_headers_escaping_project_root() {
        let repo = Path::new("/tmp/monorepo");
        let sub = Path::new("/tmp/monorepo/packages/web");
        let outside_patch =
            "--- a/packages/api/secret.rs\n+++ b/packages/api/secret.rs\n@@ -1 +1 @@\n-a\n+b\n";
        assert!(super::validate_patch_headers(sub, repo, outside_patch).is_err());

        let traversal_patch =
            "--- a/../../etc/passwd\n+++ b/../../etc/passwd\n@@ -1 +1 @@\n-a\n+b\n";
        assert!(super::validate_patch_headers(sub, repo, traversal_patch).is_err());

        let valid_patch =
            "--- a/packages/web/src/App.tsx\n+++ b/packages/web/src/App.tsx\n@@ -1 +1 @@\n-a\n+b\n";
        assert!(super::validate_patch_headers(sub, repo, valid_patch).is_ok());
    }

    #[test]
    fn creates_and_removes_isolated_worktree_outside_main_repo() -> Result<(), AppError> {
        let dir = test_repo("worktree_iso");
        let root = dir.to_string_lossy().to_string();
        let _ = fs::write(dir.join("main.txt"), "hello\n");
        stage_files_with_path(&root, &["main.txt".to_string()], None)?;
        let _ = commit_with_path(&root, "init", false, None)?;

        let created = super::create_worktree_with_env::<std::collections::hash_map::RandomState>(
            &crate::contracts::GitWorktreeCreateRequest {
                project_root: root.clone(),
                branch_name: "feat/iso-agent".to_string(),
                base_ref: None,
            },
            None,
        )?;
        assert!(created.created_branch);
        assert_eq!(created.branch, "feat/iso-agent");
        assert!(created.path.contains(".aiter-worktrees"));
        assert!(!Path::new(&created.path).starts_with(&dir));
        assert!(Path::new(&created.path).join("main.txt").exists());

        super::remove_worktree_with_env::<std::collections::hash_map::RandomState>(
            &root,
            &created.path,
            true,
            None,
        )?;
        assert!(!Path::new(&created.path).exists());

        if let Some(parent) = dir.parent() {
            let _ = fs::remove_dir_all(parent.join(".aiter-worktrees"));
        }
        let _ = fs::remove_dir_all(&dir);
        Ok(())
    }
}
