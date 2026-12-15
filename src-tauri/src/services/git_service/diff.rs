use super::{
    env_map_from_path, get_status_with_env, git_command, path_env_from_map,
    read_git_object_with_env, resolve_git_bin, resolve_repo_prefix_with_env,
};
use crate::contracts::{GitDiffResult, GitDiffScope, GitFileStatus};
use crate::error::{AppError, ErrorCode};
use crate::services::fs_service::{
    decode_text_bytes, read_bounded_file, resolve_safe_path, MAX_PEEK_READ_BYTES,
};
use std::collections::HashMap;
use std::hash::BuildHasher;
use std::path::Path;
use std::process::Stdio;

pub fn diff_file(project_root: &str, rel_path: &str) -> Result<GitDiffResult, AppError> {
    diff_file_with_path(project_root, rel_path, None)
}

pub fn diff_file_with_path(
    project_root: &str,
    rel_path: &str,
    path_env: Option<&str>,
) -> Result<GitDiffResult, AppError> {
    diff_file_with_scope(project_root, rel_path, GitDiffScope::Head, path_env)
}

fn is_tracked_in_index<S: BuildHasher>(
    git_bin: &str,
    canon_root: &Path,
    norm_rel: &str,
    env_map: Option<&HashMap<String, String, S>>,
) -> bool {
    git_command(git_bin, canon_root, env_map)
        .args(["ls-files", "--error-unmatch", "--", norm_rel])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .is_ok_and(|s| s.success())
}

pub(crate) fn resolve_review_commit<S: BuildHasher>(
    root: &str,
    reference: &str,
    env_map: Option<&HashMap<String, String, S>>,
) -> Result<String, AppError> {
    let invalid = || AppError::new(ErrorCode::InvalidInput, "Invalid Git review base");
    if reference.is_empty()
        || reference.starts_with('-')
        || reference.contains(':')
        || reference.contains("..")
        || reference.chars().any(char::is_whitespace)
    {
        return Err(invalid());
    }
    let bin = resolve_git_bin(path_env_from_map(env_map));
    git_command(&bin, Path::new(root), env_map)
        .args([
            "rev-parse",
            "--verify",
            "--end-of-options",
            &format!("{reference}^{{commit}}"),
        ])
        .stdin(Stdio::null())
        .output()
        .ok()
        .filter(|out| out.status.success())
        .map(|out| String::from_utf8_lossy(&out.stdout).trim().to_owned())
        .filter(|oid| matches!(oid.len(), 40 | 64) && oid.bytes().all(|b| b.is_ascii_hexdigit()))
        .ok_or_else(invalid)
}

fn run_scoped_diff_patch<S: BuildHasher>(
    git_bin: &str,
    canon_root: &Path,
    norm_rel: &str,
    scope: GitDiffScope,
    base: &str,
    env_map: Option<&HashMap<String, String, S>>,
) -> String {
    let mut cmd = git_command(git_bin, canon_root, env_map);
    cmd.args(["-c", "core.quotepath=false", "diff"]);
    match scope {
        GitDiffScope::Head => {
            cmd.arg(base);
        }
        GitDiffScope::Staged => {
            cmd.arg("--cached");
        }
        GitDiffScope::Worktree => {}
    }
    cmd.args(["--", norm_rel])
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .output()
        .ok()
        .filter(|out| out.status.success())
        .map_or_default(|out| String::from_utf8_lossy(&out.stdout).to_string())
}

pub fn diff_file_with_scope(
    project_root: &str,
    rel_path: &str,
    scope: GitDiffScope,
    path_env: Option<&str>,
) -> Result<GitDiffResult, AppError> {
    let env_map = env_map_from_path(path_env);
    diff_file_with_scope_and_env(project_root, rel_path, scope, env_map.as_ref())
}

pub fn diff_file_with_scope_and_env<S: BuildHasher>(
    project_root: &str,
    rel_path: &str,
    scope: GitDiffScope,
    env_map: Option<&HashMap<String, String, S>>,
) -> Result<GitDiffResult, AppError> {
    diff_file_against(project_root, rel_path, scope, None, env_map)
}

pub(crate) fn diff_file_against<S: BuildHasher>(
    project_root: &str,
    rel_path: &str,
    scope: GitDiffScope,
    base_ref: Option<&str>,
    env_map: Option<&HashMap<String, String, S>>,
) -> Result<GitDiffResult, AppError> {
    if base_ref.is_some() && scope != GitDiffScope::Head {
        return Err(AppError::new(
            ErrorCode::InvalidInput,
            "Review base requires working copy diff",
        ));
    }
    let pinned = base_ref
        .map(|r| resolve_review_commit(project_root, r, env_map))
        .transpose()?;
    let base = pinned.as_deref().unwrap_or("HEAD");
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
    let snap = get_status_with_env(project_root, env_map)?;
    let status = match scope {
        GitDiffScope::Staged => snap.staged_entries.get(&norm_rel),
        GitDiffScope::Worktree => snap.unstaged_entries.get(&norm_rel),
        GitDiffScope::Head => snap.entries.get(&norm_rel),
    }
    .or_else(|| snap.entries.get(&norm_rel))
    .copied()
    .unwrap_or(GitFileStatus::Modified);

    let head_spec = format!("{base}:{prefix}{norm_rel}");
    let index_spec = format!(":0:{prefix}{norm_rel}");
    let max_bytes = usize::try_from(MAX_PEEK_READ_BYTES).unwrap_or(2_097_152);

    let raw_orig = match scope {
        GitDiffScope::Head | GitDiffScope::Staged => {
            read_git_object_with_env(&git_bin, &canon_root, &head_spec, env_map)
        }
        GitDiffScope::Worktree
            if is_tracked_in_index(&git_bin, &canon_root, &norm_rel, env_map) =>
        {
            read_git_object_with_env(&git_bin, &canon_root, &index_spec, env_map)
        }
        GitDiffScope::Worktree => Vec::new(),
    };
    let orig_truncated = raw_orig.len() > max_bytes;
    let orig_slice = if orig_truncated {
        &raw_orig[..max_bytes]
    } else {
        &raw_orig
    };

    let (raw_mod, mod_truncated) = match scope {
        GitDiffScope::Staged => {
            let blob = read_git_object_with_env(&git_bin, &canon_root, &index_spec, env_map);
            let truncated = blob.len() > max_bytes;
            let sliced = if truncated {
                blob[..max_bytes].to_vec()
            } else {
                blob
            };
            (sliced, truncated)
        }
        GitDiffScope::Head | GitDiffScope::Worktree => {
            if target_path.is_file() {
                let (bytes, _, truncated) = read_bounded_file(&target_path)?;
                (bytes, truncated)
            } else {
                (Vec::new(), false)
            }
        }
    };

    let (original_content, orig_bin) = decode_text_bytes(orig_slice, orig_truncated);
    let (modified_content, mod_bin) = decode_text_bytes(&raw_mod, mod_truncated);
    let is_binary = orig_bin || mod_bin;
    let unified_patch = if is_binary {
        String::new()
    } else {
        run_scoped_diff_patch(&git_bin, &canon_root, &norm_rel, scope, base, env_map)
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
        scope,
    })
}
