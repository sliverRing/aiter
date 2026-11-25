import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const ipcMocks = vi.hoisted(() => ({
  fsCreateEntry: vi.fn(),
  fsReadDir: vi.fn(),
  fsRenameEntry: vi.fn(),
  fsRevealInOs: vi.fn(),
  fsTrashEntry: vi.fn(),
  gitStatus: vi.fn(),
}));

vi.mock('@/core/ipc', () => ({
  fsCreateEntry: ipcMocks.fsCreateEntry,
  fsReadDir: ipcMocks.fsReadDir,
  fsRenameEntry: ipcMocks.fsRenameEntry,
  fsRevealInOs: ipcMocks.fsRevealInOs,
  fsTrashEntry: ipcMocks.fsTrashEntry,
  gitStatus: ipcMocks.gitStatus,
}));

import type { DirEntryNode } from '@/core/contracts/generated';
import { flattenTreeRows, useTreeStore } from './store';

const ROOT_NODES: DirEntryNode[] = [
  { name: 'src', relPath: 'src', isDir: true, isIgnored: false },
  { name: 'README.md', relPath: 'README.md', isDir: false, isIgnored: false },
];

const SRC_NODES: DirEntryNode[] = [
  { name: 'App.tsx', relPath: 'src/App.tsx', isDir: false, isIgnored: false },
];

describe('useTreeStore and flattenTreeRows', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    ipcMocks.fsReadDir.mockResolvedValue([]);
    ipcMocks.gitStatus.mockResolvedValue({
      isRepo: false,
      branch: null,
      entries: {},
      stagedEntries: {},
      unstagedEntries: {},
      ahead: 0,
      behind: 0,
      upstream: null,
    });
    useTreeStore.setState({
      projectRoot: '/repo/aiter',
      activeView: 'tree',
      childrenByDir: { '': ROOT_NODES },
      expandedDirs: {},
      showIgnored: true,
      filterQuery: '',
      selectedPath: null,
      inlineAction: null,
      isGitRepo: false,
      gitBranch: null,
      gitEntries: {},
      gitStagedEntries: {},
      gitUnstagedEntries: {},
      gitAhead: 0,
      gitBehind: 0,
      gitUpstream: null,
      recentPulseByPath: {},
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('flattens collapsed, expanded, and filtered tree rows cleanly', () => {
    const map = { '': ROOT_NODES, src: SRC_NODES };
    expect(flattenTreeRows(map, {}, '').map((r) => r.node.relPath)).toEqual(['src', 'README.md']);
    expect(flattenTreeRows(map, { src: true }, '').map((r) => [r.node.relPath, r.depth])).toEqual([
      ['src', 0],
      ['src/App.tsx', 1],
      ['README.md', 0],
    ]);
    expect(flattenTreeRows(map, {}, 'app').map((r) => r.node.relPath)).toEqual(['src/App.tsx']);
  });

  it('tracks git snapshots and 30s fs-changed pulse with ancestor markers', async () => {
    useTreeStore.getState().applyGitStatusSnapshot({
      isRepo: true,
      branch: 'main',
      entries: { 'src/App.tsx': 'modified' },
      stagedEntries: { 'src/App.tsx': 'modified' },
      unstagedEntries: { 'README.md': 'modified' },
      ahead: 2,
      behind: 1,
      upstream: 'origin/main',
    });
    expect(useTreeStore.getState().isGitRepo).toBe(true);
    expect(useTreeStore.getState().gitBranch).toBe('main');
    expect(useTreeStore.getState().gitStagedEntries).toEqual({ 'src/App.tsx': 'modified' });
    expect(useTreeStore.getState().gitUnstagedEntries).toEqual({ 'README.md': 'modified' });
    expect(useTreeStore.getState().gitAhead).toBe(2);
    expect(useTreeStore.getState().gitBehind).toBe(1);
    expect(useTreeStore.getState().gitUpstream).toBe('origin/main');
    useTreeStore.getState().setActiveView('changes');
    expect(useTreeStore.getState().activeView).toBe('changes');

    useTreeStore.getState().applyFsChanged({
      projectRoot: '/repo/aiter/',
      modified: ['src/App.tsx'],
      created: [],
      removed: [],
    });
    expect(useTreeStore.getState().recentPulseByPath['src/App.tsx']).toBeDefined();
    expect(useTreeStore.getState().recentPulseByPath.src).toBeDefined();

    vi.advanceTimersByTime(31_000);
    expect(useTreeStore.getState().recentPulseByPath).toEqual({});

    useTreeStore.getState().applyGitStatusSnapshot({
      isRepo: false,
      branch: null,
      entries: {},
      stagedEntries: {},
      unstagedEntries: {},
      ahead: 0,
      behind: 0,
      upstream: null,
    });
    expect(useTreeStore.getState().activeView).toBe('tree');
  });

  it('lazy-loads directory children on toggleDir when missing', async () => {
    ipcMocks.fsReadDir.mockResolvedValueOnce(SRC_NODES);
    await useTreeStore.getState().toggleDir('src');
    expect(useTreeStore.getState().expandedDirs.src).toBe(true);
    expect(useTreeStore.getState().childrenByDir.src).toEqual(SRC_NODES);
    expect(ipcMocks.fsReadDir).toHaveBeenCalledWith('/repo/aiter', 'src', true);
  });
});
