use std::io;
use std::path::PathBuf;

use crate::contracts::{InstallRecipe, PresetInstallRecipes};
use crate::services::env_probe::find_executable_in_path;

#[derive(Clone, Copy)]
enum Installer {
    Tool(&'static str, &'static [&'static str]),
    Bash(&'static str),
    PowerShell(&'static str),
}

impl Installer {
    fn program(self) -> &'static str {
        match self {
            Self::Tool(program, _) => program,
            Self::Bash(_) => "bash",
            Self::PowerShell(_) => "powershell",
        }
    }

    fn args(self) -> Vec<String> {
        match self {
            Self::Tool(_, args) => args.iter().map(|s| (*s).to_owned()).collect(),
            Self::Bash(url) => vec![
                "-o".into(),
                "pipefail".into(),
                "-c".into(),
                format!("curl -fsSL {url} | bash"),
            ],
            Self::PowerShell(url) => vec![
                "-NoLogo".into(),
                "-NoProfile".into(),
                "-ExecutionPolicy".into(),
                "Bypass".into(),
                "-Command".into(),
                format!("irm {url} -ErrorAction Stop | iex -ErrorAction Stop"),
            ],
        }
    }

    fn preview(self, program: &str) -> String {
        let mut words = vec![program.to_owned()];
        words.extend(self.args().into_iter().map(|arg| {
            if arg.contains(' ') {
                format!(r#""{arg}""#)
            } else {
                arg
            }
        }));
        words.join(" ")
    }

    fn resolve(self, path: &str) -> Option<(&'static str, PathBuf)> {
        if matches!(self, Self::Bash(_)) {
            find_executable_in_path("curl", path)?;
        }
        let name = self.program();
        if let Some(bin) = find_executable_in_path(name, path) {
            return Some((name, bin));
        }
        if matches!(self, Self::PowerShell(_)) {
            return find_executable_in_path("pwsh", path).map(|bin| ("pwsh", bin));
        }
        None
    }
}

#[derive(Clone, Copy)]
enum Platforms {
    All,
    Unix,
    Mac,
    Windows,
}

impl Platforms {
    fn includes(self, os: &str) -> bool {
        match self {
            Self::All => true,
            Self::Unix => os != "windows",
            Self::Mac => os == "macos",
            Self::Windows => os == "windows",
        }
    }
}

struct Recipe {
    id: &'static str,
    label: &'static str,
    platforms: Platforms,
    installer: Installer,
}

const fn recipe(
    id: &'static str,
    label: &'static str,
    platforms: Platforms,
    installer: Installer,
) -> Recipe {
    Recipe {
        id,
        label,
        platforms,
        installer,
    }
}

struct Preset {
    id: &'static str,
    docs: &'static str,
    recipes: &'static [Recipe],
}

use Installer::{Bash, PowerShell, Tool};
use Platforms::{All, Mac, Unix, Windows};

const PRESETS: &[Preset] = &[
    Preset {
        id: "claude",
        docs: "https://code.claude.com/docs/en/setup",
        recipes: &[
            recipe(
                "claude-powershell",
                "PowerShell",
                Windows,
                PowerShell("https://claude.ai/install.ps1"),
            ),
            recipe(
                "claude-winget",
                "WinGet",
                Windows,
                Tool(
                    "winget",
                    &["install", "--id", "Anthropic.ClaudeCode", "--exact"],
                ),
            ),
            recipe(
                "claude-curl",
                "Official Installer (curl)",
                Unix,
                Bash("https://claude.ai/install.sh"),
            ),
            recipe(
                "claude-brew",
                "Homebrew Cask",
                Mac,
                Tool("brew", &["install", "--cask", "claude-code"]),
            ),
            recipe(
                "claude-npm",
                "npm",
                All,
                Tool("npm", &["install", "-g", "@anthropic-ai/claude-code"]),
            ),
        ],
    },
    Preset {
        id: "codex",
        docs: "https://developers.openai.com/codex/cli",
        recipes: &[
            recipe(
                "codex-powershell",
                "PowerShell",
                Windows,
                PowerShell("https://chatgpt.com/codex/install.ps1"),
            ),
            recipe(
                "codex-npm",
                "npm",
                All,
                Tool("npm", &["install", "-g", "@openai/codex"]),
            ),
            recipe(
                "codex-brew",
                "Homebrew Cask",
                Mac,
                Tool("brew", &["install", "--cask", "codex"]),
            ),
        ],
    },
    Preset {
        id: "antigravity",
        docs: "https://antigravity.google/docs/getting-started?tab=cli",
        recipes: &[
            recipe(
                "antigravity-powershell",
                "PowerShell",
                Windows,
                PowerShell("https://antigravity.google/cli/install.ps1"),
            ),
            recipe(
                "antigravity-curl",
                "Official Installer (curl)",
                Unix,
                Bash("https://antigravity.google/cli/install.sh"),
            ),
        ],
    },
    Preset {
        id: "aider",
        docs: "https://aider.chat/docs/install.html",
        recipes: &[
            recipe(
                "aider-powershell",
                "PowerShell",
                Windows,
                PowerShell("https://aider.chat/install.ps1"),
            ),
            recipe(
                "aider-uv",
                "uv",
                All,
                Tool(
                    "uv",
                    &[
                        "tool",
                        "install",
                        "--force",
                        "--python",
                        "python3.12",
                        "--with",
                        "pip",
                        "aider-chat@latest",
                    ],
                ),
            ),
            recipe(
                "aider-pipx",
                "pipx",
                All,
                Tool("pipx", &["install", "aider-chat"]),
            ),
            recipe(
                "aider-brew",
                "Homebrew",
                Unix,
                Tool("brew", &["install", "aider"]),
            ),
        ],
    },
    Preset {
        id: "opencode",
        docs: "https://github.com/anomalyco/opencode/blob/v1.19.6/README.md#installation",
        recipes: &[
            recipe(
                "opencode-brew",
                "Homebrew",
                Unix,
                Tool("brew", &["install", "anomalyco/tap/opencode"]),
            ),
            recipe(
                "opencode-curl",
                "Official Installer (curl)",
                Unix,
                Bash("https://opencode.ai/install"),
            ),
            recipe(
                "opencode-npm",
                "npm",
                All,
                Tool("npm", &["install", "-g", "opencode-ai"]),
            ),
            recipe(
                "opencode-scoop",
                "Scoop",
                Windows,
                Tool("scoop", &["install", "opencode"]),
            ),
        ],
    },
];

pub fn build_install_recipes(path: &str) -> Vec<PresetInstallRecipes> {
    recipes_for(std::env::consts::OS, path)
}

fn recipes_for(os: &str, path: &str) -> Vec<PresetInstallRecipes> {
    PRESETS
        .iter()
        .map(|preset| {
            let mut recipes: Vec<_> = preset
                .recipes
                .iter()
                .filter(|r| r.platforms.includes(os))
                .map(|r| {
                    let resolved = r.installer.resolve(path);
                    let program = resolved
                        .as_ref()
                        .map_or(r.installer.program(), |(name, _)| *name);
                    InstallRecipe {
                        id: r.id.into(),
                        label: r.label.into(),
                        manager: program.into(),
                        command: r.installer.preview(program),
                        available: resolved.is_some(),
                        recommended: false,
                    }
                })
                .collect();
            if let Some(first) = recipes.iter_mut().find(|r| r.available) {
                first.recommended = true;
            }
            PresetInstallRecipes {
                preset_id: preset.id.into(),
                docs_url: preset.docs.into(),
                recipes,
            }
        })
        .collect()
}

pub fn resolve_install_command(id: &str, path: &str) -> io::Result<(PathBuf, Vec<String>)> {
    let recipe = PRESETS
        .iter()
        .flat_map(|p| p.recipes)
        .find(|r| r.id == id && r.platforms.includes(std::env::consts::OS))
        .ok_or_else(|| {
            io::Error::new(
                io::ErrorKind::InvalidInput,
                "Unknown install recipe for this platform",
            )
        })?;
    let (_, program) = recipe
        .installer
        .resolve(path)
        .ok_or_else(|| io::Error::new(io::ErrorKind::NotFound, "Required installer not found"))?;
    Ok((program, recipe.installer.args()))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fixture(dir: &std::path::Path, name: &str) -> io::Result<()> {
        let path = dir.join(if cfg!(windows) {
            format!("{name}.cmd")
        } else {
            name.into()
        });
        std::fs::write(&path, "")?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o700))?;
        }
        Ok(())
    }

    #[test]
    fn windows_recipes_only_recommend_available_native_installers() -> io::Result<()> {
        let dir = tempfile::tempdir()?;
        for name in ["powershell", "npm", "brew", "bash", "curl"] {
            fixture(dir.path(), name)?;
        }
        let path = dir.path().to_string_lossy();
        let all = recipes_for("windows", &path);
        assert_eq!(all.len(), 5);
        for preset in &all {
            let selected: Vec<_> = preset.recipes.iter().filter(|r| r.recommended).collect();
            assert_eq!(selected.len(), 1, "{}", preset.preset_id);
            let expected = if preset.preset_id == "opencode" {
                "npm"
            } else {
                "powershell"
            };
            assert!(selected[0].available && selected[0].manager == expected);
            assert!(preset
                .recipes
                .iter()
                .all(|r| !["bash", "brew"].contains(&r.manager.as_str())));
        }
        assert!(recipes_for("windows", "")
            .iter()
            .flat_map(|p| &p.recipes)
            .all(|r| !r.available && !r.recommended));
        let (bin, args) = resolve_install_command("codex-npm", &path)?;
        assert!(bin.starts_with(dir.path()));
        assert_eq!(args, ["install", "-g", "@openai/codex"]);
        Ok(())
    }

    #[test]
    fn windows_without_legacy_powershell_uses_pwsh_for_preview_and_execution() -> io::Result<()> {
        let root = tempfile::tempdir()?;
        fixture(root.path(), "pwsh")?;
        let path = root.path().to_string_lossy();
        let all = recipes_for("windows", &path);
        let claude = &all[0].recipes[0];
        assert!(claude.available && claude.recommended);
        assert_eq!(claude.manager, "pwsh");
        assert!(claude.command.starts_with("pwsh -NoLogo "));
        Ok(())
    }

    #[test]
    fn unix_pipelines_require_both_bash_and_curl() -> io::Result<()> {
        let root = tempfile::tempdir()?;
        fixture(root.path(), "curl")?;
        let path = root.path().to_string_lossy();
        for (has_bash, os) in [(false, "linux"), (true, "macos")] {
            if has_bash {
                fixture(root.path(), "bash")?;
            }
            let all = recipes_for(os, &path);
            assert!(all
                .iter()
                .flat_map(|p| &p.recipes)
                .all(|r| r.manager != "powershell"));
            let recipe = &all[0].recipes[0];
            assert_eq!(recipe.available, has_bash);
            assert_eq!(recipe.recommended, has_bash);
        }
        Ok(())
    }
}
