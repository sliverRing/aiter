import { beforeEach, describe, expect, it, vi } from 'vitest';

const ipcMocks = vi.hoisted(() => ({
  fsSearchContent: vi.fn(),
  fsReplaceContent: vi.fn(),
}));

vi.mock('@/core/ipc', () => ({
  fsSearchContent: ipcMocks.fsSearchContent,
  fsReplaceContent: ipcMocks.fsReplaceContent,
  normalizeIpcError: vi.fn((err: unknown) => ({
    code: 'FS_ERROR',
    message: String(err),
    params: [],
  })),
}));

import { useSearchStore } from './store';

describe('useSearchStore', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useSearchStore.getState().reset('/repo/aiter');
  });

  it('tracks search options, runs searches with glob normalization, and discards stale responses', async () => {
    let resolveFirst!: (val: {
      groups: [];
      totalMatches: number;
      totalFiles: number;
      truncated: boolean;
      skippedLargeFiles: number;
    }) => void;
    const firstPromise = new Promise<{
      groups: [];
      totalMatches: number;
      totalFiles: number;
      truncated: boolean;
      skippedLargeFiles: number;
    }>((res) => {
      resolveFirst = res;
    });

    ipcMocks.fsSearchContent.mockReturnValueOnce(firstPromise).mockResolvedValueOnce({
      groups: [
        {
          relPath: 'src/app.ts',
          matches: [{ lineNumber: 4, column: 7, matchLength: 4, lineText: 'const demo = 1;' }],
        },
      ],
      totalMatches: 1,
      totalFiles: 1,
      truncated: false,
      skippedLargeFiles: 0,
    });

    const store = useSearchStore.getState();
    store.setQuery('demo');
    store.toggleOption('caseSensitive');
    store.setIncludeGlob(' *.ts ');

    const p1 = store.runSearch('/repo/aiter');
    const p2 = useSearchStore.getState().runSearch('/repo/aiter');
    await p2;

    resolveFirst({
      groups: [],
      totalMatches: 99,
      totalFiles: 99,
      truncated: true,
      skippedLargeFiles: 0,
    });
    await p1;

    expect(ipcMocks.fsSearchContent).toHaveBeenLastCalledWith('/repo/aiter', {
      query: 'demo',
      isRegex: false,
      caseSensitive: true,
      wholeWord: false,
      includeGlob: '*.ts',
      excludeGlob: null,
      maxMatches: 500,
    });
    expect(useSearchStore.getState().result?.totalMatches).toBe(1);
    expect(useSearchStore.getState().loading).toBe(false);
  });

  it('calls dry-run previewReplace and applyReplace with scoped relPaths', async () => {
    ipcMocks.fsReplaceContent
      .mockResolvedValueOnce({
        files: [{ relPath: 'src/app.ts', replacements: 2 }],
        totalReplacements: 2,
        totalFiles: 1,
        dryRun: true,
      })
      .mockResolvedValueOnce({
        files: [{ relPath: 'src/app.ts', replacements: 2 }],
        totalReplacements: 2,
        totalFiles: 1,
        dryRun: false,
      });

    const store = useSearchStore.getState();
    store.setQuery('oldName');
    store.setReplacement('newName');
    store.toggleOption('wholeWord');

    const preview = await store.previewReplace('/repo/aiter', ['src/app.ts']);
    expect(preview?.totalReplacements).toBe(2);
    expect(ipcMocks.fsReplaceContent).toHaveBeenNthCalledWith(1, '/repo/aiter', {
      query: 'oldName',
      replacement: 'newName',
      isRegex: false,
      caseSensitive: false,
      wholeWord: true,
      includeGlob: null,
      excludeGlob: null,
      relPaths: ['src/app.ts'],
      dryRun: true,
    });

    const applied = await store.applyReplace('/repo/aiter', ['src/app.ts']);
    expect(applied?.dryRun).toBe(false);
    expect(ipcMocks.fsReplaceContent).toHaveBeenNthCalledWith(2, '/repo/aiter', {
      query: 'oldName',
      replacement: 'newName',
      isRegex: false,
      caseSensitive: false,
      wholeWord: true,
      includeGlob: null,
      excludeGlob: null,
      relPaths: ['src/app.ts'],
      dryRun: false,
    });
  });
});
