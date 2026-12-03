use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};

use uuid::Uuid;

use crate::error::{AppError, ErrorCode};
use crate::services::platform::normalize_path_key;
use crate::services::shell_integration::shell_quote;

#[must_use]
pub fn resolve_sidecar_binary(bin_stem: &str) -> Option<PathBuf> {
    let clean = bin_stem.trim();
    if clean.is_empty() {
        return None;
    }
    let file_name = if cfg!(windows) && !clean.to_ascii_lowercase().ends_with(".exe") {
        format!("{clean}.exe")
    } else {
        clean.to_string()
    };
    let exe = std::env::current_exe().ok()?;
    let sibling = exe.parent().map(|dir| dir.join(&file_name))?;
    if sibling.is_file() {
        return Some(dunce::simplified(&sibling).to_path_buf());
    }
    #[cfg(any(debug_assertions, test))]
    if let Some(parent_bin) = exe
        .parent()
        .and_then(|dir| dir.parent())
        .map(|dir| dir.join(&file_name))
        .filter(|path| path.is_file())
    {
        return Some(dunce::simplified(&parent_bin).to_path_buf());
    }
    None
}

#[must_use]
pub fn runtime_bin_dir(temp_root: &Path) -> PathBuf {
    temp_root.join("aiter-bin")
}

fn ensure_owner_dir(dir: &Path) -> Result<(), AppError> {
    if let Ok(meta) = fs::symlink_metadata(dir) {
        if meta.file_type().is_symlink() || !meta.file_type().is_dir() {
            return Err(AppError::new(
                ErrorCode::FsError,
                format!(
                    "Refusing non-directory or symlink runtime path: {}",
                    dir.display()
                ),
            ));
        }
    }
    fs::create_dir_all(dir).map_err(|e| AppError::new(ErrorCode::FsError, e.to_string()))?;
    let meta =
        fs::symlink_metadata(dir).map_err(|e| AppError::new(ErrorCode::FsError, e.to_string()))?;
    if meta.file_type().is_symlink() || !meta.file_type().is_dir() {
        return Err(AppError::new(
            ErrorCode::FsError,
            format!("Runtime directory must not be a symlink: {}", dir.display()),
        ));
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        // `chmod 0700` fails closed unless the effective UID owns `dir`.
        fs::set_permissions(dir, fs::Permissions::from_mode(0o700))
            .map_err(|e| AppError::new(ErrorCode::FsError, e.to_string()))?;
    }
    Ok(())
}

fn write_shim_if_changed(
    path: &Path,
    content: &str,
    unix_executable: bool,
) -> Result<(), AppError> {
    if let Ok(meta) = fs::symlink_metadata(path) {
        if meta.file_type().is_symlink() {
            let _ = fs::remove_file(path);
        } else if fs::read_to_string(path).ok().as_deref() == Some(content) {
            #[cfg(unix)]
            if unix_executable {
                use std::os::unix::fs::PermissionsExt;
                let _ = fs::set_permissions(path, fs::Permissions::from_mode(0o700));
            }
            return Ok(());
        }
    }

    let parent = path
        .parent()
        .ok_or_else(|| AppError::new(ErrorCode::InternalError, "Invalid shim path"))?;
    let name = path.file_name().and_then(|s| s.to_str()).unwrap_or("shim");
    let tmp_path = parent.join(format!("{name}.tmp.{}", Uuid::new_v4().simple()));

    let mut opts = OpenOptions::new();
    opts.create_new(true).write(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(if unix_executable { 0o700 } else { 0o600 });
    }

    let mut file = opts
        .open(&tmp_path)
        .map_err(|e| AppError::new(ErrorCode::FsError, e.to_string()))?;
    if let Err(err) = file
        .write_all(content.as_bytes())
        .and_then(|()| file.sync_all())
    {
        let _ = fs::remove_file(&tmp_path);
        return Err(AppError::new(ErrorCode::FsError, err.to_string()));
    }
    drop(file);

    if let Err(err) = fs::rename(&tmp_path, path) {
        let _ = fs::remove_file(&tmp_path);
        return Err(AppError::new(ErrorCode::FsError, err.to_string()));
    }
    Ok(())
}

fn render_posix_exec_shim(target: &Path) -> String {
    let raw = target.to_string_lossy().replace('\\', "/");
    let quoted = shell_quote(&raw);
    if cfg!(windows) {
        format!(
            "#!/bin/sh\nTARGET={quoted}\nif command -v cygpath >/dev/null 2>&1; then TARGET=$(cygpath -u \"$TARGET\"); fi\nexec \"$TARGET\" \"$@\"\n"
        )
    } else {
        format!("#!/bin/sh\nexec {quoted} \"$@\"\n")
    }
}

fn render_posix_aiter_shim(ctl_bin: Option<&Path>, app_bin: Option<&Path>) -> Option<String> {
    match (ctl_bin, app_bin) {
        (Some(ctl), Some(app)) => {
            let ctl_q = shell_quote(&ctl.to_string_lossy().replace('\\', "/"));
            let app_q = shell_quote(&app.to_string_lossy().replace('\\', "/"));
            if cfg!(windows) {
                Some(format!(
                    "#!/bin/sh\nif [ \"${{1:-}}\" = \"ctl\" ]; then\n  shift\n  TARGET={ctl_q}\n  if command -v cygpath >/dev/null 2>&1; then TARGET=$(cygpath -u \"$TARGET\"); fi\n  exec \"$TARGET\" \"$@\"\nfi\nTARGET={app_q}\nif command -v cygpath >/dev/null 2>&1; then TARGET=$(cygpath -u \"$TARGET\"); fi\nexec \"$TARGET\" \"$@\"\n"
                ))
            } else {
                Some(format!(
                    "#!/bin/sh\nif [ \"${{1:-}}\" = \"ctl\" ]; then\n  shift\n  exec {ctl_q} \"$@\"\nfi\nexec {app_q} \"$@\"\n"
                ))
            }
        }
        (Some(ctl), None) => {
            let ctl_q = shell_quote(&ctl.to_string_lossy().replace('\\', "/"));
            if cfg!(windows) {
                Some(format!(
                    "#!/bin/sh\nif [ \"${{1:-}}\" = \"ctl\" ]; then\n  shift\n  TARGET={ctl_q}\n  if command -v cygpath >/dev/null 2>&1; then TARGET=$(cygpath -u \"$TARGET\"); fi\n  exec \"$TARGET\" \"$@\"\nfi\nprintf 'aiter: desktop binary unavailable in this context\\n' >&2\nexit 1\n"
                ))
            } else {
                Some(format!(
                    "#!/bin/sh\nif [ \"${{1:-}}\" = \"ctl\" ]; then\n  shift\n  exec {ctl_q} \"$@\"\nfi\nprintf 'aiter: desktop binary unavailable in this context\\n' >&2\nexit 1\n"
                ))
            }
        }
        (None, Some(app)) => Some(render_posix_exec_shim(app)),
        (None, None) => None,
    }
}

#[cfg_attr(not(windows), allow(dead_code))]
fn cmd_path_str(target: &Path) -> String {
    target.to_string_lossy().replace('"', "").replace('%', "%%")
}

#[cfg(windows)]
fn render_windows_aiter_cmd(ctl_bin: Option<&Path>, app_bin: Option<&Path>) -> Option<String> {
    match (ctl_bin, app_bin) {
        (Some(ctl), Some(app)) => Some(format!(
            "@echo off\r\nif /I \"%~1\"==\"ctl\" goto :ctl\r\n\"{}\" %*\r\nexit /b %ERRORLEVEL%\r\n:ctl\r\n\"{}\" %*\r\nexit /b %ERRORLEVEL%\r\n",
            cmd_path_str(app),
            cmd_path_str(ctl)
        )),
        (Some(ctl), None) => Some(format!(
            "@echo off\r\nif /I \"%~1\"==\"ctl\" goto :ctl\r\nexit /b 1\r\n:ctl\r\n\"{}\" %*\r\nexit /b %ERRORLEVEL%\r\n",
            cmd_path_str(ctl)
        )),
        (None, Some(app)) => Some(format!(
            "@echo off\r\n\"{}\" %*\r\nexit /b %ERRORLEVEL%\r\n",
            cmd_path_str(app)
        )),
        (None, None) => None,
    }
}

pub fn ensure_runtime_bin_shims(
    temp_root: &Path,
    ctl_bin: Option<&Path>,
    mcp_bin: Option<&Path>,
    app_bin: Option<&Path>,
) -> Result<PathBuf, AppError> {
    let dir = runtime_bin_dir(temp_root);
    ensure_owner_dir(&dir)?;

    if let Some(ctl) = ctl_bin {
        write_shim_if_changed(&dir.join("aiter-ctl"), &render_posix_exec_shim(ctl), true)?;
        #[cfg(windows)]
        write_shim_if_changed(
            &dir.join("aiter-ctl.cmd"),
            &format!(
                "@echo off\r\n\"{}\" %*\r\nexit /b %ERRORLEVEL%\r\n",
                cmd_path_str(ctl)
            ),
            false,
        )?;
    }

    if let Some(mcp) = mcp_bin {
        write_shim_if_changed(&dir.join("aiter-mcp"), &render_posix_exec_shim(mcp), true)?;
        #[cfg(windows)]
        write_shim_if_changed(
            &dir.join("aiter-mcp.cmd"),
            &format!(
                "@echo off\r\n\"{}\" %*\r\nexit /b %ERRORLEVEL%\r\n",
                cmd_path_str(mcp)
            ),
            false,
        )?;
    }

    if let Some(body) = render_posix_aiter_shim(ctl_bin, app_bin) {
        write_shim_if_changed(&dir.join("aiter"), &body, true)?;
    }
    #[cfg(windows)]
    if let Some(body) = render_windows_aiter_cmd(ctl_bin, app_bin) {
        write_shim_if_changed(&dir.join("aiter.cmd"), &body, false)?;
    }

    Ok(dir)
}

pub fn prepend_dir_to_path_pairs(env_pairs: &mut Vec<(String, String)>, bin_dir: &Path) {
    let dir_str = bin_dir.to_string_lossy().to_string();
    if dir_str.trim().is_empty() {
        return;
    }
    let target_key = normalize_path_key(&dir_str);
    let existing_idx = env_pairs.iter().position(|(k, _)| {
        if cfg!(windows) {
            k.eq_ignore_ascii_case("PATH")
        } else {
            k == "PATH"
        }
    });

    if let Some(idx) = existing_idx {
        let current = env_pairs[idx].1.as_str();
        let already_present = std::env::split_paths(current)
            .any(|p| normalize_path_key(&p.to_string_lossy()) == target_key);
        if already_present {
            return;
        }
        let sep = if cfg!(windows) { ';' } else { ':' };
        let next = if current.trim().is_empty() {
            dir_str
        } else {
            format!("{dir_str}{sep}{current}")
        };
        env_pairs[idx].1 = next;
    } else {
        env_pairs.push(("PATH".to_string(), dir_str));
    }
}
