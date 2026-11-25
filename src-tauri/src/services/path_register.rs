use std::fs::{self, File};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

use crate::contracts::{PathRegisterPlan, PathRegisterResult};
use crate::error::{AppError, ErrorCode};
use crate::services::shell_integration::shell_quote;

const BLOCK_START: &str = "# >>> Aiter managed PATH >>>";
const BLOCK_END: &str = "# <<< Aiter managed PATH <<<";
static RC_TMP_SEQ: AtomicU64 = AtomicU64::new(0);

fn validate_target_dir(raw: &str) -> Result<String, AppError> {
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
    if !path.is_absolute() || !path.is_dir() {
        return Err(AppError::new(
            ErrorCode::InvalidInput,
            format!("PATH directory does not exist: {norm}"),
        ));
    }
    Ok(norm)
}

fn resolve_rc_target(shell: &str, home: &Path) -> (String, PathBuf, bool) {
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
        "zsh" => ("zsh".to_string(), home.join(".zshrc"), false),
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

fn build_managed_block(dirs: &[String], is_fish: bool) -> String {
    let mut lines = Vec::with_capacity(dirs.len() + 2);
    lines.push(BLOCK_START.to_string());
    for dir in dirs {
        lines.push(format_path_line(dir, is_fish));
    }
    lines.push(BLOCK_END.to_string());
    lines.join("\n")
}

fn unquote_managed_entry(raw: &str) -> String {
    let t = raw.trim();
    if let Some(inner) = t.strip_prefix('\'').and_then(|s| s.strip_suffix('\'')) {
        return inner.replace("'\"'\"'", "'");
    }
    t.to_string()
}

fn extract_existing_block(content: &str, is_fish: bool) -> (Option<String>, Vec<String>, String) {
    let Some(start) = content.find(BLOCK_START) else {
        return (None, Vec::new(), content.to_string());
    };
    let after_start = &content[start + BLOCK_START.len()..];
    let Some(end_rel) = after_start.find(BLOCK_END) else {
        return (None, Vec::new(), content.to_string());
    };
    let end = start + BLOCK_START.len() + end_rel + BLOCK_END.len();
    let block_inner = &after_start[..end_rel];
    let mut dirs = Vec::new();
    for line in block_inner.lines().map(str::trim).filter(|l| !l.is_empty()) {
        let extracted = if is_fish {
            line.strip_prefix("set -gx PATH ")
                .and_then(|rest| rest.strip_suffix(" $PATH"))
                .map(unquote_managed_entry)
        } else {
            line.strip_prefix("export PATH=")
                .and_then(|rest| rest.strip_suffix(":\"$PATH\""))
                .map(unquote_managed_entry)
        };
        if let Some(dir) = extracted {
            if !dir.is_empty() && !dirs.contains(&dir) {
                dirs.push(dir);
            }
        }
    }
    let prefix = content[..start].trim_end_matches('\n');
    let suffix = content[end..].trim_start_matches('\n');
    let without = match (prefix.is_empty(), suffix.is_empty()) {
        (true, true) => String::new(),
        (false, true) => format!("{prefix}\n"),
        (true, false) => format!("{suffix}\n"),
        (false, false) => format!("{prefix}\n\n{suffix}"),
    };
    (Some(content[start..end].to_string()), dirs, without)
}

fn write_text_atomic(path: &Path, content: &str) -> Result<(), AppError> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)
            .map_err(|err| AppError::new(ErrorCode::ConfigIoError, err.to_string()))?;
    }
    let seq = RC_TMP_SEQ.fetch_add(1, Ordering::Relaxed);
    let name = path.file_name().and_then(|s| s.to_str()).unwrap_or("rc");
    let tmp = path.with_file_name(format!(".{name}.tmp.{}.{seq}", std::process::id()));
    let mut file = File::create(&tmp)
        .map_err(|err| AppError::new(ErrorCode::ConfigIoError, err.to_string()))?;
    if let Err(err) = file
        .write_all(content.as_bytes())
        .and_then(|()| file.sync_all())
    {
        drop(file);
        let _ = fs::remove_file(&tmp);
        return Err(AppError::new(ErrorCode::ConfigIoError, err.to_string()));
    }
    drop(file);
    if let Err(err) = fs::rename(&tmp, path) {
        let _ = fs::remove_file(&tmp);
        return Err(AppError::new(ErrorCode::ConfigIoError, err.to_string()));
    }
    Ok(())
}

pub fn plan_path_register(
    target_dir: &str,
    shell: &str,
    home: &Path,
) -> Result<PathRegisterPlan, AppError> {
    let dir = validate_target_dir(target_dir)?;
    let (shell_name, config_path, is_fish) = resolve_rc_target(shell, home);
    let backup_path = PathBuf::from(format!("{}.aiter.bak", config_path.display()));
    let existing = fs::read_to_string(&config_path).unwrap_or_default();
    let (_, existing_dirs, _) = extract_existing_block(&existing, is_fish);
    let line = format_path_line(&dir, is_fish);
    let already_registered = existing_dirs.contains(&dir) || existing.contains(&line);
    let mut next_dirs = existing_dirs;
    if !next_dirs.contains(&dir) {
        next_dirs.push(dir.clone());
    }
    let snippet = build_managed_block(&next_dirs, is_fish);
    Ok(PathRegisterPlan {
        target_dir: dir,
        shell: shell_name,
        config_path: config_path.to_string_lossy().to_string(),
        backup_path: backup_path.to_string_lossy().to_string(),
        snippet,
        already_registered,
        can_undo: backup_path.is_file(),
    })
}

pub fn apply_path_register(
    target_dir: &str,
    shell: &str,
    home: &Path,
) -> Result<PathRegisterResult, AppError> {
    let dir = validate_target_dir(target_dir)?;
    let (_, config_path, is_fish) = resolve_rc_target(shell, home);
    let backup_path = PathBuf::from(format!("{}.aiter.bak", config_path.display()));
    let existing = fs::read_to_string(&config_path).unwrap_or_default();
    let (old_block, mut dirs, without_block) = extract_existing_block(&existing, is_fish);
    let line = format_path_line(&dir, is_fish);
    if dirs.contains(&dir) || existing.contains(&line) {
        return Ok(PathRegisterResult {
            config_path: config_path.to_string_lossy().to_string(),
            backup_path: backup_path.to_string_lossy().to_string(),
            applied: false,
            can_undo: backup_path.is_file(),
        });
    }
    if old_block.is_none() || !backup_path.is_file() {
        write_text_atomic(&backup_path, &existing)?;
    }
    dirs.push(dir);
    let block = build_managed_block(&dirs, is_fish);
    let trimmed_base = without_block.trim_end();
    let next_content = if trimmed_base.is_empty() {
        format!("{block}\n")
    } else {
        format!("{trimmed_base}\n\n{block}\n")
    };
    write_text_atomic(&config_path, &next_content)?;
    Ok(PathRegisterResult {
        config_path: config_path.to_string_lossy().to_string(),
        backup_path: backup_path.to_string_lossy().to_string(),
        applied: true,
        can_undo: true,
    })
}

pub fn undo_path_register(shell: &str, home: &Path) -> Result<PathRegisterResult, AppError> {
    let (_, config_path, is_fish) = resolve_rc_target(shell, home);
    let backup_path = PathBuf::from(format!("{}.aiter.bak", config_path.display()));
    if backup_path.is_file() {
        let backup_content = fs::read_to_string(&backup_path)
            .map_err(|err| AppError::new(ErrorCode::ConfigIoError, err.to_string()))?;
        write_text_atomic(&config_path, &backup_content)?;
        let _ = fs::remove_file(&backup_path);
        return Ok(PathRegisterResult {
            config_path: config_path.to_string_lossy().to_string(),
            backup_path: backup_path.to_string_lossy().to_string(),
            applied: true,
            can_undo: false,
        });
    }
    let existing = fs::read_to_string(&config_path).unwrap_or_default();
    let (old_block, _, without_block) = extract_existing_block(&existing, is_fish);
    if old_block.is_some() {
        write_text_atomic(&config_path, &without_block)?;
    }
    Ok(PathRegisterResult {
        config_path: config_path.to_string_lossy().to_string(),
        backup_path: backup_path.to_string_lossy().to_string(),
        applied: old_block.is_some(),
        can_undo: false,
    })
}

#[cfg(test)]
#[path = "path_register_tests.rs"]
mod tests;
