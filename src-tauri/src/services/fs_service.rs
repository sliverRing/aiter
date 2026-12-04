use std::cmp::Ordering;
use std::collections::HashSet;
use std::fs::{self, File, OpenOptions};
use std::io::{Read, Seek, SeekFrom};
use std::path::{Component, Path, PathBuf};

use ignore::WalkBuilder;

use crate::contracts::{
    DirEntryNode, FileChunkReadResult, FileReadResult, FsEntryKind, FuzzyFileMatch,
};
use crate::error::{AppError, ErrorCode};
use crate::services::fs_fuzzy::{make_fuzzy_match, score_fuzzy_path};
use crate::services::platform::canonicalize_clean;

const MAX_FUZZY_FILES: usize = 50_000;
pub const MAX_PEEK_READ_BYTES: u64 = 2 * 1024 * 1024;
pub const DEFAULT_CHUNK_READ_BYTES: u32 = 256 * 1024;
pub const MIN_CHUNK_READ_BYTES: u32 = 16 * 1024;
pub const MAX_CHUNK_READ_BYTES: u32 = 1024 * 1024;

pub fn validate_safe_export_path(raw_path: &str) -> Result<PathBuf, AppError> {
    let trimmed = raw_path.trim();
    if trimmed.is_empty() || trimmed.chars().any(char::is_control) {
        return Err(AppError::new(
            ErrorCode::InvalidInput,
            "Export path cannot be empty or contain control characters",
        ));
    }
    let target = PathBuf::from(trimmed);
    if !target.is_absolute() {
        return Err(AppError::new(
            ErrorCode::InvalidInput,
            "Export path must be an absolute path",
        ));
    }
    if target
        .components()
        .any(|c| matches!(c, Component::ParentDir))
    {
        return Err(AppError::new(
            ErrorCode::PathOutOfBounds,
            "Export path cannot contain parent traversal segments",
        ));
    }
    if let Ok(meta) = fs::symlink_metadata(&target) {
        if meta.file_type().is_symlink() {
            return Err(AppError::new(
                ErrorCode::PathOutOfBounds,
                "Refusing to overwrite symbolic link export target",
            ));
        }
        if meta.is_dir() {
            return Err(AppError::new(
                ErrorCode::InvalidInput,
                "Export path points to a directory",
            ));
        }
    }
    let resolved_for_policy = canonicalize_longest_existing_prefix(&target);
    if is_sensitive_host_path(&target) || is_sensitive_host_path(&resolved_for_policy) {
        return Err(AppError::new(
            ErrorCode::PathOutOfBounds,
            "Refusing to access sensitive configuration path",
        ));
    }
    Ok(target)
}

fn canonicalize_longest_existing_prefix(path: &Path) -> PathBuf {
    let mut existing = path;
    let mut tail: Vec<&std::ffi::OsStr> = Vec::new();
    while !existing.exists() {
        let Some(name) = existing.file_name() else {
            break;
        };
        tail.push(name);
        let Some(parent) = existing.parent() else {
            break;
        };
        existing = parent;
    }
    let mut base = canonicalize_clean(existing).unwrap_or_else(|_| existing.to_path_buf());
    for seg in tail.into_iter().rev() {
        base.push(seg);
    }
    base
}

pub(crate) fn is_sensitive_host_path(path: &Path) -> bool {
    let norm = format!("{}/", path.to_string_lossy().replace('\\', "/")).to_ascii_lowercase();
    let file_name = path
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase();
    norm.contains("/.ssh/")
        || norm.contains("/.gnupg/")
        || norm.contains("/.aws/")
        || norm.contains("/.kube/")
        || norm.contains("/.git/")
        || norm.contains("/library/launchagents/")
        || norm.contains("/library/launchdaemons/")
        || norm.contains("/com.sliver.aiter.desktop/")
        || matches!(
            file_name.as_str(),
            ".zshrc"
                | ".zshenv"
                | ".zlogin"
                | ".zlogout"
                | ".zprofile"
                | ".bashrc"
                | ".bash_profile"
                | ".bash_login"
                | ".profile"
                | ".gitconfig"
                | ".npmrc"
                | ".netrc"
        )
}

pub fn resolve_safe_path(
    project_root: &str,
    rel_path: &str,
    must_exist: bool,
) -> Result<(PathBuf, PathBuf), AppError> {
    let canon_root = canonicalize_clean(project_root).map_err(|err| {
        AppError::with_param(
            ErrorCode::ProjectNotFound,
            format!("Invalid project root: {err}"),
            "projectRoot",
            project_root,
        )
    })?;
    if !canon_root.is_dir() {
        return Err(AppError::with_param(
            ErrorCode::ProjectNotFound,
            "Project root is not a directory",
            "projectRoot",
            project_root,
        ));
    }

    let mut trimmed = rel_path.trim();
    while let Some(rest) = trimmed
        .strip_prefix("./")
        .or_else(|| trimmed.strip_prefix(".\\"))
    {
        trimmed = rest;
    }
    if trimmed.is_empty() || trimmed == "." {
        return Ok((canon_root.clone(), canon_root));
    }
    if trimmed.starts_with('/') || trimmed.starts_with('\\') || trimmed.contains('\0') {
        return Err(AppError::new(
            ErrorCode::PathOutOfBounds,
            "Absolute path not permitted",
        ));
    }

    let rel = Path::new(trimmed);
    for comp in rel.components() {
        if matches!(
            comp,
            Component::ParentDir | Component::RootDir | Component::Prefix(_)
        ) {
            return Err(AppError::new(
                ErrorCode::PathOutOfBounds,
                "Path traversal outside project root is forbidden",
            ));
        }
    }

    let joined = canon_root.join(rel);
    if must_exist {
        let canon_target = canonicalize_clean(&joined).map_err(|err| {
            AppError::new(ErrorCode::FsError, format!("Path does not exist: {err}"))
        })?;
        if !canon_target.starts_with(&canon_root) {
            return Err(AppError::new(
                ErrorCode::PathOutOfBounds,
                "Resolved path escapes project root",
            ));
        }
        return Ok((canon_root, canon_target));
    }

    // Walk components with symlink_metadata so dangling symlinks cannot escape project root.
    let mut cur = canon_root.clone();
    for comp in rel.components() {
        let Component::Normal(seg) = comp else {
            continue;
        };
        cur.push(seg);
        match fs::symlink_metadata(&cur) {
            Ok(meta) => {
                let resolved = canonicalize_clean(&cur).map_err(|_| {
                    AppError::new(
                        ErrorCode::PathOutOfBounds,
                        if meta.file_type().is_symlink() {
                            "Dangling symlink cannot be resolved safely inside project root"
                        } else {
                            "Target path cannot be resolved safely inside project root"
                        },
                    )
                })?;
                if !resolved.starts_with(&canon_root) {
                    return Err(AppError::new(
                        ErrorCode::PathOutOfBounds,
                        "Resolved path escapes project root",
                    ));
                }
            }
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => break,
            Err(err) => return Err(AppError::new(ErrorCode::FsError, err.to_string())),
        }
    }
    Ok((canon_root, joined))
}

pub fn read_dir(
    project_root: &str,
    rel_dir: &str,
    show_ignored: bool,
) -> Result<Vec<DirEntryNode>, AppError> {
    let (canon_root, target_dir) = resolve_safe_path(project_root, rel_dir, true)?;
    if !target_dir.is_dir() {
        return Err(AppError::new(
            ErrorCode::InvalidInput,
            "Target is not a directory",
        ));
    }

    let parent_ignored = is_path_ignored_by_ancestors(&canon_root, &target_dir);
    let visible_names = if parent_ignored {
        HashSet::new()
    } else {
        collect_direct_names(&target_dir, true)
    };
    let mut results = Vec::new();
    let entries = fs::read_dir(&target_dir)
        .map_err(|err| AppError::new(ErrorCode::FsError, err.to_string()))?;

    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().to_string();
        if name == ".git" || name == ".DS_Store" || name == "Thumbs.db" {
            continue;
        }
        let is_ignored = parent_ignored || !visible_names.contains(&name);
        if !show_ignored && is_ignored {
            continue;
        }
        let path = entry.path();
        let is_dir = entry.file_type().is_ok_and(|ft| ft.is_dir());
        let rel = path
            .strip_prefix(&canon_root)
            .unwrap_or(&path)
            .to_string_lossy()
            .replace('\\', "/");
        results.push(DirEntryNode {
            name,
            rel_path: rel,
            is_dir,
            is_ignored,
        });
    }

    results.sort_by(|a, b| match (a.is_dir, b.is_dir) {
        (true, false) => Ordering::Less,
        (false, true) => Ordering::Greater,
        _ => a.name.to_lowercase().cmp(&b.name.to_lowercase()),
    });
    Ok(results)
}

fn is_path_ignored_by_ancestors(canon_root: &Path, target_dir: &Path) -> bool {
    let Ok(rel) = target_dir.strip_prefix(canon_root) else {
        return false;
    };
    let mut current = canon_root.to_path_buf();
    for component in rel.components() {
        let name = component.as_os_str().to_string_lossy();
        if !collect_direct_names(&current, true).contains(name.as_ref()) {
            return true;
        }
        current.push(component);
    }
    false
}

fn collect_direct_names(dir: &Path, respect_ignore: bool) -> HashSet<String> {
    let mut set = HashSet::new();
    let mut builder = WalkBuilder::new(dir);
    builder
        .max_depth(Some(1))
        .hidden(false)
        .require_git(false)
        .git_ignore(respect_ignore)
        .git_global(respect_ignore)
        .git_exclude(respect_ignore)
        .ignore(respect_ignore);
    for dent in builder.build().flatten() {
        if dent.depth() == 1 {
            set.insert(dent.file_name().to_string_lossy().to_string());
        }
    }
    set
}

pub fn fuzzy_search(
    project_root: &str,
    query: &str,
    limit: u32,
) -> Result<Vec<FuzzyFileMatch>, AppError> {
    let (canon_root, _) = resolve_safe_path(project_root, "", true)?;
    let max_results = usize::try_from(limit.clamp(1, 200)).unwrap_or(50);

    let mut matches = Vec::new();
    let mut scanned = 0_usize;
    let walker = WalkBuilder::new(&canon_root)
        .hidden(false)
        .require_git(false)
        .git_ignore(true)
        .git_global(true)
        .git_exclude(true)
        .ignore(true)
        .filter_entry(|e| e.file_name() != ".git")
        .build();

    for dent in walker.flatten() {
        if !dent.file_type().is_some_and(|ft| ft.is_file()) {
            continue;
        }
        scanned += 1;
        if scanned > MAX_FUZZY_FILES {
            break;
        }
        let rel = dent
            .path()
            .strip_prefix(&canon_root)
            .unwrap_or_else(|_| dent.path())
            .to_string_lossy()
            .replace('\\', "/");
        if let Some(score) = score_fuzzy_path(&rel, query) {
            matches.push(make_fuzzy_match(rel, score));
        }
    }

    matches.sort_by(|a, b| {
        b.score
            .cmp(&a.score)
            .then_with(|| a.rel_path.cmp(&b.rel_path))
    });
    matches.truncate(max_results);
    Ok(matches)
}

pub fn create_entry(project_root: &str, rel_path: &str, kind: FsEntryKind) -> Result<(), AppError> {
    if rel_path.trim().is_empty() {
        return Err(AppError::new(
            ErrorCode::InvalidInput,
            "Entry path cannot be empty",
        ));
    }
    let (_, target) = resolve_safe_path(project_root, rel_path, false)?;
    if target.exists() {
        return Err(AppError::new(ErrorCode::FsError, "Target already exists"));
    }
    match kind {
        FsEntryKind::Dir => fs::create_dir_all(&target)
            .map_err(|err| AppError::new(ErrorCode::FsError, err.to_string())),
        FsEntryKind::File => {
            if let Some(parent) = target.parent() {
                fs::create_dir_all(parent)
                    .map_err(|err| AppError::new(ErrorCode::FsError, err.to_string()))?;
            }
            OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(&target)
                .map(|_| ())
                .map_err(|err| AppError::new(ErrorCode::FsError, err.to_string()))
        }
    }
}

pub fn rename_entry(project_root: &str, old_rel: &str, new_rel: &str) -> Result<(), AppError> {
    if old_rel.trim().is_empty() || new_rel.trim().is_empty() {
        return Err(AppError::new(
            ErrorCode::InvalidInput,
            "Entry path cannot be empty",
        ));
    }
    let (_, old_path) = resolve_safe_path(project_root, old_rel, true)?;
    let (_, new_path) = resolve_safe_path(project_root, new_rel, false)?;
    let is_case_only_same_path = cfg!(windows)
        && old_path != new_path
        && old_path
            .to_string_lossy()
            .eq_ignore_ascii_case(&new_path.to_string_lossy());
    if new_path.exists() && !is_case_only_same_path {
        return Err(AppError::new(
            ErrorCode::FsError,
            "Destination already exists",
        ));
    }
    if let Some(parent) = new_path.parent() {
        fs::create_dir_all(parent)
            .map_err(|err| AppError::new(ErrorCode::FsError, err.to_string()))?;
    }
    fs::rename(old_path, new_path).map_err(|err| AppError::new(ErrorCode::FsError, err.to_string()))
}

pub fn trash_entry(project_root: &str, rel_path: &str) -> Result<(), AppError> {
    let (canon_root, target) = resolve_safe_path(project_root, rel_path, true)?;
    if target == canon_root {
        return Err(AppError::new(
            ErrorCode::PathOutOfBounds,
            "Cannot trash project root",
        ));
    }
    trash::delete(&target).map_err(|err| AppError::new(ErrorCode::TrashFailed, err.to_string()))
}

pub fn decode_text_bytes(raw: &[u8], truncated: bool) -> (String, bool) {
    let probe_len = raw.len().min(8192);
    if raw[..probe_len].contains(&0) {
        return (String::new(), true);
    }
    match std::str::from_utf8(raw) {
        Ok(text) => (text.to_string(), false),
        Err(err) => {
            if truncated && err.error_len().is_none() {
                if let Ok(prefix) = std::str::from_utf8(&raw[..err.valid_up_to()]) {
                    return (prefix.to_string(), false);
                }
            }
            (String::new(), true)
        }
    }
}

pub fn read_bounded_file(path: &Path) -> Result<(Vec<u8>, u64, bool), AppError> {
    let meta =
        fs::metadata(path).map_err(|err| AppError::new(ErrorCode::FsError, err.to_string()))?;
    let byte_size = meta.len();
    let file =
        File::open(path).map_err(|err| AppError::new(ErrorCode::FsError, err.to_string()))?;
    let mut buf = Vec::new();
    file.take(MAX_PEEK_READ_BYTES)
        .read_to_end(&mut buf)
        .map_err(|err| AppError::new(ErrorCode::FsError, err.to_string()))?;
    let truncated = byte_size > MAX_PEEK_READ_BYTES;
    Ok((buf, byte_size, truncated))
}

pub fn read_file(project_root: &str, rel_path: &str) -> Result<FileReadResult, AppError> {
    if rel_path.trim().is_empty() {
        return Err(AppError::new(
            ErrorCode::InvalidInput,
            "File path cannot be empty",
        ));
    }
    let (canon_root, target) = resolve_safe_path(project_root, rel_path, true)?;
    let norm_rel = target
        .strip_prefix(&canon_root)
        .unwrap_or(&target)
        .to_string_lossy()
        .replace('\\', "/");
    read_file_at_path(&target, norm_rel)
}

pub(crate) fn read_file_at_path(
    target: &Path,
    norm_rel: String,
) -> Result<FileReadResult, AppError> {
    if target.is_dir() {
        return Err(AppError::new(
            ErrorCode::InvalidInput,
            "Target path is a directory",
        ));
    }
    let meta =
        fs::metadata(target).map_err(|err| AppError::new(ErrorCode::FsError, err.to_string()))?;
    if !meta.is_file() {
        return Err(AppError::new(
            ErrorCode::InvalidInput,
            "Target path is not a regular file",
        ));
    }
    let byte_size = meta.len();
    if byte_size > MAX_PEEK_READ_BYTES {
        let file =
            File::open(target).map_err(|err| AppError::new(ErrorCode::FsError, err.to_string()))?;
        let mut probe = Vec::with_capacity(8192);
        file.take(8192)
            .read_to_end(&mut probe)
            .map_err(|err| AppError::new(ErrorCode::FsError, err.to_string()))?;
        let (_, is_binary) = decode_text_bytes(&probe, true);
        let encoding = if is_binary { "binary" } else { "utf-8" }.to_string();
        return Ok(FileReadResult {
            rel_path: norm_rel,
            content: String::new(),
            encoding,
            is_binary,
            byte_size,
            truncated: true,
        });
    }
    let (raw, byte_size, truncated) = read_bounded_file(target)?;
    let (content, is_binary) = decode_text_bytes(&raw, truncated);
    let encoding = if is_binary { "binary" } else { "utf-8" }.to_string();
    Ok(FileReadResult {
        rel_path: norm_rel,
        content,
        encoding,
        is_binary,
        byte_size,
        truncated,
    })
}

pub fn read_file_chunk(
    project_root: &str,
    rel_path: &str,
    offset: Option<u64>,
    max_bytes: Option<u32>,
    from_end: bool,
) -> Result<FileChunkReadResult, AppError> {
    if rel_path.trim().is_empty() {
        return Err(AppError::new(
            ErrorCode::InvalidInput,
            "File path cannot be empty",
        ));
    }
    let (canon_root, target) = resolve_safe_path(project_root, rel_path, true)?;
    let norm_rel = target
        .strip_prefix(&canon_root)
        .unwrap_or(&target)
        .to_string_lossy()
        .replace('\\', "/");
    read_file_chunk_at_path(&target, norm_rel, offset, max_bytes, from_end)
}

pub(crate) fn read_file_chunk_at_path(
    target: &Path,
    norm_rel: String,
    offset: Option<u64>,
    max_bytes: Option<u32>,
    from_end: bool,
) -> Result<FileChunkReadResult, AppError> {
    if target.is_dir() {
        return Err(AppError::new(
            ErrorCode::InvalidInput,
            "Target path is a directory",
        ));
    }
    let meta =
        fs::metadata(target).map_err(|err| AppError::new(ErrorCode::FsError, err.to_string()))?;
    if !meta.is_file() {
        return Err(AppError::new(
            ErrorCode::InvalidInput,
            "Target path is not a regular file",
        ));
    }
    let byte_size = meta.len();
    let chunk_len = u64::from(
        max_bytes
            .unwrap_or(DEFAULT_CHUNK_READ_BYTES)
            .clamp(MIN_CHUNK_READ_BYTES, MAX_CHUNK_READ_BYTES),
    );
    let raw_start = if from_end {
        byte_size.saturating_sub(chunk_len)
    } else {
        offset.unwrap_or(0).min(byte_size)
    };
    let mut file =
        File::open(target).map_err(|err| AppError::new(ErrorCode::FsError, err.to_string()))?;
    file.seek(SeekFrom::Start(raw_start))
        .map_err(|err| AppError::new(ErrorCode::FsError, err.to_string()))?;
    let mut buf = Vec::new();
    file.take(chunk_len)
        .read_to_end(&mut buf)
        .map_err(|err| AppError::new(ErrorCode::FsError, err.to_string()))?;

    let probe_len = buf.len().min(8192);
    if buf[..probe_len].contains(&0) {
        return Ok(FileChunkReadResult {
            rel_path: norm_rel,
            content: String::new(),
            encoding: "binary".to_string(),
            is_binary: true,
            byte_size,
            start_offset: raw_start,
            end_offset: raw_start,
            has_prev: raw_start > 0,
            has_next: false,
        });
    }

    let (content, is_binary) = decode_chunk_utf8(&buf, raw_start, byte_size);
    if is_binary {
        return Ok(FileChunkReadResult {
            rel_path: norm_rel,
            content: String::new(),
            encoding: "binary".to_string(),
            is_binary: true,
            byte_size,
            start_offset: raw_start,
            end_offset: raw_start,
            has_prev: raw_start > 0,
            has_next: false,
        });
    }

    let lead_skip = if raw_start > 0 {
        buf.iter()
            .take(3)
            .take_while(|b| (*b & 0xC0) == 0x80)
            .count()
    } else {
        0
    };
    let start_offset = raw_start + u64::try_from(lead_skip).unwrap_or(0);
    let end_offset = start_offset + u64::try_from(content.len()).unwrap_or(0);
    Ok(FileChunkReadResult {
        rel_path: norm_rel,
        content,
        encoding: "utf-8".to_string(),
        is_binary: false,
        byte_size,
        start_offset,
        end_offset,
        has_prev: start_offset > 0,
        has_next: end_offset < byte_size,
    })
}

pub fn decode_chunk_utf8(buf: &[u8], raw_start: u64, byte_size: u64) -> (String, bool) {
    let lead_skip = if raw_start > 0 {
        buf.iter()
            .take(3)
            .take_while(|b| (*b & 0xC0) == 0x80)
            .count()
    } else {
        0
    };
    let trimmed = &buf[lead_skip..];
    match std::str::from_utf8(trimmed) {
        Ok(text) => (text.to_string(), false),
        Err(err) => {
            if err.error_len().is_none() {
                if let Ok(prefix) = std::str::from_utf8(&trimmed[..err.valid_up_to()]) {
                    return (prefix.to_string(), false);
                }
                return (String::new(), true);
            }
            if raw_start > 0 || raw_start + u64::try_from(buf.len()).unwrap_or(0) < byte_size {
                let safe = &trimmed[..err.valid_up_to()];
                (String::from_utf8_lossy(safe).to_string(), false)
            } else {
                (String::new(), true)
            }
        }
    }
}

pub fn write_file(project_root: &str, rel_path: &str, content: &str) -> Result<(), AppError> {
    if rel_path.trim().is_empty() {
        return Err(AppError::new(
            ErrorCode::InvalidInput,
            "File path cannot be empty",
        ));
    }
    let (canon_root, target) = resolve_safe_path(project_root, rel_path, false)?;
    if target == canon_root || target.is_dir() {
        return Err(AppError::new(
            ErrorCode::InvalidInput,
            "Target path cannot be a directory",
        ));
    }
    if let Some(parent) = target.parent() {
        fs::create_dir_all(parent)
            .map_err(|err| AppError::new(ErrorCode::FsError, err.to_string()))?;
    }
    fs::write(&target, content.as_bytes())
        .map_err(|err| AppError::new(ErrorCode::FsError, err.to_string()))
}

#[cfg(test)]
#[path = "fs_service_tests.rs"]
mod tests;
