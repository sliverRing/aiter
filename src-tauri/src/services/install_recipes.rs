use crate::contracts::{InstallRecipe, PresetInstallRecipes};
use crate::services::env_probe::find_executable_in_path;

struct RecipeDef {
    id: &'static str,
    manager: &'static str,
    label: &'static str,
    command: &'static str,
}

struct PresetRecipeSpec {
    preset_id: &'static str,
    docs_url: &'static str,
    recipes: &'static [RecipeDef],
}

const SPECS: &[PresetRecipeSpec] = &[
    PresetRecipeSpec {
        preset_id: "claude",
        docs_url: "https://code.claude.com/docs",
        recipes: &[
            RecipeDef {
                id: "claude-curl",
                manager: "curl",
                label: "Official Installer (curl)",
                command: "curl -fsSL https://claude.ai/install.sh | bash",
            },
            RecipeDef {
                id: "claude-brew",
                manager: "brew",
                label: "Homebrew Cask",
                command: "brew install --cask claude-code",
            },
            RecipeDef {
                id: "claude-npm",
                manager: "npm",
                label: "npm Global",
                command: "npm install -g @anthropic-ai/claude-code",
            },
        ],
    },
    PresetRecipeSpec {
        preset_id: "codex",
        docs_url: "https://developers.openai.com/codex",
        recipes: &[
            RecipeDef {
                id: "codex-npm",
                manager: "npm",
                label: "npm Global",
                command: "npm install -g @openai/codex",
            },
            RecipeDef {
                id: "codex-brew",
                manager: "brew",
                label: "Homebrew Cask",
                command: "brew install --cask codex",
            },
        ],
    },
    PresetRecipeSpec {
        preset_id: "antigravity",
        docs_url: "https://antigravity.google/docs",
        recipes: &[RecipeDef {
            id: "antigravity-brew",
            manager: "brew",
            label: "Homebrew Cask",
            command: "brew install --cask antigravity",
        }],
    },
    PresetRecipeSpec {
        preset_id: "aider",
        docs_url: "https://aider.chat/docs/install.html",
        recipes: &[
            RecipeDef {
                id: "aider-uv",
                manager: "uv",
                label: "uv tool",
                command: "uv tool install --force --python python3.12 aider-chat@latest",
            },
            RecipeDef {
                id: "aider-pipx",
                manager: "pipx",
                label: "pipx",
                command: "pipx install aider-chat",
            },
            RecipeDef {
                id: "aider-brew",
                manager: "brew",
                label: "Homebrew",
                command: "brew install aider",
            },
        ],
    },
    PresetRecipeSpec {
        preset_id: "opencode",
        docs_url: "https://opencode.ai/docs",
        recipes: &[
            RecipeDef {
                id: "opencode-brew",
                manager: "brew",
                label: "Homebrew Tap",
                command: "brew install anomalyco/tap/opencode",
            },
            RecipeDef {
                id: "opencode-curl",
                manager: "curl",
                label: "Official Installer (curl)",
                command: "curl -fsSL https://opencode.ai/install | bash",
            },
            RecipeDef {
                id: "opencode-npm",
                manager: "npm",
                label: "npm Global",
                command: "npm install -g opencode-ai",
            },
        ],
    },
];

pub fn build_install_recipes(expanded_path: &str) -> Vec<PresetInstallRecipes> {
    SPECS
        .iter()
        .map(|spec| {
            let mut assigned_recommended = false;
            let recipes = spec
                .recipes
                .iter()
                .map(|def| {
                    let available = find_executable_in_path(def.manager, expanded_path).is_some();
                    let recommended = available && !assigned_recommended;
                    if recommended {
                        assigned_recommended = true;
                    }
                    InstallRecipe {
                        id: def.id.to_string(),
                        manager: def.manager.to_string(),
                        label: def.label.to_string(),
                        command: def.command.to_string(),
                        available,
                        recommended,
                    }
                })
                .collect();
            PresetInstallRecipes {
                preset_id: spec.preset_id.to_string(),
                docs_url: spec.docs_url.to_string(),
                recipes,
            }
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use std::fs;
    use uuid::Uuid;

    use super::build_install_recipes;

    #[test]
    fn marks_first_available_manager_as_recommended() {
        let dir = std::env::temp_dir().join(format!("aiter-recipes-{}", Uuid::new_v4()));
        let _ = fs::create_dir_all(&dir);
        let brew = dir.join("brew");
        let _ = fs::write(&brew, "#!/bin/sh\nexit 0\n");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = fs::set_permissions(&brew, fs::Permissions::from_mode(0o755));
        }

        let path_str = dir.to_string_lossy().to_string();
        let all = build_install_recipes(&path_str);
        assert_eq!(all.len(), 5);
        let codex = all.iter().find(|r| r.preset_id == "codex");
        assert!(codex.is_some_and(|spec| {
            spec.recipes
                .iter()
                .any(|r| r.manager == "brew" && r.available && r.recommended)
                && spec
                    .recipes
                    .iter()
                    .any(|r| r.manager == "npm" && !r.available)
        }));

        let _ = fs::remove_dir_all(&dir);
    }
}
