import type {
  FileReadResult,
  GitDiffResult,
  GitDiffScope,
  PeekViewMode,
} from '@/core/contracts/generated';
import { fsReadFile, gitDiffFile } from '@/core/ipc';
import { isBinaryImagePath } from './previewHelpers';

export interface LoadedPeekPayload {
  fileData: FileReadResult | null;
  diffData: GitDiffResult | null;
  content: string;
}

export async function loadPeekPayload(
  projectRoot: string,
  relPath: string,
  mode: PeekViewMode,
  diffScope: GitDiffScope = 'head',
): Promise<LoadedPeekPayload> {
  if (mode === 'diff') {
    const diffData = await gitDiffFile(projectRoot, relPath, diffScope);
    return {
      fileData: null,
      diffData,
      content: diffData.modifiedContent,
    };
  }
  if (mode === 'preview' && isBinaryImagePath(relPath)) {
    return {
      fileData: null,
      diffData: null,
      content: '',
    };
  }
  const fileData = await fsReadFile(projectRoot, relPath);
  return {
    fileData,
    diffData: null,
    content: fileData.content,
  };
}
