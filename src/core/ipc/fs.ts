import type {
  DirEntryNode,
  FileReadResult,
  FsEntryKind,
  FuzzyFileMatch,
} from '@/core/contracts/generated';
import { invokeCommand } from './client';

export async function fsReadDir(
  projectRoot: string,
  relDir: string,
  showIgnored = false,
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

export async function fsWriteFile(
  projectRoot: string,
  relPath: string,
  content: string,
): Promise<void> {
  await invokeCommand<void>('fs_write_file', { projectRoot, relPath, content });
}
