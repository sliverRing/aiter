use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, RwLock};

use chrono::Utc;
use serde::{Deserialize, Serialize};

use crate::contracts::{
    AppSettings, CliPreset, DetectResult, DetectStatus, ProjectConfig, ProjectConfigPatch,
    ProjectSummary, PromptSnippet,
};
use crate::error::{AppError, ErrorCode};
use crate::services::config_io::{detect_git_branch, read_json_or_default, write_json_atomic};
use crate::services::env_probe::{detect_executable_three_state, EnvService};
use crate::services::platform::{canonicalize_clean, normalize_path_key};
use crate::services::presets_builtin::builtin_presets;
use crate::services::snippets_builtin::builtin_snippets;

const MAX_RECENT_PROJECTS: usize = 12;

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ProjectsFile {
    recent_order: Vec<String>,
    projects: HashMap<String, ProjectConfig>,
}

#[derive(Clone)]
pub struct ConfigService {
    config_dir: PathBuf,
    io_lock: Arc<Mutex<()>>,
    detect_cache: Arc<RwLock<Option<HashMap<String, DetectResult>>>>,
}

fn read_presets_tolerant(path: &Path) -> Result<Vec<CliPreset>, AppError> {
    let raw_items: Vec<serde_json::Value> = read_json_or_default(path)?;
    let builtin_ids: HashSet<String> = builtin_presets().into_iter().map(|p| p.id).collect();
    Ok(raw_items
        .into_iter()
        .filter_map(|val| serde_json::from_value::<CliPreset>(val).ok())
        .filter(|preset| !preset.builtin || builtin_ids.contains(&preset.id))
        .collect())
}

impl ConfigService {
    pub fn new(config_dir: PathBuf) -> Self {
        Self {
            config_dir,
            io_lock: Arc::new(Mutex::new(())),
            detect_cache: Arc::new(RwLock::new(None)),
        }
    }

    fn presets_path(&self) -> PathBuf {
        self.config_dir.join("presets.json")
    }

    fn projects_path(&self) -> PathBuf {
        self.config_dir.join("projects.json")
    }

    fn snippets_path(&self) -> PathBuf {
        self.config_dir.join("snippets.json")
    }

    fn settings_path(&self) -> PathBuf {
        self.config_dir.join("settings.json")
    }

    pub fn get_settings(&self) -> Result<AppSettings, AppError> {
        let _guard = self
            .io_lock
            .lock()
            .map_err(|_| AppError::new(ErrorCode::InternalError, "Config lock poisoned"))?;
        read_json_or_default(&self.settings_path())
    }

    pub fn save_settings(&self, settings: &AppSettings) -> Result<(), AppError> {
        if settings.skin_id.trim().is_empty() {
            return Err(AppError::new(
                ErrorCode::InvalidInput,
                "Settings skinId cannot be empty",
            ));
        }
        let mut normalized = settings.clone();
        normalized.terminal_font_size = normalized.terminal_font_size.clamp(10, 28);
        normalized.terminal_line_height = if normalized.terminal_line_height.is_finite() {
            (normalized.terminal_line_height.clamp(1.0, 2.0) * 100.0).round() / 100.0
        } else {
            1.25
        };
        normalized.terminal_scrollback = normalized.terminal_scrollback.clamp(1_000, 50_000);
        normalized.quick_terminal_width = normalized.quick_terminal_width.clamp(520, 1600);
        normalized.quick_terminal_height = normalized.quick_terminal_height.clamp(260, 1000);
        normalized.lsp_idle_timeout_secs = normalized.lsp_idle_timeout_secs.clamp(60, 3600);
        normalized.terminal_min_contrast = if normalized.terminal_min_contrast.is_finite() {
            (normalized.terminal_min_contrast.clamp(1.0, 7.0) * 10.0).round() / 10.0
        } else {
            1.0
        };
        normalized.background_blur_px = if normalized.background_blur_px.is_finite() {
            (normalized.background_blur_px.clamp(0.0, 40.0) * 10.0).round() / 10.0
        } else {
            0.0
        };
        normalized.background_opacity = if normalized.background_opacity.is_finite() {
            (normalized.background_opacity.clamp(0.05, 1.0) * 100.0).round() / 100.0
        } else {
            0.28
        };
        normalized.background_path = normalized
            .background_path
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToOwned::to_owned);
        if normalized.quick_terminal_hotkey.trim().is_empty() {
            normalized.quick_terminal_hotkey = "Alt+Space".to_string();
        } else {
            normalized.quick_terminal_hotkey = normalized.quick_terminal_hotkey.trim().to_string();
        }
        let _guard = self
            .io_lock
            .lock()
            .map_err(|_| AppError::new(ErrorCode::InternalError, "Config lock poisoned"))?;
        write_json_atomic(&self.settings_path(), &normalized)
    }

    pub fn list_snippets(&self) -> Result<Vec<PromptSnippet>, AppError> {
        let _guard = self
            .io_lock
            .lock()
            .map_err(|_| AppError::new(ErrorCode::InternalError, "Config lock poisoned"))?;
        if self.snippets_path().exists() {
            read_json_or_default(&self.snippets_path())
        } else {
            Ok(builtin_snippets())
        }
    }

    pub fn save_snippets(&self, snippets: &[PromptSnippet]) -> Result<(), AppError> {
        if snippets.iter().any(|s| {
            s.id.trim().is_empty() || s.trigger.trim().is_empty() || s.title.trim().is_empty()
        }) {
            return Err(AppError::new(
                ErrorCode::InvalidInput,
                "Snippet id, trigger, and title cannot be empty",
            ));
        }
        let _guard = self
            .io_lock
            .lock()
            .map_err(|_| AppError::new(ErrorCode::InternalError, "Config lock poisoned"))?;
        write_json_atomic(&self.snippets_path(), &snippets)
    }

    pub fn list_presets(&self) -> Result<Vec<CliPreset>, AppError> {
        let _guard = self
            .io_lock
            .lock()
            .map_err(|_| AppError::new(ErrorCode::InternalError, "Config lock poisoned"))?;
        let mut merged: Vec<CliPreset> = read_presets_tolerant(&self.presets_path())?;
        let seen: HashSet<String> = merged.iter().map(|p| p.id.clone()).collect();
        for builtin in builtin_presets() {
            if !seen.contains(&builtin.id) {
                merged.push(builtin);
            }
        }
        merged.sort_by_key(|p| p.order);
        Ok(merged)
    }

    pub fn save_presets(&self, presets: &[CliPreset]) -> Result<(), AppError> {
        if presets
            .iter()
            .any(|p| p.id.trim().is_empty() || p.name.trim().is_empty())
        {
            return Err(AppError::new(
                ErrorCode::PresetInvalid,
                "Preset id and name cannot be empty",
            ));
        }
        let _guard = self
            .io_lock
            .lock()
            .map_err(|_| AppError::new(ErrorCode::InternalError, "Config lock poisoned"))?;
        write_json_atomic(&self.presets_path(), &presets)?;
        if let Ok(mut cache) = self.detect_cache.write() {
            *cache = None;
        }
        Ok(())
    }

    pub fn clear_detect_cache(&self) {
        if let Ok(mut cache) = self.detect_cache.write() {
            *cache = None;
        }
    }

    pub fn reset_builtin_presets(&self) -> Result<Vec<CliPreset>, AppError> {
        let _guard = self
            .io_lock
            .lock()
            .map_err(|_| AppError::new(ErrorCode::InternalError, "Config lock poisoned"))?;
        let existing: Vec<CliPreset> = read_presets_tolerant(&self.presets_path())?;
        let mut merged = builtin_presets();
        let builtin_ids: HashSet<String> = merged.iter().map(|p| p.id.clone()).collect();
        for item in existing {
            if !item.builtin && !builtin_ids.contains(&item.id) {
                merged.push(item);
            }
        }
        merged.sort_by_key(|p| p.order);
        write_json_atomic(&self.presets_path(), &merged)?;
        self.clear_detect_cache();
        Ok(merged)
    }

    pub fn detect_presets(
        &self,
        env_service: &EnvService,
        force_refresh: bool,
    ) -> Result<HashMap<String, DetectResult>, AppError> {
        if !force_refresh {
            if let Ok(guard) = self.detect_cache.read() {
                if let Some(cached) = guard.as_ref() {
                    return Ok(cached.clone());
                }
            }
        }
        let presets = self.list_presets()?;
        let resolved_env = if force_refresh {
            env_service.refresh()
        } else {
            env_service.get_or_probe()
        };
        let expanded_path = resolved_env.env_map.get("PATH").map_or("", String::as_str);

        let mut result = HashMap::new();
        for preset in presets {
            let bin = preset
                .detect_bin
                .as_deref()
                .unwrap_or(&preset.command)
                .trim();
            if bin.is_empty() {
                result.insert(
                    preset.id,
                    DetectResult {
                        installed: true,
                        status: DetectStatus::InPath,
                        bin_path: Some(resolved_env.shell.clone()),
                        missing_path_dir: None,
                    },
                );
                continue;
            }
            result.insert(
                preset.id,
                detect_executable_three_state(bin, &resolved_env.native_path, expanded_path),
            );
        }

        if let Ok(mut guard) = self.detect_cache.write() {
            *guard = Some(result.clone());
        }
        Ok(result)
    }

    pub fn list_recent_projects(&self) -> Result<Vec<ProjectSummary>, AppError> {
        let store: ProjectsFile = {
            let _guard = self
                .io_lock
                .lock()
                .map_err(|_| AppError::new(ErrorCode::InternalError, "Config lock poisoned"))?;
            read_json_or_default(&self.projects_path())?
        };
        let mut summaries = Vec::new();
        for path in store.recent_order.into_iter().take(MAX_RECENT_PROJECTS) {
            if let Some(cfg) = store.projects.get(&path) {
                let p = Path::new(&cfg.path);
                let exists = p.is_dir();
                let branch = if exists {
                    detect_git_branch(p)
                } else {
                    cfg.git_branch.clone()
                };
                summaries.push(ProjectSummary {
                    path: cfg.path.clone(),
                    name: cfg.name.clone(),
                    last_opened_at: cfg.last_opened_at.clone(),
                    git_branch: branch,
                    exists,
                });
            }
        }
        Ok(summaries)
    }

    pub fn latest_existing_project_path(&self) -> Result<Option<String>, AppError> {
        let store: ProjectsFile = {
            let _guard = self
                .io_lock
                .lock()
                .map_err(|_| AppError::new(ErrorCode::InternalError, "Config lock poisoned"))?;
            read_json_or_default(&self.projects_path())?
        };
        Ok(store
            .recent_order
            .into_iter()
            .find(|path| Path::new(path).is_dir()))
    }

    pub fn open_project(&self, project_root: &str) -> Result<ProjectConfig, AppError> {
        let canon = canonicalize_clean(project_root).map_err(|err| {
            AppError::with_param(
                ErrorCode::ProjectNotFound,
                err.to_string(),
                "projectRoot",
                project_root,
            )
        })?;
        if !canon.is_dir() {
            return Err(AppError::with_param(
                ErrorCode::ProjectNotFound,
                "Project path is not a directory",
                "projectRoot",
                project_root,
            ));
        }
        let canon_str = canon.to_string_lossy().to_string();
        let canon_key = normalize_path_key(&canon_str);
        let name = canon
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or("workspace")
            .to_string();
        let branch = detect_git_branch(&canon);
        let now = Utc::now().to_rfc3339();

        let _guard = self
            .io_lock
            .lock()
            .map_err(|_| AppError::new(ErrorCode::InternalError, "Config lock poisoned"))?;
        let mut store: ProjectsFile = read_json_or_default(&self.projects_path())?;
        store
            .recent_order
            .retain(|p| normalize_path_key(p) != canon_key);
        store.recent_order.insert(0, canon_str.clone());
        store.recent_order.truncate(MAX_RECENT_PROJECTS);

        if !store.projects.contains_key(&canon_str) {
            if let Some(legacy_key) = store
                .projects
                .keys()
                .find(|k| normalize_path_key(k) == canon_key)
                .cloned()
            {
                if let Some(mut migrated) = store.projects.remove(&legacy_key) {
                    migrated.path.clone_from(&canon_str);
                    store.projects.insert(canon_str.clone(), migrated);
                }
            }
        }

        let entry = store
            .projects
            .entry(canon_str.clone())
            .or_insert_with(|| ProjectConfig {
                path: canon_str.clone(),
                name: name.clone(),
                last_opened_at: now.clone(),
                git_branch: branch.clone(),
                auto_launch_preset_id: None,
                sidebar_width: 240,
                sidebar_collapsed: false,
                last_layout: None,
                custom_presets: Vec::new(),
                trust_local_binaries: false,
            });
        entry.name = name;
        entry.last_opened_at = now;
        entry.git_branch = branch;
        let cloned = entry.clone();
        write_json_atomic(&self.projects_path(), &store)?;
        Ok(cloned)
    }

    pub fn has_enabled_project_preset(&self, root: &str, id: &str) -> Result<bool, AppError> {
        let _guard = self
            .io_lock
            .lock()
            .map_err(|_| AppError::new(ErrorCode::InternalError, "Config lock poisoned"))?;
        let store: ProjectsFile = read_json_or_default(&self.projects_path())?;
        let key = normalize_path_key(root);
        Ok(store
            .projects
            .iter()
            .find(|(path, _)| normalize_path_key(path) == key)
            .and_then(|(_, project)| project.custom_presets.iter().find(|preset| preset.id == id))
            .is_some_and(|preset| preset.enabled))
    }

    pub fn get_project(&self, project_root: &str) -> Result<ProjectConfig, AppError> {
        self.open_project(project_root)
    }

    pub fn save_project_patch(
        &self,
        project_root: &str,
        patch: ProjectConfigPatch,
    ) -> Result<ProjectConfig, AppError> {
        let canon_str = canonicalize_clean(project_root).map_or_else(
            |_| project_root.to_string(),
            |p| p.to_string_lossy().to_string(),
        );
        let canon_key = normalize_path_key(&canon_str);

        let _guard = self
            .io_lock
            .lock()
            .map_err(|_| AppError::new(ErrorCode::InternalError, "Config lock poisoned"))?;
        let mut store: ProjectsFile = read_json_or_default(&self.projects_path())?;
        let matched_key = if store.projects.contains_key(&canon_str) {
            Some(canon_str.clone())
        } else {
            store
                .projects
                .keys()
                .find(|k| normalize_path_key(k) == canon_key)
                .cloned()
        };
        let entry = matched_key
            .as_deref()
            .and_then(|k| store.projects.get_mut(k))
            .ok_or_else(|| {
                AppError::with_param(
                    ErrorCode::ProjectNotFound,
                    "Project config not initialized",
                    "projectRoot",
                    &canon_str,
                )
            })?;

        if patch.clear_auto_launch == Some(true) {
            entry.auto_launch_preset_id = None;
        } else if let Some(preset_id) = patch.auto_launch_preset_id {
            entry.auto_launch_preset_id = Some(preset_id);
        }
        if let Some(width) = patch.sidebar_width {
            entry.sidebar_width = width.clamp(180, 420);
        }
        if let Some(collapsed) = patch.sidebar_collapsed {
            entry.sidebar_collapsed = collapsed;
        }
        if let Some(layout) = patch.last_layout {
            entry.last_layout = Some(layout);
        }
        if let Some(custom) = patch.custom_presets {
            entry.custom_presets = custom;
        }
        if let Some(trust_local) = patch.trust_local_binaries {
            entry.trust_local_binaries = trust_local;
        }

        let updated = entry.clone();
        write_json_atomic(&self.projects_path(), &store)?;
        Ok(updated)
    }

    pub fn remove_recent_project(&self, project_root: &str) -> Result<(), AppError> {
        let trimmed = project_root.trim();
        let target_key = normalize_path_key(trimmed);
        let canon_key = canonicalize_clean(trimmed)
            .ok()
            .map(|p| normalize_path_key(&p.to_string_lossy()));
        let matches_target = |candidate: &str| -> bool {
            let cand_key = normalize_path_key(candidate);
            candidate == project_root
                || (!target_key.is_empty() && cand_key == target_key)
                || canon_key.as_deref().is_some_and(|c| cand_key == c)
        };

        let _guard = self
            .io_lock
            .lock()
            .map_err(|_| AppError::new(ErrorCode::InternalError, "Config lock poisoned"))?;
        let mut store: ProjectsFile = read_json_or_default(&self.projects_path())?;
        store.recent_order.retain(|p| !matches_target(p));
        store.projects.retain(|k, _| !matches_target(k));
        write_json_atomic(&self.projects_path(), &store)
    }

    #[must_use]
    pub fn is_local_binaries_trusted(&self, project_root: &str) -> bool {
        let Ok(canon) = canonicalize_clean(project_root) else {
            return false;
        };
        let canon_str = canon.to_string_lossy().to_string();
        let canon_key = normalize_path_key(&canon_str);
        let Ok(_guard) = self.io_lock.lock() else {
            return false;
        };
        let Ok(store) = read_json_or_default::<ProjectsFile>(&self.projects_path()) else {
            return false;
        };
        store
            .projects
            .get(&canon_str)
            .or_else(|| {
                store
                    .projects
                    .iter()
                    .find(|(k, _)| normalize_path_key(k) == canon_key)
                    .map(|(_, v)| v)
            })
            .is_some_and(|cfg| cfg.trust_local_binaries)
    }
}

#[cfg(test)]
#[path = "config_service_tests.rs"]
mod tests;
