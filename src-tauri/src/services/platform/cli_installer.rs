use std::fs;
#[cfg(unix)]
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::process::Command;

use crate::contracts::{CliInstallStatus, FinderActionStatus};
use crate::error::{AppError, ErrorCode};
use crate::services::platform::{normalize_path_key, resolve_home_dir};

pub const CLI_MARKER: &str = "# Aiter CLI launcher (managed by Aiter)";
pub const CLI_MARKER_CMD: &str = "REM Aiter CLI launcher (managed by Aiter)";
const WORKFLOW_NAME: &str = "Open in Aiter.workflow";

pub fn detect_app_bundle_path() -> Option<PathBuf> {
    let exe = std::env::current_exe().ok()?;
    for anc in exe.ancestors() {
        if anc.extension().and_then(|e| e.to_str()) == Some("app") {
            return Some(anc.to_path_buf());
        }
    }
    Some(exe)
}

fn sh_single_quote(raw: &str) -> String {
    raw.replace('\'', "'\\''")
}

fn xml_escape(raw: &str) -> String {
    raw.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
}

pub fn render_cli_script(app_target: &Path) -> String {
    let quoted_target = sh_single_quote(&app_target.to_string_lossy());
    let is_app_bundle = app_target.extension().and_then(|e| e.to_str()) == Some("app");
    let (launch_bare, launch_ctl, launch_scratch, launch_ssh_workbench, launch_ssh, launch_dir) =
        if is_app_bundle {
            (
                "open -a \"$APP_TARGET\"",
                "exec \"$APP_TARGET/Contents/MacOS/aiter\" \"$@\"",
                "open -a \"$APP_TARGET\" \"aiter://scratch\"",
                "open -a \"$APP_TARGET\" \"aiter://ssh\"",
                "open -a \"$APP_TARGET\" \"aiter://ssh?host=$ENCODED_SSH\"",
                "open -a \"$APP_TARGET\" \"$TARGET_DIR\"",
            )
        } else {
            (
                "\"$APP_TARGET\" >/dev/null 2>&1 &",
                "exec \"$APP_TARGET\" \"$@\"",
                "\"$APP_TARGET\" --scratch >/dev/null 2>&1 &",
                "\"$APP_TARGET\" ssh >/dev/null 2>&1 &",
                "\"$APP_TARGET\" ssh \"$2\" >/dev/null 2>&1 &",
                "\"$APP_TARGET\" \"$TARGET_DIR\" >/dev/null 2>&1 &",
            )
        };
    format!(
        "#!/bin/sh\n{CLI_MARKER}\nset -eu\nAPP_TARGET='{quoted_target}'\nif [ $# -eq 0 ]; then\n  {launch_bare}\n  exit 0\nfi\nif [ \"$1\" = \"ctl\" ]; then\n  {launch_ctl}\nfi\nif [ \"$1\" = \"ssh\" ]; then\n  if [ $# -lt 2 ] || [ -z \"$2\" ]; then\n    {launch_ssh_workbench}\n    exit 0\n  fi\n  ENCODED_SSH=$(printf '%s' \"$2\" | sed 's/ /%20/g')\n  {launch_ssh}\n  exit 0\nfi\nfor arg in \"$@\"; do\n  case \"$arg\" in\n    -h|--help)\n      printf 'Usage: aiter [dir] | aiter --scratch | aiter ssh [host] | aiter ctl <cmd>\\n'\n      exit 0\n      ;;\n    -s|--scratch)\n      {launch_scratch}\n      exit 0\n      ;;\n    *)\n      if [ -d \"$arg\" ]; then\n        TARGET_DIR=$(cd \"$arg\" && pwd -P)\n      elif [ -e \"$arg\" ]; then\n        TARGET_DIR=$(cd \"$(dirname \"$arg\")\" && pwd -P)\n      else\n        printf 'aiter: directory not found: %s\\n' \"$arg\" >&2\n        exit 1\n      fi\n      {launch_dir}\n      ;;\n  esac\ndone\n"
    )
}

pub fn render_cli_cmd_script(app_target: &Path) -> String {
    let target_str = app_target.to_string_lossy().replace('"', "");
    let ctl_target = app_target
        .parent()
        .map(|dir| dir.join("aiter-ctl.exe"))
        .filter(|p| p.exists())
        .map_or_else(
            || target_str.clone(),
            |p| p.to_string_lossy().replace('"', ""),
        );
    format!(
        "@echo off\r\n{CLI_MARKER_CMD}\r\nsetlocal EnableExtensions\r\nset \"APP_TARGET={target_str}\"\r\nset \"CTL_TARGET={ctl_target}\"\r\nif /I \"%~1\"==\"ctl\" (\r\n  \"%CTL_TARGET%\" %*\r\n  exit /b %ERRORLEVEL%\r\n)\r\nif \"%~1\"==\"-h\" goto :usage\r\nif \"%~1\"==\"--help\" goto :usage\r\nstart \"\" \"%APP_TARGET%\" %*\r\nexit /b %ERRORLEVEL%\r\n:usage\r\necho Usage: aiter [dir] ^| aiter --scratch ^| aiter ssh [host] ^| aiter ctl ^<cmd^>\r\nexit /b 0\r\n"
    )
}

pub fn render_cli_posix_windows_script(app_target: &Path) -> String {
    let target_posix = sh_single_quote(&app_target.to_string_lossy().replace('\\', "/"));
    let ctl_posix = app_target
        .parent()
        .map(|dir| dir.join("aiter-ctl.exe"))
        .filter(|p| p.exists())
        .map_or_else(
            || target_posix.clone(),
            |p| sh_single_quote(&p.to_string_lossy().replace('\\', "/")),
        );
    format!(
        "#!/bin/sh\n{CLI_MARKER}\nset -eu\nAPP_TARGET='{target_posix}'\nCTL_TARGET='{ctl_posix}'\nif command -v cygpath >/dev/null 2>&1; then\n  APP_TARGET=$(cygpath -u \"$APP_TARGET\")\n  CTL_TARGET=$(cygpath -u \"$CTL_TARGET\")\nfi\nif [ $# -eq 0 ]; then\n  \"$APP_TARGET\" >/dev/null 2>&1 &\n  exit 0\nfi\nif [ \"$1\" = \"ctl\" ]; then\n  shift\n  MSYS_NO_PATHCONV=1 exec \"$CTL_TARGET\" \"$@\"\nfi\nif [ \"$1\" = \"ssh\" ]; then\n  \"$APP_TARGET\" \"$@\" >/dev/null 2>&1 &\n  exit 0\nfi\nfor arg in \"$@\"; do\n  case \"$arg\" in\n    -h|--help)\n      printf 'Usage: aiter [dir] | aiter --scratch | aiter ssh [host] | aiter ctl <cmd>\\n'\n      exit 0\n      ;;\n    -s|--scratch)\n      \"$APP_TARGET\" --scratch >/dev/null 2>&1 &\n      exit 0\n      ;;\n    *)\n      if [ -d \"$arg\" ]; then\n        TARGET_DIR=$(cd \"$arg\" && pwd -P)\n      elif [ -e \"$arg\" ]; then\n        TARGET_DIR=$(cd \"$(dirname \"$arg\")\" && pwd -P)\n      else\n        printf 'aiter: directory not found: %s\\n' \"$arg\" >&2\n        exit 1\n      fi\n      if command -v cygpath >/dev/null 2>&1; then\n        TARGET_DIR=$(cygpath -w \"$TARGET_DIR\")\n      fi\n      \"$APP_TARGET\" \"$TARGET_DIR\" >/dev/null 2>&1 &\n      ;;\n  esac\ndone\n"
    )
}

pub fn candidate_cli_paths(home_dir: &str) -> Vec<PathBuf> {
    if cfg!(windows) {
        return vec![PathBuf::from(home_dir)
            .join(".local")
            .join("bin")
            .join("aiter.cmd")];
    }
    vec![
        PathBuf::from("/opt/homebrew/bin/aiter"),
        PathBuf::from("/usr/local/bin/aiter"),
        PathBuf::from(home_dir).join(".local/bin/aiter"),
    ]
}

fn is_managed_cli(path: &Path) -> bool {
    fs::read_to_string(path)
        .is_ok_and(|content| content.contains(CLI_MARKER) || content.contains(CLI_MARKER_CMD))
}

fn dir_in_path(dir: &Path, path_env: Option<&str>) -> bool {
    let target_key = normalize_path_key(&dir.to_string_lossy());
    std::env::split_paths(path_env.unwrap_or_default()).any(|entry| {
        !entry.as_os_str().is_empty() && normalize_path_key(&entry.to_string_lossy()) == target_key
    })
}

fn can_write_dir(dir: &Path) -> bool {
    if !dir.is_dir() {
        return false;
    }
    let probe = dir.join(format!(".aiter-probe-{}", std::process::id()));
    if fs::write(&probe, b"").is_ok() {
        let _ = fs::remove_file(&probe);
        return true;
    }
    false
}

pub fn detect_cli_status_in(candidates: &[PathBuf], path_env: Option<&str>) -> CliInstallStatus {
    let app_bundle_path = detect_app_bundle_path().map(|p| p.to_string_lossy().to_string());
    for candidate in candidates {
        if is_managed_cli(candidate) {
            let in_path = candidate
                .parent()
                .is_some_and(|dir| dir_in_path(dir, path_env));
            return CliInstallStatus {
                installed: true,
                installed_path: Some(candidate.to_string_lossy().to_string()),
                in_path,
                path_hint: (!in_path).then(|| {
                    let dir = candidate
                        .parent()
                        .map_or_else(|| "~/.local/bin".to_string(), |p| p.display().to_string());
                    #[cfg(windows)]
                    return format!("$env:Path = \"{dir};$env:Path\"");
                    #[cfg(not(windows))]
                    return format!("export PATH=\"{dir}:$PATH\"");
                }),
                app_bundle_path,
            };
        }
    }
    CliInstallStatus {
        installed: false,
        installed_path: None,
        in_path: false,
        path_hint: None,
        app_bundle_path,
    }
}

pub fn detect_cli_status(path_env: Option<&str>) -> CliInstallStatus {
    let home = resolve_home_dir();
    detect_cli_status_in(&candidate_cli_paths(&home), path_env)
}

pub fn install_cli_at(
    candidates: &[PathBuf],
    fallback_local_bin: &Path,
    app_target: &Path,
    path_env: Option<&str>,
) -> Result<CliInstallStatus, AppError> {
    let target = candidates
        .iter()
        .find(|p| p.parent().is_some_and(can_write_dir))
        .cloned()
        .unwrap_or_else(|| fallback_local_bin.to_path_buf());

    if let Some(parent) = target.parent() {
        fs::create_dir_all(parent).map_err(|err| {
            AppError::new(
                ErrorCode::FsError,
                format!("Cannot prepare CLI directory: {err}"),
            )
        })?;
    }
    if target.exists() && !is_managed_cli(&target) {
        return Err(AppError::new(
            ErrorCode::FsError,
            format!(
                "Refusing to overwrite existing non-Aiter command at {}",
                target.display()
            ),
        ));
    }
    let is_cmd = target
        .extension()
        .and_then(|e| e.to_str())
        .is_some_and(|e| e.eq_ignore_ascii_case("cmd"));
    let script = if is_cmd {
        render_cli_cmd_script(app_target)
    } else {
        render_cli_script(app_target)
    };
    fs::write(&target, script).map_err(|err| AppError::new(ErrorCode::FsError, err.to_string()))?;
    if is_cmd {
        let posix_sibling = target.with_file_name("aiter");
        if !posix_sibling.exists() || is_managed_cli(&posix_sibling) {
            fs::write(&posix_sibling, render_cli_posix_windows_script(app_target))
                .map_err(|err| AppError::new(ErrorCode::FsError, err.to_string()))?;
        }
    }
    #[cfg(unix)]
    fs::set_permissions(&target, fs::Permissions::from_mode(0o755))
        .map_err(|err| AppError::new(ErrorCode::FsError, err.to_string()))?;
    Ok(detect_cli_status_in(&[target], path_env))
}

pub fn install_cli(path_env: Option<&str>) -> Result<CliInstallStatus, AppError> {
    let home = resolve_home_dir();
    let candidates = candidate_cli_paths(&home);
    let fallback_name = if cfg!(windows) { "aiter.cmd" } else { "aiter" };
    let fallback = PathBuf::from(&home)
        .join(".local")
        .join("bin")
        .join(fallback_name);
    let app_target = detect_app_bundle_path()
        .ok_or_else(|| AppError::new(ErrorCode::InternalError, "Cannot resolve Aiter binary"))?;
    install_cli_at(&candidates, &fallback, &app_target, path_env)
}

pub fn uninstall_cli_in(
    candidates: &[PathBuf],
    path_env: Option<&str>,
) -> Result<CliInstallStatus, AppError> {
    for candidate in candidates {
        if is_managed_cli(candidate) {
            fs::remove_file(candidate)
                .map_err(|err| AppError::new(ErrorCode::FsError, err.to_string()))?;
        }
        if candidate
            .extension()
            .and_then(|e| e.to_str())
            .is_some_and(|e| e.eq_ignore_ascii_case("cmd"))
        {
            let posix_sibling = candidate.with_file_name("aiter");
            if is_managed_cli(&posix_sibling) {
                fs::remove_file(&posix_sibling)
                    .map_err(|err| AppError::new(ErrorCode::FsError, err.to_string()))?;
            }
        }
    }
    Ok(detect_cli_status_in(candidates, path_env))
}

pub fn uninstall_cli(path_env: Option<&str>) -> Result<CliInstallStatus, AppError> {
    let home = resolve_home_dir();
    uninstall_cli_in(&candidate_cli_paths(&home), path_env)
}

pub fn finder_workflow_path(home_dir: &str) -> PathBuf {
    PathBuf::from(home_dir)
        .join("Library/Services")
        .join(WORKFLOW_NAME)
}

pub fn render_finder_info_plist() -> &'static str {
    r#"<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>NSServices</key>
  <array>
    <dict>
      <key>NSMenuItem</key>
      <dict>
        <key>default</key>
        <string>Open in Aiter</string>
      </dict>
      <key>NSMessage</key>
      <string>runWorkflowAsService</string>
      <key>NSSendFileTypes</key>
      <array>
        <string>public.folder</string>
      </array>
    </dict>
  </array>
</dict>
</plist>
"#
}

pub fn render_finder_document_wflow(app_target: &Path) -> String {
    let cmd = xml_escape(&format!(
        "open -a '{}' \"$@\"",
        sh_single_quote(&app_target.to_string_lossy())
    ));
    format!(
        r#"<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>AMApplicationBuild</key>
  <string>523</string>
  <key>AMApplicationVersion</key>
  <string>2.10</string>
  <key>AMDocumentVersion</key>
  <string>2</string>
  <key>actions</key>
  <array>
    <dict>
      <key>action</key>
      <dict>
        <key>AMAccepts</key>
        <dict><key>Container</key><string>List</string><key>Optional</key><true/><key>Types</key><array><string>com.apple.cocoa.string</string></array></dict>
        <key>AMActionVersion</key>
        <string>2.0.3</string>
        <key>AMApplication</key>
        <array><string>Automator</string></array>
        <key>AMProvides</key>
        <dict><key>Container</key><string>List</string><key>Types</key><array><string>com.apple.cocoa.string</string></array></dict>
        <key>ActionBundlePath</key>
        <string>/System/Library/Automator/Run Shell Script.action</string>
        <key>ActionName</key>
        <string>Run Shell Script</string>
        <key>ActionParameters</key>
        <dict>
          <key>COMMAND_STRING</key>
          <string>{cmd}</string>
          <key>CheckedForUserDefaultShell</key>
          <true/>
          <key>inputMethod</key>
          <integer>1</integer>
          <key>shell</key>
          <string>/bin/sh</string>
          <key>source</key>
          <string></string>
        </dict>
        <key>BundleIdentifier</key>
        <string>com.apple.RunShellScript</string>
        <key>Class Name</key>
        <string>RunShellScriptAction</string>
        <key>InputUUID</key>
        <string>8C4A7E21-6E02-4F55-9A1F-A1B2C3D4E5F6</string>
        <key>OutputUUID</key>
        <string>9D5B8F32-7F13-4A66-8B2E-B2C3D4E5F6A7</string>
        <key>UUID</key>
        <string>A1E2F3D4-5B6C-4D7E-8F9A-0B1C2D3E4F5A</string>
      </dict>
    </dict>
  </array>
  <key>workflowMetaData</key>
  <dict>
    <key>applicationBundleID</key>
    <string>com.apple.finder</string>
    <key>applicationBundleIDsByPath</key>
    <dict><key>/System/Library/CoreServices/Finder.app</key><string>com.apple.finder</string></dict>
    <key>applicationPath</key>
    <string>/System/Library/CoreServices/Finder.app</string>
    <key>inputTypeIdentifier</key>
    <string>com.apple.Automator.fileSystemObject.folder</string>
    <key>outputTypeIdentifier</key>
    <string>com.apple.Automator.nothing</string>
    <key>serviceInputTypeIdentifier</key>
    <string>com.apple.Automator.fileSystemObject.folder</string>
    <key>serviceOutputTypeIdentifier</key>
    <string>com.apple.Automator.nothing</string>
    <key>workflowTypeIdentifier</key>
    <string>com.apple.Automator.servicesMenu</string>
  </dict>
</dict>
</plist>
"#
    )
}

pub fn detect_finder_action_status() -> FinderActionStatus {
    if !cfg!(target_os = "macos") {
        return FinderActionStatus {
            supported: false,
            installed: false,
            workflow_path: None,
        };
    }
    let wf = finder_workflow_path(&resolve_home_dir());
    let installed =
        wf.join("Contents/Info.plist").is_file() && wf.join("Contents/document.wflow").is_file();
    FinderActionStatus {
        supported: true,
        installed,
        workflow_path: Some(wf.to_string_lossy().to_string()),
    }
}

pub fn install_finder_action() -> Result<FinderActionStatus, AppError> {
    if !cfg!(target_os = "macos") {
        return Err(AppError::new(
            ErrorCode::InternalError,
            "Finder Quick Action is macOS only",
        ));
    }
    let app_target = detect_app_bundle_path()
        .ok_or_else(|| AppError::new(ErrorCode::InternalError, "Cannot resolve Aiter bundle"))?;
    let wf = finder_workflow_path(&resolve_home_dir());
    let contents = wf.join("Contents");
    fs::create_dir_all(&contents)
        .map_err(|err| AppError::new(ErrorCode::FsError, err.to_string()))?;
    fs::write(contents.join("Info.plist"), render_finder_info_plist())
        .map_err(|err| AppError::new(ErrorCode::FsError, err.to_string()))?;
    fs::write(
        contents.join("document.wflow"),
        render_finder_document_wflow(&app_target),
    )
    .map_err(|err| AppError::new(ErrorCode::FsError, err.to_string()))?;
    let _ = Command::new("/System/Library/CoreServices/pbs")
        .arg("-flush")
        .status();
    Ok(detect_finder_action_status())
}

pub fn uninstall_finder_action() -> Result<FinderActionStatus, AppError> {
    let wf = finder_workflow_path(&resolve_home_dir());
    if wf.exists() {
        fs::remove_dir_all(&wf)
            .map_err(|err| AppError::new(ErrorCode::FsError, err.to_string()))?;
        let _ = Command::new("/System/Library/CoreServices/pbs")
            .arg("-flush")
            .status();
    }
    Ok(detect_finder_action_status())
}
