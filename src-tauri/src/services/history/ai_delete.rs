use std::fs;
use std::path::{Component, Path, PathBuf};
use std::process::Stdio;
use std::time::{Duration, Instant};

use chrono::Utc;
use rusqlite::{params, Connection, OptionalExtension};

use crate::contracts::{AiSessionDeleteOutcome, AiSessionDeleteResult, SessionCliKind};
use crate::error::{AppError, ErrorCode};
use crate::services::env_probe::{find_executable_in_path, merge_fallback_paths};
use crate::services::platform::{background_command, canonicalize_clean};

use super::ai_scanner::{cli_kind_str, parse_cli_kind};
use super::db::map_sqlite_err;

const OPENCODE_DELETE_TIMEOUT: Duration = Duration::from_secs(5);
const OPENCODE_POLL_INTERVAL: Duration = Duration::from_millis(50);

fn is_valid_opencode_session_id(session_id: &str) -> bool {
    let trimmed = session_id.trim();
    !trimmed.is_empty()
        && !trimmed.starts_with('-')
        && !trimmed.contains(['/', '\\', '\0'])
        && !trimmed.chars().any(char::is_whitespace)
}

fn normalize_lexical(path: &Path, case_insensitive: bool) -> Option<Vec<String>> {
    let mut stack = Vec::new();
    for comp in path.components() {
        match comp {
            Component::ParentDir => {
                stack.pop()?;
            }
            Component::CurDir => {}
            other => {
                let seg = other.as_os_str().to_string_lossy().into_owned();
                stack.push(if case_insensitive {
                    seg.to_ascii_lowercase()
                } else {
                    seg
                });
            }
        }
    }
    Some(stack)
}

fn is_lexical_strict_descendant_with_case(
    path: &Path,
    root: &Path,
    case_insensitive: bool,
) -> bool {
    let (Some(path_parts), Some(root_parts)) = (
        normalize_lexical(path, case_insensitive),
        normalize_lexical(root, case_insensitive),
    ) else {
        return false;
    };
    path_parts.len() > root_parts.len() && path_parts.starts_with(&root_parts)
}

fn is_lexical_strict_descendant(path: &Path, root: &Path) -> bool {
    is_lexical_strict_descendant_with_case(path, root, cfg!(windows))
}

fn verify_strict_descendant(target: &Path, allowed_roots: &[PathBuf]) -> Result<(), AppError> {
    if !target.exists() {
        if allowed_roots
            .iter()
            .any(|root| is_lexical_strict_descendant(target, root))
        {
            return Ok(());
        }
        return Err(AppError::new(
            ErrorCode::PathOutOfBounds,
            "Session path is outside allowed CLI directories",
        ));
    }

    let canon_target = canonicalize_clean(target)
        .map_err(|err| AppError::new(ErrorCode::FsError, err.to_string()))?;
    for root in allowed_roots {
        if !root.exists() {
            continue;
        }
        let Ok(canon_root) = canonicalize_clean(root) else {
            continue;
        };
        if canon_target.starts_with(&canon_root) && canon_target != canon_root {
            return Ok(());
        }
    }

    Err(AppError::new(
        ErrorCode::PathOutOfBounds,
        "Session path is outside allowed CLI directories",
    ))
}

fn resolve_antigravity_conv_dir(source: &Path, brain_dir: &Path) -> Result<PathBuf, AppError> {
    let is_expected_layout = source.file_name().and_then(|s| s.to_str())
        == Some("transcript.jsonl")
        && source
            .parent()
            .and_then(Path::file_name)
            .and_then(|s| s.to_str())
            == Some("logs")
        && source
            .parent()
            .and_then(Path::parent)
            .and_then(Path::file_name)
            .and_then(|s| s.to_str())
            == Some(".system_generated");
    if !is_expected_layout {
        return Err(AppError::new(
            ErrorCode::PathOutOfBounds,
            "Unexpected Antigravity session path layout",
        ));
    }
    let Some(conv_dir) = source
        .parent()
        .and_then(Path::parent)
        .and_then(Path::parent)
    else {
        return Err(AppError::new(
            ErrorCode::PathOutOfBounds,
            "Missing Antigravity conversation directory",
        ));
    };

    if conv_dir.exists() {
        let canon_brain = canonicalize_clean(brain_dir)
            .map_err(|_| AppError::new(ErrorCode::PathOutOfBounds, "Brain root unavailable"))?;
        let canon_conv = canonicalize_clean(conv_dir)
            .map_err(|err| AppError::new(ErrorCode::FsError, err.to_string()))?;
        if !canon_conv.is_dir() || canon_conv.parent() != Some(canon_brain.as_path()) {
            return Err(AppError::new(
                ErrorCode::PathOutOfBounds,
                "Antigravity conversation directory escapes brain root",
            ));
        }
        return Ok(canon_conv);
    }

    if conv_dir.parent().is_some_and(|parent| {
        normalize_lexical(parent, cfg!(windows)).is_some()
            && normalize_lexical(parent, cfg!(windows))
                == normalize_lexical(brain_dir, cfg!(windows))
    }) {
        return Ok(conv_dir.to_path_buf());
    }

    Err(AppError::new(
        ErrorCode::PathOutOfBounds,
        "Antigravity conversation directory escapes brain root",
    ))
}

fn trash_jsonl_under_roots(
    source_path: &str,
    allowed_roots: &[PathBuf],
    trash_fn: impl FnOnce(&Path) -> Result<(), AppError>,
) -> Result<(), AppError> {
    let source = Path::new(source_path);
    verify_strict_descendant(source, allowed_roots)?;
    let is_jsonl = source
        .extension()
        .and_then(|ext| ext.to_str())
        .is_some_and(|ext| ext.eq_ignore_ascii_case("jsonl"));
    if !is_jsonl {
        return Err(AppError::new(
            ErrorCode::PathOutOfBounds,
            "Session source path is not a JSONL transcript",
        ));
    }
    if source.is_file() {
        trash_fn(source)?;
    }
    Ok(())
}

fn try_delete_opencode_via_cli(session_id: &str, path_env: Option<&str>) -> AiSessionDeleteOutcome {
    if !is_valid_opencode_session_id(session_id) {
        return AiSessionDeleteOutcome::HiddenLocally;
    }
    let merged_path = merge_fallback_paths(path_env.unwrap_or(""));
    let Some(opencode_bin) = find_executable_in_path("opencode", &merged_path) else {
        return AiSessionDeleteOutcome::HiddenLocally;
    };
    let Ok(mut child) = background_command(&opencode_bin)
        .args(["session", "delete", session_id.trim()])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
    else {
        return AiSessionDeleteOutcome::HiddenLocally;
    };
    let deadline = Instant::now() + OPENCODE_DELETE_TIMEOUT;
    loop {
        match child.try_wait() {
            Ok(Some(exit)) => {
                return if exit.success() {
                    AiSessionDeleteOutcome::DeletedViaCli
                } else {
                    AiSessionDeleteOutcome::HiddenLocally
                };
            }
            Ok(None) => {
                if Instant::now() >= deadline {
                    let _ = child.kill();
                    let _ = child.wait();
                    return AiSessionDeleteOutcome::HiddenLocally;
                }
                std::thread::sleep(OPENCODE_POLL_INTERVAL);
            }
            Err(_) => {
                let _ = child.kill();
                let _ = child.wait();
                return AiSessionDeleteOutcome::HiddenLocally;
            }
        }
    }
}

fn remove_aiter_archive_copy(data_dir: &Path, archived_path: Option<&str>) {
    let Some(raw) = archived_path.map(str::trim).filter(|s| !s.is_empty()) else {
        return;
    };
    let archives_dir = data_dir.join("archives");
    let target = Path::new(raw);
    if target.is_file() && verify_strict_descendant(target, &[archives_dir]).is_ok() {
        let _ = fs::remove_file(target);
    }
}

pub fn lookup_ai_session_identity(
    conn: &Connection,
    id: &str,
) -> Result<(SessionCliKind, String), AppError> {
    let row: Option<(String, String)> = conn
        .query_row(
            "SELECT cli_type, session_id FROM ai_sessions WHERE id = ?1",
            params![id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()
        .map_err(|err| map_sqlite_err(&err))?;

    let Some((cli_raw, session_id)) = row else {
        return Err(AppError::new(
            ErrorCode::InvalidInput,
            "AI session record not found",
        ));
    };
    Ok((parse_cli_kind(&cli_raw), session_id))
}

pub fn delete_ai_session_with_ops(
    conn: &mut Connection,
    home_dir: &Path,
    data_dir: &Path,
    path_env: Option<&str>,
    id: &str,
    trash_fn: impl FnOnce(&Path) -> Result<(), AppError>,
    opencode_delete_fn: impl FnOnce(&str, Option<&str>) -> AiSessionDeleteOutcome,
) -> Result<AiSessionDeleteResult, AppError> {
    let row: Option<(String, String, String, Option<String>)> = conn
        .query_row(
            "SELECT cli_type, session_id, source_path, archived_path FROM ai_sessions WHERE id = ?1",
            params![id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
        )
        .optional()
        .map_err(|err| map_sqlite_err(&err))?;

    let Some((cli_raw, session_id, source_path, archived_path)) = row else {
        return Err(AppError::new(
            ErrorCode::InvalidInput,
            "AI session record not found",
        ));
    };

    let cli_kind = parse_cli_kind(&cli_raw);
    let outcome = match cli_kind {
        SessionCliKind::Claude => {
            trash_jsonl_under_roots(&source_path, &[home_dir.join(".claude/projects")], trash_fn)?;
            AiSessionDeleteOutcome::TrashedSource
        }
        SessionCliKind::Codex => {
            trash_jsonl_under_roots(
                &source_path,
                &[
                    home_dir.join(".codex/sessions"),
                    home_dir.join(".codex/archived_sessions"),
                ],
                trash_fn,
            )?;
            AiSessionDeleteOutcome::TrashedSource
        }
        SessionCliKind::Antigravity => {
            let brain_dir = home_dir.join(".gemini/antigravity-cli/brain");
            let conv_dir = resolve_antigravity_conv_dir(Path::new(&source_path), &brain_dir)?;
            if conv_dir.is_dir() {
                trash_fn(&conv_dir)?;
            }
            AiSessionDeleteOutcome::TrashedSource
        }
        SessionCliKind::Opencode => opencode_delete_fn(&session_id, path_env),
    };

    remove_aiter_archive_copy(data_dir, archived_path.as_deref());

    let tx = conn.transaction().map_err(|err| map_sqlite_err(&err))?;
    // Invalidate scans already parsing files outside the connection lock, including
    // scans on another connection. A trashed source needs no permanent exclusion.
    tx.execute(
        "UPDATE ai_scan_state SET deletion_epoch = deletion_epoch + 1",
        [],
    )
    .map_err(|err| map_sqlite_err(&err))?;
    tx.execute("DELETE FROM ai_sessions WHERE id = ?1", params![id])
        .map_err(|err| map_sqlite_err(&err))?;
    tx.execute("DELETE FROM ai_sessions_fts WHERE id = ?1", params![id])
        .map_err(|err| map_sqlite_err(&err))?;
    if outcome == AiSessionDeleteOutcome::HiddenLocally {
        let now = Utc::now().to_rfc3339();
        tx.execute(
            "INSERT OR REPLACE INTO deleted_ai_sessions (cli_type, session_id, deleted_at)
             VALUES (?1, ?2, ?3)",
            params![cli_kind_str(cli_kind), session_id, now],
        )
        .map_err(|err| map_sqlite_err(&err))?;
    }
    tx.commit().map_err(|err| map_sqlite_err(&err))?;

    Ok(AiSessionDeleteResult {
        id: id.to_string(),
        outcome,
    })
}

pub fn delete_ai_session(
    conn: &mut Connection,
    home_dir: &Path,
    data_dir: &Path,
    path_env: Option<&str>,
    id: &str,
) -> Result<AiSessionDeleteResult, AppError> {
    delete_ai_session_with_ops(
        conn,
        home_dir,
        data_dir,
        path_env,
        id,
        |target| {
            trash::delete(target).map_err(|err| {
                AppError::new(
                    ErrorCode::TrashFailed,
                    format!("Failed to move session to Trash: {err}"),
                )
            })
        },
        try_delete_opencode_via_cli,
    )
}

#[cfg(test)]
mod tests {
    use std::path::Path;

    use super::is_lexical_strict_descendant_with_case;

    #[test]
    fn lexical_descendant_supports_case_insensitive_mode_for_windows() {
        let root = Path::new("/Users/Alice/.claude/projects");
        let mixed = Path::new("/users/alice/.CLAUDE/projects/demo/chat.jsonl");
        assert!(!is_lexical_strict_descendant_with_case(mixed, root, false));
        assert!(is_lexical_strict_descendant_with_case(mixed, root, true));
    }
}
