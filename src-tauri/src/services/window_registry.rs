use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use crate::contracts::{HotExitState, WorkspaceKind};
use crate::error::{AppError, ErrorCode};
use crate::services::fs_provider::{LocalFsProvider, WorkspaceFsProvider};
use crate::services::platform::{canonicalize_clean, is_same_or_child_path, normalize_path_key};
use crate::services::sftp_provider::{parse_sftp_virtual_root, SftpFsProvider};

#[derive(Clone)]
struct WindowEntry {
    kind: WorkspaceKind,
    project_root: Option<String>,
    scratch_cwd: Option<String>,
    remote_host_id: Option<String>,
    fs_provider: Option<Arc<dyn WorkspaceFsProvider>>,
    sftp_provider: Option<Arc<SftpFsProvider>>,
}

#[derive(Default)]
struct RegistryInner {
    windows: HashMap<String, WindowEntry>,
    sftp_pool: HashMap<String, HashMap<String, Arc<SftpFsProvider>>>,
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
                scratch_cwd: None,
                remote_host_id: None,
                fs_provider: None,
                sftp_provider: None,
            },
        );
        Self {
            inner: Mutex::new(RegistryInner {
                windows,
                sftp_pool: HashMap::new(),
                peek_sources: HashMap::new(),
                peek_payloads: HashMap::new(),
            }),
        }
    }

    pub fn set_kind(&self, label: &str, kind: WorkspaceKind) {
        if let Ok(mut guard) = self.inner.lock() {
            match kind {
                WorkspaceKind::Welcome | WorkspaceKind::DatabaseWorkbench => {
                    guard.sftp_pool.remove(label);
                    guard.windows.insert(
                        label.to_string(),
                        WindowEntry {
                            kind,
                            project_root: None,
                            scratch_cwd: None,
                            remote_host_id: None,
                            fs_provider: None,
                            sftp_provider: None,
                        },
                    );
                }
                WorkspaceKind::SshWorkbench => {
                    let existing = guard.windows.remove(label);
                    guard.windows.insert(
                        label.to_string(),
                        WindowEntry {
                            kind,
                            project_root: None,
                            scratch_cwd: None,
                            remote_host_id: existing
                                .as_ref()
                                .and_then(|e| e.remote_host_id.clone()),
                            fs_provider: existing.as_ref().and_then(|e| e.fs_provider.clone()),
                            sftp_provider: existing.and_then(|e| e.sftp_provider),
                        },
                    );
                }
                WorkspaceKind::ScratchHome => {
                    let home = crate::services::platform::resolve_home_dir();
                    let prev_cwd = guard.windows.get(label).and_then(|e| e.scratch_cwd.clone());
                    guard.windows.insert(
                        label.to_string(),
                        WindowEntry {
                            kind,
                            project_root: None,
                            scratch_cwd: prev_cwd,
                            remote_host_id: None,
                            fs_provider: Some(Arc::new(LocalFsProvider::new_scratch(&home))),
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
                            scratch_cwd: None,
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

    pub fn set_scratch_cwd(&self, label: &str, cwd: Option<&str>) {
        if let Ok(mut guard) = self.inner.lock() {
            if let Some(entry) = guard.windows.get_mut(label) {
                entry.scratch_cwd = cwd
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(str::to_string);
            }
        }
    }

    pub fn window_scratch_cwd(&self, label: &str) -> Option<String> {
        self.inner
            .lock()
            .ok()
            .and_then(|g| g.windows.get(label).and_then(|e| e.scratch_cwd.clone()))
    }

    pub fn register_local_project(&self, label: &str, canonical_root: &str) {
        if let Ok(mut guard) = self.inner.lock() {
            guard.windows.insert(
                label.to_string(),
                WindowEntry {
                    kind: WorkspaceKind::LocalProject,
                    project_root: Some(canonical_root.to_string()),
                    scratch_cwd: None,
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
            guard
                .sftp_pool
                .entry(label.to_string())
                .or_default()
                .insert(host_id.to_string(), Arc::clone(&provider));
            guard.windows.insert(
                label.to_string(),
                WindowEntry {
                    kind: WorkspaceKind::RemoteSftp,
                    project_root: Some(root),
                    scratch_cwd: None,
                    remote_host_id: Some(host_id.to_string()),
                    fs_provider: Some(dyn_provider),
                    sftp_provider: Some(provider),
                },
            );
        }
    }

    pub fn bind_workbench_sftp_host<F>(
        &self,
        label: &str,
        host_id: &str,
        remote_root: &str,
        create_provider: F,
    ) -> Arc<SftpFsProvider>
    where
        F: FnOnce() -> Arc<SftpFsProvider>,
    {
        let mut guard = self
            .inner
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let host_map = guard.sftp_pool.entry(label.to_string()).or_default();
        let next_provider = if let Some(existing) = host_map.get(host_id) {
            existing.with_root(remote_root)
        } else {
            create_provider()
        };
        host_map.insert(host_id.to_string(), Arc::clone(&next_provider));
        let dyn_provider: Arc<dyn WorkspaceFsProvider> = Arc::clone(&next_provider) as _;
        if let Some(entry) = guard.windows.get_mut(label) {
            entry.remote_host_id = Some(host_id.to_string());
            entry.fs_provider = Some(dyn_provider);
            entry.sftp_provider = Some(Arc::clone(&next_provider));
        }
        next_provider
    }

    pub fn get_sftp_provider(&self, label: &str) -> Option<Arc<SftpFsProvider>> {
        self.get_sftp_provider_for_host(label, None)
    }

    pub fn get_sftp_provider_for_host(
        &self,
        label: &str,
        host_id: Option<&str>,
    ) -> Option<Arc<SftpFsProvider>> {
        let guard = self.inner.lock().ok()?;
        if let Some(hid) = host_id.map(str::trim).filter(|s| !s.is_empty()) {
            if let Some(found) = guard.sftp_pool.get(label).and_then(|m| m.get(hid)) {
                return Some(Arc::clone(found));
            }
        }
        guard
            .windows
            .get(label)
            .and_then(|e| e.sftp_provider.clone())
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
        let host_id = next_provider.host_id().to_string();
        let resolved = next_provider.root().to_string();
        let dyn_provider: Arc<dyn WorkspaceFsProvider> = next_provider.clone();
        entry.project_root = Some(resolved.clone());
        entry.fs_provider = Some(dyn_provider);
        entry.sftp_provider = Some(Arc::clone(&next_provider));
        guard
            .sftp_pool
            .entry(label.to_string())
            .or_default()
            .insert(host_id, next_provider);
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

    pub fn is_open_workspace(&self, label: &str) -> bool {
        self.inner.lock().is_ok_and(|registry| {
            registry
                .windows
                .get(label)
                .is_some_and(|entry| entry.kind != WorkspaceKind::Welcome)
        })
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

    pub fn list_local_project_roots(&self) -> Vec<String> {
        let Ok(guard) = self.inner.lock() else {
            return Vec::new();
        };
        let mut roots: Vec<String> = guard
            .windows
            .values()
            .filter(|entry| entry.kind == WorkspaceKind::LocalProject)
            .filter_map(|entry| entry.project_root.clone())
            .collect();
        roots.sort();
        roots.dedup();
        roots
    }

    pub fn remove_window(&self, label: &str) {
        let mut dropped_entry = None;
        let mut dropped_pool = None;
        if let Ok(mut guard) = self.inner.lock() {
            dropped_entry = guard.windows.remove(label);
            dropped_pool = guard.sftp_pool.remove(label);
            guard.peek_sources.remove(label);
            guard.peek_payloads.remove(label);
        }
        drop(dropped_entry);
        drop(dropped_pool);
    }

    pub fn clear_all(&self) {
        let mut dropped_windows = HashMap::new();
        let mut dropped_pools = HashMap::new();
        if let Ok(mut guard) = self.inner.lock() {
            dropped_windows = std::mem::take(&mut guard.windows);
            dropped_pools = std::mem::take(&mut guard.sftp_pool);
            guard.peek_sources.clear();
            guard.peek_payloads.clear();
        }
        drop(dropped_windows);
        drop(dropped_pools);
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
        let mut dropped_entries = Vec::new();
        let mut dropped_pools = Vec::new();
        let found = {
            let mut guard = self.inner.lock().ok()?;
            let dead: Vec<String> = guard
                .windows
                .keys()
                .filter(|lbl| !is_live(lbl))
                .cloned()
                .collect();
            for lbl in dead {
                if let Some(e) = guard.windows.remove(&lbl) {
                    dropped_entries.push(e);
                }
                if let Some(p) = guard.sftp_pool.remove(&lbl) {
                    dropped_pools.push(p);
                }
                guard.peek_sources.remove(&lbl);
                guard.peek_payloads.remove(&lbl);
            }
            let target_key = normalize_path_key(canonical_path);
            guard
                .windows
                .iter()
                .find(|(lbl, entry)| {
                    entry
                        .project_root
                        .as_deref()
                        .is_some_and(|root| normalize_path_key(root) == target_key)
                        && ignore_label != Some(lbl.as_str())
                })
                .map(|(lbl, _)| lbl.clone())
        };
        drop(dropped_entries);
        drop(dropped_pools);
        found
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

    pub fn find_live_db_workbench_window<F>(&self, is_live: F) -> Option<String>
    where
        F: Fn(&str) -> bool,
    {
        let guard = self.inner.lock().ok()?;
        guard
            .windows
            .iter()
            .find(|(lbl, entry)| entry.kind == WorkspaceKind::DatabaseWorkbench && is_live(lbl))
            .map(|(lbl, _)| lbl.clone())
    }

    pub fn find_live_ssh_workbench_window<F>(&self, is_live: F) -> Option<String>
    where
        F: Fn(&str) -> bool,
    {
        let guard = self.inner.lock().ok()?;
        guard
            .windows
            .iter()
            .find(|(lbl, entry)| entry.kind == WorkspaceKind::SshWorkbench && is_live(lbl))
            .map(|(lbl, _)| lbl.clone())
    }

    pub fn authorize_project_root(
        &self,
        label: &str,
        requested_root: &str,
    ) -> Result<(), AppError> {
        let req_trimmed = requested_root.trim();
        if req_trimmed.is_empty() {
            return Err(AppError::new(
                ErrorCode::InvalidInput,
                "Workspace root path is empty",
            ));
        }
        let guard = self.inner.lock().map_err(|_| {
            AppError::new(ErrorCode::InternalError, "Window registry lock poisoned")
        })?;
        let Some(entry) = guard.windows.get(label) else {
            return Err(AppError::new(
                ErrorCode::PathOutOfBounds,
                "Window is not bound to an active workspace",
            ));
        };
        if entry.kind != WorkspaceKind::LocalProject {
            return Err(AppError::new(
                ErrorCode::PathOutOfBounds,
                "Window is not bound to a local project workspace",
            ));
        }
        let Some(bound_raw) = entry.project_root.as_deref() else {
            return Err(AppError::new(
                ErrorCode::PathOutOfBounds,
                "Window has no bound project root",
            ));
        };
        let norm_req = canonicalize_clean(req_trimmed).map_or_else(
            |_| req_trimmed.to_string(),
            |p| p.to_string_lossy().to_string(),
        );
        let norm_bound = canonicalize_clean(bound_raw).map_or_else(
            |_| bound_raw.to_string(),
            |p| p.to_string_lossy().to_string(),
        );
        if is_same_or_child_path(&norm_req, &norm_bound) {
            return Ok(());
        }
        // Allow only verified git worktrees (<repo>-worktrees/*, <parent>/.worktrees/*, or .git gitdir link)
        let req_key = normalize_path_key(&norm_req);
        let bound_key = normalize_path_key(&norm_bound);
        if req_key.starts_with(&format!("{bound_key}-worktrees/")) {
            return Ok(());
        }
        if let (Some(req_parent), Some(bound_parent)) = (
            std::path::Path::new(&norm_req).parent(),
            std::path::Path::new(&norm_bound).parent(),
        ) {
            if req_parent.file_name().is_some_and(|n| n == ".worktrees")
                && req_parent.parent().is_some_and(|rp| {
                    normalize_path_key(&rp.to_string_lossy())
                        == normalize_path_key(&bound_parent.to_string_lossy())
                })
            {
                return Ok(());
            }
        }
        if is_linked_git_worktree_of(
            std::path::Path::new(&norm_req),
            std::path::Path::new(&norm_bound),
        ) {
            return Ok(());
        }
        Err(AppError::new(
            ErrorCode::PathOutOfBounds,
            "Requested project root is outside window workspace",
        ))
    }

    pub fn resolve_fs_provider(
        &self,
        window_label: Option<&str>,
        project_root: &str,
    ) -> Result<Arc<dyn WorkspaceFsProvider>, AppError> {
        let req_trimmed = project_root.trim();
        if let Some(label) = window_label {
            let guard = self.inner.lock().map_err(|_| {
                AppError::new(ErrorCode::InternalError, "Window registry lock poisoned")
            })?;
            let Some(entry) = guard.windows.get(label) else {
                return Err(AppError::new(
                    ErrorCode::PathOutOfBounds,
                    "Window is not bound to an active workspace",
                ));
            };
            if let Some((target_host_id, target_remote_root)) = parse_sftp_virtual_root(req_trimmed)
            {
                let pooled = guard
                    .sftp_pool
                    .get(label)
                    .and_then(|m| m.get(target_host_id))
                    .cloned()
                    .or_else(|| {
                        entry
                            .sftp_provider
                            .as_ref()
                            .filter(|p| p.host_id() == target_host_id)
                            .cloned()
                    })
                    .ok_or_else(|| {
                        AppError::with_param(
                            ErrorCode::SftpError,
                            "SFTP session for host is not bound in this window",
                            "hostId",
                            target_host_id,
                        )
                    })?;
                let scoped: Arc<dyn WorkspaceFsProvider> = if pooled.root() == target_remote_root {
                    pooled
                } else {
                    pooled.with_root(&target_remote_root)
                };
                return Ok(scoped);
            }
            let Some(provider) = entry.fs_provider.as_ref() else {
                return Err(AppError::new(
                    ErrorCode::PathOutOfBounds,
                    "Window has no bound filesystem provider",
                ));
            };
            if req_trimmed.is_empty() || provider.root() == req_trimmed {
                return Ok(Arc::clone(provider));
            }
            let norm_req = canonicalize_clean(req_trimmed).map_or_else(
                |_| req_trimmed.trim_end_matches(['/', '\\']).to_string(),
                |p| p.to_string_lossy().to_string(),
            );
            let norm_prov = canonicalize_clean(provider.root()).map_or_else(
                |_| provider.root().trim_end_matches(['/', '\\']).to_string(),
                |p| p.to_string_lossy().to_string(),
            );
            if normalize_path_key(&norm_req) == normalize_path_key(&norm_prov) {
                return Ok(Arc::clone(provider));
            }
            if matches!(
                entry.kind,
                WorkspaceKind::ScratchHome | WorkspaceKind::LocalProject
            ) && is_same_or_child_path(&norm_req, &norm_prov)
            {
                return Ok(Arc::new(LocalFsProvider::new(&norm_req)));
            }
            return Err(AppError::new(
                ErrorCode::PathOutOfBounds,
                "Requested workspace root does not match window workspace",
            ));
        }
        if req_trimmed.is_empty() {
            return Err(AppError::new(
                ErrorCode::InvalidInput,
                "Workspace root path is empty",
            ));
        }
        Ok(Arc::new(LocalFsProvider::new(req_trimmed)))
    }

    pub fn bind_peek_provider(&self, peek_label: &str, source_label: &str, _fallback_root: &str) {
        if let Ok(mut guard) = self.inner.lock() {
            let source_entry = guard.windows.get(source_label).cloned();
            if let Some(src) = source_entry {
                guard.windows.insert(
                    peek_label.to_string(),
                    WindowEntry {
                        kind: src.kind,
                        project_root: src.project_root,
                        scratch_cwd: None,
                        remote_host_id: src.remote_host_id,
                        fs_provider: src.fs_provider,
                        sftp_provider: src.sftp_provider,
                    },
                );
            }
        }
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
        self.inner.lock().ok().map_or_default(|mut guard| {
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
    }
}

fn is_linked_git_worktree_of(req_dir: &std::path::Path, bound_dir: &std::path::Path) -> bool {
    let dot_git = req_dir.join(".git");
    let Ok(meta) = std::fs::symlink_metadata(&dot_git) else {
        return false;
    };
    if !meta.file_type().is_file() {
        return false;
    }
    let Ok(raw) = std::fs::read_to_string(&dot_git) else {
        return false;
    };
    let Some(gitdir_raw) = raw
        .lines()
        .find_map(|l| l.trim().strip_prefix("gitdir:").map(str::trim))
    else {
        return false;
    };
    let candidate = std::path::Path::new(gitdir_raw);
    let resolved = if candidate.is_absolute() {
        candidate.to_path_buf()
    } else {
        req_dir.join(candidate)
    };
    let Ok(canon_gitdir) = canonicalize_clean(&resolved) else {
        return false;
    };
    let Ok(canon_worktrees_root) = canonicalize_clean(bound_dir.join(".git").join("worktrees"))
    else {
        return false;
    };
    is_same_or_child_path(
        &canon_gitdir.to_string_lossy(),
        &canon_worktrees_root.to_string_lossy(),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_open_workspaces_track_window_geometry() {
        let registry = WindowRegistry::new_with_main();
        assert!(!registry.is_open_workspace("main"));
        assert!(!registry.is_open_workspace("unknown"));
        registry.register_local_project("main", "/repo/project");
        assert!(registry.is_open_workspace("main"));
        registry.set_kind("db", WorkspaceKind::DatabaseWorkbench);
        assert!(registry.is_open_workspace("db"));
        registry.set_kind("main", WorkspaceKind::Welcome);
        assert!(!registry.is_open_workspace("main"));
    }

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
        assert!(reg
            .resolve_fs_provider(Some("win-live"), "/repo/other")
            .is_err());
        assert!(reg
            .resolve_fs_provider(Some("peek-unbound"), "/repo/two")
            .is_err());
        assert!(reg.resolve_fs_provider(Some("main"), "/repo/two").is_err());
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

    #[test]
    fn authorize_project_root_blocks_sibling_dirs_and_allows_verified_worktrees() {
        let base =
            std::env::temp_dir().join(format!("aiter_winreg_sibling_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&base);
        let project = base.join("my-app");
        let sibling_ssh = base.join(".ssh");
        let sibling_other = base.join("other-repo");
        let managed_wt = base.join("my-app-worktrees").join("feat-a");
        let linked_wt = base.join("ext-wt");
        let wt_gitdir = project.join(".git").join("worktrees").join("ext-wt");
        let _ = std::fs::create_dir_all(&wt_gitdir);
        let _ = std::fs::create_dir_all(&sibling_ssh);
        let _ = std::fs::create_dir_all(&sibling_other);
        let _ = std::fs::create_dir_all(&managed_wt);
        let _ = std::fs::create_dir_all(&linked_wt);
        let _ = std::fs::write(
            linked_wt.join(".git"),
            format!("gitdir: {}\n", wt_gitdir.to_string_lossy()),
        );

        let reg = WindowRegistry::new_with_main();
        reg.register_local_project("main", &project.to_string_lossy());

        assert!(reg
            .authorize_project_root("main", &project.to_string_lossy())
            .is_ok());
        assert!(reg
            .authorize_project_root("main", &managed_wt.to_string_lossy())
            .is_ok());
        assert!(reg
            .authorize_project_root("main", &linked_wt.to_string_lossy())
            .is_ok());
        assert!(reg
            .authorize_project_root("main", &sibling_ssh.to_string_lossy())
            .is_err());
        assert!(reg
            .authorize_project_root("main", &sibling_other.to_string_lossy())
            .is_err());

        let _ = std::fs::remove_dir_all(&base);
    }
}
