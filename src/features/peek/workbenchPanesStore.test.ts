import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@xterm/addon-fit', () => ({ FitAddon: class {} }));
vi.mock('@xterm/addon-search', () => ({ SearchAddon: class {} }));
vi.mock('@xterm/addon-webgl', () => ({ WebglAddon: class {} }));
vi.mock('@xterm/xterm', () => ({ Terminal: class {} }));

const ipcMocks = vi.hoisted(() => ({
  fsReadFile: vi.fn(),
  fsReadFileChunk: vi.fn(),
  fsFormatFile: vi.fn(),
  fsWriteFile: vi.fn(),
  gitApplyHunk: vi.fn(),
  gitCommitDiff: vi.fn(),
  gitDiffFile: vi.fn(),
  gitDiscardFile: vi.fn(),
  gitStatus: vi.fn(),
  windowDetachPeek: vi.fn(),
  windowTakePeekPayload: vi.fn(),
  historyHotExitLoad: vi.fn(),
  ptyKill: vi.fn(() => Promise.resolve()),
}));

vi.mock('@/core/ipc', () => ({
  getCurrentWindowLabel: () => 'main',
  fsReadFile: ipcMocks.fsReadFile,
  fsReadFileChunk: ipcMocks.fsReadFileChunk,
  fsFormatFile: ipcMocks.fsFormatFile,
  fsWriteFile: ipcMocks.fsWriteFile,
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
  historyHotExitLoad: ipcMocks.historyHotExitLoad,
  ptyKill: ipcMocks.ptyKill,
  ptyWrite: vi.fn(() => Promise.resolve()),
  ptyWriteBatch: vi.fn(() => Promise.resolve()),
  ptyReadTail: vi.fn(() => Promise.resolve({ lines: [] })),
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
  sftpBindWindowHost: vi.fn(() => Promise.resolve()),
  normalizeIpcError: (err: unknown) => ({
    code: 'INTERNAL_ERROR' as const,
    message: err instanceof Error ? err.message : String(err),
    params: [],
  }),
}));

vi.mock('@/features/sidebar', () => ({
  useTreeStore: {
    getState: () => ({
      refreshGitStatus: vi.fn(() => Promise.resolve()),
      refreshAllExpanded: vi.fn(() => Promise.resolve()),
    }),
  },
}));

import type {
  FileReadResult,
  GitDiffResult,
  GitDiffScope,
  ProjectLastLayout,
} from '@/core/contracts/generated';
import {
  peekClosedHistoryLength,
  popAndRestoreClosedHistory,
} from '@/core/shortcuts/closedItemsHistory';
import { useToastStore } from '@/core/toast';
import { buildLastLayout, useTerminalStore } from '@/features/terminal';
import { useWorkspaceStore } from '@/features/workspace';
import { openWorkspaceFile } from './openWorkspaceFile';
import { usePeekStore } from './store';
import { useWorkbenchPanesStore } from './workbenchPanesStore';

const projectRoot = '/repo/aiter';

function openProject(lastLayout: ProjectLastLayout | null = null) {
  useTerminalStore.getState().initForProject(
    {
      path: projectRoot,
      name: 'aiter',
      lastOpenedAt: '',
      gitBranch: null,
      sidebarWidth: 240,
      sidebarCollapsed: false,
      autoLaunchPresetId: null,
      customPresets: [],
      lastLayout,
      trustLocalBinaries: false,
    },
    [],
  );
}

function activeView() {
  const terminal = useTerminalStore.getState();
  const view = terminal.tabs.find((tab) => tab.id === terminal.activeTabId);
  if (!view) throw new Error('测试缺少活动视图');
  return view;
}

function dockPeek(side: 'right' | 'bottom') {
  const id = useTerminalStore.getState().insertWorkbenchPane(activeView().focusedPaneId, side);
  if (!id) throw new Error('测试无法创建分屏');
  const contents = usePeekStore.getState().takeAllTabsForSplit();
  if (!contents) throw new Error('测试缺少要移入视图的标签');
  useWorkbenchPanesStore
    .getState()
    .mountPane(id, contents.projectRoot, contents.tabs, contents.activeTabId);
  return id;
}

function activePaneTab(paneId: string) {
  const pane = useWorkbenchPanesStore.getState().panes[paneId];
  const tab = pane?.tabs.find((item) => item.id === pane.activeTabId);
  if (!tab) throw new Error('测试窗格没有选中的标签');
  return tab;
}

function fileContents(root: string, relPath: string): FileReadResult {
  const content = `${root}/${relPath}`;
  return {
    relPath,
    content,
    encoding: 'utf-8',
    isBinary: false,
    byteSize: content.length,
    truncated: false,
  };
}

function diffContents(
  relPath: string,
  modifiedContent: string,
  scope: GitDiffScope,
): GitDiffResult {
  return {
    relPath,
    originalContent: '',
    modifiedContent,
    unifiedPatch: '',
    status: 'modified',
    isBinary: false,
    scope,
  };
}

describe('useWorkbenchPanesStore', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    ipcMocks.fsReadFile.mockImplementation(async (root: string, relPath: string) =>
      fileContents(root, relPath),
    );
    useWorkbenchPanesStore.getState().reset();
    usePeekStore.getState().reset();
    useTerminalStore.getState().resetWorkspace();
    useWorkspaceStore.setState({
      workspaceKind: 'local-project',
      projectRoot,
      dbTerminalOpen: false,
      confirmRequest: null,
    });
    openProject();
  });

  it('并入视图后复用原窗格和草稿，在没有编辑窗格的新视图打开侧栏', async () => {
    const originalViewId = activeView().id;
    await openWorkspaceFile('a.ts');
    const originalId = usePeekStore.getState().activeTabId;
    usePeekStore.getState().updateDraft('未保存');
    await openWorkspaceFile('b.ts');
    const paneId = dockPeek('right');

    await openWorkspaceFile('c.ts');
    expect(activePaneTab(paneId).relPath).toBe('c.ts');
    await openWorkspaceFile('a.ts');
    expect(activePaneTab(paneId)).toMatchObject({
      id: originalId,
      isDirty: true,
      draftContent: '未保存',
    });
    expect(usePeekStore.getState()).toMatchObject({ isOpen: false, tabs: [] });
    expect(ipcMocks.fsReadFile).toHaveBeenCalledTimes(3);

    useTerminalStore.getState().createTab(null);
    await openWorkspaceFile('d.ts');
    expect(usePeekStore.getState()).toMatchObject({ isOpen: true, relPath: 'd.ts' });
    const saved = useWorkbenchPanesStore.getState().buildPaneHotExitState(paneId);
    expect(saved?.tabs.map((t) => t.relPath)).toEqual(['a.ts', 'b.ts', 'c.ts']);
    expect(saved?.tabs[0]).toMatchObject({ isDirty: true, draftContent: '未保存' });

    useTerminalStore.getState().selectTab(originalViewId);
    useWorkbenchPanesStore.getState().floatBackToGlass(paneId);
    expect(useWorkbenchPanesStore.getState().panes[paneId]).toBeUndefined();
    expect(useTerminalStore.getState().panes[paneId]).toBeUndefined();
    expect(usePeekStore.getState().tabs.map((t) => t.relPath)).toEqual([
      'd.ts',
      'a.ts',
      'b.ts',
      'c.ts',
    ]);
    expect(usePeekStore.getState()).toMatchObject({
      activeTabId: originalId,
      draftContent: '未保存',
    });
  });

  it('切到普通分屏后沿用最近文件窗格，重复打开回到原标签', async () => {
    const terminalId = activeView().focusedPaneId;
    await openWorkspaceFile('notes.md', { mode: 'preview' });
    const first = dockPeek('right');
    const originalId = activePaneTab(first).id;
    await usePeekStore.getState().openFile('second.ts');
    const second = dockPeek('bottom');
    expect(activePaneTab(second).relPath).toBe('second.ts');
    useWorkbenchPanesStore.getState().markPaneFocused(second);

    useTerminalStore.getState().focusPane(terminalId);
    await openWorkspaceFile('third.ts');
    expect(activePaneTab(second).relPath).toBe('third.ts');

    await openWorkspaceFile('notes.md', { line: 6 });
    expect(activeView().focusedPaneId).toBe(first);
    expect(activePaneTab(first)).toMatchObject({
      id: originalId,
      viewMode: 'preview',
      targetLine: 6,
      jumpNonce: 1,
    });
    await openWorkspaceFile('notes.md', { line: 6 });
    expect(activePaneTab(first).jumpNonce).toBe(2);
    expect(ipcMocks.fsReadFile).toHaveBeenCalledTimes(3);

    useTerminalStore.getState().focusPane(second);
    useWorkbenchPanesStore.getState().markPaneFocused(second);
    useTerminalStore.getState().focusPane(terminalId);
    await openWorkspaceFile('fourth.ts');
    expect(activePaneTab(second).relPath).toBe('fourth.ts');
    expect(usePeekStore.getState().isOpen).toBe(false);
  });

  it('新视图打开同一个文件时不会激活另一个视图的独立预览窗口', async () => {
    await openWorkspaceFile('shared.ts');
    const saved = usePeekStore.getState().buildHotExitState();
    ipcMocks.windowDetachPeek.mockResolvedValue('peek-first');
    await usePeekStore.getState().detachToWindow();
    useTerminalStore.getState().createTab(null);
    const second = activeView().id;
    await openWorkspaceFile('shared.ts');
    usePeekStore.getState().updateDraft('第二个视图的草稿');
    expect(ipcMocks.windowDetachPeek).toHaveBeenCalledTimes(1);
    expect(activeView().id).toBe(second);
    await usePeekStore.getState().handleDetachedClosed({
      windowLabel: 'peek-first',
      relPath: 'shared.ts',
      mode: 'code',
      state: saved,
    });
    expect(usePeekStore.getState()).toMatchObject({
      isOpen: true,
      relPath: 'shared.ts',
      draftContent: '第二个视图的草稿',
      isDirty: true,
    });
    expect(activeView().id).toBe(second);
  });

  it('文件还在读取时移入布局并跳到指定行，当前窗格可以完成加载', async () => {
    let finishRead!: (result: FileReadResult) => void;
    ipcMocks.fsReadFile.mockReturnValueOnce(
      new Promise<FileReadResult>((resolve) => {
        finishRead = resolve;
      }),
    );
    const opening = openWorkspaceFile('slow.ts');
    expect(usePeekStore.getState().loading).toBe(true);
    const paneId = dockPeek('right');
    await openWorkspaceFile('slow.ts', { line: 8 });
    const file = fileContents(projectRoot, 'slow.ts');
    finishRead(file);
    await opening;
    await vi.waitFor(() =>
      expect(activePaneTab(paneId)).toMatchObject({
        loading: false,
        targetLine: 8,
        draftContent: file.content,
        error: null,
      }),
    );
    expect(usePeekStore.getState().isOpen).toBe(false);
  });

  it('从另一视图返回后再打开侧栏草稿，草稿随原标签移入编辑窗格', async () => {
    const originalViewId = activeView().id;
    await openWorkspaceFile('first.ts');
    const paneId = dockPeek('right');
    useTerminalStore.getState().createTab(null);
    await openWorkspaceFile('other.ts');
    const originalTabId = usePeekStore.getState().activeTabId;
    usePeekStore.getState().updateDraft('第二个视图的未保存内容');

    useTerminalStore.getState().selectTab(originalViewId);
    await openWorkspaceFile('first.ts');
    await openWorkspaceFile('other.ts');
    expect(activePaneTab(paneId)).toMatchObject({
      id: originalTabId,
      isDirty: true,
      draftContent: '第二个视图的未保存内容',
    });
    expect(usePeekStore.getState()).toMatchObject({ isOpen: false, tabs: [] });
    expect(ipcMocks.fsReadFile).toHaveBeenCalledTimes(2);
  });

  it('将文件窗格移回侧栏时，同一路径的两个独立草稿都保留并选中刚移回的草稿', async () => {
    const firstView = activeView().id;
    await openWorkspaceFile('shared.ts');
    const paneId = dockPeek('right');
    const embeddedId = activePaneTab(paneId).id;
    useWorkbenchPanesStore.getState().updateTabDraft(paneId, embeddedId, '文件窗格的草稿');
    useTerminalStore.getState().createTab(null);
    await openWorkspaceFile('shared.ts');
    const sidebarId = usePeekStore.getState().activeTabId;
    usePeekStore.getState().updateDraft('侧栏的草稿');

    useTerminalStore.getState().selectTab(firstView);
    useWorkbenchPanesStore.getState().floatBackToGlass(paneId);
    const peek = usePeekStore.getState();
    expect(peek.tabs).toHaveLength(2);
    expect(peek.tabs.find((tab) => tab.id === sidebarId)).toMatchObject({
      draftContent: '侧栏的草稿',
      isDirty: true,
    });
    expect(peek.tabs.find((tab) => tab.id === peek.activeTabId)).toMatchObject({
      id: embeddedId,
      draftContent: '文件窗格的草稿',
      isDirty: true,
    });
  });

  it('区分同一路径的提交与工作文件，切换 Git 差异范围保留草稿', async () => {
    const path = 'src/change.ts';
    ipcMocks.gitDiffFile.mockImplementation(
      async (_root: string, relPath: string, scope: GitDiffScope) =>
        diffContents(relPath, scope, scope),
    );
    ipcMocks.gitCommitDiff.mockImplementation(
      async (_root: string, hash: string, relPath: string) => diffContents(relPath, hash, 'head'),
    );
    await openWorkspaceFile(path);
    const working = dockPeek('right');
    const workingId = activePaneTab(working).id;
    useWorkbenchPanesStore.getState().updateTabDraft(working, workingId, '未保存');
    const revision = { hash: 'aaaaaaaa', shortHash: 'aaaaaaa' };
    await usePeekStore.getState().openFile(path, { revision });
    const history = dockPeek('bottom');
    const historicalId = activePaneTab(history).id;
    await openWorkspaceFile(path, { revision: { hash: 'bbbbbbbb', shortHash: 'bbbbbbb' } });
    expect(activePaneTab(history).id).not.toBe(historicalId);

    await openWorkspaceFile(path, { mode: 'diff', diffScope: 'staged' });
    expect(activeView().focusedPaneId).toBe(working);
    expect(activePaneTab(working)).toMatchObject({
      id: workingId,
      viewMode: 'diff',
      diffScope: 'staged',
      diffData: { modifiedContent: 'staged' },
      isDirty: true,
      draftContent: '未保存',
    });
    await openWorkspaceFile(path, { mode: 'diff', diffScope: 'worktree' });
    expect(activePaneTab(working)).toMatchObject({ diffScope: 'worktree', draftContent: '未保存' });
    await openWorkspaceFile(path, { revision });
    expect(activeView().focusedPaneId).toBe(history);
    expect(activePaneTab(history)).toMatchObject({
      id: historicalId,
      commitHash: revision.hash,
      diffData: { modifiedContent: revision.hash },
    });
    expect(ipcMocks.gitCommitDiff).toHaveBeenCalledTimes(2);
    expect(usePeekStore.getState().isOpen).toBe(false);
  });

  it('按 SFTP 主机定位同名文件，写入和生产环境保护使用各自的根目录', async () => {
    const path = 'app.conf';
    const prod = {
      projectRoot: 'sftp://host-a/etc',
      sftpEnvTag: 'prod',
      sftpHostLabel: '生产',
    } as const;
    const dev = {
      projectRoot: 'sftp://host-b/etc',
      sftpEnvTag: 'dev',
      sftpHostLabel: '开发',
    } as const;
    await openWorkspaceFile(path, prod);
    const first = dockPeek('right');
    await usePeekStore.getState().openFile(path, dev);
    const second = dockPeek('bottom');
    const devTab = activePaneTab(second);
    expect(devTab).toMatchObject({
      ...dev,
      draftContent: fileContents(dev.projectRoot, path).content,
    });
    await openWorkspaceFile(path, { projectRoot: prod.projectRoot });
    expect(activeView().focusedPaneId).toBe(first);
    const prodTab = activePaneTab(first);
    expect(prodTab).toMatchObject({
      ...prod,
      prodUnlocked: false,
      draftContent: fileContents(prod.projectRoot, path).content,
    });
    expect(await useWorkbenchPanesStore.getState().saveTabById(first, prodTab.id)).toBe(false);
    expect(ipcMocks.fsWriteFile).not.toHaveBeenCalled();
    useWorkbenchPanesStore.getState().updateTabDraft(second, devTab.id, '新的配置');
    expect(await useWorkbenchPanesStore.getState().saveTabById(second, devTab.id)).toBe(true);
    expect(ipcMocks.fsWriteFile).toHaveBeenCalledWith(dev.projectRoot, path, '新的配置');
  });

  it('仅含数据库标签或隐藏的文件窗格不接收文件', async () => {
    const dbId = usePeekStore.getState().openDbTab({
      kind: 'db-console',
      title: 'Console',
      connectionId: 'local',
    });
    const dbPane = dockPeek('right');
    await openWorkspaceFile('first.ts');
    expect(usePeekStore.getState()).toMatchObject({ isOpen: true, relPath: 'first.ts' });
    expect(activePaneTab(dbPane).id).toBe(dbId);
    const hiddenPane = dockPeek('bottom');
    useWorkspaceStore.setState({
      workspaceKind: 'database-workbench',
      projectRoot: null,
      dbTerminalOpen: false,
    });
    await openWorkspaceFile('second.ts', { projectRoot });
    expect(usePeekStore.getState().relPath).toBe('second.ts');
    expect(
      useWorkbenchPanesStore.getState().panes[hiddenPane]?.tabs.map((tab) => tab.relPath),
    ).toEqual(['first.ts']);
  });

  it('恢复没有文件和数据库标签的布局时显示新建会话，点文件打开侧栏', async () => {
    const terminal = useTerminalStore.getState();
    const layout = buildLastLayout(terminal.tabs, terminal.activeTabId, terminal.panes);
    const root = layout.tabs[0]?.root;
    if (root?.type !== 'leaf') throw new Error('测试需要单窗格视图');
    root.workbenchState = usePeekStore.getState().buildHotExitState();
    openProject(layout);
    const restored = activeView().focusedPaneId;
    expect(useTerminalStore.getState().panes[restored]?.mode).toBe('launcher');
    expect(useWorkbenchPanesStore.getState().panes[restored]).toBeUndefined();
    await openWorkspaceFile('restored.ts');
    expect(usePeekStore.getState()).toMatchObject({ isOpen: true, relPath: 'restored.ts' });
    expect(activeView().focusedPaneId).toBe(restored);
  });

  it('只含历史提交差异的窗格保存布局后恢复为新建会话', async () => {
    const relPath = 'src/change.ts';
    const revision = { hash: 'aaaaaaaa', shortHash: 'aaaaaaa' };
    ipcMocks.gitCommitDiff.mockResolvedValue(diffContents(relPath, '历史版本', 'head'));
    await openWorkspaceFile(relPath, { revision });
    dockPeek('right');
    const terminal = useTerminalStore.getState();
    const layout = buildLastLayout(terminal.tabs, terminal.activeTabId, terminal.panes);
    const root = layout.tabs[0]?.root;
    if (root?.type !== 'split' || root.second.type !== 'leaf') throw new Error('测试缺少右侧窗格');
    expect(root.second.workbenchState).toBeNull();
    openProject(layout);
    expect(useTerminalStore.getState().panes[activeView().focusedPaneId]?.mode).toBe('launcher');
  });

  it('恢复文件及数据库窗格各自的草稿，点文件继续复用文件窗格', async () => {
    await openWorkspaceFile('draft.ts');
    usePeekStore.getState().updateDraft('未保存的修改');
    dockPeek('right');
    const dbId = usePeekStore.getState().openDbTab({
      kind: 'db-console',
      title: 'SQL',
      connectionId: 'local',
    });
    usePeekStore.getState().updateDbTabMeta(dbId, { draftSql: 'SELECT 123' });
    dockPeek('bottom');
    const terminal = useTerminalStore.getState();
    openProject(buildLastLayout(terminal.tabs, terminal.activeTabId, terminal.panes));
    const restoredDb = activeView().focusedPaneId;
    expect(activePaneTab(restoredDb).dbMeta).toMatchObject({ draftSql: 'SELECT 123' });
    await openWorkspaceFile('draft.ts');
    const restoredFile = activeView().focusedPaneId;
    expect(restoredFile).not.toBe(restoredDb);
    expect(activePaneTab(restoredFile)).toMatchObject({
      isDirty: true,
      draftContent: '未保存的修改',
    });
    expect(usePeekStore.getState().isOpen).toBe(false);
  });

  it('关闭带文件的视图后，撤回可找回原分屏和未保存草稿', async () => {
    const store = useTerminalStore.getState();
    store.renameTab(activeView().id, '联调');
    await openWorkspaceFile('draft.ts');
    usePeekStore.getState().updateDraft('未保存的改动');
    dockPeek('right');
    store.closeTabForce(activeView().id);
    const undo = useToastStore.getState().toast?.action;
    expect(undo).toBeDefined();
    undo?.onClick();
    expect(useTerminalStore.getState().tabs.map((tab) => tab.title)).toEqual(['联调']);
    expect(activeView().root.type).toBe('split');
    expect(activePaneTab(activeView().focusedPaneId)).toMatchObject({
      relPath: 'draft.ts',
      isDirty: true,
      draftContent: '未保存的改动',
    });
    expect(peekClosedHistoryLength()).toBe(0);
  });

  it('只关闭最后一个文件标签时，撤回针对文件而非收起的窗格', async () => {
    await openWorkspaceFile('src/only.ts');
    const paneId = dockPeek('bottom');
    useWorkbenchPanesStore.getState().closeTab(paneId, activePaneTab(paneId).id);
    expect(useWorkbenchPanesStore.getState().panes[paneId]).toBeUndefined();
    expect(useTerminalStore.getState().panes[paneId]).toBeUndefined();
    expect(peekClosedHistoryLength()).toBe(1);
    expect(await popAndRestoreClosedHistory()).toBe(true);
    expect(usePeekStore.getState().relPath).toBe('src/only.ts');
  });
});
