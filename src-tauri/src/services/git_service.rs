use std::collections::HashMap;
use std::path::Path;
use std::process::{Command, Stdio};

use crate::contracts::{GitDiffResult, GitFileStatus, GitStatusSnapshot};
use crate::error::{AppError, ErrorCode};
use crate::services::{
    config_io::detect_git_branch_with_path,
    env_probe::find_executable_in_path,
    fs_service::{
        decode_text_bytes, read_bounded_file, resolve_safe_path, trash_entry, MAX_PEEK_READ_BYTES,
    },
};

fn resolve_git_bin(path_env: Option<&str>) -> String {
    path_env
        .and_then(|env_path| find_executable_in_path("git", env_path))
        .map_or_else(
            || "git".to_string(),
            |resolved| resolved.to_string_lossy().to_string(),
        )
}

fn resolve_repo_prefix(git_bin: &str, canon_root: &Path) -> Option<String> {
    let out = Command::new(git_bin)
        .arg("-C")
        .arg(canon_root)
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

pub fn parse_porcelain_z(raw: &[u8]) -> HashMap<String, GitFileStatus> {
    parse_porcelain_z_with_prefix(raw, "")
}

pub fn parse_porcelain_z_with_prefix(
    raw: &[u8],
    repo_prefix: &str,
) -> HashMap<String, GitFileStatus> {
    let mut entries = HashMap::new();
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
        entries.insert(path, classify_porcelain_pair(x, y));
    }

    entries
}

fn classify_porcelain_pair(x: u8, y: u8) -> GitFileStatus {
    if x == b'?' && y == b'?' {
        return GitFileStatus::Untracked;
    }
    if x == b'U' || y == b'U' || (x == b'A' && y == b'A') || (x == b'D' && y == b'D') {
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

pub fn get_status(project_root: &str) -> Result<GitStatusSnapshot, AppError> {
    get_status_with_path(project_root, None)
}

pub fn get_status_with_path(
    project_root: &str,
    path_env: Option<&str>,
) -> Result<GitStatusSnapshot, AppError> {
    let (canon_root, _) = resolve_safe_path(project_root, "", true)?;
    let git_bin = resolve_git_bin(path_env);
    let Some(repo_prefix) = resolve_repo_prefix(&git_bin, &canon_root) else {
        return Ok(GitStatusSnapshot {
            is_repo: false,
            branch: None,
            entries: HashMap::new(),
        });
    };

    let output = Command::new(&git_bin)
        .arg("-C")
        .arg(&canon_root)
        .args([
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

    Ok(GitStatusSnapshot {
        is_repo: true,
        branch: detect_git_branch_with_path(&canon_root, path_env),
        entries: parse_porcelain_z_with_prefix(&output.stdout, &repo_prefix),
    })
}

fn read_head_blob(git_bin: &str, canon_root: &Path, head_spec: &str) -> Vec<u8> {
    Command::new(git_bin)
        .arg("-C")
        .arg(canon_root)
        .args(["show", head_spec])
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .output()
        .ok()
        .filter(|out| out.status.success())
        .map(|out| out.stdout)
        .unwrap_or_default()
}

pub fn diff_file(project_root: &str, rel_path: &str) -> Result<GitDiffResult, AppError> {
    diff_file_with_path(project_root, rel_path, None)
}

pub fn diff_file_with_path(
    project_root: &str,
    rel_path: &str,
    path_env: Option<&str>,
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

    let git_bin = resolve_git_bin(path_env);
    let prefix = resolve_repo_prefix(&git_bin, &canon_root)
        .ok_or_else(|| AppError::new(ErrorCode::GitError, "Project is not a git repository"))?;
    let snap = get_status_with_path(project_root, path_env)?;
    let status = snap
        .entries
        .get(&norm_rel)
        .copied()
        .unwrap_or(GitFileStatus::Modified);

    let head_spec = format!("HEAD:{prefix}{norm_rel}");
    let raw_orig = read_head_blob(&git_bin, &canon_root, &head_spec);
    let max_bytes = usize::try_from(MAX_PEEK_READ_BYTES).unwrap_or(2_097_152);
    let orig_truncated = raw_orig.len() > max_bytes;
    let orig_slice = if orig_truncated {
        &raw_orig[..max_bytes]
    } else {
        &raw_orig
    };

    let (raw_mod, _, mod_truncated) = if target_path.is_file() {
        read_bounded_file(&target_path)?
    } else {
        (Vec::new(), 0, false)
    };

    let (original_content, orig_bin) = decode_text_bytes(orig_slice, orig_truncated);
    let (modified_content, mod_bin) = decode_text_bytes(&raw_mod, mod_truncated);
    let is_binary = orig_bin || mod_bin;

    let unified_patch = if is_binary {
        String::new()
    } else {
        Command::new(&git_bin)
            .arg("-C")
            .arg(&canon_root)
            .args([
                "-c",
                "core.quotepath=false",
                "diff",
                "HEAD",
                "--",
                &norm_rel,
            ])
            .stdin(Stdio::null())
            .stderr(Stdio::null())
            .output()
            .ok()
            .filter(|out| out.status.success())
            .map(|out| String::from_utf8_lossy(&out.stdout).to_string())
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

    let git_bin = resolve_git_bin(path_env);
    let prefix = resolve_repo_prefix(&git_bin, &canon_root)
        .ok_or_else(|| AppError::new(ErrorCode::GitError, "Project is not a git repository"))?;
    let head_spec = format!("HEAD:{prefix}{norm_rel}");
    let in_head = Command::new(&git_bin)
        .arg("-C")
        .arg(&canon_root)
        .args(["cat-file", "-e", &head_spec])
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .is_ok_and(|s| s.success());

    if in_head {
        let out = Command::new(&git_bin)
            .arg("-C")
            .arg(&canon_root)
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

    let has_head = Command::new(&git_bin)
        .arg("-C")
        .arg(&canon_root)
        .args(["rev-parse", "--verify", "HEAD"])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .is_ok_and(|s| s.success());
    let unstage_args: &[&str] = if has_head {
        &["reset", "HEAD", "--", &norm_rel]
    } else {
        &["rm", "--cached", "-f", "--", &norm_rel]
    };
    let _ = Command::new(&git_bin)
        .arg("-C")
        .arg(&canon_root)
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
            .map(|o| o.status.success())
            .unwrap_or(false);
        assert!(status, "git {args:?} failed");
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
