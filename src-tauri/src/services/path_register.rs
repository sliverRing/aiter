use std::fmt::Write as _;
use std::fs;
use std::io::{self, Write};
use std::ops::Range;
use std::path::{Path, PathBuf};

use crate::contracts::{PathRegisterPlan, PathRegisterResult};
use crate::error::{AppError, ErrorCode};
use crate::services::platform::canonicalize_clean;
use crate::services::shell_integration::shell_quote;

const BLOCK_START: &str = "# >>> Aiter managed PATH >>>";
const BLOCK_AFTER_UNTERMINATED_LINE: &str = "# >>> Aiter managed PATH (added line break) >>>";
const BLOCK_END: &str = "# <<< Aiter managed PATH <<<";

fn target_directory(raw: &str) -> Result<String, AppError> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.contains(['\0', '\r', '\n']) {
        return Err(AppError::new(
            ErrorCode::InvalidInput,
            "Invalid PATH directory",
        ));
    }
    let norm = if trimmed.len() > 1 {
        trimmed.trim_end_matches('/').to_string()
    } else {
        trimmed.to_string()
    };
    let path = Path::new(&norm);
    if !path.is_absolute() {
        return Err(AppError::new(
            ErrorCode::InvalidInput,
            "PATH directory must be absolute",
        ));
    }
    Ok(norm)
}

fn is_aiter_integration_zshrc(path: &Path) -> bool {
    fs::read_to_string(path)
        .is_ok_and(|text| text.starts_with("# Aiter shell integration (.zshrc)"))
}

/// Resolves the user's real `ZDOTDIR`, skipping Aiter's temporary shell-integration bootstrap dir.
pub fn resolve_user_zdotdir<S: std::hash::BuildHasher>(
    env_map: &std::collections::HashMap<String, String, S>,
) -> Option<PathBuf> {
    let candidates = [
        env_map.get("AITER_ORIG_ZDOTDIR").cloned(),
        std::env::var("AITER_ORIG_ZDOTDIR").ok(),
        env_map.get("ZDOTDIR").cloned(),
        std::env::var("ZDOTDIR").ok(),
    ];
    for candidate in candidates.into_iter().flatten() {
        let trimmed = candidate.trim();
        if trimmed.is_empty() {
            continue;
        }
        let path = PathBuf::from(trimmed);
        if path.is_absolute() && !is_aiter_integration_zshrc(&path.join(".zshrc")) {
            return Some(path);
        }
    }
    None
}

fn resolve_rc_target(shell: &str, home: &Path, zdotdir: Option<&Path>) -> (String, PathBuf, bool) {
    let base = Path::new(shell)
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("zsh");
    match base {
        "fish" => (
            "fish".to_string(),
            home.join(".config/fish/config.fish"),
            true,
        ),
        "bash" => {
            let bp = home.join(".bash_profile");
            let rc = home.join(".bashrc");
            let chosen = if bp.exists() || !rc.exists() { bp } else { rc };
            ("bash".to_string(), chosen, false)
        }
        "zsh" => (
            "zsh".to_string(),
            zdotdir.unwrap_or(home).join(".zshrc"),
            false,
        ),
        other => (other.to_string(), home.join(".profile"), false),
    }
}

fn format_path_line(dir: &str, is_fish: bool) -> String {
    let quoted = shell_quote(dir);
    if is_fish {
        format!("set -gx PATH {quoted} $PATH")
    } else {
        format!("export PATH={quoted}:\"$PATH\"")
    }
}

fn unquote_managed_entry(raw: &str) -> String {
    let t = raw.trim();
    if let Some(inner) = t.strip_prefix('\'').and_then(|s| s.strip_suffix('\'')) {
        return inner.replace("'\"'\"'", "'");
    }
    t.to_string()
}

fn config_error(err: impl std::fmt::Display) -> AppError {
    AppError::new(ErrorCode::ConfigIoError, err.to_string())
}

fn read_rc(path: &Path) -> Result<String, AppError> {
    match fs::metadata(path) {
        Ok(metadata) if metadata.is_file() => fs::read_to_string(path).map_err(config_error),
        Ok(_) => Err(config_error("Shell configuration is not a regular file")),
        Err(err)
            if err.kind() == io::ErrorKind::NotFound
                && fs::symlink_metadata(path)
                    .is_err_and(|e| e.kind() == io::ErrorKind::NotFound) =>
        {
            Ok(String::new())
        }
        Err(err) => Err(config_error(err)),
    }
}

struct ManagedBlock {
    whole: Range<usize>,
    body: Range<usize>,
    added_line_break: bool,
}

fn block_start(text: &str) -> &'static str {
    if text.is_empty() || text.ends_with('\n') {
        BLOCK_START
    } else {
        BLOCK_AFTER_UNTERMINATED_LINE
    }
}

fn managed_block(text: &str) -> Result<Option<ManagedBlock>, AppError> {
    let mut start = None;
    let mut block = None;
    let mut offset = 0;
    let malformed = || {
        AppError::new(
            ErrorCode::ConfigIoError,
            "Incomplete or duplicate managed PATH block",
        )
    };
    for line in text.split_inclusive('\n') {
        let end = offset + line.len();
        match line.trim_end_matches(['\n', '\r']) {
            marker @ (BLOCK_START | BLOCK_AFTER_UNTERMINATED_LINE) => {
                if start.is_some() || block.is_some() {
                    return Err(malformed());
                }
                start = Some((offset, end, marker == BLOCK_AFTER_UNTERMINATED_LINE));
            }
            BLOCK_END => {
                let (first, body, added_line_break) = start.take().ok_or_else(malformed)?;
                block = Some(ManagedBlock {
                    whole: first..end,
                    body: body..offset,
                    added_line_break,
                });
            }
            _ => {}
        }
        offset = end;
    }
    if start.is_some() {
        return Err(malformed());
    }
    Ok(block)
}

fn owned_directory(line: &str, is_fish: bool) -> Option<String> {
    let quoted = if is_fish {
        line.strip_prefix("set -gx PATH ")?.strip_suffix(" $PATH")?
    } else {
        line.strip_prefix("export PATH=")?
            .strip_suffix(":\"$PATH\"")?
    };
    let directory = unquote_managed_entry(quoted);
    (line == format_path_line(&directory, is_fish)).then_some(directory)
}

fn write_rc(path: &Path, original: &str, text: &str) -> Result<(), AppError> {
    let target = match canonicalize_clean(path) {
        Ok(target) => target,
        Err(err) if err.kind() == io::ErrorKind::NotFound => path.to_owned(),
        Err(err) => return Err(config_error(err)),
    };
    let parent = target
        .parent()
        .ok_or_else(|| config_error(io::Error::other("Missing shell config directory")))?;
    fs::create_dir_all(parent).map_err(config_error)?;
    let mut tmp = tempfile::NamedTempFile::new_in(parent).map_err(config_error)?;
    match fs::metadata(&target) {
        Ok(metadata) => tmp
            .as_file()
            .set_permissions(metadata.permissions())
            .map_err(config_error)?,
        Err(err) if err.kind() == io::ErrorKind::NotFound => {}
        Err(err) => return Err(config_error(err)),
    }
    tmp.write_all(text.as_bytes()).map_err(config_error)?;
    tmp.as_file().sync_all().map_err(config_error)?;
    if read_rc(path)? != original {
        return Err(config_error(io::Error::other(
            "Shell configuration changed during PATH registration",
        )));
    }
    tmp.persist(target).map_err(|e| config_error(e.error))?;
    Ok(())
}

fn save_first_backup(path: &Path, original: &str) -> Result<(), AppError> {
    let parent = path
        .parent()
        .ok_or_else(|| config_error(io::Error::other("Missing backup directory")))?;
    fs::create_dir_all(parent).map_err(config_error)?;
    if path.is_file() {
        return Ok(());
    }
    let mut file = tempfile::NamedTempFile::new_in(parent).map_err(config_error)?;
    file.write_all(original.as_bytes()).map_err(config_error)?;
    file.as_file().sync_all().map_err(config_error)?;
    file.persist_noclobber(path)
        .map_err(|e| config_error(e.error))?;
    Ok(())
}

fn backup_for(path: &Path) -> PathBuf {
    let mut name = path.as_os_str().to_owned();
    name.push(".aiter.bak");
    PathBuf::from(name)
}

pub fn registered_dirs(shell: &str, home: &Path) -> Result<Vec<String>, AppError> {
    registered_dirs_with_zdotdir(shell, home, None)
}

pub fn registered_dirs_with_zdotdir(
    shell: &str,
    home: &Path,
    zdotdir: Option<&Path>,
) -> Result<Vec<String>, AppError> {
    let (_, path, fish) = resolve_rc_target(shell, home, zdotdir);
    let text = read_rc(&path)?;
    Ok(managed_block(&text)?.map_or_else(Vec::new, |block| {
        text[block.body]
            .lines()
            .filter_map(|line| owned_directory(line, fish))
            .collect()
    }))
}

pub fn plan_path_register(
    target_dir: &str,
    shell: &str,
    home: &Path,
) -> Result<PathRegisterPlan, AppError> {
    plan_path_register_with_zdotdir(target_dir, shell, home, None)
}

pub fn plan_path_register_with_zdotdir(
    target_dir: &str,
    shell: &str,
    home: &Path,
    zdotdir: Option<&Path>,
) -> Result<PathRegisterPlan, AppError> {
    let dir = target_directory(target_dir)?;
    let (shell_name, path, fish) = resolve_rc_target(shell, home, zdotdir);
    let text = read_rc(&path)?;
    let block = managed_block(&text)?;
    let entry = format_path_line(&dir, fish);
    let owned = block
        .as_ref()
        .is_some_and(|b| text[b.body.clone()].lines().any(|line| line == entry));
    if !owned && !Path::new(&dir).is_dir() {
        return Err(AppError::new(
            ErrorCode::InvalidInput,
            "PATH directory does not exist",
        ));
    }
    let already_registered = text.lines().any(|line| line == entry);
    let snippet = match block {
        Some(b) if already_registered => text[b.whole].to_string(),
        Some(b) => format!(
            "{}{}\n{}",
            &text[b.whole.start..b.body.end],
            entry,
            BLOCK_END
        ),
        None => format!("{}\n{entry}\n{BLOCK_END}", block_start(&text)),
    };
    Ok(PathRegisterPlan {
        target_dir: dir,
        shell: shell_name,
        config_path: path.display().to_string(),
        backup_path: backup_for(&path).display().to_string(),
        snippet,
        already_registered,
        can_undo: owned,
    })
}

pub fn apply_path_register(
    target_dir: &str,
    shell: &str,
    home: &Path,
) -> Result<PathRegisterResult, AppError> {
    apply_path_register_with_zdotdir(target_dir, shell, home, None)
}

pub fn apply_path_register_with_zdotdir(
    target_dir: &str,
    shell: &str,
    home: &Path,
    zdotdir: Option<&Path>,
) -> Result<PathRegisterResult, AppError> {
    let dir = target_directory(target_dir)?;
    if !Path::new(&dir).is_dir() {
        return Err(AppError::new(
            ErrorCode::InvalidInput,
            "PATH directory does not exist",
        ));
    }
    change_registration(&dir, shell, home, zdotdir, true)
}

pub fn undo_path_register(
    target_dir: &str,
    shell: &str,
    home: &Path,
) -> Result<PathRegisterResult, AppError> {
    undo_path_register_with_zdotdir(target_dir, shell, home, None)
}

pub fn undo_path_register_with_zdotdir(
    target_dir: &str,
    shell: &str,
    home: &Path,
    zdotdir: Option<&Path>,
) -> Result<PathRegisterResult, AppError> {
    change_registration(&target_directory(target_dir)?, shell, home, zdotdir, false)
}

fn change_registration(
    dir: &str,
    shell: &str,
    home: &Path,
    zdotdir: Option<&Path>,
    add: bool,
) -> Result<PathRegisterResult, AppError> {
    let (_, path, fish) = resolve_rc_target(shell, home, zdotdir);
    // The directory stays stable when a writer atomically replaces the config file.
    let lock_dir = path.parent().filter(|p| p.is_dir()).unwrap_or(home);
    let dir_lock = fs::File::open(lock_dir).map_err(config_error)?;
    dir_lock.lock().map_err(config_error)?;
    let backup = backup_for(&path);
    let text = read_rc(&path)?;
    let block = managed_block(&text)?;
    let entry = format_path_line(dir, fish);
    let owned = block
        .as_ref()
        .is_some_and(|b| text[b.body.clone()].lines().any(|line| line == entry));
    let mut result = PathRegisterResult {
        config_path: path.display().to_string(),
        backup_path: backup.display().to_string(),
        applied: false,
        can_undo: owned,
    };
    if (add && text.lines().any(|line| line == entry)) || (!add && !owned) {
        return Ok(result);
    }
    let mut next = text.clone();
    if add {
        if let Some(b) = block {
            next.insert_str(b.body.end, &format!("{entry}\n"));
        } else {
            let marker = block_start(&text);
            if marker == BLOCK_AFTER_UNTERMINATED_LINE {
                next.push('\n');
            }
            let _ = writeln!(next, "{marker}\n{entry}\n{BLOCK_END}");
        }
        save_first_backup(&backup, &text)?;
    } else if let Some(b) = block {
        let rest: String = text[b.body.clone()]
            .split_inclusive('\n')
            .filter(|line| line.trim_end_matches(['\r', '\n']) != entry)
            .collect();
        if rest.is_empty() {
            let prefix = &text[..b.whole.start];
            let suffix = &text[b.whole.end..];
            let start = if b.added_line_break && (suffix.is_empty() || suffix.starts_with('\n')) {
                prefix.strip_suffix('\n').unwrap_or(prefix).len()
            } else {
                prefix.len()
            };
            next.replace_range(start..b.whole.end, "");
        } else {
            next.replace_range(b.body, &rest);
        }
    }
    write_rc(&path, &text, &next)?;
    result.applied = true;
    result.can_undo = add;
    Ok(result)
}

#[cfg(test)]
#[path = "path_register_tests.rs"]
mod tests;
