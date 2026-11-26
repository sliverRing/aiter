use std::collections::HashMap;
use std::fs;
use std::path::PathBuf;
use std::process::Command;

use uuid::Uuid;

use super::{create_checkpoint, preview_checkpoint_restore, restore_checkpoint};
use crate::error::AppError;
use crate::services::history::HistoryService;

fn init_temp_repo() -> Result<(PathBuf, PathBuf, HistoryService), AppError> {
    let base = std::env::temp_dir().join(format!("aiter_cp_test_{}", Uuid::new_v4()));
    let repo = base.join("repo");
    let data = base.join("data");
    fs::create_dir_all(&repo).ok();
    fs::create_dir_all(&data).ok();

    let run = |args: &[&str]| {
        let _ = Command::new("git").args(args).current_dir(&repo).output();
    };
    run(&["init"]);
    run(&["config", "user.email", "test@aiter.dev"]);
    run(&["config", "user.name", "Aiter Test"]);
    let _ = fs::write(repo.join("main.rs"), "fn main() { println!(\"v1\"); }\n");
    run(&["add", "."]);
    run(&["commit", "-m", "initial commit"]);

    let hist = HistoryService::new(data.clone())?;
    Ok((base, repo, hist))
}

#[test]
fn checkpoint_captures_without_git_log_or_stash_pollution_and_restores_cleanly(
) -> Result<(), AppError> {
    let (base, repo, hist) = init_temp_repo()?;
    let repo_str = repo.to_string_lossy().to_string();
    let env: Option<&HashMap<String, String>> = None;

    let res = create_checkpoint(&hist, &repo_str, "pane-1", env)?;
    let cp = res
        .checkpoint
        .ok_or_else(|| AppError::new(crate::error::ErrorCode::InternalError, "missing cp"))?;

    // Verify zero pollution to git log and git stash
    let log_out = Command::new("git")
        .args(["rev-list", "--count", "HEAD"])
        .current_dir(&repo)
        .output()
        .map_err(|e| AppError::new(crate::error::ErrorCode::GitError, e.to_string()))?;
    assert_eq!(String::from_utf8_lossy(&log_out.stdout).trim(), "1");

    let stash_out = Command::new("git")
        .args(["stash", "list"])
        .current_dir(&repo)
        .output()
        .map_err(|e| AppError::new(crate::error::ErrorCode::GitError, e.to_string()))?;
    assert!(String::from_utf8_lossy(&stash_out.stdout).trim().is_empty());

    // Simulate agent turn modifying existing file and adding a new file
    fs::write(
        repo.join("main.rs"),
        "fn main() { println!(\"v2-broken\"); }\n",
    )
    .map_err(|e| AppError::new(crate::error::ErrorCode::FsError, e.to_string()))?;
    fs::write(repo.join("extra.rs"), "pub fn extra() {}\n")
        .map_err(|e| AppError::new(crate::error::ErrorCode::FsError, e.to_string()))?;

    let preview = preview_checkpoint_restore(&hist, &repo_str, &cp.id, env)?;
    assert!(!preview.head_moved);
    assert_eq!(preview.changes.len(), 2);

    restore_checkpoint(&hist, &repo_str, &cp.id, env)?;
    let restored_main = fs::read_to_string(repo.join("main.rs")).unwrap_or_default();
    assert_eq!(restored_main, "fn main() { println!(\"v1\"); }\n");
    assert!(!repo.join("extra.rs").exists());

    // Simulate Aider-style commit moving HEAD
    fs::write(repo.join("main.rs"), "fn main() { println!(\"v3\"); }\n")
        .map_err(|e| AppError::new(crate::error::ErrorCode::FsError, e.to_string()))?;
    let _ = Command::new("git")
        .args(["commit", "-am", "aider auto commit"])
        .current_dir(&repo)
        .output();
    let after_commit = preview_checkpoint_restore(&hist, &repo_str, &cp.id, env)?;
    assert!(after_commit.head_moved);
    assert_eq!(
        after_commit.head_commit_summary.as_deref(),
        Some("aider auto commit")
    );

    let _ = fs::remove_dir_all(&base);
    Ok(())
}
