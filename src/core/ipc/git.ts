import type {
  GitBranchOverview,
  GitCommitResult,
  GitDiffResult,
  GitDiffScope,
  GitHunkAction,
  GitLogEntry,
  GitStashAction,
  GitStashItem,
  GitStatusSnapshot,
  GitSyncAction,
  GitSyncResult,
  GitWorktreeCreateRequest,
  GitWorktreeCreateResult,
  TurnCheckpoint,
  TurnCheckpointCreateResult,
  TurnCheckpointPreview,
} from '@/core/contracts/generated';
import { invokeCommand } from './client';

export async function gitStatus(projectRoot: string): Promise<GitStatusSnapshot> {
  return invokeCommand<GitStatusSnapshot>('git_status', { projectRoot });
}

export async function gitDiffFile(
  projectRoot: string,
  relPath: string,
  scope: GitDiffScope = 'head',
): Promise<GitDiffResult> {
  return invokeCommand<GitDiffResult>('git_diff_file', { projectRoot, relPath, scope });
}

export async function gitDiscardFile(projectRoot: string, relPath: string): Promise<void> {
  await invokeCommand<void>('git_discard_file', { projectRoot, relPath });
}

export async function gitStageFiles(projectRoot: string, relPaths: string[]): Promise<void> {
  await invokeCommand<void>('git_stage_files', { projectRoot, relPaths });
}

export async function gitUnstageFiles(projectRoot: string, relPaths: string[]): Promise<void> {
  await invokeCommand<void>('git_unstage_files', { projectRoot, relPaths });
}

export async function gitApplyHunk(
  projectRoot: string,
  relPath: string,
  patch: string,
  action: GitHunkAction,
): Promise<void> {
  await invokeCommand<void>('git_apply_hunk', { projectRoot, relPath, patch, action });
}

export async function gitCommit(
  projectRoot: string,
  message: string,
  amend: boolean,
): Promise<GitCommitResult> {
  return invokeCommand<GitCommitResult>('git_commit', { projectRoot, message, amend });
}

export async function gitSync(projectRoot: string, action: GitSyncAction): Promise<GitSyncResult> {
  return invokeCommand<GitSyncResult>('git_sync', { projectRoot, action });
}

export async function gitBranches(projectRoot: string): Promise<GitBranchOverview> {
  return invokeCommand<GitBranchOverview>('git_branches', { projectRoot });
}

export async function gitCheckout(
  projectRoot: string,
  branch: string,
  create: boolean,
): Promise<void> {
  await invokeCommand<void>('git_checkout', { projectRoot, branch, create });
}

export async function gitStashList(projectRoot: string): Promise<GitStashItem[]> {
  return invokeCommand<GitStashItem[]>('git_stash_list', { projectRoot });
}

export async function gitStashAction(
  projectRoot: string,
  action: GitStashAction,
  reference: string | null,
  message: string | null,
  includeUntracked: boolean,
): Promise<string> {
  return invokeCommand<string>('git_stash_action', {
    projectRoot,
    action,
    reference,
    message,
    includeUntracked,
  });
}

export async function gitLog(projectRoot: string, limit = 25): Promise<GitLogEntry[]> {
  return invokeCommand<GitLogEntry[]>('git_log', { projectRoot, limit });
}

export async function gitCommitDiff(
  projectRoot: string,
  commitHash: string,
  relPath: string,
): Promise<GitDiffResult> {
  return invokeCommand<GitDiffResult>('git_commit_diff', { projectRoot, commitHash, relPath });
}

export async function gitCheckpointCreate(
  projectRoot: string,
  paneId: string,
): Promise<TurnCheckpointCreateResult> {
  return invokeCommand<TurnCheckpointCreateResult>('git_checkpoint_create', {
    projectRoot,
    paneId,
  });
}

export async function gitCheckpointList(projectRoot: string): Promise<TurnCheckpoint[]> {
  return invokeCommand<TurnCheckpoint[]>('git_checkpoint_list', { projectRoot });
}

export async function gitCheckpointPreview(
  projectRoot: string,
  checkpointId: string,
): Promise<TurnCheckpointPreview> {
  return invokeCommand<TurnCheckpointPreview>('git_checkpoint_preview', {
    projectRoot,
    checkpointId,
  });
}

export async function gitCheckpointRestore(
  projectRoot: string,
  checkpointId: string,
): Promise<TurnCheckpointPreview> {
  return invokeCommand<TurnCheckpointPreview>('git_checkpoint_restore', {
    projectRoot,
    checkpointId,
  });
}

export async function gitWorktreeCreate(
  req: GitWorktreeCreateRequest,
): Promise<GitWorktreeCreateResult> {
  return invokeCommand<GitWorktreeCreateResult>('git_worktree_create', { req });
}

export async function gitWorktreeRemove(
  projectRoot: string,
  worktreePath: string,
  force = false,
): Promise<void> {
  await invokeCommand<void>('git_worktree_remove', {
    projectRoot,
    worktreePath,
    force,
  });
}
