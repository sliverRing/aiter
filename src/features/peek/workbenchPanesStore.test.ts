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
  normalizeIpcError: (err: unknown) => ({
    code: 'INTERNAL_ERROR' as const,
    message: err instanceof Error ? err.message : String(err),
    params: [],
  }),
}));

vi.mock('@/core/toast', () => ({
  showToast: vi.fn(),
  useToastStore: { getState: () => ({ showToast: vi.fn() }) },
}));

vi.mock('@/features/sidebar', () => ({
  useTreeStore: {
    getState: () => ({
      refreshGitStatus: vi.fn(() => Promise.resolve()),
      refreshAllExpanded: vi.fn(() => Promise.resolve()),
    }),
  },
}));

import { collectLeafPaneIds, useTerminalStore } from '@/features/terminal';
import { useWorkspaceStore } from '@/features/workspace';
import { usePeekStore } from './store';
import { useWorkbenchPanesStore } from './workbenchPanesStore';

describe('useWorkbenchPanesStore', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useWorkbenchPanesStore.getState().reset();
    usePeekStore.getState().reset();
    useTerminalStore.getState().resetWorkspace();
    useWorkspaceStore.setState({ projectRoot: '/repo/aiter', confirmRequest: null });
    useTerminalStore.getState().initForProject(
      {
        path: '/repo/aiter',
        name: 'aiter',
        lastOpenedAt: '',
        gitBranch: null,
        sidebarWidth: 240,
        sidebarCollapsed: false,
        autoLaunchPresetId: null,
        customPresets: [],
        lastLayout: null,
        trustLocalBinaries: false,
      },
      [],
    );
  });

  it('promotes Glass tabs into an independent view split, detaches from Glass, and floats back cleanly', async () => {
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
        content: 'const b = 2;\n',
        encoding: 'utf-8',
        isBinary: false,
        byteSize: 13,
        truncated: false,
      })
      .mockResolvedValueOnce({
        relPath: 'src/c.ts',
        content: 'const c = 3;\n',
        encoding: 'utf-8',
        isBinary: false,
        byteSize: 13,
        truncated: false,
      });

    await usePeekStore.getState().openFile('src/a.ts');
    await usePeekStore.getState().openFile('src/b.ts');
    expect(usePeekStore.getState().tabs).toHaveLength(2);

    const view1 = useTerminalStore.getState().tabs[0];
    expect(view1).toBeDefined();
    if (!view1) return;

    const newPaneId = useTerminalStore
      .getState()
      .insertWorkbenchPane(view1.focusedPaneId, 'right', 'b.ts');
    expect(newPaneId).toBeTruthy();
    if (!newPaneId) return;

    const taken = usePeekStore.getState().takeAllTabsForSplit();
    expect(taken?.tabs).toHaveLength(2);
    useWorkbenchPanesStore
      .getState()
      .mountPane(
        newPaneId,
        taken?.projectRoot ?? '/repo/aiter',
        taken?.tabs ?? [],
        taken?.activeTabId ?? null,
      );

    // Glass stream is cleared and can spawn a fresh independent overlay
    expect(usePeekStore.getState().isOpen).toBe(false);
    expect(usePeekStore.getState().tabs).toHaveLength(0);
    await usePeekStore.getState().openFile('src/c.ts');
    expect(usePeekStore.getState().isOpen).toBe(true);
    expect(usePeekStore.getState().tabs.map((t) => t.relPath)).toEqual(['src/c.ts']);

    // Embedded workbench keeps its own 2 tabs and belongs strictly to view 1's SplitTree
    const wbPane = useWorkbenchPanesStore.getState().panes[newPaneId];
    expect(wbPane?.tabs).toHaveLength(2);
    const updatedView1 = useTerminalStore.getState().tabs[0];
    expect(updatedView1).toBeDefined();
    if (updatedView1) {
      expect(collectLeafPaneIds(updatedView1.root)).toContain(newPaneId);
    }

    // Creating a second view does not contain the embedded workbench pane
    useTerminalStore.getState().createTab(null);
    const view2 = useTerminalStore.getState().tabs[1];
    expect(view2).toBeDefined();
    if (!view2) return;
    expect(collectLeafPaneIds(view2.root)).not.toContain(newPaneId);

    // Hot-exit snapshot round-trips embedded workbench tabs
    const hotExit = useWorkbenchPanesStore.getState().buildPaneHotExitState(newPaneId);
    expect(hotExit?.tabs.map((t) => t.relPath)).toEqual(['src/a.ts', 'src/b.ts']);

    // Floating back moves tabs back into Glass overlay and removes the split pane
    useWorkbenchPanesStore.getState().floatBackToGlass(newPaneId);
    expect(useWorkbenchPanesStore.getState().panes[newPaneId]).toBeUndefined();
    expect(useTerminalStore.getState().panes[newPaneId]).toBeUndefined();
    expect(usePeekStore.getState().tabs.map((t) => t.relPath)).toEqual([
      'src/c.ts',
      'src/a.ts',
      'src/b.ts',
    ]);
  });

  it('collapses the embedded split pane when its last tab is closed', async () => {
    ipcMocks.fsReadFile.mockResolvedValueOnce({
      relPath: 'src/only.ts',
      content: 'export const ok = true;\n',
      encoding: 'utf-8',
      isBinary: false,
      byteSize: 24,
      truncated: false,
    });

    await usePeekStore.getState().openFile('src/only.ts');
    const view = useTerminalStore.getState().tabs[0];
    if (!view) return;
    const paneId = useTerminalStore
      .getState()
      .insertWorkbenchPane(view.focusedPaneId, 'bottom', 'only.ts');
    if (!paneId) return;
    const taken = usePeekStore.getState().takeAllTabsForSplit();
    if (!taken) return;
    useWorkbenchPanesStore
      .getState()
      .mountPane(paneId, taken.projectRoot, taken.tabs, taken.activeTabId);

    const onlyTabId = useWorkbenchPanesStore.getState().panes[paneId]?.tabs[0]?.id;
    expect(onlyTabId).toBeTruthy();
    if (!onlyTabId) return;

    useWorkbenchPanesStore.getState().closeTab(paneId, onlyTabId);
    expect(useWorkbenchPanesStore.getState().panes[paneId]).toBeUndefined();
    expect(useTerminalStore.getState().panes[paneId]).toBeUndefined();
  });
});
