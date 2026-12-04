use std::collections::{BTreeSet, HashMap};
use std::hash::BuildHasher;
use std::path::{Path, PathBuf};
use std::process::Stdio;

use crate::contracts::{
    GitWorktreeItem, OmniWorktreeEntry, OmniWorktreeListResult, OmniWorktreeMergeCheckResult,
    OmniWorktreeMergeResult,
};
use crate::error::{AppError, ErrorCode};
use crate::services::fs_service::resolve_safe_path;
use crate::services::git_ops;
use crate::services::git_service::{git_command, path_env_from_map, resolve_git_bin};

const MAX_LISTED_FILES: usize = 200;
const MAX_REVIEW_FILES: usize = 50;

fn count_dirty_files<S: BuildHasher>(
    git_bin: &str,
    dir: &Path,
    env_map: Option<&HashMap<String, String, S>>,
) -> usize {
    let Ok(out) = git_command(git_bin, dir, env_map)
        .args(["status", "--porcelain"])
        .stdin(Stdio::null())
        .output()
    else {
        return 0;
    };
    if !out.status.success() {
        return 0;
    }
    String::from_utf8_lossy(&out.stdout)
        .lines()
        .filter(|line| !line.trim().is_empty())
        .count()
}

fn collect_dirty_rel_paths<S: BuildHasher>(
    git_bin: &str,
    dir: &Path,
    env_map: Option<&HashMap<String, String, S>>,
) -> Vec<String> {
    let Ok(out) = git_command(git_bin, dir, env_map)
        .args(["status", "--porcelain=v1", "-uall"])
        .stdin(Stdio::null())
        .output()
    else {
        return Vec::new();
    };
    if !out.status.success() {
        return Vec::new();
    }
    let mut paths = Vec::new();
    for line in String::from_utf8_lossy(&out.stdout).lines() {
        if line.len() < 4 {
            continue;
        }
        let raw = line[3..].trim();
        let cleaned = raw
            .rsplit_once(" -> ")
            .map_or(raw, |(_, after)| after)
            .trim_matches('"')
            .replace('\\', "/");
        if !cleaned.is_empty() {
            paths.push(cleaned);
        }
    }
    paths
}

fn rev_list_counts<S: BuildHasher>(
    git_bin: &str,
    repo_dir: &Path,
    base: &str,
    target: &str,
    env_map: Option<&HashMap<String, String, S>>,
) -> (usize, usize) {
    if base.trim().is_empty() || target.trim().is_empty() || base == target {
        return (0, 0);
    }
    let range = format!("{base}...{target}");
    let Ok(out) = git_command(git_bin, repo_dir, env_map)
        .args(["rev-list", "--left-right", "--count", &range])
        .stdin(Stdio::null())
        .output()
    else {
        return (0, 0);
    };
    if !out.status.success() {
        return (0, 0);
    }
    let text = String::from_utf8_lossy(&out.stdout);
    let mut parts = text.split_whitespace();
    let behind = parts
        .next()
        .and_then(|s| s.parse::<usize>().ok())
        .unwrap_or(0);
    let ahead = parts
        .next()
        .and_then(|s| s.parse::<usize>().ok())
        .unwrap_or(0);
    (ahead, behind)
}

fn diff_name_only<S: BuildHasher>(
    git_bin: &str,
    repo_dir: &Path,
    base: &str,
    target: &str,
    limit: usize,
    env_map: Option<&HashMap<String, String, S>>,
) -> Vec<String> {
    if base.trim().is_empty() || target.trim().is_empty() || base == target {
        return Vec::new();
    }
    let range = format!("{base}...{target}");
    let Ok(out) = git_command(git_bin, repo_dir, env_map)
        .args(["diff", "--name-only", &range])
        .stdin(Stdio::null())
        .output()
    else {
        return Vec::new();
    };
    if !out.status.success() {
        return Vec::new();
    }
    String::from_utf8_lossy(&out.stdout)
        .lines()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .take(limit)
        .map(|s| s.replace('\\', "/"))
        .collect()
}

fn parse_merge_tree_conflicts(stdout: &str) -> Vec<String> {
    let mut seen = BTreeSet::new();
    let mut files = Vec::new();
    for line in stdout.lines().skip(1) {
        if let Some((_, file)) = line.split_once('\t') {
            let clean = file.trim().replace('\\', "/");
            if !clean.is_empty() && seen.insert(clean.clone()) {
                files.push(clean);
            }
            continue;
        }
        if let Some(rest) = line.strip_prefix("CONFLICT (") {
            if let Some((_, desc)) = rest.split_once("): ") {
                let candidate = desc
                    .rsplit(" in ")
                    .next()
                    .unwrap_or("")
                    .trim()
                    .trim_matches('"');
                if !candidate.is_empty() && !candidate.contains(' ') {
                    let clean = candidate.replace('\\', "/");
                    if seen.insert(clean.clone()) {
                        files.push(clean);
                    }
                }
            }
        }
    }
    files.truncate(MAX_LISTED_FILES);
    files
}

fn repo_context<S: BuildHasher>(
    project_root: &str,
    env_map: Option<&HashMap<String, String, S>>,
) -> Result<(PathBuf, String), AppError> {
    let (canon_root, _) = resolve_safe_path(project_root, "", true)?;
    let git_bin = resolve_git_bin(path_env_from_map(env_map));
    Ok((canon_root, git_bin))
}

fn find_linked_worktree<'a>(
    worktrees: &'a [GitWorktreeItem],
    branch: &str,
) -> Option<&'a GitWorktreeItem> {
    worktrees
        .iter()
        .find(|wt| !wt.is_current && !wt.is_bare && wt.branch.as_deref() == Some(branch))
        .or_else(|| {
            worktrees
                .iter()
                .find(|wt| !wt.is_bare && wt.branch.as_deref() == Some(branch))
        })
}

/// Inspect active worktrees in `project_root` with ahead/behind counts and dirty counts.
///
/// # Errors
/// Returns an `AppError` when `project_root` is invalid or git queries fail.
pub fn inspect_worktrees_with_env<S: BuildHasher>(
    project_root: &str,
    base_branch_opt: Option<&str>,
    env_map: Option<&HashMap<String, String, S>>,
) -> Result<OmniWorktreeListResult, AppError> {
    let (canon_root, git_bin) = repo_context(project_root, env_map)?;
    let overview = git_ops::list_branches_and_worktrees_with_env(project_root, env_map)?;
    let base_branch = base_branch_opt
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .or_else(|| overview.current_branch.clone());

    let mut entries = Vec::with_capacity(overview.worktrees.len());
    for wt in overview.worktrees {
        let dirty_count = if wt.is_bare {
            0
        } else {
            count_dirty_files(&git_bin, Path::new(&wt.path), env_map)
        };
        let (ahead_count, behind_count) = match (base_branch.as_deref(), wt.branch.as_deref()) {
            (Some(base), Some(br)) if !wt.is_bare && base != br => {
                rev_list_counts(&git_bin, &canon_root, base, br, env_map)
            }
            _ => (0, 0),
        };
        entries.push(OmniWorktreeEntry {
            path: wt.path,
            branch: wt.branch,
            head: wt.head_short,
            is_main: wt.is_current,
            is_bare: wt.is_bare,
            ahead_count,
            behind_count,
            dirty_count,
            pane_ids: Vec::new(),
        });
    }

    Ok(OmniWorktreeListResult {
        project_root: canon_root.to_string_lossy().to_string(),
        base_branch,
        worktrees: entries,
    })
}

/// Run a non-mutating conflict and status check (`git merge-tree --write-tree`) before merging.
///
/// # Errors
/// Returns an `AppError` when branches are missing, identical, or `git merge-tree` fails.
pub fn check_worktree_merge_with_env<S: BuildHasher>(
    project_root: &str,
    branch: &str,
    base_branch_opt: Option<&str>,
    env_map: Option<&HashMap<String, String, S>>,
) -> Result<OmniWorktreeMergeCheckResult, AppError> {
    let source_branch = branch.trim();
    if source_branch.is_empty() {
        return Err(AppError::new(
            ErrorCode::InvalidInput,
            "branch must not be empty",
        ));
    }
    let (canon_root, git_bin) = repo_context(project_root, env_map)?;
    let overview = git_ops::list_branches_and_worktrees_with_env(project_root, env_map)?;
    if !overview.branches.iter().any(|b| b.name == source_branch) {
        return Err(AppError::new(
            ErrorCode::GitError,
            format!("WORKTREE_BRANCH_NOT_FOUND: Branch `{source_branch}` does not exist"),
        ));
    }
    let base_branch = base_branch_opt
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .or(overview.current_branch)
        .ok_or_else(|| {
            AppError::new(
                ErrorCode::GitError,
                "HEAD_DETACHED: Resolve a target branch or pass `baseBranch` explicitly",
            )
        })?;
    if base_branch == source_branch {
        return Err(AppError::new(
            ErrorCode::InvalidInput,
            format!("INVALID_INPUT: Source and base branch are both `{source_branch}`"),
        ));
    }

    let base_dirty_count = count_dirty_files(&git_bin, &canon_root, env_map);
    let worktree_dirty_count = find_linked_worktree(&overview.worktrees, source_branch)
        .map_or(0, |wt| {
            count_dirty_files(&git_bin, Path::new(&wt.path), env_map)
        });
    let (ahead_count, behind_count) =
        rev_list_counts(&git_bin, &canon_root, &base_branch, source_branch, env_map);
    let changed_files = diff_name_only(
        &git_bin,
        &canon_root,
        &base_branch,
        source_branch,
        MAX_LISTED_FILES,
        env_map,
    );

    let out = git_command(&git_bin, &canon_root, env_map)
        .args(["merge-tree", "--write-tree", &base_branch, source_branch])
        .stdin(Stdio::null())
        .output()
        .map_err(|e| AppError::new(ErrorCode::GitError, e.to_string()))?;

    let (has_conflicts, conflict_files) = match out.status.code() {
        Some(0) => (false, Vec::new()),
        Some(1) => (
            true,
            parse_merge_tree_conflicts(&String::from_utf8_lossy(&out.stdout)),
        ),
        _ => {
            let err_text = git_ops::clean_git_error_text(&String::from_utf8_lossy(&out.stderr));
            return Err(AppError::new(
                ErrorCode::GitError,
                if err_text.is_empty() {
                    "git merge-tree preflight failed".to_string()
                } else {
                    err_text
                },
            ));
        }
    };

    let can_merge_cleanly = !has_conflicts && base_dirty_count == 0 && worktree_dirty_count == 0;
    Ok(OmniWorktreeMergeCheckResult {
        base_branch,
        source_branch: source_branch.to_string(),
        ahead_count,
        behind_count,
        base_dirty_count,
        worktree_dirty_count,
        can_merge_cleanly,
        has_conflicts,
        conflict_files,
        changed_files,
    })
}

/// Merge a worktree branch into the current main repository branch after clean preflight checks.
///
/// # Errors
/// Returns an `AppError` when branch mismatch, dirty state, merge conflicts, or git errors occur.
pub fn merge_worktree_with_env<S: BuildHasher>(
    project_root: &str,
    branch: &str,
    base_branch_opt: Option<&str>,
    remove_worktree: bool,
    env_map: Option<&HashMap<String, String, S>>,
) -> Result<OmniWorktreeMergeResult, AppError> {
    let check = check_worktree_merge_with_env(project_root, branch, base_branch_opt, env_map)?;
    let (canon_root, git_bin) = repo_context(project_root, env_map)?;
    let overview = git_ops::list_branches_and_worktrees_with_env(project_root, env_map)?;

    if overview.current_branch.as_deref() != Some(check.base_branch.as_str()) {
        return Err(AppError::new(
            ErrorCode::GitError,
            format!(
                "BRANCH_MISMATCH: Main repository must have `{}` checked out to merge",
                check.base_branch
            ),
        ));
    }
    if check.base_dirty_count > 0 {
        return Err(AppError::new(
            ErrorCode::GitError,
            format!(
                "DIRTY_WORKSPACE: Main repository has {} uncommitted change(s)",
                check.base_dirty_count
            ),
        ));
    }
    if check.worktree_dirty_count > 0 {
        return Err(AppError::new(
            ErrorCode::GitError,
            format!(
                "DIRTY_WORKTREE: Worktree for `{}` has {} uncommitted change(s)",
                check.source_branch, check.worktree_dirty_count
            ),
        ));
    }
    if check.has_conflicts {
        return Err(AppError::new(
            ErrorCode::GitError,
            format!(
                "MERGE_CONFLICT: Conflicts in {} file(s): {}",
                check.conflict_files.len(),
                check.conflict_files.join(", ")
            ),
        ));
    }

    let merge_out = git_command(&git_bin, &canon_root, env_map)
        .args(["merge", "--no-edit", &check.source_branch])
        .stdin(Stdio::null())
        .output()
        .map_err(|e| AppError::new(ErrorCode::GitError, e.to_string()))?;
    if !merge_out.status.success() {
        let stderr = git_ops::clean_git_error_text(&String::from_utf8_lossy(&merge_out.stderr));
        let stdout = git_ops::clean_git_error_text(&String::from_utf8_lossy(&merge_out.stdout));
        return Err(AppError::new(
            ErrorCode::GitError,
            if stderr.is_empty() { stdout } else { stderr },
        ));
    }

    let rev_out = git_command(&git_bin, &canon_root, env_map)
        .args(["rev-parse", "--short", "HEAD"])
        .stdin(Stdio::null())
        .output()
        .ok()
        .filter(|o| o.status.success());
    let merge_commit = rev_out
        .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string())
        .filter(|s| !s.is_empty());

    let mut worktree_removed = false;
    if remove_worktree {
        if let Some(wt) = overview.worktrees.iter().find(|w| {
            !w.is_current && !w.is_bare && w.branch.as_deref() == Some(&check.source_branch)
        }) {
            git_ops::remove_worktree_with_env(project_root, &wt.path, false, env_map)?;
            worktree_removed = true;
        }
    }

    Ok(OmniWorktreeMergeResult {
        base_branch: check.base_branch,
        source_branch: check.source_branch,
        merge_commit,
        merged_files: check.changed_files,
        worktree_removed,
    })
}

pub struct ReviewScopeFiles {
    pub files: Vec<String>,
    pub base_ref: Option<String>,
    pub worktree_root: Option<String>,
}

/// Collect modified/uncommitted relative file paths for multi-file Glass review.
///
/// # Errors
/// Returns an `AppError` when the project root or requested worktree cannot be resolved.
pub fn collect_review_scope_files_with_env<S: BuildHasher>(
    project_root: &str,
    worktree_branch: Option<&str>,
    base_ref_opt: Option<&str>,
    env_map: Option<&HashMap<String, String, S>>,
) -> Result<ReviewScopeFiles, AppError> {
    let (canon_root, git_bin) = repo_context(project_root, env_map)?;
    let overview = git_ops::list_branches_and_worktrees_with_env(project_root, env_map)?;

    let mut seen = BTreeSet::new();
    let mut files = Vec::new();
    let mut push_path = |p: String| {
        if files.len() < MAX_REVIEW_FILES && seen.insert(p.clone()) {
            files.push(p);
        }
    };

    if let Some(branch) = worktree_branch.map(str::trim).filter(|s| !s.is_empty()) {
        let wt = find_linked_worktree(&overview.worktrees, branch).ok_or_else(|| {
            AppError::new(
                ErrorCode::GitError,
                format!("WORKTREE_NOT_FOUND: No active worktree on branch `{branch}`"),
            )
        })?;
        let base_ref = base_ref_opt
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .or(overview.current_branch)
            .unwrap_or_else(|| "HEAD".to_string());
        for p in diff_name_only(
            &git_bin,
            &canon_root,
            &base_ref,
            branch,
            MAX_REVIEW_FILES,
            env_map,
        ) {
            push_path(p);
        }
        for p in collect_dirty_rel_paths(&git_bin, Path::new(&wt.path), env_map) {
            push_path(p);
        }
        return Ok(ReviewScopeFiles {
            files,
            base_ref: Some(base_ref),
            worktree_root: Some(wt.path.clone()),
        });
    }

    for p in collect_dirty_rel_paths(&git_bin, &canon_root, env_map) {
        push_path(p);
    }
    let resolved_base = base_ref_opt
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    if let Some(ref base) = resolved_base {
        if let Some(ref current) = overview.current_branch {
            for p in diff_name_only(
                &git_bin,
                &canon_root,
                base,
                current,
                MAX_REVIEW_FILES,
                env_map,
            ) {
                push_path(p);
            }
        }
    }
    Ok(ReviewScopeFiles {
        files,
        base_ref: resolved_base,
        worktree_root: None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::contracts::GitWorktreeCreateRequest;
    use tempfile::TempDir;

    fn run_git(dir: &Path, args: &[&str]) -> Result<String, String> {
        let out = std::process::Command::new("git")
            .args(args)
            .current_dir(dir)
            .output()
            .map_err(|e| e.to_string())?;
        if !out.status.success() {
            return Err(String::from_utf8_lossy(&out.stderr).to_string());
        }
        Ok(String::from_utf8_lossy(&out.stdout).to_string())
    }

    fn init_repo() -> Result<(TempDir, PathBuf), String> {
        let dir = TempDir::new().map_err(|e| e.to_string())?;
        let root = dir.path().join("repo");
        std::fs::create_dir_all(&root).map_err(|e| e.to_string())?;
        run_git(&root, &["init", "-b", "main"])?;
        run_git(&root, &["config", "user.email", "test@aiter.local"])?;
        run_git(&root, &["config", "user.name", "Aiter Test"])?;
        std::fs::write(root.join("shared.txt"), "base line\n").map_err(|e| e.to_string())?;
        run_git(&root, &["add", "shared.txt"])?;
        run_git(&root, &["commit", "-m", "initial commit"])?;
        Ok((dir, root))
    }

    #[test]
    fn inspects_checks_conflicts_and_merges_clean_worktree() -> Result<(), String> {
        let (_dir, root) = init_repo()?;
        let root_str = root.to_string_lossy().to_string();

        let created = git_ops::create_worktree_with_env::<std::collections::hash_map::RandomState>(
            &GitWorktreeCreateRequest {
                project_root: root_str.clone(),
                branch_name: "feat/clean-wt".to_string(),
                base_ref: None,
            },
            None,
        )
        .map_err(|e| e.message)?;
        let wt_path = PathBuf::from(&created.path);

        // Dirty file in linked worktree blocks clean merge check until committed
        std::fs::write(wt_path.join("feature.rs"), "pub fn hi() {}\n")
            .map_err(|e| e.to_string())?;
        let listed = inspect_worktrees_with_env::<std::collections::hash_map::RandomState>(
            &root_str, None, None,
        )
        .map_err(|e| e.message)?;
        let linked = listed
            .worktrees
            .iter()
            .find(|w| w.branch.as_deref() == Some("feat/clean-wt"))
            .ok_or("missing linked worktree")?;
        assert_eq!(linked.dirty_count, 1);

        let dirty_check = check_worktree_merge_with_env::<std::collections::hash_map::RandomState>(
            &root_str,
            "feat/clean-wt",
            None,
            None,
        )
        .map_err(|e| e.message)?;
        assert!(!dirty_check.can_merge_cleanly);
        assert_eq!(dirty_check.worktree_dirty_count, 1);

        run_git(&wt_path, &["add", "feature.rs"])?;
        run_git(&wt_path, &["commit", "-m", "add feature"])?;

        let scope = collect_review_scope_files_with_env::<std::collections::hash_map::RandomState>(
            &root_str,
            Some("feat/clean-wt"),
            None,
            None,
        )
        .map_err(|e| e.message)?;
        assert_eq!(scope.base_ref.as_deref(), Some("main"));
        assert_eq!(scope.files, vec!["feature.rs".to_string()]);
        assert!(scope.worktree_root.is_some());

        let clean_check = check_worktree_merge_with_env::<std::collections::hash_map::RandomState>(
            &root_str,
            "feat/clean-wt",
            None,
            None,
        )
        .map_err(|e| e.message)?;
        assert!(clean_check.can_merge_cleanly);
        assert!(!clean_check.has_conflicts);
        assert_eq!(clean_check.ahead_count, 1);
        assert_eq!(clean_check.changed_files, vec!["feature.rs".to_string()]);

        let merged = merge_worktree_with_env::<std::collections::hash_map::RandomState>(
            &root_str,
            "feat/clean-wt",
            None,
            true,
            None,
        )
        .map_err(|e| e.message)?;
        assert!(merged.merge_commit.is_some());
        assert!(merged.worktree_removed);
        assert!(root.join("feature.rs").exists());
        assert!(!wt_path.exists());
        Ok(())
    }

    #[test]
    fn detects_merge_conflicts_without_mutating_working_tree() -> Result<(), String> {
        let (_dir, root) = init_repo()?;
        let root_str = root.to_string_lossy().to_string();

        let created = git_ops::create_worktree_with_env::<std::collections::hash_map::RandomState>(
            &GitWorktreeCreateRequest {
                project_root: root_str.clone(),
                branch_name: "feat/conflict-wt".to_string(),
                base_ref: None,
            },
            None,
        )
        .map_err(|e| e.message)?;
        let wt_path = PathBuf::from(&created.path);

        std::fs::write(root.join("shared.txt"), "main change\n").map_err(|e| e.to_string())?;
        run_git(&root, &["add", "shared.txt"])?;
        run_git(&root, &["commit", "-m", "main edit"])?;

        std::fs::write(wt_path.join("shared.txt"), "worktree change\n")
            .map_err(|e| e.to_string())?;
        run_git(&wt_path, &["add", "shared.txt"])?;
        run_git(&wt_path, &["commit", "-m", "worktree edit"])?;

        let check = check_worktree_merge_with_env::<std::collections::hash_map::RandomState>(
            &root_str,
            "feat/conflict-wt",
            None,
            None,
        )
        .map_err(|e| e.message)?;
        assert!(check.has_conflicts);
        assert!(!check.can_merge_cleanly);
        assert_eq!(check.conflict_files, vec!["shared.txt".to_string()]);

        let err = merge_worktree_with_env::<std::collections::hash_map::RandomState>(
            &root_str,
            "feat/conflict-wt",
            None,
            false,
            None,
        )
        .err()
        .ok_or("expected merge conflict error")?;
        assert!(err.message.contains("MERGE_CONFLICT"));
        Ok(())
    }
}
