use std::fs;
use std::path::PathBuf;

use crate::contracts::FsEntryKind;
use crate::error::{AppError, ErrorCode};

use super::{
    create_entry, fuzzy_search, read_dir, read_file, read_file_chunk, rename_entry,
    resolve_safe_path, write_file, MAX_PEEK_READ_BYTES,
};

fn temp_test_dir(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("aiter_fs_test_{name}_{}", std::process::id()));
    let _ = fs::remove_dir_all(&dir);
    let _ = fs::create_dir_all(&dir);
    dir
}

#[test]
fn rejects_path_traversal_and_absolute_paths() {
    let root = temp_test_dir("traversal");
    let root_str = root.to_string_lossy();

    let err_parent = resolve_safe_path(&root_str, "../etc/passwd", false).err();
    assert!(matches!(
        err_parent.map(|e| e.code),
        Some(ErrorCode::PathOutOfBounds)
    ));

    let err_abs = resolve_safe_path(&root_str, "/etc/passwd", false).err();
    assert!(matches!(
        err_abs.map(|e| e.code),
        Some(ErrorCode::PathOutOfBounds)
    ));

    let _ = fs::remove_dir_all(&root);
}

#[test]
fn creates_renames_lists_and_respects_gitignore() -> Result<(), AppError> {
    let root = temp_test_dir("ops");
    let root_str = root.to_string_lossy();
    let _ = fs::write(root.join(".gitignore"), "ignored_dir/\n*.tmp\n");
    let _ = fs::create_dir_all(root.join(".git"));
    let _ = fs::write(root.join(".git/HEAD"), "ref: refs/heads/main\n");
    let _ = fs::write(root.join(".DS_Store"), "finder");
    let _ = fs::create_dir_all(root.join("ignored_dir"));
    let _ = fs::write(root.join("ignored_dir/secret.txt"), "x");
    let _ = fs::write(root.join("scratch.tmp"), "y");

    create_entry(&root_str, "src", FsEntryKind::Dir)?;
    create_entry(&root_str, "src/main.rs", FsEntryKind::File)?;
    rename_entry(&root_str, "src/main.rs", "src/app.rs")?;

    let entries = read_dir(&root_str, "", false)?;
    assert!(entries.iter().any(|e| e.name == "src" && e.is_dir));
    assert!(!entries.iter().any(|e| e.name == "ignored_dir"));
    assert!(!entries.iter().any(|e| e.name == "scratch.tmp"));

    let hidden_entries = read_dir(&root_str, "", true)?;
    assert!(hidden_entries
        .iter()
        .any(|e| e.name == "ignored_dir" && e.is_ignored));
    assert!(!hidden_entries.iter().any(|e| e.name == ".git"));
    assert!(!hidden_entries.iter().any(|e| e.name == ".DS_Store"));

    let ignored_children = read_dir(&root_str, "ignored_dir", true)?;
    assert!(ignored_children
        .iter()
        .any(|e| e.name == "secret.txt" && e.is_ignored));

    let fuzzy = fuzzy_search(&root_str, "app", 20)?;
    assert_eq!(
        fuzzy.first().map(|m| m.rel_path.as_str()),
        Some("src/app.rs")
    );

    let _ = fs::remove_dir_all(&root);
    Ok(())
}

#[test]
fn reads_writes_and_detects_binary_or_truncated_files() -> Result<(), AppError> {
    let root = temp_test_dir("peek_rw");
    let root_str = root.to_string_lossy();

    write_file(&root_str, "notes/hello.ts", "export const hi = '你好';\n")?;
    let loaded = read_file(&root_str, "notes/hello.ts")?;
    assert_eq!(loaded.rel_path, "notes/hello.ts");
    assert_eq!(loaded.encoding, "utf-8");
    assert!(!loaded.is_binary);
    assert!(!loaded.truncated);
    assert!(loaded.content.contains("你好"));

    let _ = fs::write(root.join("bin.dat"), b"abc\0\x01\x02");
    let bin = read_file(&root_str, "bin.dat")?;
    assert!(bin.is_binary);
    assert_eq!(bin.encoding, "binary");
    assert_eq!(bin.content, "");

    let extra = usize::try_from(MAX_PEEK_READ_BYTES).unwrap_or(2_097_152) + 64;
    let large = vec![b'a'; extra];
    let _ = fs::write(root.join("big.txt"), &large);
    let clipped = read_file(&root_str, "big.txt")?;
    assert!(clipped.truncated);
    assert!(!clipped.is_binary);
    assert_eq!(clipped.content, "");
    let first_chunk = read_file_chunk(&root_str, "big.txt", Some(0), Some(65_536), false)?;
    assert_eq!(first_chunk.content.len(), 65_536);

    let err_write = write_file(&root_str, "../escape.txt", "nope").err();
    assert!(matches!(
        err_write.map(|e| e.code),
        Some(ErrorCode::PathOutOfBounds)
    ));

    let _ = fs::remove_dir_all(&root);
    Ok(())
}

#[cfg(unix)]
#[test]
fn rejects_dangling_symlink_escape_while_allowing_internal_symlink() -> Result<(), AppError> {
    use std::os::unix::fs::symlink;

    let root = temp_test_dir("dangling_symlink");
    let outside = temp_test_dir("dangling_outside");
    let outside_file = outside.join("secret.txt");
    let outside_dir = outside.join("nested_dir");

    let _ = fs::create_dir_all(root.join("sub"));
    let _ = symlink(&outside_file, root.join("escape.txt"));
    let _ = symlink(&outside_dir, root.join("escape_dir"));
    let _ = symlink(root.join("sub"), root.join("inside_link"));

    let root_str = root.to_string_lossy();
    let err_direct = write_file(&root_str, "escape.txt", "blocked").err();
    assert_eq!(err_direct.map(|e| e.code), Some(ErrorCode::PathOutOfBounds));
    let err_child = write_file(&root_str, "escape_dir/child.txt", "blocked").err();
    assert_eq!(err_child.map(|e| e.code), Some(ErrorCode::PathOutOfBounds));
    assert!(!outside_file.exists());
    assert!(!outside_dir.exists());

    write_file(&root_str, "inside_link/ok.txt", "safe")?;
    assert_eq!(
        fs::read_to_string(root.join("sub/ok.txt")).unwrap_or_default(),
        "safe"
    );

    let _ = fs::remove_dir_all(&root);
    let _ = fs::remove_dir_all(&outside);
    Ok(())
}

#[test]
fn reads_large_file_chunks_head_mid_tail_and_utf8_boundaries() -> Result<(), AppError> {
    let root = temp_test_dir("chunks");
    let root_str = root.to_string_lossy();

    let payload = "alpha-中文字界线-omega-".repeat(2500);
    write_file(&root_str, "logs/app.log", &payload)?;
    let total = u64::try_from(payload.len()).unwrap_or(0);

    let head = read_file_chunk(&root_str, "logs/app.log", Some(0), Some(16_384), false)?;
    assert_eq!(head.start_offset, 0);
    assert!(head.end_offset <= 16_384);
    assert!(!head.has_prev);
    assert!(head.has_next);
    assert_eq!(head.byte_size, total);
    assert!(head.content.starts_with("alpha-"));

    // Start at an unaligned offset right inside a multi-byte UTF-8 sequence
    let mid = read_file_chunk(&root_str, "logs/app.log", Some(7), Some(16_384), false)?;
    assert!(mid.has_prev);
    assert!(mid.has_next);
    assert!(mid.start_offset >= 7 && mid.start_offset <= 10);

    let tail = read_file_chunk(&root_str, "logs/app.log", None, Some(16_384), true)?;
    assert!(tail.has_prev);
    assert!(!tail.has_next);
    assert_eq!(tail.end_offset, total);
    assert!(tail.content.ends_with("-omega-"));

    let err_escape = read_file_chunk(&root_str, "../etc/passwd", Some(0), None, false).err();
    assert_eq!(err_escape.map(|e| e.code), Some(ErrorCode::PathOutOfBounds));

    let (canon_root, resolved_cur) = resolve_safe_path(&root_str, ".", true)?;
    assert_eq!(canon_root, resolved_cur);
    let (_, resolved_dot_bs) = resolve_safe_path(&root_str, ".\\logs/app.log", true)?;
    assert_eq!(resolved_dot_bs, canon_root.join("logs/app.log"));
    let lead_bs_err = resolve_safe_path(&root_str, "\\logs\\app.log", false).err();
    assert_eq!(
        lead_bs_err.map(|e| e.code),
        Some(ErrorCode::PathOutOfBounds)
    );

    let _ = fs::remove_dir_all(&root);
    Ok(())
}

#[test]
fn rename_entry_rejects_existing_distinct_target() -> Result<(), AppError> {
    let root = temp_test_dir("rename_distinct");
    let root_str = root.to_string_lossy().to_string();
    write_file(&root_str, "a.txt", "a")?;
    write_file(&root_str, "b.txt", "b")?;
    let err = rename_entry(&root_str, "a.txt", "b.txt").err();
    assert_eq!(err.map(|e| e.code), Some(ErrorCode::FsError));
    let _ = fs::remove_dir_all(&root);
    Ok(())
}
