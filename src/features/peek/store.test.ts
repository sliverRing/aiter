import { beforeEach, describe, expect, it, vi } from 'vitest';

const ipcMocks = vi.hoisted(() => ({
  fsReadFile: vi.fn(),
  fsReadFileChunk: vi.fn(),
  fsReadExternalFile: vi.fn(),
  fsReadExternalFileChunk: vi.fn(),
  fsReadExternalImagePreview: vi.fn(),
  fsPrepareMediaPreview: vi.fn(),
  fsOpenInOs: vi.fn(),
  fsFormatFile: vi.fn(),
  fsWriteFile: vi.fn(),
  gitApplyHunk: vi.fn(),
  gitCommitDiff: vi.fn(),
  gitDiffFile: vi.fn(),
  gitDiscardFile: vi.fn(),
  gitStatus: vi.fn(),
  windowDetachPeek: vi.fn(),
  windowTakePeekPayload: vi.fn(),
  windowConfirmPeekTransfer: vi.fn(),
  historyHotExitLoad: vi.fn(),
  sftpBindWindowHost: vi.fn(() =>
    Promise.resolve({
      hostId: 'prod-1',
      hostName: 'prod-1',
      virtualRoot: 'sftp://prod-1/etc',
      remoteRoot: '/etc',
      envTag: 'prod' as const,
      role: 'server' as const,
    }),
  ),
}));

vi.mock('@/core/ipc', () => ({
  getCurrentWindowLabel: () => 'main',
  fsReadFile: ipcMocks.fsReadFile,
  fsReadFileChunk: ipcMocks.fsReadFileChunk,
  fsReadExternalFile: ipcMocks.fsReadExternalFile,
  fsReadExternalFileChunk: ipcMocks.fsReadExternalFileChunk,
  fsReadExternalImagePreview: ipcMocks.fsReadExternalImagePreview,
  fsPrepareMediaPreview: ipcMocks.fsPrepareMediaPreview,
  fsOpenInOs: ipcMocks.fsOpenInOs,
  fsFormatFile: ipcMocks.fsFormatFile,
  fsWriteFile: ipcMocks.fsWriteFile,
  sftpBindWindowHost: ipcMocks.sftpBindWindowHost,
  lspDetect: vi.fn(() => Promise.resolve([])),
  lspStart: vi.fn(() => Promise.reject(new Error('not available'))),
  lspRpcSend: vi.fn(() => Promise.resolve()),
  lspStop: vi.fn(() => Promise.resolve()),
  onLspRpcRecv: vi.fn(() => Promise.resolve(() => {})),
  gitApplyHunk: ipcMocks.gitApplyHunk,
  gitCommitDiff: ipcMocks.gitCommitDiff,
  gitDiffFile: ipcMocks.gitDiffFile,
  gitDiscardFile: ipcMocks.gitDiscardFile,
  gitStatus: ipcMocks.gitStatus,
  windowDetachPeek: ipcMocks.windowDetachPeek,
  windowTakePeekPayload: ipcMocks.windowTakePeekPayload,
  windowConfirmPeekTransfer: ipcMocks.windowConfirmPeekTransfer,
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
import { useSkinStore } from '@/skins';
import { receivePeekTransfer } from './receivePeekTransfer';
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

  it.each(['a.ts', 'b.ts'])('分离窗口接收 %s 时保留既有脏标签和新草稿', async (file) => {
    const state = usePeekStore.getState;
    ipcMocks.fsReadFile.mockImplementation(async (_, relPath) => ({
      relPath,
      content: 'base',
      encoding: 'utf-8',
      isBinary: false,
      byteSize: 4,
      truncated: false,
    }));
    await state().openFile(file);
    state().updateDraft('incoming');
    const snapshot = state().buildHotExitState();
    state().reset();
    await state().openFile('a.ts');
    state().updateDraft('original');
    ipcMocks.windowTakePeekPayload.mockResolvedValueOnce({
      transferId: 'transfer-1',
      projectRoot: '/repo/aiter',
      state: snapshot,
    });
    ipcMocks.windowConfirmPeekTransfer.mockImplementationOnce(async () => {
      expect(state().tabs.map((tab) => tab.draftContent)).toEqual(['original', 'incoming']);
    });
    await receivePeekTransfer();
    expect(state().draftContent).toBe('incoming');
    expect(state().tabs.every((tab) => tab.isDirty)).toBe(true);
    expect(ipcMocks.windowConfirmPeekTransfer).toHaveBeenCalledWith('transfer-1', true);
    const detached = state().buildHotExitState();
    state().reset();
    await state().openFile('a.ts');
    state().updateDraft('local edit');
    state().registerDetachedSession('peek-a', {
      sourceViewId: null,
      projectRoot: '/repo/aiter',
      relPath: file,
      viewMode: 'code',
      targetLine: null,
      presentation: 'overlay',
    });
    await state().handleDetachedClosed({
      windowLabel: 'peek-a',
      relPath: file,
      mode: 'code',
      state: detached,
    });
    expect(state().tabs.map((tab) => tab.draftContent)).toEqual([
      'local edit',
      'original',
      'incoming',
    ]);
    ipcMocks.windowTakePeekPayload.mockResolvedValueOnce({
      transferId: 'empty',
      projectRoot: '/repo/aiter',
      state: { ...snapshot, tabs: [] },
    });
    await receivePeekTransfer();
    expect(ipcMocks.windowConfirmPeekTransfer).toHaveBeenCalledWith('empty', false);
  });

  it('外部文件位于前台或后台时都保留整组标签', async () => {
    const state = usePeekStore.getState;
    const payload = {
      content: 'base',
      encoding: 'utf-8',
      isBinary: false,
      byteSize: 4,
      truncated: false,
    };
    ipcMocks.fsReadFile.mockResolvedValueOnce({ ...payload, relPath: 'a.ts' });
    ipcMocks.fsReadExternalFile.mockResolvedValueOnce({ ...payload, relPath: '/tmp/out.ts' });
    await state().openFile('a.ts');
    await state().openFile('/tmp/out.ts', { projectRoot: '__aiter_external__' });
    const tabs = state().tabs;
    expect(tabs).toHaveLength(2);
    for (const tab of tabs) {
      state().selectTab(tab.id);
      await state().detachToWindow();
      expect(state().tabs).toHaveLength(2);
    }
    expect(ipcMocks.windowDetachPeek).not.toHaveBeenCalled();
  });

  it('分离失败及等待确认期间的修改都保留在来源窗口', async () => {
    const state = usePeekStore.getState;
    ipcMocks.fsReadFile.mockResolvedValueOnce({
      relPath: 'a.ts',
      content: 'base',
      encoding: 'utf-8',
      isBinary: false,
      byteSize: 4,
      truncated: false,
    });
    await state().openFile('a.ts');
    state().updateDraft('draft');
    ipcMocks.windowDetachPeek.mockRejectedValueOnce(new Error('timeout'));
    await state().detachToWindow();
    expect(state().draftContent).toBe('draft');
    ipcMocks.windowDetachPeek.mockImplementationOnce(async () => {
      state().updateDraft('second');
      return 'peek-2';
    });
    await state().detachToWindow();
    expect(state().draftContent).toBe('second');
    expect(state().isDirty).toBe(true);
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

  it('supports dual-file split compare, format-on-save, markdown split, and large-file chunk tailing', async () => {
    ipcMocks.fsReadFile
      .mockResolvedValueOnce({
        relPath: 'src/left.ts',
        content: 'const  a=1;\n',
        encoding: 'utf-8',
        isBinary: false,
        byteSize: 12,
        truncated: false,
      })
      .mockResolvedValueOnce({
        relPath: 'src/right.md',
        content: '# Doc\n',
        encoding: 'utf-8',
        isBinary: false,
        byteSize: 6,
        truncated: false,
      });

    await usePeekStore.getState().openFile('src/left.ts');
    await usePeekStore.getState().openFile('src/right.md');
    const [leftTab, rightTab] = usePeekStore.getState().tabs;
    expect(leftTab).toBeDefined();
    expect(rightTab).toBeDefined();
    if (!leftTab || !rightTab) return;

    usePeekStore.getState().toggleSplitCompare();
    expect(usePeekStore.getState().presentation).toBe('expanded');
    expect(usePeekStore.getState().secondaryTabId).toBe(leftTab.id);

    usePeekStore.getState().swapSplitTabs();
    expect(usePeekStore.getState().activeTabId).toBe(leftTab.id);
    expect(usePeekStore.getState().secondaryTabId).toBe(rightTab.id);

    usePeekStore.getState().toggleMarkdownSplit();
    expect(usePeekStore.getState().markdownSplit).toBe(true);

    // Format-on-save formats draft before write, then falls back cleanly when formatter unavailable
    useSkinStore.setState({ formatOnSave: true });
    usePeekStore.getState().updateTabDraft(leftTab.id, 'const  a=2;\n');
    ipcMocks.fsFormatFile.mockResolvedValueOnce({
      formatted: 'const a = 2;\n',
      formatter: 'biome',
      changed: true,
    });
    ipcMocks.fsWriteFile.mockResolvedValueOnce(undefined);
    const okFormatted = await usePeekStore.getState().saveTabById(leftTab.id);
    expect(okFormatted).toBe(true);
    expect(ipcMocks.fsWriteFile).toHaveBeenCalledWith(
      '/repo/aiter',
      'src/left.ts',
      'const a = 2;\n',
    );

    usePeekStore.getState().updateTabDraft(rightTab.id, '# Updated\n');
    ipcMocks.fsFormatFile.mockRejectedValueOnce(new Error('No local formatter found'));
    ipcMocks.fsWriteFile.mockResolvedValueOnce(undefined);
    const okFallback = await usePeekStore.getState().saveTabById(rightTab.id);
    expect(okFallback).toBe(true);
    expect(ipcMocks.fsWriteFile).toHaveBeenCalledWith('/repo/aiter', 'src/right.md', '# Updated\n');
    useSkinStore.setState({ formatOnSave: false });

    // Large file >2MB loads chunk state cleanly and supports pagination + tail follow
    ipcMocks.fsReadFile.mockResolvedValueOnce({
      relPath: 'logs/app.log',
      content: 'truncated-head',
      encoding: 'utf-8',
      isBinary: false,
      byteSize: 4_000_000,
      truncated: true,
    });
    ipcMocks.fsReadFileChunk.mockResolvedValueOnce({
      relPath: 'logs/app.log',
      content: 'line 1\nline 2\n',
      encoding: 'utf-8',
      isBinary: false,
      byteSize: 4_000_000,
      startOffset: 0,
      endOffset: 262_144,
      hasPrev: false,
      hasNext: true,
    });
    await usePeekStore.getState().openFile('logs/app.log');
    const logTab = usePeekStore.getState().tabs.find((t) => t.relPath === 'logs/app.log');
    expect(logTab?.chunkState?.hasNext).toBe(true);

    if (logTab) {
      ipcMocks.fsReadFileChunk.mockResolvedValueOnce({
        relPath: 'logs/app.log',
        content: 'tail line 1\ntail line 2\n',
        encoding: 'utf-8',
        isBinary: false,
        byteSize: 4_000_500,
        startOffset: 3_738_356,
        endOffset: 4_000_500,
        hasPrev: true,
        hasNext: false,
      });
      await usePeekStore.getState().toggleTailFollow(logTab.id);
      const afterTail = usePeekStore.getState();
      expect(afterTail.chunkState?.tailFollow).toBe(true);
      expect(afterTail.draftContent).toContain('tail line 2');
    }

    usePeekStore.getState().closeTab(rightTab.id, true);
    expect(usePeekStore.getState().secondaryTabId).toBeNull();
  });

  it('detaches the entire multi-tab workspace cleanly and reattaches all remaining tabs', async () => {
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
        relPath: 'docs/b.md',
        content: '# B\n',
        encoding: 'utf-8',
        isBinary: false,
        byteSize: 4,
        truncated: false,
      });

    await usePeekStore.getState().openFile('src/a.ts');
    await usePeekStore.getState().openFile('docs/b.md');
    const tabB = usePeekStore.getState().tabs[1];
    expect(tabB).toBeDefined();
    if (tabB) {
      usePeekStore.getState().updateTabDraft(tabB.id, '# B edited\n');
    }

    ipcMocks.windowDetachPeek.mockResolvedValueOnce('peek-123');
    await usePeekStore.getState().detachToWindow();

    expect(ipcMocks.windowDetachPeek).toHaveBeenCalledTimes(1);
    const callArgs = ipcMocks.windowDetachPeek.mock.calls[0];
    expect(callArgs?.[1]).toBe('docs/b.md');
    expect(callArgs?.[5]).toMatchObject({
      activeRelPath: 'docs/b.md',
      tabs: [
        expect.objectContaining({ relPath: 'src/a.ts', isDirty: false }),
        expect.objectContaining({
          relPath: 'docs/b.md',
          draftContent: '# B edited\n',
          isDirty: true,
        }),
      ],
    });
    expect(usePeekStore.getState().tabs).toHaveLength(0);
    expect(usePeekStore.getState().isOpen).toBe(false);
    expect(usePeekStore.getState().detachedWindowLabel).toBe('peek-123');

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
        relPath: 'docs/b.md',
        content: '# B\n',
        encoding: 'utf-8',
        isBinary: false,
        byteSize: 4,
        truncated: false,
      });

    await usePeekStore.getState().handleDetachedClosed({
      windowLabel: 'peek-123',
      relPath: 'src/a.ts',
      mode: 'code',
      state: {
        activeRelPath: 'src/a.ts',
        presentation: 'expanded',
        dockSide: null,
        isOpen: true,
        tabs: [
          {
            relPath: 'src/a.ts',
            projectRoot: null,
            sftpEnvTag: null,
            sftpHostLabel: null,
            viewMode: 'code',
            draftContent: 'const a = 1;\n',
            savedContent: 'const a = 1;\n',
            isDirty: false,
            targetLine: 5,
          },
          {
            relPath: 'docs/b.md',
            projectRoot: null,
            sftpEnvTag: null,
            sftpHostLabel: null,
            viewMode: 'preview',
            draftContent: '# B edited\n',
            savedContent: '# B\n',
            isDirty: true,
            targetLine: null,
          },
        ],
        dbTabs: [],
      },
    });

    const restored = usePeekStore.getState();
    expect(restored.isOpen).toBe(true);
    expect(restored.detachedWindowLabel).toBeNull();
    expect(restored.tabs).toHaveLength(2);
    expect(restored.relPath).toBe('src/a.ts');
    expect(restored.tabs[1]?.draftContent).toBe('# B edited\n');
    expect(restored.tabs[1]?.isDirty).toBe(true);
  });

  it('keeps multi-host SFTP tabs isolated and preserves PROD read-only lock across Hot Exit', async () => {
    ipcMocks.fsReadFile.mockImplementation(async (root: string, relPath: string) => ({
      relPath,
      content: `# from ${root}/${relPath}\n`,
      encoding: 'utf-8',
      isBinary: false,
      byteSize: 24,
      truncated: false,
    }));

    await usePeekStore.getState().openFile('nginx.conf', {
      projectRoot: 'sftp://host-a/etc/nginx',
      sftpEnvTag: 'prod',
      sftpHostLabel: 'prod-a',
    });
    await usePeekStore.getState().openFile('nginx.conf', {
      projectRoot: 'sftp://host-b/etc/nginx',
      sftpEnvTag: 'dev',
      sftpHostLabel: 'dev-b',
    });

    const openTabs = usePeekStore.getState().tabs;
    expect(openTabs).toHaveLength(2);
    expect(openTabs[0]?.sftpEnvTag).toBe('prod');
    expect(openTabs[0]?.prodUnlocked).toBe(false);
    expect(openTabs[1]?.sftpEnvTag).toBe('dev');

    const snapshot = usePeekStore.getState().buildHotExitState();
    expect(snapshot.tabs[0]?.projectRoot).toBe('sftp://host-a/etc/nginx');
    expect(snapshot.tabs[0]?.sftpEnvTag).toBe('prod');
    expect(snapshot.tabs[1]?.projectRoot).toBe('sftp://host-b/etc/nginx');

    usePeekStore.getState().reset();
    await usePeekStore.getState().hydrateFromHotExitState('__aiter_ssh_workbench__', snapshot);
    const hydrated = usePeekStore.getState().tabs;
    expect(hydrated).toHaveLength(2);
    expect(ipcMocks.sftpBindWindowHost).toHaveBeenCalledWith('host-a', '/etc/nginx');
    expect(ipcMocks.sftpBindWindowHost).toHaveBeenCalledWith('host-b', '/etc/nginx');
    expect(hydrated[0]?.sftpEnvTag).toBe('prod');
    expect(hydrated[0]?.prodUnlocked).toBe(false);
  });

  it('opens external files read-only without overwriting store root or persisting HotExit', async () => {
    usePeekStore.setState({ projectRoot: '/repo/demo' });
    ipcMocks.fsReadExternalFile.mockResolvedValueOnce({
      relPath: '/tmp/clip-note.txt',
      content: 'external log\n',
      encoding: 'utf-8',
      isBinary: false,
      byteSize: 13,
      truncated: false,
    });

    await usePeekStore.getState().openFile('/tmp/clip-note.txt', {
      projectRoot: '__aiter_external__',
    });

    const state = usePeekStore.getState();
    expect(ipcMocks.fsReadExternalFile).toHaveBeenCalledWith('/tmp/clip-note.txt');
    expect(state.projectRoot).toBe('/repo/demo');
    expect(state.isOpen).toBe(true);
    expect(state.tabs).toHaveLength(1);
    expect(state.tabs[0]?.projectRoot).toBe('__aiter_external__');
    expect(state.tabs[0]?.draftContent).toBe('external log\n');

    usePeekStore.getState().updateDraft('mutated');
    const extTabId = state.tabs[0]?.id ?? '';
    expect(extTabId).not.toBe('');
    const saved = await usePeekStore.getState().saveTabById(extTabId);
    expect(saved).toBe(false);
    expect(ipcMocks.fsWriteFile).not.toHaveBeenCalled();

    const snapshot = usePeekStore.getState().buildHotExitState();
    expect(snapshot.tabs).toHaveLength(0);
  });
});
