use std::fs;
use std::path::{Path, PathBuf};

use crate::contracts::HotExitState;
use crate::error::{AppError, ErrorCode};
use crate::services::config_io::write_json_atomic;
use crate::services::platform::{canonicalize_clean, normalize_path_key};

fn fnv1a_hex(input: &str) -> String {
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for byte in input.as_bytes() {
        hash ^= u64::from(*byte);
        hash = hash.wrapping_mul(0x0100_0000_01b3);
    }
    format!("{hash:016x}")
}

fn hot_exit_file_path(data_dir: &Path, project_root: &str) -> PathBuf {
    let canonical = canonicalize_clean(project_root).map_or_else(
        |_| normalize_path_key(project_root),
        |p| normalize_path_key(&p.to_string_lossy()),
    );
    let key = fnv1a_hex(&canonical);
    data_dir.join("hot-exit").join(format!("{key}.json"))
}

pub fn save_hot_exit(
    data_dir: &Path,
    project_root: &str,
    state: &HotExitState,
) -> Result<(), AppError> {
    if project_root.trim().is_empty() {
        return Ok(());
    }
    let path = hot_exit_file_path(data_dir, project_root);
    let has_dirty = state.tabs.iter().any(|t| t.is_dirty);
    let has_any_tab = !state.tabs.is_empty() || !state.db_tabs.is_empty();
    if !has_any_tab || (!state.is_open && !has_dirty && state.db_tabs.is_empty()) {
        if path.is_file() {
            let _ = fs::remove_file(&path);
        }
        return Ok(());
    }
    write_json_atomic(&path, state)
}

pub fn load_hot_exit(
    data_dir: &Path,
    project_root: &str,
) -> Result<Option<HotExitState>, AppError> {
    if project_root.trim().is_empty() {
        return Ok(None);
    }
    let path = hot_exit_file_path(data_dir, project_root);
    if !path.is_file() {
        return Ok(None);
    }
    let Ok(raw) = fs::read_to_string(&path) else {
        return Ok(None);
    };
    Ok(serde_json::from_str::<HotExitState>(&raw).ok())
}

pub fn clear_hot_exit(data_dir: &Path, project_root: &str) -> Result<(), AppError> {
    if project_root.trim().is_empty() {
        return Ok(());
    }
    let path = hot_exit_file_path(data_dir, project_root);
    if path.is_file() {
        fs::remove_file(&path)
            .map_err(|err| AppError::new(ErrorCode::ConfigIoError, err.to_string()))?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use uuid::Uuid;

    use crate::contracts::{HotExitTabEntry, PeekViewMode};

    use super::*;

    #[test]
    fn saves_loads_and_auto_cleans_hot_exit_snapshots() {
        let dir = std::env::temp_dir().join(format!("aiter-hot-exit-{}", Uuid::new_v4()));
        let state = HotExitState {
            active_rel_path: Some("src/main.ts".to_string()),
            presentation: "expanded".to_string(),
            dock_side: None,
            is_open: true,
            tabs: vec![HotExitTabEntry {
                rel_path: "src/main.ts".to_string(),
                view_mode: PeekViewMode::Code,
                draft_content: "const x = 42;\n".to_string(),
                saved_content: "const x = 1;\n".to_string(),
                is_dirty: true,
                target_line: Some(10),
                project_root: None,
                sftp_env_tag: None,
                sftp_host_label: None,
            }],
            db_tabs: vec![],
        };

        assert!(save_hot_exit(&dir, "/repo/demo", &state).is_ok());
        let loaded = load_hot_exit(&dir, "/repo/demo");
        assert!(matches!(
            loaded,
            Ok(Some(ref s)) if s.is_open && s.presentation == "expanded" && s.tabs.len() == 1 && s.tabs[0].is_dirty
        ));

        // Closed & clean state cleans up hot-exit file automatically
        let clean_closed = HotExitState {
            active_rel_path: None,
            presentation: "overlay".to_string(),
            dock_side: None,
            is_open: false,
            tabs: vec![HotExitTabEntry {
                rel_path: "src/main.ts".to_string(),
                view_mode: PeekViewMode::Code,
                draft_content: "const x = 1;\n".to_string(),
                saved_content: "const x = 1;\n".to_string(),
                is_dirty: false,
                target_line: None,
                project_root: None,
                sftp_env_tag: None,
                sftp_host_label: None,
            }],
            db_tabs: vec![],
        };
        assert!(save_hot_exit(&dir, "/repo/demo", &clean_closed).is_ok());
        assert!(matches!(load_hot_exit(&dir, "/repo/demo"), Ok(None)));

        assert!(save_hot_exit(&dir, "/repo/demo", &state).is_ok());
        assert!(clear_hot_exit(&dir, "/repo/demo").is_ok());
        assert!(matches!(load_hot_exit(&dir, "/repo/demo"), Ok(None)));

        let _ = fs::remove_dir_all(&dir);
    }
}
