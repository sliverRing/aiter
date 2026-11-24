import type { GitFileStatus } from '@/core/contracts/generated';
import type { NoParamMessageKey } from '@/core/i18n';

const GIT_STATUS_PRIORITY: Record<GitFileStatus, number> = {
  conflicted: 6,
  deleted: 5,
  modified: 4,
  added: 3,
  renamed: 2,
  untracked: 1,
};

export const GIT_STATUS_BADGE: Record<GitFileStatus, string> = {
  modified: 'M',
  added: 'A',
  deleted: 'D',
  renamed: 'R',
  untracked: 'U',
  conflicted: '!',
};

export const GIT_STATUS_LABEL_KEY: Record<GitFileStatus, NoParamMessageKey> = {
  modified: 'sidebar.gitStatus.modified',
  added: 'sidebar.gitStatus.added',
  deleted: 'sidebar.gitStatus.deleted',
  renamed: 'sidebar.gitStatus.renamed',
  untracked: 'sidebar.gitStatus.untracked',
  conflicted: 'sidebar.gitStatus.conflicted',
};

export function gitStatusToneClass(status: GitFileStatus): string {
  if (status === 'added' || status === 'untracked') return 'text-status-added';
  if (status === 'deleted' || status === 'conflicted') return 'text-status-deleted';
  if (status === 'modified' || status === 'renamed') return 'text-status-modified';
  return 'text-accent-alt';
}

export function collectAncestorPaths(relPath: string): string[] {
  const parts = relPath.split('/').filter(Boolean);
  const ancestors: string[] = [];
  for (let i = 1; i < parts.length; i += 1) {
    ancestors.push(parts.slice(0, i).join('/'));
  }
  return ancestors;
}

export function collectAffectedParentDirs(paths: readonly string[]): string[] {
  const dirs = new Set<string>();
  for (const relPath of paths) {
    const clean = relPath.replace(/^\/+/, '');
    const slashIdx = clean.lastIndexOf('/');
    dirs.add(slashIdx === -1 ? '' : clean.slice(0, slashIdx));
  }
  return Array.from(dirs);
}

export function computeDirGitStatusMap(
  entries: Readonly<Record<string, GitFileStatus>>,
): Record<string, GitFileStatus> {
  const dirStatuses: Record<string, GitFileStatus> = {};
  for (const [relPath, status] of Object.entries(entries)) {
    const priority = GIT_STATUS_PRIORITY[status];
    for (const ancestor of collectAncestorPaths(relPath)) {
      const existing = dirStatuses[ancestor];
      if (!existing || priority > GIT_STATUS_PRIORITY[existing]) {
        dirStatuses[ancestor] = status;
      }
    }
  }
  return dirStatuses;
}

export interface SortedGitChangeItem {
  relPath: string;
  fileName: string;
  dirPath: string;
  status: GitFileStatus;
  pulsing: boolean;
}

export function buildSortedGitChanges(
  entries: Readonly<Record<string, GitFileStatus>>,
  pulseMap: Readonly<Record<string, number>>,
  now: number,
  filterQuery: string,
): SortedGitChangeItem[] {
  const q = filterQuery.trim().toLowerCase();
  const list: SortedGitChangeItem[] = [];
  for (const [relPath, status] of Object.entries(entries)) {
    if (q && !relPath.toLowerCase().includes(q)) continue;
    const slashIdx = relPath.lastIndexOf('/');
    const fileName = slashIdx === -1 ? relPath : relPath.slice(slashIdx + 1);
    const dirPath = slashIdx === -1 ? '' : relPath.slice(0, slashIdx);
    const pulsing = (pulseMap[relPath] ?? 0) > now;
    list.push({ relPath, fileName, dirPath, status, pulsing });
  }
  list.sort((a, b) => {
    if (a.pulsing !== b.pulsing) return a.pulsing ? -1 : 1;
    return a.relPath.localeCompare(b.relPath);
  });
  return list;
}
