use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, RwLock};

use chrono::Utc;
use serde::{Deserialize, Serialize};

use crate::contracts::{
    AppSettings, CliPreset, DetectResult, ProjectConfig, ProjectConfigPatch, ProjectSummary,
    PromptSnippet,
};
use crate::error::{AppError, ErrorCode};
use crate::services::config_io::{detect_git_branch, read_json_or_default, write_json_atomic};
use crate::services::env_probe::{find_executable_in_path, EnvService};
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
        let _guard = self
            .io_lock
            .lock()
            .map_err(|_| AppError::new(ErrorCode::InternalError, "Config lock poisoned"))?;
        write_json_atomic(&self.settings_path(), settings)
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
        let saved: Vec<CliPreset> = if self.presets_path().exists() {
            read_json_or_default(&self.presets_path())?
        } else {
            Vec::new()
        };

        let mut merged: Vec<CliPreset> = saved
            .into_iter()
            .filter(|p| !(p.builtin && p.id == "gemini"))
            .collect();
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
        write_json_atomic(&self.presets_path(), &presets)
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
        let resolved_env = env_service.get_or_probe();
        let path_env = resolved_env.env_map.get("PATH").map_or("", String::as_str);

        let mut result = HashMap::new();
        for preset in presets {
            if !preset.enabled {
                continue;
            }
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
                        bin_path: Some(resolved_env.shell.clone()),
                    },
                );
                continue;
            }
            let found = find_executable_in_path(bin, path_env);
            result.insert(
                preset.id,
                DetectResult {
                    installed: found.is_some(),
                    bin_path: found.map(|p| p.to_string_lossy().to_string()),
                },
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

    pub fn open_project(&self, project_root: &str) -> Result<ProjectConfig, AppError> {
        let canon = fs::canonicalize(project_root).map_err(|err| {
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
        store.recent_order.retain(|p| p != &canon_str);
        store.recent_order.insert(0, canon_str.clone());
        store.recent_order.truncate(MAX_RECENT_PROJECTS);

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
            });
        entry.name = name;
        entry.last_opened_at = now;
        entry.git_branch = branch;
        let cloned = entry.clone();
        write_json_atomic(&self.projects_path(), &store)?;
        Ok(cloned)
    }

    pub fn get_project(&self, project_root: &str) -> Result<ProjectConfig, AppError> {
        self.open_project(project_root)
    }

    pub fn save_project_patch(
        &self,
        project_root: &str,
        patch: ProjectConfigPatch,
    ) -> Result<ProjectConfig, AppError> {
        let canon_str = fs::canonicalize(project_root).map_or_else(
            |_| project_root.to_string(),
            |p| p.to_string_lossy().to_string(),
        );

        let _guard = self
            .io_lock
            .lock()
            .map_err(|_| AppError::new(ErrorCode::InternalError, "Config lock poisoned"))?;
        let mut store: ProjectsFile = read_json_or_default(&self.projects_path())?;
        let entry = store.projects.get_mut(&canon_str).ok_or_else(|| {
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

        let updated = entry.clone();
        write_json_atomic(&self.projects_path(), &store)?;
        Ok(updated)
    }

    pub fn remove_recent_project(&self, project_root: &str) -> Result<(), AppError> {
        let _guard = self
            .io_lock
            .lock()
            .map_err(|_| AppError::new(ErrorCode::InternalError, "Config lock poisoned"))?;
        let mut store: ProjectsFile = read_json_or_default(&self.projects_path())?;
        store.recent_order.retain(|p| p != project_root);
        store.projects.remove(project_root);
        write_json_atomic(&self.projects_path(), &store)
    }
}

#[cfg(test)]
#[path = "config_service_tests.rs"]
mod tests;
