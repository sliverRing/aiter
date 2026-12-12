use std::collections::{BTreeSet, HashMap};
use std::fs;
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use notify_debouncer_mini::{
    new_debouncer_opt,
    notify::{
        self,
        event::{AccessKind, AccessMode},
        Event, EventHandler, EventKind, RecommendedWatcher, RecursiveMode, Watcher,
    },
};

use crate::contracts::{FsChangedEvent, GitStatusChangedEvent};
use crate::services::platform::canonicalize_clean;

pub trait FsWatchEventSink: Send + Sync + 'static {
    fn on_fs_changed(&self, window_label: &str, event: FsChangedEvent);
    fn on_git_status_changed(&self, window_label: &str, event: GitStatusChangedEvent);
}

struct ActiveWatcher {
    cancelled: Arc<AtomicBool>,
    _debouncer: notify_debouncer_mini::Debouncer<ProjectChangeWatcher>,
}

// The debouncer keeps only paths. Discard read notifications before Git inspecting a file
// becomes indistinguishable from an editor modifying it.
struct ProjectChangeWatcher(RecommendedWatcher);

impl Watcher for ProjectChangeWatcher {
    fn new<F: EventHandler>(mut handler: F, config: notify::Config) -> notify::Result<Self> {
        RecommendedWatcher::new(
            move |event: notify::Result<Event>| {
                if event.as_ref().is_ok_and(|event| {
                    event.kind.is_access()
                        && event.kind != EventKind::Access(AccessKind::Close(AccessMode::Write))
                }) {
                    return;
                }
                handler.handle_event(event);
            },
            config,
        )
        .map(Self)
    }

    fn watch(&mut self, path: &Path, mode: RecursiveMode) -> notify::Result<()> {
        self.0.watch(path, mode)
    }

    fn unwatch(&mut self, path: &Path) -> notify::Result<()> {
        self.0.unwatch(path)
    }

    fn kind() -> notify::WatcherKind {
        RecommendedWatcher::kind()
    }
}

#[derive(Default)]
pub struct FsWatcherManager {
    watchers: Mutex<HashMap<String, ActiveWatcher>>,
}

pub fn is_git_meta_trigger(rel_path: &str) -> bool {
    matches!(
        rel_path,
        ".git/HEAD" | ".git/index" | ".git/config" | ".git/packed-refs"
    ) || (rel_path.starts_with(".git/refs/")
        && Path::new(rel_path).extension() != Some(std::ffi::OsStr::new("lock")))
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

impl FsWatcherManager {
    pub fn watch_project(
        &self,
        window_label: &str,
        project_root: &str,
        sink: Arc<dyn FsWatchEventSink>,
    ) {
        self.unwatch_window(window_label);
        let Ok(canon_root) = canonicalize_clean(project_root) else {
            return;
        };
        let root_str = canon_root.to_string_lossy().to_string();
        let label = window_label.to_string();
        let root_for_cb = root_str.clone();
        let cancelled = Arc::new(AtomicBool::new(false));
        let cb_cancelled = Arc::clone(&cancelled);

        let Ok(mut debouncer) = new_debouncer_opt::<_, ProjectChangeWatcher>(
            notify_debouncer_mini::Config::default().with_timeout(Duration::from_millis(150)),
            move |res: notify_debouncer_mini::DebounceEventResult| {
                if cb_cancelled.load(Ordering::Acquire) {
                    return;
                }
                let Ok(batch) = res else {
                    return;
                };
                let mut modified = BTreeSet::new();
                let mut removed = BTreeSet::new();
                let mut trigger_git = false;

                match batch {
                    notify_debouncer_mini::DebouncedEventBatch::Events(events) => {
                        for ev in events {
                            let Ok(rel) = ev.path.strip_prefix(&canon_root) else {
                                continue;
                            };
                            let rel_str = rel.to_string_lossy().replace('\\', "/");
                            if is_ignored_watch_path(&rel_str) {
                                continue;
                            }
                            trigger_git = true;
                            if is_git_meta_trigger(&rel_str) {
                                continue;
                            }
                            match fs::symlink_metadata(&ev.path) {
                                Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
                                    removed.insert(rel_str);
                                }
                                _ => {
                                    modified.insert(rel_str);
                                }
                            }
                        }
                    }
                    notify_debouncer_mini::DebouncedEventBatch::Rescan => {
                        trigger_git = true;
                    }
                    _ => {}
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
                    sink.on_git_status_changed(
                        &label,
                        GitStatusChangedEvent {
                            project_root: root_for_cb.clone(),
                        },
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
    use std::sync::{mpsc, Arc};
    use std::time::{Duration, Instant};

    use super::{is_git_meta_trigger, is_ignored_watch_path};
    use crate::contracts::{FsChangedEvent, GitStatusChangedEvent};

    struct StatusEvents(mpsc::Sender<GitStatusChangedEvent>);

    impl super::FsWatchEventSink for StatusEvents {
        fn on_fs_changed(&self, _: &str, _: FsChangedEvent) {}

        fn on_git_status_changed(&self, _: &str, event: GitStatusChangedEvent) {
            let _ = self.0.send(event);
        }
    }

    #[test]
    fn a_real_worktree_edit_refreshes_status_then_the_watcher_goes_idle(
    ) -> Result<(), Box<dyn std::error::Error>> {
        let repo = tempfile::tempdir()?;
        let root = super::canonicalize_clean(repo.path())?;
        assert!(crate::services::platform::background_command("git")
            .arg("init")
            .arg(&root)
            .output()?
            .status
            .success());
        let (send, receive) = mpsc::channel();
        let watcher = super::FsWatcherManager::default();
        watcher.watch_project(
            "test",
            &root.to_string_lossy(),
            Arc::new(StatusEvents(send)),
        );
        std::fs::write(root.join("edited.txt"), "changed")?;
        let mut event = receive.recv_timeout(Duration::from_secs(8))?;
        let deadline = Instant::now() + Duration::from_secs(8);
        loop {
            assert_eq!(event.project_root, root.to_string_lossy());
            let snapshot = crate::services::git_service::get_status(&event.project_root)?;
            assert!(snapshot.entries.contains_key("edited.txt"));
            match receive.recv_timeout(Duration::from_millis(750)) {
                Err(mpsc::RecvTimeoutError::Timeout) => break,
                next => event = next?,
            }
            assert!(
                Instant::now() < deadline,
                "Git status kept waking its own watcher"
            );
        }
        Ok(())
    }

    #[test]
    fn filters_build_and_vcs_noise_while_allowing_git_triggers() {
        assert!(is_ignored_watch_path(".git/objects/ab/1234"));
        assert!(is_ignored_watch_path(".git/index.lock"));
        assert!(is_ignored_watch_path(".git/refs/heads/main.lock"));
        assert!(is_ignored_watch_path("node_modules/react/index.js"));
        assert!(is_ignored_watch_path("src-tauri/target/debug/aiter"));
        assert!(is_ignored_watch_path(".vite/deps/chunk.js"));
        assert!(!is_ignored_watch_path("src/App.tsx"));
        assert!(!is_ignored_watch_path(".git/HEAD"));
        assert!(!is_ignored_watch_path(".git/index"));
        assert!(is_git_meta_trigger(".git/HEAD"));
        assert!(is_git_meta_trigger(".git/refs/heads/main"));
        assert!(is_git_meta_trigger(".git/packed-refs"));
        assert!(!is_git_meta_trigger("src/App.tsx"));
    }
}
