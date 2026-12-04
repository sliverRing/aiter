import { renderToString } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const ipcMocks = vi.hoisted(() => ({
  ptyKill: vi.fn(() => Promise.resolve()),
  windowOpenProject: vi.fn(),
}));

vi.mock('@/core/ipc', () => ({
  getCurrentWindowLabel: () => 'main',
  ptyKill: ipcMocks.ptyKill,
  ptyAck: vi.fn(() => Promise.resolve()),
  ptyReadTail: vi.fn(() => Promise.resolve({ ptyId: 'pty-1', lines: [] })),
  ptyWrite: vi.fn(() => Promise.resolve()),
  ptyWriteBatch: vi.fn(() => Promise.resolve()),
  ptyResize: vi.fn(() => Promise.resolve()),
  ptySpawn: vi.fn(() =>
    Promise.resolve({
      ptyId: 'pty-1',
      pid: 100,
      resolvedTitle: 'Codex',
      resolvedCwd: '/repo/aiter',
      shell: '/bin/zsh',
      assignedSessionId: null,
    }),
  ),
  windowNotify: vi.fn(() => Promise.resolve()),
  openExternalUrl: vi.fn(() => Promise.resolve()),
  presetsList: vi.fn(() => Promise.resolve([])),
  presetsDetect: vi.fn(() => Promise.resolve({})),
  presetsSave: vi.fn(() => Promise.resolve()),
  presetsInstallRecipes: vi.fn(() => Promise.resolve([])),
  presetsResetBuiltins: vi.fn(() => Promise.resolve([])),
  pickExecutableFile: vi.fn(() => Promise.resolve(null)),
  envPlanPathRegister: vi.fn(() => Promise.resolve(null)),
  envApplyPathRegister: vi.fn(() => Promise.resolve(null)),
  envUndoPathRegister: vi.fn(() => Promise.resolve(null)),
  pickProjectFolder: vi.fn(() => Promise.resolve(null)),
  projectGetConfig: vi.fn(() => Promise.resolve(SAVED_CONFIG)),
  projectListRecent: vi.fn(() => Promise.resolve([])),
  projectRemoveRecent: vi.fn(() => Promise.resolve()),
  projectSaveConfig: vi.fn(() => Promise.resolve()),
  windowOpenProject: ipcMocks.windowOpenProject,
  windowCloseCleanup: vi.fn(() => Promise.resolve()),
  windowCloseCheckReturnWelcome: vi.fn(() => Promise.resolve(false)),
  windowRegisterProject: vi.fn(() => Promise.resolve(null)),
  windowGetBootContext: vi.fn(() =>
    Promise.resolve({
      homeDir: '/Users/tester',
      lastProjectPath: null,
      pendingProjectPath: null,
      pendingScratch: false,
      pendingSshHost: null,
    }),
  ),
  windowOpenScratch: vi.fn(() =>
    Promise.resolve({ windowLabel: 'scratch-1', homeDir: '/Users/tester' }),
  ),
  windowMarkScratch: vi.fn(() => Promise.resolve()),
  windowMarkDbWorkbench: vi.fn(() => Promise.resolve()),
  windowSetTitle: vi.fn(() => Promise.resolve()),
  historyWindowsSave: vi.fn(() => Promise.resolve()),
  historyWindowsRestorePlan: vi.fn(() =>
    Promise.resolve({ windows: [], quarantined: false, quarantineReason: null }),
  ),
  historyHeartbeatAck: vi.fn(() => Promise.resolve()),
  historyAiSessionsScan: vi.fn(() => Promise.resolve([])),
  historyAiSessionRead: vi.fn(() => Promise.resolve(null)),
  historyAiSessionTogglePin: vi.fn(() => Promise.resolve(null)),
  historyAiSessionBindLatest: vi.fn(() => Promise.resolve(null)),
  historyCommandRecord: vi.fn(() => Promise.resolve()),
  historyCommandsSearch: vi.fn(() => Promise.resolve([])),
  historyCommandDelete: vi.fn(() => Promise.resolve()),
  historyDraftRecord: vi.fn(() => Promise.resolve()),
  historyDraftsSearch: vi.fn(() => Promise.resolve([])),
  historyDraftDelete: vi.fn(() => Promise.resolve()),
  historyHotExitLoad: vi.fn(() => Promise.resolve(null)),
  historyHotExitSave: vi.fn(() => Promise.resolve()),
  historyHotExitClear: vi.fn(() => Promise.resolve()),
  platformGetStatus: vi.fn(() =>
    Promise.resolve({
      cli: {
        installed: false,
        installedPath: null,
        inPath: false,
        pathHint: null,
        appBundlePath: '/Applications/Aiter.app',
      },
      finderAction: { supported: true, installed: false, workflowPath: null },
      quickTerminalHotkeyActive: true,
      quickTerminalHotkeyError: null,
    }),
  ),
  platformQuickTerminalToggle: vi.fn(() => Promise.resolve(true)),
  platformQuickTerminalHide: vi.fn(() => Promise.resolve()),
  platformQuickTerminalPromote: vi.fn(() =>
    Promise.resolve({ windowLabel: 'scratch-2', homeDir: '/Users/tester' }),
  ),
  onPtyOscCwd: vi.fn(() => Promise.resolve(() => {})),
  onPtyStatus: vi.fn(() => Promise.resolve(() => {})),
  onPtyExit: vi.fn(() => Promise.resolve(() => {})),
  onSettingsChanged: vi.fn(() => Promise.resolve(() => {})),
  onOpenProjectPath: vi.fn(() => Promise.resolve(() => {})),
  onQuickTerminalShown: vi.fn(() => Promise.resolve(() => {})),
  onIdeBridgeAction: vi.fn(() => Promise.resolve(() => {})),
  ideBridgeSyncContext: vi.fn(() => Promise.resolve()),
  clipboardWriteText: vi.fn(() => Promise.resolve()),
  clipboardReadText: vi.fn(() => Promise.resolve('')),
  pickExportTextPath: vi.fn(() => Promise.resolve(null)),
  ptyExportText: vi.fn(() => Promise.resolve()),
  envGetSummary: vi.fn(() => Promise.resolve(null)),
  settingsGet: vi.fn(() => Promise.resolve(null)),
  settingsSave: vi.fn(() => Promise.resolve()),
  clipboardSaveImage: vi.fn(() => Promise.resolve(null)),
  gitStatus: vi.fn(() =>
    Promise.resolve({
      isRepo: false,
      branch: null,
      entries: {},
      stagedEntries: {},
      unstagedEntries: {},
      ahead: 0,
      behind: 0,
      upstream: null,
    }),
  ),
  gitStageFiles: vi.fn(() => Promise.resolve()),
  gitUnstageFiles: vi.fn(() => Promise.resolve()),
  gitApplyHunk: vi.fn(() => Promise.resolve()),
  gitCommit: vi.fn(() => Promise.resolve({ hash: 'abc1234', summary: 'test commit' })),
  gitSync: vi.fn(() => Promise.resolve({ action: 'fetch', summary: 'up to date' })),
  gitBranches: vi.fn(() => Promise.resolve({ currentBranch: 'main', branches: [], worktrees: [] })),
  gitCheckout: vi.fn(() => Promise.resolve()),
  gitStashList: vi.fn(() => Promise.resolve([])),
  gitStashAction: vi.fn(() => Promise.resolve('')),
  gitLog: vi.fn(() => Promise.resolve([])),
  gitCommitDiff: vi.fn(() =>
    Promise.resolve({
      relPath: '',
      originalContent: '',
      modifiedContent: '',
      unifiedPatch: '',
      status: 'modified',
      isBinary: false,
      scope: 'head',
    }),
  ),
  gitWorktreeCreate: vi.fn(() =>
    Promise.resolve({
      path: '/tmp/.aiter-worktrees/repo/feat',
      branch: 'feat',
      createdBranch: true,
    }),
  ),
  gitWorktreeRemove: vi.fn(() => Promise.resolve()),
  fsSearchContent: vi.fn(() =>
    Promise.resolve({
      groups: [],
      totalMatches: 0,
      totalFiles: 0,
      truncated: false,
      skippedLargeFiles: 0,
    }),
  ),
  fsReplaceContent: vi.fn(() =>
    Promise.resolve({ files: [], totalReplacements: 0, totalFiles: 0, dryRun: true }),
  ),
  fsFuzzySearch: vi.fn(() => Promise.resolve([])),
  fsReadImagePreview: vi.fn(() =>
    Promise.resolve({ relPath: 'logo.png', mimeType: 'image/png', dataUrl: '', byteSize: 0 }),
  ),
  fsReadExternalFile: vi.fn(() =>
    Promise.resolve({
      relPath: '/tmp/ext.txt',
      content: '',
      encoding: 'utf-8',
      isBinary: false,
      byteSize: 0,
      truncated: false,
    }),
  ),
  fsReadExternalFileChunk: vi.fn(() =>
    Promise.resolve({
      relPath: '',
      content: '',
      encoding: 'utf-8',
      isBinary: false,
      byteSize: 0,
      startOffset: 0,
      endOffset: 0,
      hasPrev: false,
      hasNext: false,
    }),
  ),
  fsReadExternalImagePreview: vi.fn(() =>
    Promise.resolve({ relPath: '/tmp/ext.png', mimeType: 'image/png', dataUrl: '', byteSize: 0 }),
  ),
  fsPrepareMediaPreview: vi.fn(() =>
    Promise.resolve({
      relPath: 'clip.mp4',
      kind: 'video' as const,
      mimeType: 'video/mp4',
      byteSize: 0,
      maxBytes: 200 * 1024 * 1024,
      tooLarge: false,
      streamUrl: null,
    }),
  ),
  fsOpenInOs: vi.fn(() => Promise.resolve()),
  fsFormatFile: vi.fn(() => Promise.resolve({ formatted: '', formatter: 'biome', changed: false })),
  fsReadFileChunk: vi.fn(() =>
    Promise.resolve({
      relPath: '',
      content: '',
      encoding: 'utf-8',
      isBinary: false,
      byteSize: 0,
      startOffset: 0,
      endOffset: 0,
      hasPrev: false,
      hasNext: false,
    }),
  ),
  lspDetect: vi.fn(() => Promise.resolve([])),
  lspStart: vi.fn(() => Promise.reject(new Error('not available'))),
  lspRpcSend: vi.fn(() => Promise.resolve()),
  lspStop: vi.fn(() => Promise.resolve()),
  onLspRpcRecv: vi.fn(() => Promise.resolve(() => {})),
  sshHostsList: vi.fn(() => Promise.resolve([])),
  sshHostSave: vi.fn(),
  sshHostDelete: vi.fn(() => Promise.resolve()),
  sshHostTest: vi.fn(),
  dockerListContainers: vi.fn(() => Promise.resolve([])),
  windowOpenRemoteSftp: vi.fn(),
  sftpUpload: vi.fn(),
  sftpDownload: vi.fn(),
  sftpSetRoot: vi.fn((r: string) => Promise.resolve(r)),
  sftpHostStats: vi.fn(() => Promise.resolve({})),
  windowEmitRemoteSendToAi: vi.fn(() => Promise.resolve(false)),
  sshTunnelAcquire: vi.fn(),
  sshTunnelRelease: vi.fn(() => Promise.resolve(true)),
  sshTunnelStatus: vi.fn(() => Promise.resolve([])),
  sshTunnelReconnectHost: vi.fn(() => Promise.resolve([])),
  pickLocalUploadFiles: vi.fn(() => Promise.resolve([])),
  pickLocalDownloadPath: vi.fn(() => Promise.resolve(null)),
  onOpenSshHost: vi.fn(() => Promise.resolve(() => {})),
  onRemoteSendToLocalAi: vi.fn(() => Promise.resolve(() => {})),
  normalizeIpcError: vi.fn((err: unknown) => ({
    code: 'INTERNAL_ERROR',
    message: String(err),
    params: [],
  })),
  snippetsList: vi.fn(() => Promise.resolve([])),
  snippetsSave: vi.fn(() => Promise.resolve()),
}));

vi.mock('zustand', async () => {
  const React = await import('react');
  const actual = await vi.importActual<typeof import('zustand')>('zustand');
  const { createStore } =
    await vi.importActual<typeof import('zustand/vanilla')>('zustand/vanilla');
  const buildStore = <T,>(initializer: import('zustand/vanilla').StateCreator<T>) => {
    const api = createStore<T>(initializer);
    const useBound = <U = T>(selector: (state: T) => U = (s) => s as unknown as U) => {
      const readSnapshot = () => {
        const state = api.getState();
        const first = selector(state);
        const second = selector(state);
        if (!Object.is(first, second)) {
          throw new Error('Unstable Zustand selector returned a new reference on identical state');
        }
        return first;
      };
      return React.useSyncExternalStore(api.subscribe, readSnapshot, readSnapshot);
    };
    return Object.assign(useBound, api);
  };
  return {
    ...actual,
    create: <T,>(initializer?: import('zustand/vanilla').StateCreator<T>) =>
      initializer ? buildStore(initializer) : buildStore,
  };
});

vi.mock('@xterm/xterm', () => ({ Terminal: class {} }));
vi.mock('@xterm/addon-fit', () => ({ FitAddon: class {} }));
vi.mock('@xterm/addon-search', () => ({ SearchAddon: class {} }));
vi.mock('@xterm/addon-webgl', () => ({ WebglAddon: class {} }));

import type { CliPreset, ProjectConfig } from '@/core/contracts/generated';
import { createTranslator, formatAppError, useI18nStore } from '@/core/i18n';
import { useToastStore } from '@/core/toast';
import { HistoryCenterModal, useHistoryStore } from '@/features/history';
import { GlassPeekPanel, MarkdownPreview, StructuredPreview, usePeekStore } from '@/features/peek';
import { usePresetStore } from '@/features/presets';
import { SearchSidebarPane, useSearchStore } from '@/features/search';
import { SettingsModal } from '@/features/settings';
import { Titlebar, ToastOverlay } from '@/features/shell';
import { FileSidebar, GitChangesList, useTreeStore } from '@/features/sidebar';
import {
  DraftBoxModal,
  QuickTerminalView,
  SplitTreeView,
  useDraftStore,
  useTerminalStore,
} from '@/features/terminal';
import { useWorkspaceStore } from '@/features/workspace';
import { ResumeSkeletonCard } from './ResumeSkeletonCard';
import { TerminalContextMenu } from './TerminalContextMenu';

const CODEX_PRESET: CliPreset = {
  id: 'codex',
  name: 'Codex CLI',
  shortLabel: 'Codex',
  icon: 'cli-codex',
  command: 'codex',
  args: [],
  resumeArgs: null,
  env: null,
  detectBin: 'codex',
  fileRefTemplate: '@{{relPath}} ',
  lineRefTemplate: '@{{relPath}}:{{startLine}}-{{endLine}} ',
  newlineSequence: '\n',
  imagePasteMode: 'path',
  triggers: [],
  builtin: true,
  enabled: true,
  order: 1,
};

const SAVED_CONFIG: ProjectConfig = {
  path: '/repo/aiter',
  name: 'aiter',
  lastOpenedAt: '2026-11-24T00:00:00Z',
  gitBranch: 'main',
  autoLaunchPresetId: null,
  sidebarWidth: 240,
  sidebarCollapsed: false,
  lastLayout: {
    activeTabId: 'tab-3',
    tabs: [
      {
        id: 'tab-3',
        title: 'Codex',
        customTitle: false,
        focusedLeafIndex: 0,
        zoomedLeafIndex: null,
        root: {
          type: 'leaf',
          presetId: 'codex',
          title: 'Codex',
          customTitle: false,
          liveCwd: null,
          worktreeRoot: null,
          worktreeBranch: null,
          aiSessionId: null,
          ghostTailLines: [],
          workbenchState: null,
        },
      },
    ],
  },
  customPresets: [],
  trustLocalBinaries: false,
};

describe('workbench tab switching and toast render flows', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useI18nStore.getState().setPreference('zh-CN');
    useTerminalStore.setState({
      tabs: [],
      activeTabId: null,
      panes: {},
      viewportSize: null,
    });
    useToastStore.getState().clearToast();
    useDraftStore.setState({ open: false, text: '', pendingInsert: null });
    useWorkspaceStore.setState({ projectRoot: '/repo/aiter', projectConfig: SAVED_CONFIG });
    usePresetStore.setState({
      presets: [CODEX_PRESET],
      detectMap: {
        codex: {
          installed: true,
          status: 'inPath',
          binPath: '/usr/bin/codex',
          missingPathDir: null,
        },
      },
      loaded: true,
    });
  });

  it('switches active UI to newly created launcher tab without key warnings and cleans it up on close', () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    useTerminalStore.getState().initForProject(SAVED_CONFIG, [CODEX_PRESET]);

    const codexTab = useTerminalStore.getState().tabs[0];
    expect(codexTab).toBeDefined();
    if (!codexTab) return;
    useTerminalStore.getState().launchPanePreset(codexTab.focusedPaneId, CODEX_PRESET, false);
    useTerminalStore.getState().setPanePty(codexTab.focusedPaneId, 'pty-codex-1', 'Codex');

    useTerminalStore.getState().createTab(null);
    const newTab = useTerminalStore.getState().tabs[1];
    expect(newTab).toBeDefined();
    if (!newTab) return;

    const titlebarHtml = renderToString(<Titlebar />);
    const treeHtml = renderToString(<SplitTreeView />);

    expect(errorSpy).not.toHaveBeenCalled();
    const activeTabMatches = titlebarHtml.match(
      /data-active="true" class="tab-enter[^"]*skin-tab/g,
    );
    expect(activeTabMatches).toHaveLength(1);
    const activeTabBlock = titlebarHtml.match(
      /data-active="true" class="tab-enter[^"]*skin-tab[\s\S]*?<\/div>/,
    )?.[0];
    expect(activeTabBlock).toContain('视图 1');
    expect(activeTabBlock).not.toContain('Codex');
    expect(titlebarHtml.match(/aria-label="关闭视图"/g)).toHaveLength(2);
    expect(treeHtml).not.toContain('tab-stage-enter');
    expect(treeHtml).toContain('class="flex h-full w-full"');
    expect(treeHtml).toContain('class="hidden h-full w-full"');
    expect(treeHtml).toContain('新建会话');

    useTerminalStore.getState().closeTabForce(newTab.id);

    const closedTitlebar = renderToString(<Titlebar />);
    const closedTree = renderToString(<SplitTreeView />);

    expect(errorSpy).not.toHaveBeenCalled();
    expect(ipcMocks.ptyKill).not.toHaveBeenCalledWith('pty-codex-1');
    expect(closedTitlebar.match(/data-active="true" class="tab-enter[^"]*skin-tab/g)).toHaveLength(
      1,
    );
    expect(closedTitlebar).toContain('Codex');
    expect(closedTitlebar).not.toContain('视图 1');
    expect(closedTree).toContain('Codex');
    expect(closedTree).not.toContain('新建会话');

    errorSpy.mockRestore();
  });

  it('renders error toast in top-right without raw UUID leakage', () => {
    const tZh = createTranslator('zh-CN');
    const text = formatAppError(
      { code: 'PTY_NOT_FOUND', message: 'raw', params: [['ptyId', 'uuid-1234']] },
      tZh,
    );
    useToastStore.getState().showToast(text, 'error');

    const html = renderToString(<ToastOverlay />);
    expect(html).toContain('top-[calc(var(--dim-titlebar-h)+10px)] right-3');
    expect(html).toContain('data-tone="error"');
    expect(html).toContain('aria-label="关闭提示"');
    expect(html).toContain('终端会话已关闭或不可用');
    expect(html).not.toContain('uuid-1234');
  });

  it('keeps zoomed sibling pane mounted via CSS hidden and renders custom renamed tab label', () => {
    useTerminalStore.getState().initForProject(SAVED_CONFIG, [CODEX_PRESET]);
    const tab = useTerminalStore.getState().tabs[0];
    expect(tab).toBeDefined();
    if (!tab) return;

    useTerminalStore.getState().renameTab(tab.id, 'My Custom Tab');
    useTerminalStore.getState().splitPane(tab.focusedPaneId, 'horizontal');
    const zoomedPaneId = useTerminalStore.getState().tabs[0]?.focusedPaneId ?? '';
    useTerminalStore.getState().toggleZoomPane(zoomedPaneId);

    const titlebarHtml = renderToString(<Titlebar />);
    const treeHtml = renderToString(<SplitTreeView />);

    expect(titlebarHtml).toContain('My Custom Tab');
    expect(treeHtml).toContain('分屏 1');
    expect(treeHtml).toContain('分屏 2');
    expect(treeHtml).toContain('class="hidden"');
    expect(treeHtml).toContain('还原分屏布局');
  });

  it('supports ScratchHome mode without projectRoot and upgrades to LocalProject', async () => {
    useWorkspaceStore.getState().enterScratchHome('/Users/tester');
    useTerminalStore.getState().initForScratch([], '/Users/tester');

    expect(useWorkspaceStore.getState().workspaceKind).toBe('scratch-home');
    expect(useWorkspaceStore.getState().projectRoot).toBeNull();

    try {
      vi.stubGlobal('navigator', { platform: 'MacIntel' });
      const macTitlebarHtml = renderToString(<Titlebar />);
      const treeHtml = renderToString(<SplitTreeView />);
      expect(macTitlebarHtml).toContain('打开项目文件夹');
      expect(macTitlebarHtml).not.toContain('切换文件侧栏');
      expect(macTitlebarHtml).not.toContain('data-win-menubar="true"');
      expect(treeHtml).toContain('~');

      vi.stubGlobal('navigator', { platform: 'Linux x86_64' });
      const linuxTitlebarHtml = renderToString(<Titlebar />);
      expect(linuxTitlebarHtml).toContain('data-win-menubar="true"');
      expect(linuxTitlebarHtml).toContain('文件');
      expect(linuxTitlebarHtml).not.toContain('切换文件侧栏');
    } finally {
      vi.unstubAllGlobals();
    }

    ipcMocks.windowOpenProject.mockResolvedValueOnce({
      windowLabel: 'main',
      created: false,
      projectRoot: '/repo/aiter',
    });
    const upgraded = await useWorkspaceStore.getState().openProjectPath('/repo/aiter', 'replace');
    expect(upgraded?.path).toBe('/repo/aiter');
    expect(useWorkspaceStore.getState().workspaceKind).toBe('local-project');
    expect(useWorkspaceStore.getState().projectRoot).toBe('/repo/aiter');
  });

  it('renders QuickTerminalView HUD with promote and hide actions', () => {
    const html = renderToString(<QuickTerminalView />);
    expect(html).toContain('快速终端');
    expect(html).toContain('aria-label="转为独立窗口"');
    expect(html).toContain('aria-label="收起快速终端"');
  });

  it('renders DraftBoxModal inside ScratchHome even when projectRoot is null', () => {
    useWorkspaceStore.getState().enterScratchHome('/Users/tester');
    useTerminalStore.getState().initForScratch([], '/Users/tester');
    useDraftStore.getState().openDraft('check pwd');

    const html = renderToString(<DraftBoxModal />);
    expect(html).toContain('check pwd');
    expect(html).toContain('当前分屏 #1 (~)');
    expect(html).toContain('<span>发送</span>');
  });

  it('omits split and close actions from TerminalContextMenu in QuickTerminal mode', () => {
    const html = renderToString(
      <TerminalContextMenu
        menu={{ x: 10, y: 10 }}
        hasSelection={false}
        hasLastOutput={false}
        canZoom={false}
        isZoomed={false}
        canSplit={false}
        canClose={false}
        onClose={() => {}}
        onAction={() => {}}
      />,
    );
    expect(html).toContain('复制');
    expect(html).toContain('查找…');
    expect(html).toContain('重启会话');
    expect(html).not.toContain('向右拆屏');
    expect(html).not.toContain('向下拆屏');
    expect(html).not.toContain('关闭分屏');
    expect(html).not.toContain('恢复最近会话');
  });

  it('shows Resume Session action in TerminalContextMenu only when preset supports resume', () => {
    const html = renderToString(
      <TerminalContextMenu
        menu={{ x: 10, y: 10 }}
        hasSelection={false}
        hasLastOutput={false}
        canZoom={true}
        isZoomed={false}
        canSplit={true}
        canResume={true}
        canClose={true}
        onClose={() => {}}
        onAction={() => {}}
      />,
    );
    expect(html).toContain('恢复最近会话');
    expect(html).toContain('重启会话');
  });

  it('renders slim fallback bar with unobstructed Ghost Tail in ResumeSkeletonCard and revamped 3-tab HistoryCenterModal', () => {
    const missingIdHtml = renderToString(
      <ResumeSkeletonCard
        paneId="p-ghost"
        paneTitle="修复窗口关闭闭环"
        preset={{ ...CODEX_PRESET, resumeArgs: ['resume', '--last'] }}
        liveCwd="/repo/aiter/src"
        ghostTailLines={['$ pnpm test', 'Tests 139 passed']}
        fallbackReason="missing-session-id"
      />,
    );
    expect(missingIdHtml).toContain('修复窗口关闭闭环');
    expect(missingIdHtml).toContain('未关联上次会话');
    expect(missingIdHtml).toContain('$ pnpm test');
    expect(missingIdHtml).toContain('Tests 139 passed');
    expect(missingIdHtml).toContain('/repo/aiter/src');

    const failedHtml = renderToString(
      <ResumeSkeletonCard
        paneId="p-failed"
        paneTitle="修复窗口关闭闭环"
        preset={{ ...CODEX_PRESET, resumeArgs: ['resume', '--last'] }}
        aiSessionId="sess-12345678"
        fallbackReason="resume-failed"
      />,
    );
    expect(failedHtml).toContain('上次会话恢复失败');
    expect(failedHtml).toContain('重试续接');
    expect(failedHtml).toContain('sess-123');

    useWorkspaceStore.setState({ projectRoot: '/repo/aiter', workspaceKind: 'local-project' });
    useHistoryStore.setState({
      open: true,
      activeTab: 'sessions',
      loading: true,
      error: null,
      detailError: null,
      aiSessions: [],
      selectedSessionId: null,
      selectedSessionDetail: null,
    });

    const loadingHtml = renderToString(<HistoryCenterModal />);
    expect(loadingHtml).toContain('aria-busy="true"');
    expect(loadingHtml).not.toContain('滚动快照');
    expect(loadingHtml).not.toContain('布局模板');
    expect(loadingHtml).not.toContain('全局模板');

    useHistoryStore.setState({
      loading: false,
      error: '读取失败，请重试',
      aiSessions: [],
    });
    const errorHtml = renderToString(<HistoryCenterModal />);
    expect(errorHtml).toContain('读取失败，请重试');
    expect(errorHtml).toContain('重试');

    useHistoryStore.setState({
      loading: false,
      error: null,
      selectedSessionId: 'claude:sess-1',
      aiSessions: [
        {
          id: 'claude:sess-1',
          cliType: 'claude',
          sessionId: 'sess-1',
          cwd: '/repo/aiter',
          gitBranch: 'main',
          title: 'Fix terminal history restore',
          preview: 'Investigate FTS5 session scan',
          messageCount: 2,
          pinned: true,
          archived: true,
          updatedAt: '2026-11-25T00:00:00Z',
        },
      ],
      selectedSessionDetail: {
        summary: {
          id: 'claude:sess-1',
          cliType: 'claude',
          sessionId: 'sess-1',
          cwd: '/repo/aiter',
          gitBranch: 'main',
          title: 'Fix terminal history restore',
          preview: 'Investigate FTS5 session scan',
          messageCount: 2,
          pinned: true,
          archived: true,
          updatedAt: '2026-11-25T00:00:00Z',
        },
        messages: [
          {
            role: 'user',
            content: '# AGENTS.md instructions\nSECRET_RULE_HIDDEN_BY_DEFAULT',
            timestamp: '2026-11-25T00:00:00Z',
            isInjected: true,
            injectedLabel: 'agents_md',
          },
          {
            role: 'user',
            content: 'Audit FTS5 schema',
            timestamp: '2026-11-25T00:00:01Z',
            isInjected: false,
            injectedLabel: null,
          },
          {
            role: 'assistant',
            content: 'Verified sqlite WAL index',
            timestamp: '2026-11-25T00:01:00Z',
            isInjected: false,
            injectedLabel: null,
          },
        ],
      },
      commands: [
        {
          id: 'cmd-1',
          projectRoot: '/repo/aiter',
          cwd: '/repo/aiter',
          command: 'pnpm test',
          exitCode: 1,
          durationMs: 1200,
          createdAt: '2026-11-25T00:00:00Z',
        },
      ],
      drafts: [
        {
          id: 'draft-1',
          projectRoot: '/repo/aiter',
          promptText: 'Summarize current git diff carefully',
          targetMode: 'active',
          createdAt: '2026-11-25T00:00:00Z',
        },
      ],
    });

    const sessionsHtml = renderToString(<HistoryCenterModal />);
    expect(sessionsHtml).toContain('Fix terminal history restore');
    expect(sessionsHtml).toContain('已永久归档');
    expect(sessionsHtml).toContain('精准续接');
    expect(sessionsHtml).toContain('删除会话');
    expect(sessionsHtml).not.toContain('跳转到分屏');
    expect(sessionsHtml).toContain('AGENTS.md 项目规范');
    expect(sessionsHtml).toContain('展开');
    expect(sessionsHtml).not.toContain('SECRET_RULE_HIDDEN_BY_DEFAULT');
    expect(sessionsHtml).toContain('Verified sqlite WAL index');

    useHistoryStore.setState({
      activeSessions: [
        {
          cliType: 'claude',
          sessionId: 'sess-1',
          windowLabel: 'win-2',
          tabId: 'tab-9',
          paneId: 'pane-9',
          running: true,
        },
      ],
    });
    const activeSessionHtml = renderToString(<HistoryCenterModal />);
    expect(activeSessionHtml).toContain('运行中');
    expect(activeSessionHtml).toContain('跳转到分屏');
    expect(activeSessionHtml).toContain('删除会话');
    expect(activeSessionHtml).not.toContain('精准续接');
    expect(activeSessionHtml).not.toContain('分屏续接');

    useHistoryStore.setState({ activeTab: 'commands' });
    const commandsHtml = renderToString(<HistoryCenterModal />);
    expect(commandsHtml).toContain('pnpm test');
    expect(commandsHtml).toContain('填入');
    expect(commandsHtml).toContain('执行');

    useHistoryStore.setState({ activeTab: 'drafts' });
    const draftsHtml = renderToString(<HistoryCenterModal />);
    expect(draftsHtml).toContain('Summarize current git diff carefully');
  });

  it('separates installed and uninstalled CLIs cleanly in Settings CLI tab', () => {
    const opencodePreset: CliPreset = {
      ...CODEX_PRESET,
      id: 'opencode',
      name: 'OpenCode',
      shortLabel: 'OpenCode',
      icon: 'cli-opencode',
      command: 'opencode',
      detectBin: 'opencode',
      order: 2,
    };
    const shellPreset: CliPreset = {
      ...CODEX_PRESET,
      id: 'shell',
      name: 'Default Shell',
      shortLabel: 'Shell',
      icon: 'cli-shell',
      command: '',
      detectBin: null,
      order: 3,
    };

    usePresetStore.setState({
      presets: [CODEX_PRESET, opencodePreset, shellPreset],
      detectMap: {
        codex: {
          installed: true,
          binPath: '/usr/local/bin/codex',
          status: 'inPath',
          missingPathDir: null,
        },
        opencode: {
          installed: false,
          binPath: null,
          status: 'notInstalled',
          missingPathDir: null,
        },
      },
      loaded: true,
    });
    useWorkspaceStore.setState({ settingsOpen: true, settingsTab: 'cli' });

    const html = renderToString(<SettingsModal />).replace(/<!-- -->/g, '');
    expect(html).toContain('已安装 (2)');
    expect(html).toContain('未安装 (1)');
    expect(html).toContain('配置');
    // Redundant title, Shift+Enter protocol, and internal triggers controls are hidden from settings UI
    expect(html).not.toContain('默认终端标题');
    expect(html).not.toContain('Shift+Enter 换行');
    expect(html).not.toContain('触发提醒');

    const uninstalledSlice = html.split('未安装 (1)')[1]?.split('文本片段')[0] ?? '';
    expect(uninstalledSlice).toContain('OpenCode');
    expect(uninstalledSlice).toContain('一键安装');
    expect(uninstalledSlice).not.toContain('role="switch"');
    expect(uninstalledSlice).not.toContain('<select');
  });

  it('renders multi-tab bar, dirty dot, and expanded presentation in GlassPeekPanel', () => {
    useWorkspaceStore.setState({ projectRoot: '/repo/aiter', workspaceKind: 'local-project' });
    usePeekStore.setState({
      projectRoot: '/repo/aiter',
      isOpen: true,
      presentation: 'expanded',
      lastCompactPresentation: 'overlay',
      activeTabId: 't-1',
      relPath: 'src/a.ts',
      viewMode: 'code',
      loading: true,
      isDirty: true,
      tabs: [
        {
          id: 't-1',
          lifetime: {},
          kind: 'code',
          title: 'a.ts',
          relPath: 'src/a.ts',
          viewMode: 'code',
          diffLayout: 'unified',
          diffScope: 'head',
          commitHash: null,
          commitShortHash: null,
          targetLine: null,
          jumpNonce: 0,
          loading: true,
          saving: false,
          error: null,
          fileData: null,
          diffData: null,
          draftContent: 'dirty',
          savedContent: 'clean',
          isDirty: true,
          diskChangedWhileDirty: false,
          chunkState: null,
        },
        {
          id: 't-2',
          lifetime: {},
          kind: 'code',
          title: 'b.ts',
          relPath: 'src/b.ts',
          viewMode: 'code',
          diffLayout: 'unified',
          diffScope: 'head',
          commitHash: null,
          commitShortHash: null,
          targetLine: null,
          jumpNonce: 0,
          loading: false,
          saving: false,
          error: null,
          fileData: null,
          diffData: null,
          draftContent: 'clean',
          savedContent: 'clean',
          isDirty: false,
          diskChangedWhileDirty: false,
          chunkState: null,
        },
      ],
    });

    const html = renderToString(<GlassPeekPanel />);
    expect(html).toContain('data-side="expanded"');
    expect(html).toContain('a.ts');
    expect(html).toContain('b.ts');
    expect(html).toContain('未保存');
  });

  it('keeps surviving panes in stable flat data-pane-slot containers across split and close', () => {
    useWorkspaceStore.setState({ projectRoot: '/repo/aiter', workspaceKind: 'local-project' });
    useTerminalStore.getState().initForProject(SAVED_CONFIG, [CODEX_PRESET]);
    const initialTab = useTerminalStore.getState().tabs[0];
    expect(initialTab).toBeDefined();
    if (!initialTab) return;
    const origPaneId = initialTab.focusedPaneId;

    const singleHtml = renderToString(<SplitTreeView />);
    expect(singleHtml).toContain(`data-pane-slot="${origPaneId}"`);
    expect(singleHtml).toContain('width:100%;height:100%');

    // Horizontal split -> vertical split keeps origPaneId directly inside the same flat stage
    expect(useTerminalStore.getState().splitPane(origPaneId, 'horizontal')).toBe(true);
    const secondPaneId = useTerminalStore.getState().tabs[0]?.focusedPaneId ?? '';
    expect(useTerminalStore.getState().splitPane(secondPaneId, 'vertical')).toBe(true);
    const thirdPaneId = useTerminalStore.getState().tabs[0]?.focusedPaneId ?? '';

    const multiHtml = renderToString(<SplitTreeView />);
    expect(multiHtml).toContain(`data-pane-slot="${origPaneId}"`);
    expect(multiHtml).toContain(`data-pane-slot="${secondPaneId}"`);
    expect(multiHtml).toContain(`data-pane-slot="${thirdPaneId}"`);
    expect(multiHtml.match(/aria-orientation=/g)).toHaveLength(2);

    // Closing a sibling leaves origPaneId mounted with 100% / resized slot
    useTerminalStore.getState().closePaneForce(secondPaneId);
    const afterCloseHtml = renderToString(<SplitTreeView />);
    expect(afterCloseHtml).toContain(`data-pane-slot="${origPaneId}"`);
    expect(afterCloseHtml).toContain(`data-pane-slot="${thirdPaneId}"`);
    expect(afterCloseHtml).not.toContain(`data-pane-slot="${secondPaneId}"`);
    expect(afterCloseHtml.match(/aria-orientation=/g)).toHaveLength(1);
  });

  it('renders SearchSidebarPane with highlighted match lines and truncated summary', () => {
    useWorkspaceStore.setState({ projectRoot: '/repo/aiter', workspaceKind: 'local-project' });
    useSearchStore.setState({
      projectRoot: '/repo/aiter',
      query: 'hello',
      replacement: 'world',
      showReplace: true,
      loading: false,
      error: null,
      result: {
        groups: [
          {
            relPath: 'src/greet.ts',
            matches: [
              {
                lineNumber: 12,
                column: 14,
                matchLength: 5,
                lineText: 'export const helloWorld = true;',
              },
            ],
          },
        ],
        totalMatches: 1,
        totalFiles: 1,
        truncated: false,
        skippedLargeFiles: 0,
      },
    });

    const html = renderToString(<SearchSidebarPane />);
    expect(html).toContain('src/greet.ts');
    expect(html).toContain('<mark');
    expect(html).toContain('hello');
    expect(html).toContain('1 处结果 · 1 个文件');
    expect(html).toContain('全部替换');
  });

  it('renders MarkdownPreview, StructuredPreview, and GlassPeekPanel preview mode without dangerouslySetInnerHTML', () => {
    const mdHtml = renderToString(
      <MarkdownPreview
        relPath="README.md"
        content={'# Title\n\n- [x] Done with `code`\n\n```ts\nconst x = 1;\n```'}
      />,
    );
    expect(mdHtml).toContain('Title');
    expect(mdHtml).toContain('[✓]');
    expect(mdHtml).toContain('const x = 1;');

    const csvHtml = renderToString(
      <StructuredPreview kind="csv" relPath="users.csv" content={'name,role\nAlice,admin'} />,
    );
    expect(csvHtml).toContain('1 行 · 2 列');
    expect(csvHtml).toContain('Alice');

    useWorkspaceStore.setState({ projectRoot: '/repo/aiter', workspaceKind: 'local-project' });
    usePeekStore.setState({
      projectRoot: '/repo/aiter',
      isOpen: true,
      presentation: 'overlay',
      activeTabId: 't-md',
      relPath: 'README.md',
      viewMode: 'preview',
      loading: false,
      error: null,
      draftContent: '# Hello Glass Preview',
      tabs: [
        {
          id: 't-md',
          lifetime: {},
          kind: 'preview',
          title: 'README.md',
          relPath: 'README.md',
          viewMode: 'preview',
          diffLayout: 'unified',
          diffScope: 'head',
          commitHash: null,
          commitShortHash: null,
          targetLine: null,
          jumpNonce: 0,
          loading: false,
          saving: false,
          error: null,
          fileData: {
            relPath: 'README.md',
            content: '# Hello Glass Preview',
            encoding: 'utf-8',
            isBinary: false,
            byteSize: 21,
            truncated: false,
          },
          diffData: null,
          draftContent: '# Hello Glass Preview',
          savedContent: '# Hello Glass Preview',
          isDirty: false,
          diskChangedWhileDirty: false,
          chunkState: null,
        },
      ],
    });
    const peekPreviewHtml = renderToString(<GlassPeekPanel />);
    expect(peekPreviewHtml).toContain('Hello Glass Preview');
    expect(peekPreviewHtml).toContain('预览');
  });

  it('renders dual-zone GitChangesList and GlassPeekPanel hunk controls & commit diff badge', () => {
    const changesHtml = renderToString(
      <GitChangesList
        projectRoot="/repo/aiter"
        entries={{ 'src/a.ts': 'modified', 'README.md': 'modified' }}
        stagedEntries={{ 'src/a.ts': 'modified' }}
        unstagedEntries={{ 'README.md': 'modified' }}
        ahead={2}
        behind={1}
        pulseMap={{}}
        filterQuery=""
        selectedPath="src/a.ts"
        onSelectChange={vi.fn()}
        onSendToTerminal={vi.fn()}
      />,
    );
    expect(changesHtml).toContain('已暂存');
    expect(changesHtml).toContain('更改');
    expect(changesHtml).toContain('插入路径到终端');
    expect(changesHtml).not.toContain('暂存文件');
    expect(changesHtml).not.toContain('取消暂存文件');
    expect(changesHtml).not.toContain('查看源码');
    expect(changesHtml).not.toContain('放弃更改');
    expect(changesHtml).toMatch(/↑(?:<!-- -->)?2/);
    expect(changesHtml).toMatch(/↓(?:<!-- -->)?1/);
    expect(changesHtml).toContain('贮藏 (Stash)');
    expect(changesHtml).toContain('最近提交');

    useWorkspaceStore.setState({ projectRoot: '/repo/aiter', workspaceKind: 'local-project' });
    usePeekStore.setState({
      projectRoot: '/repo/aiter',
      isOpen: true,
      presentation: 'overlay',
      activeTabId: 't-hunk',
      relPath: 'src/a.ts',
      viewMode: 'diff',
      diffScope: 'worktree',
      commitHash: null,
      commitShortHash: null,
      loading: false,
      error: null,
      diffData: {
        relPath: 'src/a.ts',
        originalContent: 'const a = 1;\n',
        modifiedContent: 'const a = 2;\n',
        unifiedPatch:
          'diff --git a/src/a.ts b/src/a.ts\n--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1 +1 @@\n-const a = 1;\n+const a = 2;\n',
        status: 'modified',
        isBinary: false,
        scope: 'worktree',
      },
      tabs: [
        {
          id: 't-hunk',
          lifetime: {},
          kind: 'diff',
          title: 'a.ts',
          relPath: 'src/a.ts',
          viewMode: 'diff',
          diffLayout: 'unified',
          diffScope: 'worktree',
          commitHash: null,
          commitShortHash: null,
          targetLine: null,
          jumpNonce: 0,
          loading: false,
          saving: false,
          error: null,
          fileData: null,
          diffData: {
            relPath: 'src/a.ts',
            originalContent: 'const a = 1;\n',
            modifiedContent: 'const a = 2;\n',
            unifiedPatch:
              'diff --git a/src/a.ts b/src/a.ts\n--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1 +1 @@\n-const a = 1;\n+const a = 2;\n',
            status: 'modified',
            isBinary: false,
            scope: 'worktree',
          },
          draftContent: 'const a = 2;\n',
          savedContent: 'const a = 2;\n',
          isDirty: false,
          diskChangedWhileDirty: false,
          chunkState: null,
        },
      ],
    });
    const hunkHtml = renderToString(<GlassPeekPanel />);
    expect(hunkHtml).toContain('暂存此块');
    expect(hunkHtml).toContain('丢弃此块');
    expect(hunkHtml).toMatch(/#(?:<!-- -->)?1/);

    usePeekStore.setState({
      commitHash: 'abc123456789',
      commitShortHash: 'abc1234',
      tabs: [
        {
          ...(usePeekStore.getState().tabs[0] as NonNullable<
            ReturnType<typeof usePeekStore.getState>['tabs'][0]
          >),
          commitHash: 'abc123456789',
          commitShortHash: 'abc1234',
          diffScope: 'head',
        },
      ],
    });
    const commitHtml = renderToString(<GlassPeekPanel />);
    expect(commitHtml).toMatch(/@(?:<!-- -->)?abc1234/);
    expect(commitHtml).not.toContain('暂存此块');
  });

  it('renders full visible directory tree rows without clamping to 7 rows', () => {
    useWorkspaceStore.setState({
      projectRoot: '/repo/aiter',
      workspaceKind: 'local-project',
      sidebarCollapsed: false,
      sidebarWidth: 260,
    });
    const nodes = Array.from({ length: 16 }, (_, idx) => ({
      name: `file-${idx + 1}.ts`,
      relPath: `file-${idx + 1}.ts`,
      isDir: false,
      isIgnored: false,
    }));
    useTreeStore.setState({
      projectRoot: '/repo/aiter',
      activeView: 'tree',
      childrenByDir: { '': nodes },
      expandedDirs: {},
      filterQuery: '',
      isGitRepo: true,
      gitBranch: 'main',
      gitEntries: {},
    });
    const sidebarHtml = renderToString(<FileSidebar />);
    expect(sidebarHtml).toContain('file-1.ts');
    expect(sidebarHtml).toContain('file-12.ts');
    expect(sidebarHtml).toContain('file-16.ts');
    expect(sidebarHtml).toContain('min-h-full');
  });

  it('expands standalone database workbench terminal once before installing without resetting on effect flush (UX-05)', () => {
    const ws = useWorkspaceStore.getState();
    ws.enterDatabaseWorkbench();
    useTerminalStore.getState().resetWorkspace();
    expect(useWorkspaceStore.getState().dbTerminalOpen).toBe(false);
    expect(useTerminalStore.getState().tabs).toHaveLength(0);

    // Mirrors handleRunInstall in App.tsx for database-workbench.
    useWorkspaceStore.getState().setDbTerminalOpen(true);
    let dbTerminalInitialized = false;
    if (!dbTerminalInitialized) {
      dbTerminalInitialized = true;
      if (useTerminalStore.getState().tabs.length === 0) {
        useTerminalStore.getState().initForScratch([CODEX_PRESET], '/Users/tester');
      }
    }
    const next = useTerminalStore.getState();
    const firstTab = next.tabs.find((t) => t.id === next.activeTabId) ?? next.tabs[0];
    next.launchInstallCommand(
      firstTab?.focusedPaneId ?? null,
      CODEX_PRESET,
      {
        id: 'codex-npm',
        manager: 'npm',
        label: 'npm',
        command: 'npm i -g @openai/codex',
        available: true,
        recommended: true,
      },
      true,
    );

    const installedPaneId = useTerminalStore.getState().tabs[0]?.focusedPaneId ?? '';
    expect(useWorkspaceStore.getState().dbTerminalOpen).toBe(true);
    expect(useTerminalStore.getState().tabs).toHaveLength(1);
    expect(
      useTerminalStore.getState().panes[installedPaneId]?.launchSpec?.installTarget?.presetId,
    ).toBe('codex');

    // Effect guard also checks tabs.length === 0 before re-initializing.
    if (useTerminalStore.getState().tabs.length === 0) {
      useTerminalStore.getState().initForScratch([CODEX_PRESET], '/Users/tester');
    }
    expect(
      useTerminalStore.getState().panes[installedPaneId]?.launchSpec?.installTarget?.presetId,
    ).toBe('codex');
  });
});
