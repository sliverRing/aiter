import type {
  ContentReplaceRequest,
  ContentReplaceResult,
  ContentSearchRequest,
  ContentSearchResult,
  DirEntryNode,
  FileChunkReadResult,
  FileReadResult,
  FormatFileResult,
  FsEntryKind,
  FuzzyFileMatch,
  ImagePreviewResult,
  MediaPreviewResult,
} from '@/core/contracts/generated';
import { invokeCommand } from './client';

export async function fsReadDir(
  projectRoot: string,
  relDir: string,
  showIgnored = true,
): Promise<DirEntryNode[]> {
  return invokeCommand<DirEntryNode[]>('fs_read_dir', {
    projectRoot,
    relDir,
    showIgnored,
  });
}

export async function fsFuzzySearch(
  projectRoot: string,
  query: string,
  limit = 40,
): Promise<FuzzyFileMatch[]> {
  return invokeCommand<FuzzyFileMatch[]>('fs_fuzzy_search', {
    projectRoot,
    query,
    limit,
  });
}

export async function fsCreateEntry(
  projectRoot: string,
  relPath: string,
  kind: FsEntryKind,
): Promise<void> {
  await invokeCommand<void>('fs_create_entry', { projectRoot, relPath, kind });
}

export async function fsRenameEntry(
  projectRoot: string,
  oldRelPath: string,
  newRelPath: string,
): Promise<void> {
  await invokeCommand<void>('fs_rename_entry', {
    projectRoot,
    oldRelPath,
    newRelPath,
  });
}

export async function fsTrashEntry(projectRoot: string, relPath: string): Promise<void> {
  await invokeCommand<void>('fs_trash_entry', { projectRoot, relPath });
}

export async function fsRevealInOs(projectRoot: string, relPath: string): Promise<void> {
  await invokeCommand<void>('fs_reveal_in_os', { projectRoot, relPath });
}

export async function fsReadFile(projectRoot: string, relPath: string): Promise<FileReadResult> {
  return invokeCommand<FileReadResult>('fs_read_file', { projectRoot, relPath });
}

export async function fsReadFileChunk(
  projectRoot: string,
  relPath: string,
  opts?: { offset?: number; maxBytes?: number; fromEnd?: boolean },
): Promise<FileChunkReadResult> {
  return invokeCommand<FileChunkReadResult>('fs_read_file_chunk', {
    projectRoot,
    relPath,
    offset: opts?.offset ?? null,
    maxBytes: opts?.maxBytes ?? null,
    fromEnd: opts?.fromEnd ?? false,
  });
}

export async function fsWriteFile(
  projectRoot: string,
  relPath: string,
  content: string,
): Promise<void> {
  await invokeCommand<void>('fs_write_file', { projectRoot, relPath, content });
}

export async function fsSearchContent(
  projectRoot: string,
  req: ContentSearchRequest,
): Promise<ContentSearchResult> {
  return invokeCommand<ContentSearchResult>('fs_search_content', { projectRoot, req });
}

export async function fsReplaceContent(
  projectRoot: string,
  req: ContentReplaceRequest,
): Promise<ContentReplaceResult> {
  return invokeCommand<ContentReplaceResult>('fs_replace_content', { projectRoot, req });
}

export async function fsReadImagePreview(
  projectRoot: string,
  relPath: string,
): Promise<ImagePreviewResult> {
  return invokeCommand<ImagePreviewResult>('fs_read_image_preview', { projectRoot, relPath });
}

export async function fsReadExternalFile(absPath: string): Promise<FileReadResult> {
  return invokeCommand<FileReadResult>('fs_read_external_file', { absPath });
}

export async function fsReadExternalFileChunk(
  absPath: string,
  opts?: { offset?: number; maxBytes?: number; fromEnd?: boolean },
): Promise<FileChunkReadResult> {
  return invokeCommand<FileChunkReadResult>('fs_read_external_file_chunk', {
    absPath,
    offset: opts?.offset ?? null,
    maxBytes: opts?.maxBytes ?? null,
    fromEnd: opts?.fromEnd ?? false,
  });
}

export async function fsReadExternalImagePreview(absPath: string): Promise<ImagePreviewResult> {
  return invokeCommand<ImagePreviewResult>('fs_read_external_image_preview', { absPath });
}

export async function fsPrepareMediaPreview(
  projectRoot: string,
  relPath: string,
): Promise<MediaPreviewResult> {
  return invokeCommand<MediaPreviewResult>('fs_prepare_media_preview', { projectRoot, relPath });
}

export async function fsOpenInOs(projectRoot: string, relPath: string): Promise<void> {
  await invokeCommand<void>('fs_open_in_os', { projectRoot, relPath });
}

export async function fsFormatFile(
  projectRoot: string,
  relPath: string,
  content: string,
): Promise<FormatFileResult> {
  return invokeCommand<FormatFileResult>('fs_format_file', { projectRoot, relPath, content });
}
