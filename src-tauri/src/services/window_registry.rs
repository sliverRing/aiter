use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use crate::contracts::{HotExitState, WorkspaceKind};
use crate::error::{AppError, ErrorCode};
use crate::services::fs_provider::{LocalFsProvider, WorkspaceFsProvider};
use crate::services::sftp_provider::SftpFsProvider;

#[derive(Clone)]
struct WindowEntry {
    kind: WorkspaceKind,
    project_root: Option<String>,
    remote_host_id: Option<String>,
    fs_provider: Option<Arc<dyn WorkspaceFsProvider>>,
    sftp_provider: Option<Arc<SftpFsProvider>>,
}

#[derive(Default)]
struct RegistryInner {
    windows: HashMap<String, WindowEntry>,
    peek_sources: HashMap<String, String>,
    peek_payloads: HashMap<String, HotExitState>,
}

#[derive(Default)]
pub struct WindowRegistry {
    inner: Mutex<RegistryInner>,
}

impl WindowRegistry {
    #[must_use]
    pub fn new_with_main() -> Self {
        let mut windows = HashMap::new();
        windows.insert(
            "main".to_string(),
            WindowEntry {
                kind: WorkspaceKind::Welcome,
                project_root: None,
                remote_host_id: None,
                fs_provider: None,
                sftp_provider: None,
            },
        );
        Self {
            inner: Mutex::new(RegistryInner {
                windows,
                peek_sources: HashMap::new(),
                peek_payloads: HashMap::new(),
            }),
        }
    }

    pub fn set_kind(&self, label: &str, kind: WorkspaceKind) {
        if let Ok(mut guard) = self.inner.lock() {
            match kind {
                WorkspaceKind::Welcome | WorkspaceKind::ScratchHome => {
                    guard.windows.insert(
                        label.to_string(),
                        WindowEntry {
                            kind,
                            project_root: None,
                            remote_host_id: None,
                            fs_provider: None,
                            sftp_provider: None,
                        },
                    );
                }
                WorkspaceKind::LocalProject | WorkspaceKind::RemoteSftp => {
                    let existing = guard.windows.remove(label);
                    guard.windows.insert(
                        label.to_string(),
                        WindowEntry {
                            kind,
                            project_root: existing.as_ref().and_then(|e| e.project_root.clone()),
                            remote_host_id: existing
                                .as_ref()
                                .and_then(|e| e.remote_host_id.clone()),
                            fs_provider: existing.as_ref().and_then(|e| e.fs_provider.clone()),
                            sftp_provider: existing.and_then(|e| e.sftp_provider),
                        },
                    );
                }
            }
        }
    }

    pub fn register_local_project(&self, label: &str, canonical_root: &str) {
        if let Ok(mut guard) = self.inner.lock() {
            guard.windows.insert(
                label.to_string(),
                WindowEntry {
                    kind: WorkspaceKind::LocalProject,
                    project_root: Some(canonical_root.to_string()),
                    remote_host_id: None,
                    fs_provider: Some(Arc::new(LocalFsProvider::new(canonical_root))),
                    sftp_provider: None,
                },
            );
        }
    }

    pub fn register_remote_sftp(&self, label: &str, host_id: &str, provider: Arc<SftpFsProvider>) {
        if let Ok(mut guard) = self.inner.lock() {
            let root = provider.root().to_string();
            let dyn_provider: Arc<dyn WorkspaceFsProvider> = provider.clone();
            guard.windows.insert(
                label.to_string(),
                WindowEntry {
                    kind: WorkspaceKind::RemoteSftp,
                    project_root: Some(root),
                    remote_host_id: Some(host_id.to_string()),
                    fs_provider: Some(dyn_provider),
                    sftp_provider: Some(provider),
                },
            );
        }
    }

    pub fn get_sftp_provider(&self, label: &str) -> Option<Arc<SftpFsProvider>> {
        self.inner.lock().ok().and_then(|guard| {
            guard
                .windows
                .get(label)
                .and_then(|e| e.sftp_provider.clone())
        })
    }

    pub fn update_remote_sftp_root(&self, label: &str, new_root: &str) -> Result<String, AppError> {
        let mut guard = self.inner.lock().map_err(|_| {
            AppError::new(ErrorCode::InternalError, "Window registry lock poisoned")
        })?;
        let entry = guard.windows.get_mut(label).ok_or_else(|| {
            AppError::with_param(
                ErrorCode::WindowNotFound,
                "Remote SFTP window not found",
                "windowLabel",
                label,
            )
        })?;
        let current = entry.sftp_provider.as_ref().ok_or_else(|| {
            AppError::new(
                ErrorCode::SftpError,
                "Window is not a Remote SFTP workspace",
            )
        })?;
        let next_provider = current.with_root(new_root);
        let resolved = next_provider.root().to_string();
        let dyn_provider: Arc<dyn WorkspaceFsProvider> = next_provider.clone();
        entry.project_root = Some(resolved.clone());
        entry.fs_provider = Some(dyn_provider);
        entry.sftp_provider = Some(next_provider);
        Ok(resolved)
    }

    pub fn window_remote_snapshot(
        &self,
        label: &str,
    ) -> (WorkspaceKind, Option<String>, Option<String>) {
        self.inner
            .lock()
            .ok()
            .and_then(|guard| {
                guard.windows.get(label).map(|entry| {
                    (
                        entry.kind,
                        entry.project_root.clone(),
                        entry.remote_host_id.clone(),
                    )
                })
            })
            .unwrap_or((WorkspaceKind::Welcome, None, None))
    }

    pub fn find_live_remote_window<F>(&self, host_id: &str, is_live: F) -> Option<String>
    where
        F: Fn(&str) -> bool,
    {
        let guard = self.inner.lock().ok()?;
        guard
            .windows
            .iter()
            .find(|(lbl, entry)| {
                entry.kind == WorkspaceKind::RemoteSftp
                    && entry.remote_host_id.as_deref() == Some(host_id)
                    && is_live(lbl)
            })
            .map(|(lbl, _)| lbl.clone())
    }

    pub fn list_live_local_window_labels<F>(&self, is_live: F) -> Vec<String>
    where
        F: Fn(&str) -> bool,
    {
        let Ok(guard) = self.inner.lock() else {
            return Vec::new();
        };
        guard
            .windows
            .iter()
            .filter(|(lbl, entry)| {
                matches!(
                    entry.kind,
                    WorkspaceKind::LocalProject | WorkspaceKind::ScratchHome
                ) && is_live(lbl)
            })
            .map(|(lbl, _)| lbl.clone())
            .collect()
    }

    pub fn remove_window(&self, label: &str) {
        if let Ok(mut guard) = self.inner.lock() {
            guard.windows.remove(label);
            guard.peek_sources.remove(label);
            guard.peek_payloads.remove(label);
        }
    }

    pub fn window_snapshot(&self, label: &str) -> (WorkspaceKind, Option<String>) {
        self.inner
            .lock()
            .ok()
            .and_then(|guard| {
                guard
                    .windows
                    .get(label)
                    .map(|entry| (entry.kind, entry.project_root.clone()))
            })
            .unwrap_or((WorkspaceKind::Welcome, None))
    }

    pub fn find_live_project_window<F>(
        &self,
        canonical_path: &str,
        ignore_label: Option<&str>,
        is_live: F,
    ) -> Option<String>
    where
        F: Fn(&str) -> bool,
    {
        let mut guard = self.inner.lock().ok()?;
        let dead: Vec<String> = guard
            .windows
            .keys()
            .filter(|lbl| !is_live(lbl))
            .cloned()
            .collect();
        for lbl in dead {
            guard.windows.remove(&lbl);
        }
        guard
            .windows
            .iter()
            .find(|(lbl, entry)| {
                entry.project_root.as_deref() == Some(canonical_path)
                    && ignore_label != Some(lbl.as_str())
            })
            .map(|(lbl, _)| lbl.clone())
    }

    pub fn find_live_welcome_window<F>(&self, is_live: F) -> Option<String>
    where
        F: Fn(&str) -> bool,
    {
        let guard = self.inner.lock().ok()?;
        guard
            .windows
            .iter()
            .find(|(lbl, entry)| {
                entry.kind == WorkspaceKind::Welcome && entry.project_root.is_none() && is_live(lbl)
            })
            .map(|(lbl, _)| lbl.clone())
    }

    pub fn resolve_fs_provider(
        &self,
        window_label: Option<&str>,
        project_root: &str,
    ) -> Result<Arc<dyn WorkspaceFsProvider>, AppError> {
        if let Some(label) = window_label {
            if let Ok(guard) = self.inner.lock() {
                if let Some(provider) = guard
                    .windows
                    .get(label)
                    .and_then(|entry| entry.fs_provider.as_ref())
                {
                    if project_root.trim().is_empty() || provider.root() == project_root {
                        return Ok(Arc::clone(provider));
                    }
                }
            }
        }
        if project_root.trim().is_empty() {
            return Err(AppError::new(
                ErrorCode::InvalidInput,
                "Workspace root path is empty",
            ));
        }
        Ok(Arc::new(LocalFsProvider::new(project_root)))
    }

    pub fn register_peek_source(&self, peek_label: &str, source_label: &str) {
        if let Ok(mut guard) = self.inner.lock() {
            guard
                .peek_sources
                .insert(peek_label.to_string(), source_label.to_string());
        }
    }

    pub fn take_peek_source(&self, peek_label: &str) -> Option<String> {
        self.inner.lock().ok().and_then(|mut guard| {
            guard.peek_payloads.remove(peek_label);
            guard.peek_sources.remove(peek_label)
        })
    }

    pub fn set_peek_payload(&self, peek_label: &str, payload: HotExitState) {
        if let Ok(mut guard) = self.inner.lock() {
            guard.peek_payloads.insert(peek_label.to_string(), payload);
        }
    }

    pub fn take_peek_payload(&self, peek_label: &str) -> Option<HotExitState> {
        self.inner
            .lock()
            .ok()
            .and_then(|mut guard| guard.peek_payloads.remove(peek_label))
    }

    pub fn take_orphan_peeks(&self, owner_label: &str) -> Vec<String> {
        self.inner
            .lock()
            .ok()
            .map(|mut guard| {
                let matched: Vec<String> = guard
                    .peek_sources
                    .iter()
                    .filter(|(_, src)| src.as_str() == owner_label)
                    .map(|(lbl, _)| lbl.clone())
                    .collect();
                for lbl in &matched {
                    guard.peek_sources.remove(lbl);
                }
                matched
            })
            .unwrap_or_default()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn registers_projects_prunes_dead_windows_and_resolves_fs_provider() {
        let reg = WindowRegistry::new_with_main();
        assert_eq!(reg.window_snapshot("main"), (WorkspaceKind::Welcome, None));
        assert_eq!(
            reg.find_live_welcome_window(|lbl| lbl == "main").as_deref(),
            Some("main")
        );

        reg.register_local_project("win-dead", "/repo/one");
        reg.register_local_project("win-live", "/repo/two");
        assert_eq!(
            reg.find_live_project_window("/repo/two", None, |lbl| lbl == "win-live")
                .as_deref(),
            Some("win-live")
        );
        // Dead window entry was pruned atomically during scan
        assert_eq!(
            reg.window_snapshot("win-dead"),
            (WorkspaceKind::Welcome, None)
        );

        let provider = reg.resolve_fs_provider(Some("win-live"), "/repo/two");
        assert!(matches!(provider, Ok(ref p) if p.root() == "/repo/two"));
        assert!(reg.resolve_fs_provider(None, "").is_err());

        reg.set_kind("win-live", WorkspaceKind::ScratchHome);
        assert_eq!(
            reg.window_snapshot("win-live"),
            (WorkspaceKind::ScratchHome, None)
        );
    }

    #[test]
    fn tracks_peek_sources_and_orphan_peeks_per_owner() {
        let reg = WindowRegistry::new_with_main();
        reg.register_peek_source("peek-1", "main");
        reg.register_peek_source("peek-2", "main");
        reg.register_peek_source("peek-3", "other");

        let mut orphans = reg.take_orphan_peeks("main");
        orphans.sort();
        assert_eq!(orphans, vec!["peek-1".to_string(), "peek-2".to_string()]);
        assert_eq!(reg.take_peek_source("peek-1"), None);
        assert_eq!(reg.take_peek_source("peek-3").as_deref(), Some("other"));
    }
}
