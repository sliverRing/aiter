import { beforeEach, describe, expect, it, vi } from 'vitest';

const ipcMocks = vi.hoisted(() => ({
  fsReadFile: vi.fn(),
  fsWriteFile: vi.fn(),
  gitApplyHunk: vi.fn(),
  gitCommitDiff: vi.fn(),
  gitDiffFile: vi.fn(),
  gitDiscardFile: vi.fn(),
  gitStatus: vi.fn(),
  windowDetachPeek: vi.fn(),
  historyHotExitLoad: vi.fn(),
}));

vi.mock('@/core/ipc', () => ({
  getCurrentWindowLabel: () => 'main',
  fsReadFile: ipcMocks.fsReadFile,
  fsWriteFile: ipcMocks.fsWriteFile,
  gitApplyHunk: ipcMocks.gitApplyHunk,
  gitCommitDiff: ipcMocks.gitCommitDiff,
  gitDiffFile: ipcMocks.gitDiffFile,
  gitDiscardFile: ipcMocks.gitDiscardFile,
  gitStatus: ipcMocks.gitStatus,
  windowDetachPeek: ipcMocks.windowDetachPeek,
  historyHotExitLoad: ipcMocks.historyHotExitLoad,
  ptyKill: vi.fn(() => Promise.resolve()),
  ptyWrite: vi.fn(() => Promise.resolve()),
  ptyWriteBatch: vi.fn(() => Promise.resolve()),
  windowNotify: vi.fn(() => Promise.resolve()),
  settingsSave: vi.fn(() => Promise.resolve()),
  openExternalUrl: vi.fn(() => Promise.resolve()),
  fsCreateEntry: vi.fn(() => Promise.resolve()),
  fsReadDir: vi.fn(() => Promise.resolve([])),
  fsRenameEntry: vi.fn(() => Promise.resolve()),
  fsRevealInOs: vi.fn(() => Promise.resolve()),
  fsTrashEntry: vi.fn(() => Promise.resolve()),
  pickProjectFolder: vi.fn(() => Promise.resolve(null)),
  projectGetConfig: vi.fn(),
  projectListRecent: vi.fn(() => Promise.resolve([])),
  projectRemoveRecent: vi.fn(() => Promise.resolve()),
  projectSaveConfig: vi.fn(),
  windowOpenProject: vi.fn(),
  windowRegisterProject: vi.fn(() => Promise.resolve(null)),
  windowSetTitle: vi.fn(() => Promise.resolve()),
  normalizeIpcError: (err: unknown) => ({
    code: 'INTERNAL_ERROR' as const,
    message: err instanceof Error ? err.message : String(err),
    params: [],
  }),
}));

vi.mock('@/core/toast', () => ({
  showToast: vi.fn(),
  useToastStore: {
    getState: () => ({ showToast: vi.fn() }),
  },
}));

vi.mock('@/features/sidebar', () => ({
  useTreeStore: {
    getState: () => ({
      refreshGitStatus: vi.fn(() => Promise.resolve()),
      refreshAllExpanded: vi.fn(() => Promise.resolve()),
    }),
  },
}));

import { useWorkspaceStore } from '@/features/workspace';
import { usePeekStore } from './store';

describe('usePeekStore', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    usePeekStore.getState().reset();
    useWorkspaceStore.setState({ projectRoot: '/repo/aiter', confirmRequest: null });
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
  });

  it('opens file, tracks dirty edits, saves, and toggles pinned mode', async () => {
    ipcMocks.fsReadFile.mockResolvedValueOnce({
      relPath: 'src/a.ts',
      content: 'const x = 1;\n',
      encoding: 'utf-8',
      isBinary: false,
      byteSize: 13,
      truncated: false,
    });

    await usePeekStore.getState().openFile('src/a.ts', { line: 4 });
    expect(usePeekStore.getState().isOpen).toBe(true);
    expect(usePeekStore.getState().targetLine).toBe(4);
    expect(usePeekStore.getState().isDirty).toBe(false);

    usePeekStore.getState().updateDraft('const x = 2;\n');
    expect(usePeekStore.getState().isDirty).toBe(true);

    ipcMocks.fsWriteFile.mockResolvedValueOnce(undefined);
    const saved = await usePeekStore.getState().saveFile();
    expect(saved).toBe(true);
    expect(ipcMocks.fsWriteFile).toHaveBeenCalledWith('/repo/aiter', 'src/a.ts', 'const x = 2;\n');
    expect(usePeekStore.getState().isDirty).toBe(false);
    expect(usePeekStore.getState().savedContent).toBe('const x = 2;\n');

    usePeekStore.getState().togglePinned();
    expect(usePeekStore.getState().presentation).toBe('pinned');
  });

  it('reloads silently when clean and flags disk conflict when dirty', async () => {
    ipcMocks.fsReadFile.mockResolvedValueOnce({
      relPath: 'src/b.ts',
      content: 'v1\n',
      encoding: 'utf-8',
      isBinary: false,
      byteSize: 3,
      truncated: false,
    });
    await usePeekStore.getState().openFile('src/b.ts');

    const loadingTransitions: boolean[] = [];
    const unsub = usePeekStore.subscribe((s) => {
      loadingTransitions.push(s.loading);
    });

    ipcMocks.fsReadFile.mockResolvedValueOnce({
      relPath: 'src/b.ts',
      content: 'v2\n',
      encoding: 'utf-8',
      isBinary: false,
      byteSize: 3,
      truncated: false,
    });
    await usePeekStore.getState().handleFsChanged(['src/b.ts'], []);
    unsub();

    expect(loadingTransitions.every((v) => !v)).toBe(true);
    expect(usePeekStore.getState().draftContent).toBe('v2\n');
    expect(usePeekStore.getState().diskChangedWhileDirty).toBe(false);

    usePeekStore.getState().updateDraft('local unsaved\n');
    await usePeekStore.getState().handleFsChanged(['src/b.ts'], []);
    expect(usePeekStore.getState().diskChangedWhileDirty).toBe(true);
    expect(usePeekStore.getState().draftContent).toBe('local unsaved\n');

    usePeekStore.getState().dismissDiskConflict();
    expect(usePeekStore.getState().diskChangedWhileDirty).toBe(false);
  });

  it('supports multi-tab non-blocking switches, reordering, background FS reload, expanded mode, and Hot Exit restore', async () => {
    ipcMocks.fsReadFile
      .mockResolvedValueOnce({
        relPath: 'src/a.ts',
        content: 'const a = 1;\n',
        encoding: 'utf-8',
        isBinary: false,
        byteSize: 13,
        truncated: false,
      })
      .mockResolvedValueOnce({
        relPath: 'src/b.ts',
        content: 'const b = 1;\n',
        encoding: 'utf-8',
        isBinary: false,
        byteSize: 13,
        truncated: false,
      });

    await usePeekStore.getState().openFile('src/a.ts');
    usePeekStore.getState().updateDraft('const a = 99;\n');
    await usePeekStore.getState().openFile('src/b.ts');

    const state = usePeekStore.getState();
    expect(state.tabs).toHaveLength(2);
    expect(state.relPath).toBe('src/b.ts');
    expect(state.isDirty).toBe(false);

    // Background dirty tab a.ts stays dirty while clean tab b.ts reloads silently
    ipcMocks.fsReadFile.mockResolvedValueOnce({
      relPath: 'src/b.ts',
      content: 'const b = 2;\n',
      encoding: 'utf-8',
      isBinary: false,
      byteSize: 13,
      truncated: false,
    });
    await usePeekStore.getState().handleFsChanged(['src/a.ts', 'src/b.ts'], []);
    expect(usePeekStore.getState().draftContent).toBe('const b = 2;\n');

    const tabAId = usePeekStore.getState().tabs[0]?.id ?? '';
    const tabBId = usePeekStore.getState().tabs[1]?.id ?? '';
    usePeekStore.getState().selectTab(tabAId);
    expect(usePeekStore.getState().draftContent).toBe('const a = 99;\n');
    expect(usePeekStore.getState().diskChangedWhileDirty).toBe(true);

    usePeekStore.getState().reorderTab(tabAId, tabBId);
    expect(usePeekStore.getState().tabs.map((t) => t.relPath)).toEqual(['src/b.ts', 'src/a.ts']);

    // Expanded toggles back to previous compact mode (overlay or pinned)
    usePeekStore.getState().togglePinned();
    expect(usePeekStore.getState().presentation).toBe('pinned');
    usePeekStore.getState().toggleExpanded();
    expect(usePeekStore.getState().presentation).toBe('expanded');
    usePeekStore.getState().collapseExpandedOrClose();
    expect(usePeekStore.getState().presentation).toBe('pinned');
    expect(usePeekStore.getState().isOpen).toBe(true);

    // Closing last tab hides panel cleanly
    usePeekStore.getState().closeTab(tabAId, true);
    expect(usePeekStore.getState().tabs).toHaveLength(1);
    usePeekStore.getState().closeTab(tabBId, true);
    expect(usePeekStore.getState().isOpen).toBe(false);

    // Hot Exit restores dirty buffer and detects external disk divergence
    usePeekStore.getState().reset();
    ipcMocks.historyHotExitLoad.mockResolvedValueOnce({
      activeRelPath: 'src/c.ts',
      presentation: 'expanded',
      isOpen: true,
      tabs: [
        {
          relPath: 'src/c.ts',
          viewMode: 'code',
          draftContent: 'unsaved draft\n',
          savedContent: 'disk v1\n',
          isDirty: true,
          targetLine: 3,
        },
      ],
    });
    ipcMocks.fsReadFile.mockResolvedValueOnce({
      relPath: 'src/c.ts',
      content: 'disk v2\n',
      encoding: 'utf-8',
      isBinary: false,
      byteSize: 8,
      truncated: false,
    });
    await usePeekStore.getState().restoreHotExit('/repo/aiter');
    const restored = usePeekStore.getState();
    expect(restored.isOpen).toBe(true);
    expect(restored.presentation).toBe('expanded');
    expect(restored.draftContent).toBe('unsaved draft\n');
    expect(restored.isDirty).toBe(true);
    expect(restored.diskChangedWhileDirty).toBe(true);
  });

  it('supports scoped diff, hunk actions, and read-only commit diffs excluded from Hot Exit', async () => {
    ipcMocks.gitDiffFile.mockResolvedValueOnce({
      relPath: 'src/d.ts',
      originalContent: 'old\n',
      modifiedContent: 'new\n',
      unifiedPatch: '@@ -1 +1 @@\n-old\n+new\n',
      status: 'modified',
      isBinary: false,
      scope: 'worktree',
    });
    await usePeekStore.getState().openFile('src/d.ts', { mode: 'diff', diffScope: 'worktree' });
    expect(ipcMocks.gitDiffFile).toHaveBeenCalledWith('/repo/aiter', 'src/d.ts', 'worktree');
    expect(usePeekStore.getState().diffScope).toBe('worktree');

    ipcMocks.gitApplyHunk.mockResolvedValueOnce(undefined);
    ipcMocks.gitDiffFile.mockResolvedValueOnce({
      relPath: 'src/d.ts',
      originalContent: 'new\n',
      modifiedContent: 'new\n',
      unifiedPatch: '',
      status: 'modified',
      isBinary: false,
      scope: 'worktree',
    });
    await usePeekStore.getState().applyDiffHunk('patch-body', 'stage');
    expect(ipcMocks.gitApplyHunk).toHaveBeenCalledWith(
      '/repo/aiter',
      'src/d.ts',
      'patch-body',
      'stage',
    );

    ipcMocks.gitCommitDiff.mockResolvedValueOnce({
      relPath: 'src/d.ts',
      originalContent: 'v0\n',
      modifiedContent: 'v1\n',
      unifiedPatch: '@@ -1 +1 @@\n-v0\n+v1\n',
      status: 'modified',
      isBinary: false,
      scope: 'head',
    });
    await usePeekStore.getState().openCommitDiff('deadbeef1234', 'deadbee', 'src/d.ts');
    expect(usePeekStore.getState().tabs).toHaveLength(2);
    expect(usePeekStore.getState().commitShortHash).toBe('deadbee');

    const hotExit = usePeekStore.getState().buildHotExitState();
    expect(hotExit.tabs).toHaveLength(1);
    expect(hotExit.tabs[0]?.relPath).toBe('src/d.ts');
  });
});
