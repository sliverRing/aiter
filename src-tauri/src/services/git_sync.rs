use std::collections::HashMap;
use std::hash::BuildHasher;
use std::path::Path;
use std::process::Stdio;
use std::time::Duration;

use crate::contracts::{GitSyncAction, GitSyncResult};
use crate::error::{AppError, ErrorCode};
use crate::services::env_probe::{wait_child_with_timeout, ChildTimedOutput};
use crate::services::git_ops::{clean_git_error_text, summarize_sync_output};
use crate::services::git_service::git_command;

fn run_git_timed<S: BuildHasher>(
    git_bin: &str,
    canon_root: &Path,
    env_map: Option<&HashMap<String, String, S>>,
    args: &[String],
    timeout_secs: u64,
) -> Result<ChildTimedOutput, AppError> {
    let mut cmd = git_command(git_bin, canon_root, env_map);
    cmd.args(args)
        .env("GIT_TERMINAL_PROMPT", "0")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    let child = cmd
        .spawn()
        .map_err(|e| AppError::new(ErrorCode::GitError, e.to_string()))?;
    let timed = wait_child_with_timeout(child, Duration::from_secs(timeout_secs), 2 * 1024 * 1024)
        .map_err(|e| AppError::new(ErrorCode::GitError, e.to_string()))?;
    if timed.timed_out {
        return Err(AppError::new(
            ErrorCode::Timeout,
            format!("Git remote operation timed out after {timeout_secs}s"),
        ));
    }
    Ok(timed)
}

fn timed_git_err(timed: &ChildTimedOutput, fallback: &str) -> AppError {
    let stderr = clean_git_error_text(&String::from_utf8_lossy(&timed.stderr));
    let stdout = clean_git_error_text(&String::from_utf8_lossy(&timed.stdout));
    let msg = if !stderr.is_empty() {
        stderr
    } else if !stdout.is_empty() {
        stdout
    } else {
        fallback.to_string()
    };
    AppError::new(ErrorCode::GitError, msg)
}

fn resolve_primary_remote<S: BuildHasher>(
    git_bin: &str,
    canon_root: &Path,
    branch: Option<&str>,
    env_map: Option<&HashMap<String, String, S>>,
) -> Result<String, AppError> {
    if let Some(br) = branch {
        let cfg_key = format!("branch.{br}.remote");
        if let Some(configured) = git_command(git_bin, canon_root, env_map)
            .args(["config", "--get", &cfg_key])
            .stdin(Stdio::null())
            .stderr(Stdio::null())
            .output()
            .ok()
            .filter(|o| o.status.success())
            .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string())
            .filter(|s| !s.is_empty())
        {
            return Ok(configured);
        }
    }
    let remotes_out = git_command(git_bin, canon_root, env_map)
        .arg("remote")
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .output()
        .map_err(|e| AppError::new(ErrorCode::GitError, e.to_string()))?;
    let remotes: Vec<String> = String::from_utf8_lossy(&remotes_out.stdout)
        .lines()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToString::to_string)
        .collect();
    remotes
        .iter()
        .find(|r| r.as_str() == "origin")
        .or_else(|| remotes.first())
        .cloned()
        .ok_or_else(|| {
            AppError::new(
                ErrorCode::GitError,
                "No Git remote configured for this repository",
            )
        })
}

pub(crate) fn force_push_with_verified_lease<S: BuildHasher>(
    git_bin: &str,
    canon_root: &Path,
    env_map: Option<&HashMap<String, String, S>>,
) -> Result<GitSyncResult, AppError> {
    let branch = git_command(git_bin, canon_root, env_map)
        .args(["symbolic-ref", "--quiet", "--short", "HEAD"])
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .output()
        .ok()
        .filter(|o| o.status.success())
        .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string())
        .filter(|s| !s.is_empty())
        .ok_or_else(|| {
            AppError::new(
                ErrorCode::GitError,
                "Cannot force push from detached HEAD state",
            )
        })?;
    let head_oid = git_command(git_bin, canon_root, env_map)
        .args(["rev-parse", "--verify", "HEAD"])
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .output()
        .ok()
        .filter(|o| o.status.success())
        .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string())
        .filter(|s| !s.is_empty())
        .ok_or_else(|| AppError::new(ErrorCode::GitError, "Cannot resolve local HEAD commit"))?;

    let remote = resolve_primary_remote(git_bin, canon_root, Some(&branch), env_map)?;
    let pushurl_key = format!("remote.{remote}.pushurl");
    let pushurls: Vec<String> = git_command(git_bin, canon_root, env_map)
        .args(["config", "--get-all", &pushurl_key])
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .output()
        .ok()
        .filter(|o| o.status.success())
        .map(|o| {
            String::from_utf8_lossy(&o.stdout)
                .lines()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(ToString::to_string)
                .collect()
        })
        .unwrap_or_default();
    let targets = if pushurls.is_empty() {
        vec![remote.clone()]
    } else {
        pushurls
    };

    let ref_full = format!("refs/heads/{branch}");
    let mut last_summary = String::new();
    for target in &targets {
        let sum = push_single_target_with_lease(
            git_bin, canon_root, env_map, target, &ref_full, &head_oid,
        )?;
        if !sum.is_empty() {
            last_summary = sum;
        }
    }

    let tracking_ref = format!("refs/remotes/{remote}/{branch}");
    let _ = git_command(git_bin, canon_root, env_map)
        .args(["update-ref", &tracking_ref, &head_oid])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status();
    let _ = git_command(git_bin, canon_root, env_map)
        .args([
            "branch",
            "--set-upstream-to",
            &format!("{remote}/{branch}"),
            &branch,
        ])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status();

    Ok(GitSyncResult {
        action: GitSyncAction::PushForceWithLease,
        summary: last_summary,
    })
}

fn push_single_target_with_lease<S: BuildHasher>(
    git_bin: &str,
    canon_root: &Path,
    env_map: Option<&HashMap<String, String, S>>,
    target: &str,
    ref_full: &str,
    head_oid: &str,
) -> Result<String, AppError> {
    let ls_args = vec![
        "ls-remote".to_string(),
        "--heads".to_string(),
        target.to_string(),
        ref_full.to_string(),
    ];
    let ls_out = run_git_timed(git_bin, canon_root, env_map, &ls_args, 45)?;
    if !ls_out.status.is_some_and(|s| s.success()) {
        return Err(timed_git_err(&ls_out, "git ls-remote failed"));
    }
    let remote_oid = String::from_utf8_lossy(&ls_out.stdout)
        .lines()
        .next()
        .and_then(|l| l.split_whitespace().next())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToString::to_string);

    if remote_oid.as_deref() == Some(head_oid) {
        return Ok("Everything up-to-date".to_string());
    }
    let lease_arg = if let Some(ref oid) = remote_oid {
        let commit_spec = format!("{oid}^{{commit}}");
        let known_locally = git_command(git_bin, canon_root, env_map)
            .args(["cat-file", "-e", &commit_spec])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .is_ok_and(|s| s.success());
        if !known_locally {
            let short = oid.chars().take(7).collect::<String>();
            return Err(AppError::new(
                ErrorCode::GitError,
                format!(
                    "Remote '{target}' has unseen commit {short} not fetched locally; fetch or pull first"
                ),
            ));
        }
        format!("--force-with-lease={ref_full}:{oid}")
    } else {
        format!("--force-with-lease={ref_full}:")
    };

    let push_args = vec![
        "push".to_string(),
        lease_arg,
        target.to_string(),
        format!("HEAD:{ref_full}"),
    ];
    let push_out = run_git_timed(git_bin, canon_root, env_map, &push_args, 120)?;
    if !push_out.status.is_some_and(|s| s.success()) {
        return Err(timed_git_err(
            &push_out,
            "git push --force-with-lease failed",
        ));
    }
    Ok(summarize_sync_output(
        &String::from_utf8_lossy(&push_out.stdout),
        &String::from_utf8_lossy(&push_out.stderr),
    ))
}
