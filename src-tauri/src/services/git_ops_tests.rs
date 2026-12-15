use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;

use crate::contracts::{GitDiffScope, GitFileStatus, GitHunkAction, GitStashAction};
use crate::error::AppError;
use crate::services::git_service::{diff_file_with_scope, get_status};

use super::{
    apply_hunk_with_path, checkout_branch_with_path, commit_file_diff_with_path, commit_with_path,
    list_branches_and_worktrees_with_path, list_log_with_path, list_stashes_with_path,
    stage_files_with_path, stash_action_with_path, unstage_files_with_path,
};

fn test_repo(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("aiter_gitops_{name}_{}", std::process::id()));
    let _ = fs::remove_dir_all(&dir);
    let _ = fs::create_dir_all(&dir);
    run_git(&dir, &["init"]);
    run_git(&dir, &["config", "core.autocrlf", "false"]);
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
        .is_ok_and(|o| o.status.success());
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
    assert_ne!(c1.hash, "");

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

    let traversal_patch = "--- a/../../etc/passwd\n+++ b/../../etc/passwd\n@@ -1 +1 @@\n-a\n+b\n";
    assert!(super::validate_patch_headers(sub, repo, traversal_patch).is_err());

    let valid_patch =
        "--- a/packages/web/src/App.tsx\n+++ b/packages/web/src/App.tsx\n@@ -1 +1 @@\n-a\n+b\n";
    assert!(super::validate_patch_headers(sub, repo, valid_patch).is_ok());

    let verbatim_sub = Path::new("//?/C:/repo/packages/web");
    let disk_repo = Path::new("C:/repo");
    assert!(super::validate_patch_headers(verbatim_sub, disk_repo, valid_patch).is_ok());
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

#[test]
fn review_uses_requested_commit_for_both_text_and_patch() -> Result<(), AppError> {
    use crate::services::git_service::diff_file_against;
    let dir = test_repo("review_base");
    let root = dir.to_string_lossy();
    for text in ["first", "second", "third"] {
        assert!(fs::write(dir.join("a.txt"), format!("{text}\n")).is_ok());
        run_git(&dir, &["add", "a.txt"]);
        run_git(&dir, &["commit", "-m", text]);
    }
    run_git(&dir, &["branch", "-M", "main"]);
    assert!(fs::write(dir.join("a.txt"), "working\n").is_ok());
    let read = |base: &str| {
        diff_file_against::<std::collections::hash_map::RandomState>(
            &root,
            "a.txt",
            GitDiffScope::Head,
            Some(base),
            None,
        )
    };
    for (base, expected) in [
        ("main", "third"),
        ("HEAD", "third"),
        ("HEAD~1", "second"),
        ("HEAD~2", "first"),
    ] {
        let result = read(base)?;
        assert_eq!(result.original_content, format!("{expected}\n"));
        assert_eq!(result.modified_content, "working\n");
        assert!(result.unified_patch.contains(&format!("-{expected}\n")));
    }
    assert!(read("absent-ref").is_err());
    let _ = fs::remove_dir_all(dir);
    Ok(())
}
