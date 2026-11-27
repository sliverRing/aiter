// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';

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
  gitStatus: vi.fn(async () => ({
    isRepo: false,
    branch: null,
    ahead: 0,
    behind: 0,
    upstream: null,
    entries: {},
    stagedEntries: {},
    unstagedEntries: {},
  })),
}));

import { useTreeStore } from './store';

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
