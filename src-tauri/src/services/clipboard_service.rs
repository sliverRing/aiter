use std::fs::{self, File};
use std::io::BufWriter;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

use chrono::Utc;

use crate::contracts::SavedClipboardImage;
use crate::error::{AppError, ErrorCode};

pub fn project_clip_dir(base_tmp: &Path, project_root: &str) -> PathBuf {
    project_clip_dir_with_case(base_tmp, project_root, cfg!(windows))
}

fn project_clip_dir_with_case(base_tmp: &Path, project_root: &str, fold_case: bool) -> PathBuf {
    let key = crate::services::platform::normalize_path_key_with_case(project_root, fold_case);
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for byte in key.as_bytes() {
        hash ^= u64::from(*byte);
        hash = hash.wrapping_mul(0x0100_0000_01b3);
    }
    base_tmp.join("aiter-clips").join(format!("{hash:016x}"))
}

pub fn save_rgba_as_png(
    base_tmp: &Path,
    project_root: &str,
    width: u32,
    height: u32,
    rgba: &[u8],
) -> Result<SavedClipboardImage, AppError> {
    if width == 0 || height == 0 {
        return Err(AppError::new(
            ErrorCode::ClipboardError,
            "Clipboard image dimensions must be positive",
        ));
    }
    let pixel_count = usize::try_from(width)
        .ok()
        .and_then(|w| usize::try_from(height).ok().and_then(|h| w.checked_mul(h)))
        .and_then(|px| px.checked_mul(4))
        .ok_or_else(|| AppError::new(ErrorCode::ClipboardError, "Clipboard image size overflow"))?;
    if rgba.len() != pixel_count {
        return Err(AppError::new(
            ErrorCode::ClipboardError,
            format!(
                "RGBA buffer length mismatch: expected {pixel_count}, got {}",
                rgba.len()
            ),
        ));
    }

    let dir = project_clip_dir(base_tmp, project_root);
    fs::create_dir_all(&dir)
        .map_err(|err| AppError::new(ErrorCode::ClipboardError, err.to_string()))?;

    let suffix = &uuid::Uuid::new_v4().simple().to_string()[..6];
    let file_name = format!("clip-{}-{suffix}.png", Utc::now().format("%Y%m%d-%H%M%S"));
    let dest = dir.join(&file_name);

    let file = File::create(&dest)
        .map_err(|err| AppError::new(ErrorCode::ClipboardError, err.to_string()))?;
    let writer = BufWriter::new(file);
    let mut encoder = png::Encoder::new(writer, width, height);
    encoder.set_color(png::ColorType::Rgba);
    encoder.set_depth(png::BitDepth::Eight);
    let mut png_writer = encoder
        .write_header()
        .map_err(|err| AppError::new(ErrorCode::ClipboardError, err.to_string()))?;
    png_writer
        .write_image_data(rgba)
        .map_err(|err| AppError::new(ErrorCode::ClipboardError, err.to_string()))?;

    Ok(SavedClipboardImage {
        abs_path: dest.to_string_lossy().to_string(),
        file_name,
        width,
        height,
    })
}

pub fn cleanup_stale_clips(base_tmp: &Path, max_age: Duration) -> usize {
    let root = base_tmp.join("aiter-clips");
    if !root.is_dir() {
        return 0;
    }
    let mut removed = 0_usize;
    let Ok(subdirs) = fs::read_dir(&root) else {
        return 0;
    };
    for sub in subdirs.flatten() {
        let sub_path = sub.path();
        if !sub_path.is_dir() {
            continue;
        }
        if let Ok(files) = fs::read_dir(&sub_path) {
            for entry in files.flatten() {
                let p = entry.path();
                if p.extension().and_then(|e| e.to_str()) != Some("png") {
                    continue;
                }
                let is_stale = entry
                    .metadata()
                    .and_then(|m| m.modified())
                    .ok()
                    .and_then(|mtime| SystemTime::now().duration_since(mtime).ok())
                    .is_some_and(|age| age > max_age);
                if is_stale && fs::remove_file(&p).is_ok() {
                    removed += 1;
                }
            }
        }
        if fs::read_dir(&sub_path).is_ok_and(|mut it| it.next().is_none()) {
            let _ = fs::remove_dir(&sub_path);
        }
    }
    removed
}

#[cfg(test)]
mod tests {
    use std::fs;
    use std::path::PathBuf;
    use std::time::Duration;

    use crate::error::ErrorCode;

    use super::{
        cleanup_stale_clips, project_clip_dir, project_clip_dir_with_case, save_rgba_as_png,
    };

    #[test]
    fn normalizes_windows_clip_dir_hash_across_case_slash_and_verbatim_forms() {
        let base = std::env::temp_dir();
        assert_eq!(
            project_clip_dir(&base, r"C:\Work\Repo\"),
            project_clip_dir(&base, r"\\?\C:\Work\Repo")
        );
        let a = project_clip_dir_with_case(&base, r"C:\Work\Repo\", true);
        let b = project_clip_dir_with_case(&base, "c:/work/repo", true);
        let c = project_clip_dir_with_case(&base, r"\\?\C:\Work\Repo", true);
        assert_eq!(a, b);
        assert_eq!(b, c);
    }

    fn temp_root(name: &str) -> PathBuf {
        let dir =
            std::env::temp_dir().join(format!("aiter_clip_test_{name}_{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        let _ = fs::create_dir_all(&dir);
        dir
    }

    #[test]
    fn encodes_rgba_into_valid_png_and_rejects_bad_len() -> Result<(), Box<dyn std::error::Error>> {
        let base = temp_root("encode");
        let rgba = [
            255_u8, 0, 128, 255, 0, 255, 0, 255, 0, 0, 255, 255, 255, 255, 255, 255,
        ];
        let saved = save_rgba_as_png(&base, "/tmp/proj", 2, 2, &rgba)?;
        let bytes = fs::read(&saved.abs_path)?;
        assert!(bytes.starts_with(b"\x89PNG\r\n\x1a\n"));

        let err = save_rgba_as_png(&base, "/tmp/proj", 2, 2, &[0_u8; 4]).err();
        assert!(matches!(
            err.map(|e| e.code),
            Some(ErrorCode::ClipboardError)
        ));

        let _ = fs::remove_dir_all(&base);
        Ok(())
    }

    #[test]
    fn cleans_stale_clip_files_older_than_threshold() -> Result<(), Box<dyn std::error::Error>> {
        let base = temp_root("cleanup");
        let saved = save_rgba_as_png(&base, "/tmp/proj", 1, 1, &[10, 20, 30, 255])?;
        assert!(PathBuf::from(&saved.abs_path).exists());
        let removed = cleanup_stale_clips(&base, Duration::ZERO);
        assert_eq!(removed, 1);
        assert!(!PathBuf::from(&saved.abs_path).exists());
        let _ = fs::remove_dir_all(&base);
        Ok(())
    }
}
