use std::collections::{BTreeSet, HashMap};
use std::fs;
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use notify_debouncer_mini::{new_debouncer, notify::RecommendedWatcher, notify::RecursiveMode};
use tauri::{AppHandle, Emitter};

use crate::contracts::{FsChangedEvent, GitStatusChangedEvent};
use crate::services::git_service;

struct ActiveWatcher {
    _debouncer: notify_debouncer_mini::Debouncer<RecommendedWatcher>,
}

#[derive(Default)]
pub struct FsWatcherManager {
    watchers: Mutex<HashMap<String, ActiveWatcher>>,
}

pub fn is_git_meta_trigger(rel_path: &str) -> bool {
    rel_path == ".git/HEAD" || rel_path == ".git/index" || rel_path.starts_with(".git/refs/")
}

pub fn is_ignored_watch_path(rel_path: &str) -> bool {
    if rel_path.is_empty() {
        return true;
    }
    if rel_path == ".git" || rel_path.starts_with(".git/") {
        return !is_git_meta_trigger(rel_path);
    }
    rel_path.split('/').any(|seg| {
        matches!(
            seg,
            "node_modules" | "target" | "dist" | ".vite" | ".cache" | ".tmp-contracts"
        )
    })
}

fn spawn_git_refresh(
    app: &AppHandle,
    window_label: &str,
    project_root: &str,
    inflight: &Arc<AtomicBool>,
    pending: &Arc<AtomicBool>,
) {
    pending.store(true, Ordering::SeqCst);
    if inflight.swap(true, Ordering::SeqCst) {
        return;
    }
    let app_handle = app.clone();
    let label = window_label.to_string();
    let root = project_root.to_string();
    let busy = Arc::clone(inflight);
    let dirty = Arc::clone(pending);

    tauri::async_runtime::spawn_blocking(move || {
        while dirty.swap(false, Ordering::SeqCst) {
            if let Ok(snapshot) = git_service::get_status(&root) {
                let payload = GitStatusChangedEvent {
                    project_root: root.clone(),
                    snapshot,
                };
                let _ = app_handle.emit_to(&label, "git-status-changed", payload);
            }
        }
        busy.store(false, Ordering::SeqCst);
    });
}

impl FsWatcherManager {
    pub fn watch_project(&self, app: &AppHandle, window_label: &str, project_root: &str) {
        self.unwatch_window(window_label);
        let Ok(canon_root) = fs::canonicalize(project_root) else {
            return;
        };
        let root_str = canon_root.to_string_lossy().to_string();
        let label = window_label.to_string();
        let root_for_cb = root_str.clone();
        let git_inflight = Arc::new(AtomicBool::new(false));
        let git_pending = Arc::new(AtomicBool::new(false));
        let app_cb = app.clone();

        let Ok(mut debouncer) = new_debouncer(
            Duration::from_millis(150),
            move |res: notify_debouncer_mini::DebounceEventResult| {
                let Ok(events) = res else {
                    return;
                };
                let mut modified = BTreeSet::new();
                let mut removed = BTreeSet::new();
                let mut trigger_git = false;

                for ev in events {
                    let Ok(rel) = ev.path.strip_prefix(&canon_root) else {
                        continue;
                    };
                    let rel_str = rel.to_string_lossy().replace('\\', "/");
                    if is_ignored_watch_path(&rel_str) {
                        continue;
                    }
                    if is_git_meta_trigger(&rel_str) {
                        trigger_git = true;
                        continue;
                    }
                    trigger_git = true;
                    if ev.path.exists() {
                        modified.insert(rel_str);
                    } else {
                        removed.insert(rel_str);
                    }
                }

                if !modified.is_empty() || !removed.is_empty() {
                    let payload = FsChangedEvent {
                        project_root: root_for_cb.clone(),
                        modified: modified.into_iter().collect(),
                        created: Vec::new(),
                        removed: removed.into_iter().collect(),
                    };
                    let _ = app_cb.emit_to(&label, "fs-changed", payload);
                }
                if trigger_git {
                    spawn_git_refresh(&app_cb, &label, &root_for_cb, &git_inflight, &git_pending);
                }
            },
        ) else {
            return;
        };

        if debouncer
            .watcher()
            .watch(Path::new(&root_str), RecursiveMode::Recursive)
            .is_err()
        {
            return;
        }
        if let Ok(mut guard) = self.watchers.lock() {
            guard.insert(
                window_label.to_string(),
                ActiveWatcher {
                    _debouncer: debouncer,
                },
            );
        }
    }

    pub fn unwatch_window(&self, window_label: &str) {
        if let Ok(mut guard) = self.watchers.lock() {
            guard.remove(window_label);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{is_git_meta_trigger, is_ignored_watch_path};

    #[test]
    fn filters_build_and_vcs_noise_while_allowing_git_triggers() {
        assert!(is_ignored_watch_path(".git/objects/ab/1234"));
        assert!(is_ignored_watch_path(".git/index.lock"));
        assert!(is_ignored_watch_path("node_modules/react/index.js"));
        assert!(is_ignored_watch_path("src-tauri/target/debug/aiter"));
        assert!(is_ignored_watch_path(".vite/deps/chunk.js"));
        assert!(!is_ignored_watch_path("src/App.tsx"));
        assert!(!is_ignored_watch_path(".git/HEAD"));
        assert!(!is_ignored_watch_path(".git/index"));
        assert!(is_git_meta_trigger(".git/HEAD"));
        assert!(is_git_meta_trigger(".git/refs/heads/main"));
        assert!(!is_git_meta_trigger("src/App.tsx"));
    }
}
