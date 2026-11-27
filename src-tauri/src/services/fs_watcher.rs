use std::collections::{BTreeSet, HashMap};
use std::fs;
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use notify_debouncer_mini::{new_debouncer, notify::RecommendedWatcher, notify::RecursiveMode};

use crate::contracts::{FsChangedEvent, GitStatusChangedEvent};
use crate::services::git_service;

pub trait FsWatchEventSink: Send + Sync + 'static {
    fn on_fs_changed(&self, window_label: &str, event: FsChangedEvent);
    fn on_git_status_changed(&self, window_label: &str, event: GitStatusChangedEvent);
}

struct ActiveWatcher {
    cancelled: Arc<AtomicBool>,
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

fn should_start_worker(
    inflight: &AtomicBool,
    pending: &AtomicBool,
    cancelled: &AtomicBool,
) -> bool {
    if cancelled.load(Ordering::Acquire) {
        return false;
    }
    pending.store(true, Ordering::SeqCst);
    !inflight.swap(true, Ordering::SeqCst)
}

fn should_continue_worker(
    inflight: &AtomicBool,
    pending: &AtomicBool,
    cancelled: &AtomicBool,
) -> bool {
    if cancelled.load(Ordering::Acquire) {
        inflight.store(false, Ordering::SeqCst);
        return false;
    }
    if pending.swap(false, Ordering::SeqCst) {
        return true;
    }
    inflight.store(false, Ordering::SeqCst);
    if !cancelled.load(Ordering::Acquire)
        && pending.load(Ordering::SeqCst)
        && !inflight.swap(true, Ordering::SeqCst)
    {
        return pending.swap(false, Ordering::SeqCst);
    }
    false
}

fn spawn_git_refresh(
    sink: &Arc<dyn FsWatchEventSink>,
    path_env: Option<&str>,
    window_label: &str,
    project_root: &str,
    inflight: &Arc<AtomicBool>,
    pending: &Arc<AtomicBool>,
    cancelled: &Arc<AtomicBool>,
) {
    if !should_start_worker(inflight, pending, cancelled) {
        return;
    }
    let sink_clone = Arc::clone(sink);
    let path_owned = path_env.map(str::to_string);
    let label = window_label.to_string();
    let root = project_root.to_string();
    let busy = Arc::clone(inflight);
    let dirty = Arc::clone(pending);
    let cancel = Arc::clone(cancelled);

    std::thread::spawn(move || {
        while should_continue_worker(&busy, &dirty, &cancel) {
            if let Ok(snapshot) = git_service::get_status_with_path(&root, path_owned.as_deref()) {
                if cancel.load(Ordering::Acquire) {
                    break;
                }
                let payload = GitStatusChangedEvent {
                    project_root: root.clone(),
                    snapshot,
                };
                sink_clone.on_git_status_changed(&label, payload);
            }
        }
    });
}

impl FsWatcherManager {
    pub fn watch_project(
        &self,
        window_label: &str,
        project_root: &str,
        path_env: Option<String>,
        sink: Arc<dyn FsWatchEventSink>,
    ) {
        self.unwatch_window(window_label);
        let Ok(canon_root) = fs::canonicalize(project_root) else {
            return;
        };
        let root_str = canon_root.to_string_lossy().to_string();
        let label = window_label.to_string();
        let root_for_cb = root_str.clone();
        let git_inflight = Arc::new(AtomicBool::new(false));
        let git_pending = Arc::new(AtomicBool::new(false));
        let cancelled = Arc::new(AtomicBool::new(false));
        let cb_cancelled = Arc::clone(&cancelled);

        let Ok(mut debouncer) = new_debouncer(
            Duration::from_millis(150),
            move |res: notify_debouncer_mini::DebounceEventResult| {
                if cb_cancelled.load(Ordering::Acquire) {
                    return;
                }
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
                    sink.on_fs_changed(&label, payload);
                }
                if trigger_git {
                    spawn_git_refresh(
                        &sink,
                        path_env.as_deref(),
                        &label,
                        &root_for_cb,
                        &git_inflight,
                        &git_pending,
                        &cb_cancelled,
                    );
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
                    cancelled,
                    _debouncer: debouncer,
                },
            );
        }
    }

    pub fn unwatch_window(&self, window_label: &str) {
        if let Ok(mut guard) = self.watchers.lock() {
            if let Some(prev) = guard.remove(window_label) {
                prev.cancelled.store(true, Ordering::SeqCst);
            }
        }
    }

    pub fn unwatch_all(&self) {
        if let Ok(mut guard) = self.watchers.lock() {
            for (_, prev) in guard.drain() {
                prev.cancelled.store(true, Ordering::SeqCst);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use std::sync::atomic::{AtomicBool, Ordering};

    use super::{
        is_git_meta_trigger, is_ignored_watch_path, should_continue_worker, should_start_worker,
    };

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

    #[test]
    fn prevents_lost_wakeup_and_stops_when_cancelled() {
        let inflight = AtomicBool::new(false);
        let pending = AtomicBool::new(false);
        let cancelled = AtomicBool::new(false);

        assert!(should_start_worker(&inflight, &pending, &cancelled));
        assert!(should_continue_worker(&inflight, &pending, &cancelled));
        // Second caller while running sets pending and does not spawn duplicate worker
        assert!(!should_start_worker(&inflight, &pending, &cancelled));
        assert!(should_continue_worker(&inflight, &pending, &cancelled));
        // Clean drain clears inflight
        assert!(!should_continue_worker(&inflight, &pending, &cancelled));
        assert!(!inflight.load(Ordering::SeqCst));

        // Cancellation blocks subsequent iterations & clears busy flag
        assert!(should_start_worker(&inflight, &pending, &cancelled));
        cancelled.store(true, Ordering::SeqCst);
        assert!(!should_continue_worker(&inflight, &pending, &cancelled));
        assert!(!inflight.load(Ordering::SeqCst));
    }
}
