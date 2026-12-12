use std::collections::HashMap;
use std::hash::BuildHasher;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

use crate::contracts::{GitDiffResult, GitDiffScope, GitFileStatus, GitStatusSnapshot};
use crate::error::{AppError, ErrorCode};
#[cfg(not(windows))]
use crate::services::env_probe::find_executable_in_path;
use crate::services::{
    config_io::detect_git_branch_with_path,
    fs_service::{
        decode_text_bytes, read_bounded_file, resolve_safe_path, trash_entry, MAX_PEEK_READ_BYTES,
    },
    platform::{background_command, canonicalize_clean},
};

pub(crate) fn git_command<S: BuildHasher>(
    git_bin: &str,
    cwd: &Path,
    env_map: Option<&HashMap<String, String, S>>,
) -> Command {
    let mut cmd = background_command(git_bin);
    cmd.arg("-C").arg(cwd);
    crate::services::env_probe::apply_env_map(&mut cmd, env_map);
    cmd
}

pub(crate) fn path_env_from_map<S: BuildHasher>(
    env_map: Option<&HashMap<String, String, S>>,
) -> Option<&str> {
    env_map.and_then(|m| m.get("PATH").map(String::as_str))
}

pub(crate) fn env_map_from_path(path_env: Option<&str>) -> Option<HashMap<String, String>> {
    path_env.map(|p| HashMap::from([("PATH".to_string(), p.to_string())]))
}

pub(crate) fn resolve_git_bin(path_env: Option<&str>) -> String {
    #[cfg(windows)]
    return crate::services::windows_git_runtime::resolve_preferred_git_bin(path_env);
    #[cfg(not(windows))]
    path_env
        .and_then(|env_path| find_executable_in_path("git", env_path))
        .map_or_else(|| "git".to_string(), |p| p.to_string_lossy().to_string())
}

pub(crate) fn resolve_repo_prefix_with_env<S: BuildHasher>(
    git_bin: &str,
    canon_root: &Path,
    env_map: Option<&HashMap<String, String, S>>,
) -> Option<String> {
    let out = git_command(git_bin, canon_root, env_map)
        .args(["rev-parse", "--is-inside-work-tree", "--show-prefix"])
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .output()
        .ok()?;
    if !out.status.success() {
        return None;
    }
    let text = String::from_utf8_lossy(&out.stdout);
    let mut lines = text.lines();
    if lines.next()?.trim() != "true" {
        return None;
    }
    let raw_prefix = lines.next().unwrap_or("").trim().replace('\\', "/");
    Some(raw_prefix)
}

pub(crate) fn resolve_repo_toplevel_with_env<S: BuildHasher>(
    git_bin: &str,
    canon_root: &Path,
    env_map: Option<&HashMap<String, String, S>>,
) -> Option<PathBuf> {
    let out = git_command(git_bin, canon_root, env_map)
        .args(["rev-parse", "--show-toplevel"])
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .output()
        .ok()?;
    if !out.status.success() {
        return None;
    }
    let raw = String::from_utf8_lossy(&out.stdout).trim().to_string();
    if raw.is_empty() {
        return None;
    }
    Some(canonicalize_clean(Path::new(&raw)).unwrap_or_else(|_| PathBuf::from(raw)))
}

pub(crate) fn has_head_commit_with_env<S: BuildHasher>(
    git_bin: &str,
    canon_root: &Path,
    env_map: Option<&HashMap<String, String, S>>,
) -> bool {
    git_command(git_bin, canon_root, env_map)
        .args(["rev-parse", "--verify", "HEAD"])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .is_ok_and(|s| s.success())
}

pub(crate) fn read_git_object_with_env<S: BuildHasher>(
    git_bin: &str,
    canon_root: &Path,
    spec: &str,
    env_map: Option<&HashMap<String, String, S>>,
) -> Vec<u8> {
    use std::io::Read;
    const MAX_GIT_OBJECT_BYTES: u64 = 2 * 1024 * 1024;
    let Ok(mut child) = git_command(git_bin, canon_root, env_map)
        .args(["show", spec])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
    else {
        return Vec::new();
    };
    let mut buf = Vec::new();
    if let Some(stdout) = child.stdout.take() {
        let _ = stdout.take(MAX_GIT_OBJECT_BYTES).read_to_end(&mut buf);
    }
    let truncated = buf.len() >= usize::try_from(MAX_GIT_OBJECT_BYTES).unwrap_or(usize::MAX);
    let ok = if truncated {
        let _ = child.kill();
        let _ = child.wait();
        true
    } else {
        child.wait().is_ok_and(|st| st.success())
    };
    if ok {
        buf
    } else {
        Vec::new()
    }
}

pub struct ParsedPorcelainStatus {
    pub entries: HashMap<String, GitFileStatus>,
    pub staged: HashMap<String, GitFileStatus>,
    pub unstaged: HashMap<String, GitFileStatus>,
}

pub fn parse_porcelain_z(raw: &[u8]) -> HashMap<String, GitFileStatus> {
    parse_porcelain_z_with_prefix(raw, "")
}

pub fn parse_porcelain_z_with_prefix(
    raw: &[u8],
    repo_prefix: &str,
) -> HashMap<String, GitFileStatus> {
    parse_porcelain_z_detailed(raw, repo_prefix).entries
}

pub fn parse_porcelain_z_detailed(raw: &[u8], repo_prefix: &str) -> ParsedPorcelainStatus {
    let mut entries = HashMap::new();
    let mut staged = HashMap::new();
    let mut unstaged = HashMap::new();
    let parts: Vec<&[u8]> = raw.split(|&b| b == 0).collect();
    let mut idx = 0_usize;

    while idx < parts.len() {
        let record = parts[idx];
        idx += 1;
        if record.len() < 4 || record[2] != b' ' {
            continue;
        }
        let x = record[0];
        let y = record[1];
        let raw_path = String::from_utf8_lossy(&record[3..]).replace('\\', "/");
        if matches!(x, b'R' | b'C') {
            idx += 1;
        }
        let path = if repo_prefix.is_empty() {
            raw_path
        } else {
            let Some(stripped) = raw_path.strip_prefix(repo_prefix) else {
                continue;
            };
            stripped.to_string()
        };
        if path.is_empty() {
            continue;
        }
        entries.insert(path.clone(), classify_porcelain_pair(x, y));

        if x == b'?' && y == b'?' {
            unstaged.insert(path, GitFileStatus::Untracked);
            continue;
        }
        if is_conflicted_pair(x, y) {
            unstaged.insert(path, GitFileStatus::Conflicted);
            continue;
        }
        if !matches!(x, b' ' | b'?' | b'!') {
            staged.insert(path.clone(), classify_single_porcelain_char(x));
        }
        if !matches!(y, b' ' | b'?' | b'!') {
            unstaged.insert(path, classify_single_porcelain_char(y));
        }
    }

    ParsedPorcelainStatus {
        entries,
        staged,
        unstaged,
    }
}

fn is_conflicted_pair(x: u8, y: u8) -> bool {
    x == b'U' || y == b'U' || (x == b'A' && y == b'A') || (x == b'D' && y == b'D')
}

fn classify_single_porcelain_char(ch: u8) -> GitFileStatus {
    match ch {
        b'D' => GitFileStatus::Deleted,
        b'A' => GitFileStatus::Added,
        b'R' | b'C' => GitFileStatus::Renamed,
        _ => GitFileStatus::Modified,
    }
}

fn classify_porcelain_pair(x: u8, y: u8) -> GitFileStatus {
    if x == b'?' && y == b'?' {
        return GitFileStatus::Untracked;
    }
    if is_conflicted_pair(x, y) {
        return GitFileStatus::Conflicted;
    }
    if x == b'D' || y == b'D' {
        return GitFileStatus::Deleted;
    }
    if x == b'A' || y == b'A' {
        return GitFileStatus::Added;
    }
    if x == b'R' || y == b'R' {
        return GitFileStatus::Renamed;
    }
    GitFileStatus::Modified
}

fn detect_upstream_divergence<S: BuildHasher>(
    git_bin: &str,
    canon_root: &Path,
    env_map: Option<&HashMap<String, String, S>>,
) -> (Option<String>, u32, u32) {
    let upstream_out = git_command(git_bin, canon_root, env_map)
        .args(["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"])
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .output()
        .ok();
    let Some(upstream_out) = upstream_out.filter(|o| o.status.success()) else {
        return (None, 0, 0);
    };
    let upstream = String::from_utf8_lossy(&upstream_out.stdout)
        .trim()
        .to_string();
    if upstream.is_empty() {
        return (None, 0, 0);
    }
    let count_out = git_command(git_bin, canon_root, env_map)
        .args(["rev-list", "--left-right", "--count", "HEAD...@{u}"])
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .output()
        .ok()
        .filter(|o| o.status.success());
    let (ahead, behind) = count_out
        .and_then(|o| {
            let text = String::from_utf8_lossy(&o.stdout);
            let mut parts = text.split_whitespace();
            let a = parts.next()?.parse::<u32>().ok()?;
            let b = parts.next()?.parse::<u32>().ok()?;
            Some((a, b))
        })
        .unwrap_or((0, 0));
    (Some(upstream), ahead, behind)
}

pub fn get_status(project_root: &str) -> Result<GitStatusSnapshot, AppError> {
    get_status_with_path(project_root, None)
}

pub fn get_status_with_path(
    project_root: &str,
    path_env: Option<&str>,
) -> Result<GitStatusSnapshot, AppError> {
    let env_map = env_map_from_path(path_env);
    get_status_with_env(project_root, env_map.as_ref())
}

pub fn get_status_with_env<S: BuildHasher>(
    project_root: &str,
    env_map: Option<&HashMap<String, String, S>>,
) -> Result<GitStatusSnapshot, AppError> {
    let (canon_root, _) = resolve_safe_path(project_root, "", true)?;
    let path_env = path_env_from_map(env_map);
    let git_bin = resolve_git_bin(path_env);
    let Some(repo_prefix) = resolve_repo_prefix_with_env(&git_bin, &canon_root, env_map) else {
        return Ok(GitStatusSnapshot {
            is_repo: false,
            branch: None,
            entries: HashMap::new(),
            staged_entries: HashMap::new(),
            unstaged_entries: HashMap::new(),
            ahead: 0,
            behind: 0,
            upstream: None,
        });
    };

    let output = git_command(&git_bin, &canon_root, env_map)
        .args([
            "--no-optional-locks",
            "-c",
            "core.quotepath=false",
            "status",
            "--porcelain=v1",
            "-z",
            "-uall",
            "--",
            ".",
        ])
        .stdin(Stdio::null())
        .output()
        .map_err(|err| AppError::new(ErrorCode::GitError, err.to_string()))?;

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
        return Err(AppError::new(
            ErrorCode::GitError,
            if stderr.is_empty() {
                "git status failed".to_string()
            } else {
                stderr
            },
        ));
    }

    let parsed = parse_porcelain_z_detailed(&output.stdout, &repo_prefix);
    let (upstream, ahead, behind) = detect_upstream_divergence(&git_bin, &canon_root, env_map);

    Ok(GitStatusSnapshot {
        is_repo: true,
        branch: detect_git_branch_with_path(&canon_root, path_env),
        entries: parsed.entries,
        staged_entries: parsed.staged,
        unstaged_entries: parsed.unstaged,
        ahead,
        behind,
        upstream,
    })
}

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

fn run_scoped_diff_patch<S: BuildHasher>(
    git_bin: &str,
    canon_root: &Path,
    norm_rel: &str,
    scope: GitDiffScope,
    env_map: Option<&HashMap<String, String, S>>,
) -> String {
    let mut cmd = git_command(git_bin, canon_root, env_map);
    cmd.args(["-c", "core.quotepath=false", "diff"]);
    match scope {
        GitDiffScope::Head => {
            cmd.arg("HEAD");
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

    let head_spec = format!("HEAD:{prefix}{norm_rel}");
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
        run_scoped_diff_patch(&git_bin, &canon_root, &norm_rel, scope, env_map)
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

pub fn discard_file(project_root: &str, rel_path: &str) -> Result<(), AppError> {
    discard_file_with_path(project_root, rel_path, None)
}

pub fn discard_file_with_path(
    project_root: &str,
    rel_path: &str,
    path_env: Option<&str>,
) -> Result<(), AppError> {
    let env_map = env_map_from_path(path_env);
    discard_file_with_env(project_root, rel_path, env_map.as_ref())
}

pub fn discard_file_with_env<S: BuildHasher>(
    project_root: &str,
    rel_path: &str,
    env_map: Option<&HashMap<String, String, S>>,
) -> Result<(), AppError> {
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
    let head_spec = format!("HEAD:{prefix}{norm_rel}");
    let in_head = git_command(&git_bin, &canon_root, env_map)
        .args(["cat-file", "-e", &head_spec])
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .is_ok_and(|s| s.success());

    if in_head {
        let out = git_command(&git_bin, &canon_root, env_map)
            .args(["checkout", "HEAD", "--", &norm_rel])
            .stdin(Stdio::null())
            .output()
            .map_err(|err| AppError::new(ErrorCode::GitError, err.to_string()))?;
        if !out.status.success() {
            let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
            return Err(AppError::new(
                ErrorCode::GitError,
                if stderr.is_empty() {
                    "git checkout failed".to_string()
                } else {
                    stderr
                },
            ));
        }
        return Ok(());
    }

    let has_head = has_head_commit_with_env(&git_bin, &canon_root, env_map);
    let unstage_args: &[&str] = if has_head {
        &["reset", "HEAD", "--", &norm_rel]
    } else {
        &["rm", "--cached", "-f", "--", &norm_rel]
    };
    let _ = git_command(&git_bin, &canon_root, env_map)
        .args(unstage_args)
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .output();

    if target_path.exists() {
        trash_entry(project_root, &norm_rel)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use std::fs;
    use std::path::PathBuf;
    use std::process::Command;

    use crate::contracts::GitFileStatus;
    use crate::error::AppError;

    use super::{
        diff_file, discard_file, get_status, parse_porcelain_z, parse_porcelain_z_with_prefix,
    };

    fn git_test_dir(name: &str) -> PathBuf {
        let dir =
            std::env::temp_dir().join(format!("aiter_git_test_{name}_{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        let _ = fs::create_dir_all(&dir);
        dir
    }

    fn run_git(dir: &PathBuf, args: &[&str]) {
        let status = Command::new("git")
            .arg("-C")
            .arg(dir)
            .args(args)
            .output()
            .is_ok_and(|o| o.status.success());
        assert!(status, "git {args:?} failed");
    }

    #[test]
    fn background_status_leaves_the_watched_index_untouched(
    ) -> Result<(), Box<dyn std::error::Error>> {
        use std::time::Duration;

        let repo = tempfile::tempdir()?;
        let dir = repo.path().to_path_buf();
        run_git(&dir, &["init"]);
        let tracked = dir.join("file.txt");
        fs::write(&tracked, "same content\n")?;
        run_git(&dir, &["add", "file.txt"]);
        run_git(
            &dir,
            &[
                "-c",
                "user.name=Aiter",
                "-c",
                "user.email=test@aiter.local",
                "commit",
                "-m",
                "init",
            ],
        );
        let index = dir.join(".git/index");
        let before = fs::read(&index)?;
        let file = fs::OpenOptions::new().write(true).open(tracked)?;
        file.set_modified(file.metadata()?.modified()? - Duration::from_hours(1))?;
        drop(file);

        let snapshot = get_status(&dir.to_string_lossy())?;
        assert!(snapshot.is_repo && snapshot.entries.is_empty());
        assert!(
            fs::read(index)? == before,
            "status rewrote the index and would wake the watcher"
        );
        Ok(())
    }

    #[test]
    fn parses_porcelain_v1_z_entries_and_renames() {
        let raw = b" M src/app.ts\0A  new.rs\0D  old.txt\0?? untracked dir/a.md\0UU conflict.ts\0R  dest.ts\0orig.ts\0";
        let map = parse_porcelain_z(raw);
        assert_eq!(map.get("src/app.ts"), Some(&GitFileStatus::Modified));
        assert_eq!(map.get("new.rs"), Some(&GitFileStatus::Added));
        assert_eq!(map.get("old.txt"), Some(&GitFileStatus::Deleted));
        assert_eq!(
            map.get("untracked dir/a.md"),
            Some(&GitFileStatus::Untracked)
        );
        assert_eq!(map.get("conflict.ts"), Some(&GitFileStatus::Conflicted));
        assert_eq!(map.get("dest.ts"), Some(&GitFileStatus::Renamed));
        assert!(!map.contains_key("orig.ts"));
    }

    #[test]
    fn diffs_modified_and_untracked_and_discards_tracked_changes() -> Result<(), AppError> {
        let dir = git_test_dir("diff_discard");
        let root_str = dir.to_string_lossy().to_string();
        run_git(&dir, &["init"]);
        run_git(&dir, &["config", "core.autocrlf", "false"]);
        run_git(&dir, &["config", "user.email", "test@aiter.local"]);
        run_git(&dir, &["config", "user.name", "Aiter Test"]);

        let _ = fs::write(dir.join("main.ts"), "const v = 1;\n");
        run_git(&dir, &["add", "main.ts"]);
        run_git(&dir, &["commit", "-m", "init"]);

        let _ = fs::write(dir.join("main.ts"), "const v = 2;\n");
        let _ = fs::write(dir.join("notes.md"), "# draft\n");

        let mod_diff = diff_file(&root_str, "main.ts")?;
        assert_eq!(mod_diff.status, GitFileStatus::Modified);
        assert_eq!(mod_diff.original_content, "const v = 1;\n");
        assert_eq!(mod_diff.modified_content, "const v = 2;\n");
        assert!(mod_diff.unified_patch.contains("-const v = 1;"));
        assert!(mod_diff.unified_patch.contains("+const v = 2;"));

        let untracked_diff = diff_file(&root_str, "notes.md")?;
        assert_eq!(untracked_diff.status, GitFileStatus::Untracked);
        assert_eq!(untracked_diff.original_content, "");
        assert_eq!(untracked_diff.modified_content, "# draft\n");

        discard_file(&root_str, "main.ts")?;
        let restored = fs::read_to_string(dir.join("main.ts")).unwrap_or_default();
        assert_eq!(restored, "const v = 1;\n");

        let _ = fs::remove_dir_all(&dir);
        Ok(())
    }

    #[test]
    fn handles_monorepo_subdirectory_status_diff_and_discard() -> Result<(), AppError> {
        let dir = git_test_dir("monorepo_subdir");
        let sub_dir = dir.join("packages/web");
        let other_dir = dir.join("packages/other");
        let _ = fs::create_dir_all(sub_dir.join("src"));
        let _ = fs::create_dir_all(&other_dir);
        run_git(&dir, &["init"]);
        run_git(&dir, &["config", "core.autocrlf", "false"]);
        run_git(&dir, &["config", "user.email", "test@aiter.local"]);
        run_git(&dir, &["config", "user.name", "Aiter Test"]);

        let _ = fs::write(sub_dir.join("src/app.ts"), "export const x = 1;\n");
        let _ = fs::write(other_dir.join("side.ts"), "export const y = 1;\n");
        run_git(&dir, &["add", "."]);
        run_git(&dir, &["commit", "-m", "init"]);

        let _ = fs::write(sub_dir.join("src/app.ts"), "export const x = 2;\n");
        let _ = fs::write(sub_dir.join("notes.md"), "# local note\n");
        let _ = fs::write(other_dir.join("side.ts"), "export const y = 2;\n");

        let sub_str = sub_dir.to_string_lossy().to_string();
        let snap = get_status(&sub_str)?;
        assert!(snap.is_repo);
        assert_eq!(
            snap.entries.get("src/app.ts"),
            Some(&GitFileStatus::Modified)
        );
        assert_eq!(
            snap.entries.get("notes.md"),
            Some(&GitFileStatus::Untracked)
        );
        assert!(!snap.entries.contains_key("packages/web/src/app.ts"));
        assert!(!snap.entries.contains_key("packages/other/side.ts"));

        let diff = diff_file(&sub_str, "src/app.ts")?;
        assert_eq!(diff.original_content, "export const x = 1;\n");
        assert_eq!(diff.modified_content, "export const x = 2;\n");

        discard_file(&sub_str, "src/app.ts")?;
        assert!(sub_dir.join("src/app.ts").is_file());
        let restored = fs::read_to_string(sub_dir.join("src/app.ts")).unwrap_or_default();
        assert_eq!(restored, "export const x = 1;\n");

        // Ensure rename NUL pairs in sibling prefixes stay synchronized before filtering.
        let rename_raw =
            b"R  packages/other/new.ts\0packages/other/old.ts\0 M packages/web/src/app.ts\0";
        let prefixed = parse_porcelain_z_with_prefix(rename_raw, "packages/web/");
        assert_eq!(prefixed.len(), 1);
        assert_eq!(prefixed.get("src/app.ts"), Some(&GitFileStatus::Modified));

        let _ = fs::remove_dir_all(&dir);
        Ok(())
    }

    #[test]
    fn unstages_deleted_entry_in_unborn_repo_without_error() -> Result<(), AppError> {
        let dir = git_test_dir("unborn_discard");
        let root_str = dir.to_string_lossy().to_string();
        run_git(&dir, &["init"]);
        let _ = fs::write(dir.join("staged.txt"), "hello\n");
        run_git(&dir, &["add", "staged.txt"]);
        let _ = fs::remove_file(dir.join("staged.txt"));

        discard_file(&root_str, "staged.txt")?;
        let snap = get_status(&root_str)?;
        assert!(snap.entries.is_empty());

        let _ = fs::remove_dir_all(&dir);
        Ok(())
    }
}
