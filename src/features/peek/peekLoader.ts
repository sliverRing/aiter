import type {
  FileChunkReadResult,
  FileReadResult,
  GitDiffResult,
  GitDiffScope,
  PeekViewMode,
} from '@/core/contracts/generated';
import { fsReadFile, fsReadFileChunk, gitCommitDiff, gitDiffFile } from '@/core/ipc';
import { isBinaryImagePath } from './previewHelpers';
import type { LargeFileChunkState } from './tabHelpers';

export const LARGE_FILE_CHUNK_BYTES = 262_144;

export interface LoadedPeekPayload {
  fileData: FileReadResult | null;
  diffData: GitDiffResult | null;
  chunkState: LargeFileChunkState | null;
  content: string;
}

export function toLargeFileChunkState(
  chunk: FileChunkReadResult,
  tailFollow: boolean,
): LargeFileChunkState {
  return {
    byteSize: chunk.byteSize,
    startOffset: chunk.startOffset,
    endOffset: chunk.endOffset,
    hasPrev: chunk.hasPrev,
    hasNext: chunk.hasNext,
    tailFollow,
  };
}

export async function loadPeekPayload(
  projectRoot: string,
  relPath: string,
  mode: PeekViewMode,
  diffScope: GitDiffScope = 'head',
  commitHash: string | null = null,
): Promise<LoadedPeekPayload> {
  if (mode === 'diff') {
    const diffData = commitHash
      ? await gitCommitDiff(projectRoot, commitHash, relPath)
      : await gitDiffFile(projectRoot, relPath, diffScope);
    return {
      fileData: null,
      diffData,
      chunkState: null,
      content: diffData.modifiedContent,
    };
  }
  if (mode === 'preview' && isBinaryImagePath(relPath)) {
    return {
      fileData: null,
      diffData: null,
      chunkState: null,
      content: '',
    };
  }
  const fileData = await fsReadFile(projectRoot, relPath);
  if (fileData.truncated && !fileData.isBinary) {
    const chunk = await fsReadFileChunk(projectRoot, relPath, {
      offset: 0,
      maxBytes: LARGE_FILE_CHUNK_BYTES,
      fromEnd: false,
    });
    return {
      fileData,
      diffData: null,
      chunkState: toLargeFileChunkState(chunk, false),
      content: chunk.content,
    };
  }
  return {
    fileData,
    diffData: null,
    chunkState: null,
    content: fileData.content,
  };
}
