use crate::contracts::SessionCliKind;
use std::{
    collections::HashSet,
    fs,
    path::{Path, PathBuf},
    time::UNIX_EPOCH,
};

/// Per-CLI transcript scan budget. Avoids one busy CLI starving the others
/// under a single global truncate.
const MAX_SCAN_FILES_PER_CLI: usize = 200;

pub(super) struct Transcript {
    pub(super) cli: SessionCliKind,
    pub(super) path: PathBuf,
    pub(super) modified: std::time::Duration,
    pub(super) stamp: String,
}

impl Transcript {
    fn new(cli: SessionCliKind, path: PathBuf) -> Option<Self> {
        let meta = path.metadata().ok()?;
        let modified = meta.modified().ok()?.duration_since(UNIX_EPOCH).ok()?;
        #[cfg(unix)]
        let identity = {
            use std::os::unix::fs::MetadataExt;
            format!(
                "{}:{}:{}:{}",
                meta.dev(),
                meta.ino(),
                meta.ctime(),
                meta.ctime_nsec()
            )
        };
        #[cfg(not(unix))]
        let identity = meta
            .created()
            .ok()
            .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
            .map_or_default(|time| time.as_nanos().to_string());
        let stamp = format!("{}:{}:{identity}", modified.subsec_nanos(), meta.len());
        Some(Self {
            cli,
            path,
            modified,
            stamp,
        })
    }
}

fn collect_files_recursive(
    dir: &Path,
    depth: usize,
    cli_type: SessionCliKind,
    visited: &mut HashSet<PathBuf>,
    out: &mut Vec<Transcript>,
) {
    if !dir.is_dir() {
        return;
    }
    let canon = fs::canonicalize(dir).unwrap_or_else(|_| dir.to_path_buf());
    if !visited.insert(canon) {
        return;
    }
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        let Ok(meta) = fs::metadata(&path) else {
            continue;
        };
        if meta.is_dir() {
            if depth > 0 {
                collect_files_recursive(&path, depth - 1, cli_type, visited, out);
            }
            continue;
        }
        if !meta.is_file() {
            continue;
        }
        let ext = path.extension().and_then(|e| e.to_str()).unwrap_or("");
        if ext != "jsonl" {
            continue;
        }
        out.extend(Transcript::new(cli_type, path));
    }
}

fn collect_antigravity_transcripts(home_dir: &Path, out: &mut Vec<Transcript>) {
    let brain_dir = home_dir.join(".gemini/antigravity-cli/brain");
    let Ok(entries) = fs::read_dir(&brain_dir) else {
        return;
    };
    for entry in entries.flatten() {
        let conv_dir = entry.path();
        if !conv_dir.is_dir() {
            continue;
        }
        let transcript = conv_dir.join(".system_generated/logs/transcript.jsonl");
        if transcript.is_file() {
            out.extend(Transcript::new(SessionCliKind::Antigravity, transcript));
        }
    }
}

fn take_recent_per_cli(cli: SessionCliKind, pool: &mut Vec<Transcript>, out: &mut Vec<Transcript>) {
    let mut belonging = Vec::new();
    let mut rest = Vec::new();
    for item in pool.drain(..) {
        if item.cli == cli {
            belonging.push(item);
        } else {
            rest.push(item);
        }
    }
    *pool = rest;
    belonging.sort_by_key(|a| std::cmp::Reverse(a.modified));
    belonging.truncate(MAX_SCAN_FILES_PER_CLI);
    out.append(&mut belonging);
}

pub(super) fn recent_transcripts(home_dir: &Path) -> Vec<Transcript> {
    let mut candidates = Vec::new();
    let mut visited = HashSet::new();
    collect_files_recursive(
        &home_dir.join(".claude/projects"),
        2,
        SessionCliKind::Claude,
        &mut visited,
        &mut candidates,
    );
    visited.clear();
    collect_files_recursive(
        &home_dir.join(".codex/sessions"),
        4,
        SessionCliKind::Codex,
        &mut visited,
        &mut candidates,
    );
    visited.clear();
    collect_files_recursive(
        &home_dir.join(".codex/archived_sessions"),
        4,
        SessionCliKind::Codex,
        &mut visited,
        &mut candidates,
    );
    collect_antigravity_transcripts(home_dir, &mut candidates);

    let mut out = Vec::new();
    take_recent_per_cli(SessionCliKind::Claude, &mut candidates, &mut out);
    take_recent_per_cli(SessionCliKind::Codex, &mut candidates, &mut out);
    take_recent_per_cli(SessionCliKind::Antigravity, &mut candidates, &mut out);
    out.sort_by_key(|a| std::cmp::Reverse(a.modified));
    out
}
