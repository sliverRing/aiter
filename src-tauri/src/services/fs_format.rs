use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::Stdio;

use crate::contracts::{FormatFileResult, ImagePreviewResult};
use crate::error::{AppError, ErrorCode};
use crate::services::env_probe::{
    executable_at, find_executable_in_path, resolve_path_from_env, ResolvedEnv,
};
use crate::services::fs_service;
use crate::services::platform::background_command;

pub const MAX_IMAGE_PREVIEW_BYTES: u64 = 20 * 1024 * 1024;
const BASE64_ALPHABET: &[u8; 64] =
    b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

pub fn encode_base64(input: &[u8]) -> String {
    let mut out = String::with_capacity(input.len().div_ceil(3) * 4);
    for chunk in input.chunks(3) {
        let b0 = u32::from(chunk[0]);
        let b1 = chunk.get(1).copied().map_or(0, u32::from);
        let b2 = chunk.get(2).copied().map_or(0, u32::from);
        let triple = (b0 << 16) | (b1 << 8) | b2;

        out.push(char::from(
            BASE64_ALPHABET[((triple >> 18) & 0x3f) as usize],
        ));
        out.push(char::from(
            BASE64_ALPHABET[((triple >> 12) & 0x3f) as usize],
        ));
        out.push(if chunk.len() > 1 {
            char::from(BASE64_ALPHABET[((triple >> 6) & 0x3f) as usize])
        } else {
            '='
        });
        out.push(if chunk.len() > 2 {
            char::from(BASE64_ALPHABET[(triple & 0x3f) as usize])
        } else {
            '='
        });
    }
    out
}

pub fn image_mime_for_path(rel_path: &str) -> Option<&'static str> {
    let ext = Path::new(rel_path)
        .extension()
        .and_then(|s| s.to_str())
        .map(str::to_ascii_lowercase)?;
    match ext.as_str() {
        "png" => Some("image/png"),
        "jpg" | "jpeg" => Some("image/jpeg"),
        "gif" => Some("image/gif"),
        "webp" => Some("image/webp"),
        "bmp" => Some("image/bmp"),
        "ico" => Some("image/x-icon"),
        "avif" => Some("image/avif"),
        "svg" => Some("image/svg+xml"),
        _ => None,
    }
}

pub fn read_image_preview(
    project_root: &str,
    rel_path: &str,
) -> Result<ImagePreviewResult, AppError> {
    let mime = image_mime_for_path(rel_path).ok_or_else(|| {
        AppError::new(
            ErrorCode::InvalidInput,
            "Unsupported image format for preview",
        )
    })?;
    let (canon_root, target) = fs_service::resolve_safe_path(project_root, rel_path, true)?;
    let norm_rel = target
        .strip_prefix(&canon_root)
        .unwrap_or(&target)
        .to_string_lossy()
        .replace('\\', "/");
    read_image_preview_at_path(&target, norm_rel, mime)
}

pub(crate) fn read_image_preview_at_path(
    target: &Path,
    norm_rel: String,
    mime: &str,
) -> Result<ImagePreviewResult, AppError> {
    if !target.is_file() {
        return Err(AppError::new(
            ErrorCode::InvalidInput,
            "Target image path is not a file",
        ));
    }
    let meta =
        fs::metadata(target).map_err(|err| AppError::new(ErrorCode::FsError, err.to_string()))?;
    let byte_size = meta.len();
    if byte_size > MAX_IMAGE_PREVIEW_BYTES {
        return Err(AppError::new(
            ErrorCode::InvalidInput,
            "Image exceeds 20MB preview limit",
        ));
    }
    let bytes =
        fs::read(target).map_err(|err| AppError::new(ErrorCode::FsError, err.to_string()))?;
    let data_url = format!("data:{mime};base64,{}", encode_base64(&bytes));
    Ok(ImagePreviewResult {
        rel_path: norm_rel,
        mime_type: mime.to_string(),
        data_url,
        byte_size,
    })
}

struct FormatterCandidate {
    name: &'static str,
    bin_names: &'static [&'static str],
    args: Vec<String>,
}

fn formatter_candidates(rel_path: &str) -> Vec<FormatterCandidate> {
    let ext = Path::new(rel_path)
        .extension()
        .and_then(|s| s.to_str())
        .map_or_default(str::to_ascii_lowercase);
    match ext.as_str() {
        "ts" | "tsx" | "mts" | "cts" | "js" | "jsx" | "mjs" | "cjs" | "json" | "jsonc" | "css"
        | "scss" => vec![
            FormatterCandidate {
                name: "biome",
                bin_names: &["biome"],
                args: vec![
                    "format".into(),
                    "--stdin-file-path".into(),
                    rel_path.to_string(),
                ],
            },
            FormatterCandidate {
                name: "prettier",
                bin_names: &["prettier"],
                args: vec!["--stdin-filepath".into(), rel_path.to_string()],
            },
        ],
        "rs" => vec![FormatterCandidate {
            name: "rustfmt",
            bin_names: &["rustfmt"],
            args: vec!["--edition".into(), "2021".into()],
        }],
        "go" => vec![FormatterCandidate {
            name: "gofmt",
            bin_names: &["gofmt"],
            args: Vec::new(),
        }],
        "py" => vec![FormatterCandidate {
            name: "ruff",
            bin_names: &["ruff"],
            args: vec![
                "format".into(),
                "--stdin-filename".into(),
                rel_path.to_string(),
                "-".into(),
            ],
        }],
        _ => Vec::new(),
    }
}

fn find_formatter_bin(
    canon_root: &Path,
    bin_names: &[&str],
    resolved_env: &ResolvedEnv,
    trust_local_binaries: bool,
) -> Option<PathBuf> {
    let path_str = resolve_path_from_env(resolved_env);
    for bin in bin_names {
        if trust_local_binaries {
            let local_node_bin = canon_root.join("node_modules/.bin").join(bin);
            if let Some(resolved) = executable_at(&local_node_bin) {
                return Some(resolved);
            }
        }
        if let Some(resolved) = find_executable_in_path(bin, path_str) {
            return Some(resolved);
        }
    }
    None
}

pub fn format_file_content(
    project_root: &str,
    rel_path: &str,
    content: &str,
    resolved_env: &ResolvedEnv,
    trust_local_binaries: bool,
) -> Result<FormatFileResult, AppError> {
    let (canon_root, _) = fs_service::resolve_safe_path(project_root, "", true)?;
    let _ = fs_service::resolve_safe_path(project_root, rel_path, false)?;
    let candidates = formatter_candidates(rel_path);
    for cand in candidates {
        let Some(bin_path) = find_formatter_bin(
            &canon_root,
            cand.bin_names,
            resolved_env,
            trust_local_binaries,
        ) else {
            continue;
        };
        let mut child = background_command(&bin_path)
            .args(&cand.args)
            .current_dir(&canon_root)
            .envs(&resolved_env.env_map)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|err| AppError::new(ErrorCode::FsError, err.to_string()))?;

        if let Some(mut stdin) = child.stdin.take() {
            stdin
                .write_all(content.as_bytes())
                .map_err(|err| AppError::new(ErrorCode::FsError, err.to_string()))?;
        }
        let timed = crate::services::env_probe::wait_child_with_timeout(
            child,
            std::time::Duration::from_secs(10),
            8 * 1024 * 1024,
        )
        .map_err(|err| AppError::new(ErrorCode::FsError, err.to_string()))?;
        if timed.timed_out {
            return Err(AppError::new(
                ErrorCode::Timeout,
                format!("{} timed out while formatting file", cand.name),
            ));
        }
        if !timed.status.is_some_and(|s| s.success()) {
            let stderr = String::from_utf8_lossy(&timed.stderr).trim().to_string();
            return Err(AppError::new(
                ErrorCode::FsError,
                if stderr.is_empty() {
                    format!("{} exited with formatting error", cand.name)
                } else {
                    stderr
                },
            ));
        }
        let formatted = String::from_utf8(timed.stdout)
            .map_err(|err| AppError::new(ErrorCode::FsError, err.to_string()))?;
        let changed = formatted != content;
        return Ok(FormatFileResult {
            formatted,
            formatter: cand.name.to_string(),
            changed,
        });
    }

    Err(AppError::new(
        ErrorCode::FsError,
        "No local formatter found for this file type",
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::contracts::EnvProbeSource;
    use std::collections::HashMap;

    #[test]
    fn encodes_base64_and_reads_supported_images_safely() {
        assert_eq!(encode_base64(b"hello!"), "aGVsbG8h");
        assert_eq!(encode_base64(b"a"), "YQ==");
        assert_eq!(encode_base64(b"ab"), "YWI=");

        let dir = std::env::temp_dir().join(format!("aiter_fs_format_{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        let _ = fs::create_dir_all(dir.join("assets"));
        let root = dir.to_string_lossy().to_string();
        let _ = fs::write(dir.join("assets/logo.png"), b"\x89PNG\r\n\x1a\n");
        let _ = fs::write(dir.join("assets/notes.txt"), "not an image");

        let img = read_image_preview(&root, "assets/logo.png");
        assert!(matches!(
            &img,
            Ok(res) if res.mime_type == "image/png"
                && res.byte_size == 8
                && res.data_url.starts_with("data:image/png;base64,iVBORw0KGgo=")
        ));

        let bad_ext = read_image_preview(&root, "assets/notes.txt");
        assert!(bad_ext.is_err());

        let traversal = read_image_preview(&root, "../secret.png");
        assert!(traversal.is_err());

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn format_returns_not_found_when_no_formatter_exists_for_extension() {
        let dir =
            std::env::temp_dir().join(format!("aiter_fs_format_empty_{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        let _ = fs::create_dir_all(&dir);
        let env = ResolvedEnv {
            shell: "/bin/zsh".into(),
            native_path: "/usr/bin:/bin".into(),
            env_map: HashMap::new(),
            source: EnvProbeSource::Fallback,
            duration_ms: 0,
        };
        let res = format_file_content(&dir.to_string_lossy(), "README.md", "# hi", &env, false);
        assert!(matches!(res, Err(err) if err.code == ErrorCode::FsError));
        let _ = fs::remove_dir_all(&dir);
    }
}
