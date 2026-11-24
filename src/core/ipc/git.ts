import type { GitDiffResult, GitStatusSnapshot } from '@/core/contracts/generated';
import { invokeCommand } from './client';

export async function gitStatus(projectRoot: string): Promise<GitStatusSnapshot> {
  return invokeCommand<GitStatusSnapshot>('git_status', { projectRoot });
}

export async function gitDiffFile(projectRoot: string, relPath: string): Promise<GitDiffResult> {
  return invokeCommand<GitDiffResult>('git_diff_file', { projectRoot, relPath });
}

export async function gitDiscardFile(projectRoot: string, relPath: string): Promise<void> {
  await invokeCommand<void>('git_discard_file', { projectRoot, relPath });
}
