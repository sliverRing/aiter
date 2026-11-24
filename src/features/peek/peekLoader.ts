import type { FileReadResult, GitDiffResult, PeekViewMode } from '@/core/contracts/generated';
import { fsReadFile, gitDiffFile } from '@/core/ipc';

export interface LoadedPeekPayload {
  fileData: FileReadResult | null;
  diffData: GitDiffResult | null;
  content: string;
}

export async function loadPeekPayload(
  projectRoot: string,
  relPath: string,
  mode: PeekViewMode,
): Promise<LoadedPeekPayload> {
  if (mode === 'diff') {
    const diffData = await gitDiffFile(projectRoot, relPath);
    return {
      fileData: null,
      diffData,
      content: diffData.modifiedContent,
    };
  }
  const fileData = await fsReadFile(projectRoot, relPath);
  return {
    fileData,
    diffData: null,
    content: fileData.content,
  };
}
