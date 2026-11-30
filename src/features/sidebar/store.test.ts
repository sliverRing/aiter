import type { GitStatusSnapshot } from '@/core/contracts/generated';
// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';

function snapshot(branch: string | null): GitStatusSnapshot {
  return {
    isRepo: branch !== null,
    branch,
    ahead: 0,
    behind: 0,
    upstream: null,
    entries: {},
    stagedEntries: {},
    unstagedEntries: {},
  };
}

vi.mock('@/core/ipc', () => ({
  fsReadDir: vi.fn(async (_root: string, relDir: string) =>
    relDir === ''
      ? [
          { name: 'src', relPath: 'src', isDir: true, isSymlink: false, sizeBytes: 0 },
          { name: 'docs', relPath: 'docs', isDir: true, isSymlink: false, sizeBytes: 0 },
        ]
      : [
          {
            name: 'index.ts',
            relPath: `${relDir}/index.ts`,
            isDir: false,
            isSymlink: false,
            sizeBytes: 12,
          },
        ],
  ),
  fsCreateEntry: vi.fn(async () => {}),
  fsRenameEntry: vi.fn(async () => {}),
  fsRevealInOs: vi.fn(async () => {}),
  fsTrashEntry: vi.fn(async () => {}),
  gitStatus: vi.fn(async () => snapshot(null)),
}));

import { gitStatus } from '@/core/ipc';
import { useTreeStore } from './store';

it('serializes simultaneous Git refreshes and rereads changes that arrived during the query', async () => {
  const query = vi.mocked(gitStatus);
  query.mockClear();
  let finish = () => {};
  query.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = () => resolve(snapshot('old'));
      }),
  );
  let finishLatest = () => {};
  let notifyLatestStarted = () => {};
  const latestStarted = new Promise<void>((resolve) => {
    notifyLatestStarted = resolve;
  });
  query.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finishLatest = () => resolve(snapshot('new'));
        notifyLatestStarted();
      }),
  );
  useTreeStore.getState().reset();
  useTreeStore.setState({ projectRoot: '/repo/demo', isRemoteMode: false });
  const refresh = useTreeStore.getState().refreshGitStatus;
  const calls = [refresh(), refresh(), refresh()];
  expect(query).toHaveBeenCalledTimes(1);
  finish();
  await latestStarted;
  expect(useTreeStore.getState().gitBranch).toBe('old');
  finishLatest();
  await Promise.all(calls);
  expect(query).toHaveBeenCalledTimes(2);
  expect(useTreeStore.getState().gitBranch).toBe('new');
});

it('ignores a late Git response after a project is closed and reopened', async () => {
  useTreeStore.getState().reset();
  useTreeStore.setState({ projectRoot: '/repo/demo', isRemoteMode: false });
  let finishOldRequest = () => {};
  vi.mocked(gitStatus).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finishOldRequest = () => resolve(snapshot('old'));
      }),
  );
  const previous = useTreeStore.getState().refreshGitStatus();
  useTreeStore.getState().reset();
  vi.mocked(gitStatus).mockResolvedValueOnce(snapshot('reopened'));
  await useTreeStore.getState().initProject('/repo/demo');
  finishOldRequest();
  await previous;
  expect(useTreeStore.getState().gitBranch).toBe('reopened');
});

describe('useTreeStore sidebar view & folder state persistence across app restarts', () => {
  beforeEach(() => {
    window.localStorage.clear();
    useTreeStore.getState().reset();
  });

  it('restores activeView (e.g. database) and expanded directories after process restart even in non-git folders', async () => {
    await useTreeStore.getState().initProject('/repo/demo');
    useTreeStore.getState().setActiveView('database');
    await useTreeStore.getState().toggleDir('docs');

    expect(useTreeStore.getState().activeView).toBe('database');
    expect(useTreeStore.getState().expandedDirs.docs).toBe(true);

    // Simulate cold process restart: store resets in memory, then re-initializes the project
    useTreeStore.getState().reset();
    expect(useTreeStore.getState().activeView).toBe('tree');

    await useTreeStore.getState().initProject('/repo/demo');
    // Even after gitStatus reports isRepo: false, 'database' view and expanded 'docs' stay intact
    await Promise.resolve();
    expect(useTreeStore.getState().activeView).toBe('database');
    expect(useTreeStore.getState().expandedDirs.docs).toBe(true);
    expect(useTreeStore.getState().childrenByDir.docs).toHaveLength(1);
  });
});
