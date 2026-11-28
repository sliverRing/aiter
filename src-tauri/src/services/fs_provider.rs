use std::path::PathBuf;

use crate::contracts::{
    ContentReplaceRequest, ContentReplaceResult, ContentSearchRequest, ContentSearchResult,
    DirEntryNode, FileChunkReadResult, FileReadResult, FsEntryKind, FuzzyFileMatch,
    ImagePreviewResult,
};
use crate::error::AppError;
use crate::services::{fs_format, fs_search, fs_service};

pub trait WorkspaceFsProvider: Send + Sync {
    fn root(&self) -> &str;

    fn is_remote(&self) -> bool {
        false
    }

    fn read_dir(&self, rel_dir: &str, show_ignored: bool) -> Result<Vec<DirEntryNode>, AppError>;

    fn fuzzy_search(&self, query: &str, limit: u32) -> Result<Vec<FuzzyFileMatch>, AppError>;

    fn create_entry(&self, rel_path: &str, kind: FsEntryKind) -> Result<(), AppError>;

    fn rename_entry(&self, old_rel_path: &str, new_rel_path: &str) -> Result<(), AppError>;

    fn trash_entry(&self, rel_path: &str) -> Result<(), AppError>;

    fn read_file(&self, rel_path: &str) -> Result<FileReadResult, AppError>;

    fn read_file_chunk(
        &self,
        rel_path: &str,
        offset: Option<u64>,
        max_bytes: Option<u32>,
        from_end: bool,
    ) -> Result<FileChunkReadResult, AppError>;

    fn write_file(&self, rel_path: &str, content: &str) -> Result<(), AppError>;

    fn search_content(&self, req: &ContentSearchRequest) -> Result<ContentSearchResult, AppError>;

    fn replace_content(
        &self,
        req: &ContentReplaceRequest,
    ) -> Result<ContentReplaceResult, AppError>;

    fn read_image_preview(&self, rel_path: &str) -> Result<ImagePreviewResult, AppError>;

    fn resolve_local_path(&self, rel_path: &str, must_exist: bool) -> Result<PathBuf, AppError>;
}

#[derive(Debug, Clone)]
pub struct LocalFsProvider {
    root: String,
    block_sensitive_writes: bool,
}

impl LocalFsProvider {
    #[must_use]
    pub fn new(root: impl Into<String>) -> Self {
        Self {
            root: root.into(),
            block_sensitive_writes: false,
        }
    }

    #[must_use]
    pub fn new_scratch(root: impl Into<String>) -> Self {
        Self {
            root: root.into(),
            block_sensitive_writes: true,
        }
    }

    fn check_write_target(&self, rel_path: &str) -> Result<(), AppError> {
        if !self.block_sensitive_writes {
            return Ok(());
        }
        let (_, target) = fs_service::resolve_safe_path(&self.root, rel_path, false)?;
        if fs_service::is_sensitive_host_path(&target) {
            return Err(AppError::new(
                crate::error::ErrorCode::PathOutOfBounds,
                "Scratch workspace is not permitted to modify sensitive configuration files",
            ));
        }
        Ok(())
    }
}

impl WorkspaceFsProvider for LocalFsProvider {
    fn root(&self) -> &str {
        &self.root
    }

    fn read_dir(&self, rel_dir: &str, show_ignored: bool) -> Result<Vec<DirEntryNode>, AppError> {
        fs_service::read_dir(&self.root, rel_dir, show_ignored)
    }

    fn fuzzy_search(&self, query: &str, limit: u32) -> Result<Vec<FuzzyFileMatch>, AppError> {
        fs_service::fuzzy_search(&self.root, query, limit)
    }

    fn create_entry(&self, rel_path: &str, kind: FsEntryKind) -> Result<(), AppError> {
        self.check_write_target(rel_path)?;
        fs_service::create_entry(&self.root, rel_path, kind)
    }

    fn rename_entry(&self, old_rel_path: &str, new_rel_path: &str) -> Result<(), AppError> {
        self.check_write_target(old_rel_path)?;
        self.check_write_target(new_rel_path)?;
        fs_service::rename_entry(&self.root, old_rel_path, new_rel_path)
    }

    fn trash_entry(&self, rel_path: &str) -> Result<(), AppError> {
        self.check_write_target(rel_path)?;
        fs_service::trash_entry(&self.root, rel_path)
    }

    fn read_file(&self, rel_path: &str) -> Result<FileReadResult, AppError> {
        fs_service::read_file(&self.root, rel_path)
    }

    fn read_file_chunk(
        &self,
        rel_path: &str,
        offset: Option<u64>,
        max_bytes: Option<u32>,
        from_end: bool,
    ) -> Result<FileChunkReadResult, AppError> {
        fs_service::read_file_chunk(&self.root, rel_path, offset, max_bytes, from_end)
    }

    fn write_file(&self, rel_path: &str, content: &str) -> Result<(), AppError> {
        self.check_write_target(rel_path)?;
        fs_service::write_file(&self.root, rel_path, content)
    }

    fn search_content(&self, req: &ContentSearchRequest) -> Result<ContentSearchResult, AppError> {
        fs_search::search_content(&self.root, req)
    }

    fn replace_content(
        &self,
        req: &ContentReplaceRequest,
    ) -> Result<ContentReplaceResult, AppError> {
        if self.block_sensitive_writes {
            return Err(AppError::new(
                crate::error::ErrorCode::PathOutOfBounds,
                "Batch replace is disabled in Scratch workspace",
            ));
        }
        fs_search::replace_content(&self.root, req)
    }

    fn read_image_preview(&self, rel_path: &str) -> Result<ImagePreviewResult, AppError> {
        fs_format::read_image_preview(&self.root, rel_path)
    }

    fn resolve_local_path(&self, rel_path: &str, must_exist: bool) -> Result<PathBuf, AppError> {
        let (_, target) = fs_service::resolve_safe_path(&self.root, rel_path, must_exist)?;
        Ok(target)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn local_fs_provider_delegates_crud_and_blocks_traversal() {
        let dir =
            std::env::temp_dir().join(format!("aiter_fs_provider_test_{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        let _ = fs::create_dir_all(&dir);
        let root_str = dir.to_string_lossy().to_string();
        let provider: Box<dyn WorkspaceFsProvider> = Box::new(LocalFsProvider::new(root_str));

        assert!(provider.create_entry("notes", FsEntryKind::Dir).is_ok());
        assert!(provider.write_file("notes/todo.txt", "hello aiter").is_ok());

        let read_res = provider.read_file("notes/todo.txt");
        assert!(matches!(read_res, Ok(ref file) if file.content == "hello aiter"));

        let entries = provider.read_dir("notes", false);
        assert!(matches!(entries, Ok(ref list) if list.len() == 1 && list[0].name == "todo.txt"));

        assert!(provider
            .rename_entry("notes/todo.txt", "notes/done.txt")
            .is_ok());
        assert!(fs::metadata(dir.join("notes/done.txt")).is_ok());

        assert!(provider.write_file("../escape.txt", "nope").is_err());
        assert!(provider
            .resolve_local_path("../../etc/passwd", false)
            .is_err());
        let _ = fs::remove_dir_all(&dir);
    }
}
