import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const ipcMocks = vi.hoisted(() => ({
  bind: vi.fn<typeof import('@/core/ipc').historyAiSessionBindLatest>(),
  ptyKill: vi.fn(() => Promise.resolve()),
  ptyWrite: vi.fn((_ptyId: string, _data: Uint8Array) => Promise.resolve()),
  windowNotify: vi.fn(() => Promise.resolve()),
}));

vi.mock('@/core/ipc', () => ({
  getCurrentWindowLabel: () => 'main',
  historyAiSessionBindLatest: ipcMocks.bind,
  ptyKill: ipcMocks.ptyKill,
  ptyWrite: ipcMocks.ptyWrite,
  windowNotify: ipcMocks.windowNotify,
  ptyReadTail: vi.fn(() => Promise.resolve({ ptyId: 'pty-1', lines: [] })),
  settingsSave: vi.fn(() => Promise.resolve()),
  openExternalUrl: vi.fn(() => Promise.resolve()),
}));

import type { AiSessionSummary, CliPreset, ProjectConfig } from '@/core/contracts/generated';
import {
  peekClosedHistoryLength,
  popAndRestoreClosedHistory,
  pushClosedHistory,
} from '@/core/shortcuts/closedItemsHistory';
import { useToastStore } from '@/core/toast';
import { useDraftStore } from './draftStore';
import { collectLeafPaneIds } from './splitTree';
import { useTerminalStore } from './store';
import {
  buildLastLayout,
  canClosePaneInWorkspace,
  canCloseTabInWorkspace,
  consumeCrossWindowExactLaunch,
  createLaunchSpec,
  findPresetForSessionCli,
  listAttentionPanes,
  resolveSessionCliKind,
  writeCrossWindowExactLaunch,
} from './storeHelpers';
import { buildPtySpawnRequest } from './xtermHelpers';
import { createSessionBinder, recordAgentSubmission } from './xtermSessionBinder';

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
  order: 2,
};

function makeConfig(
  tabs: NonNullable<ProjectConfig['lastLayout']>['tabs'],
  activeTabId: string | null,
): ProjectConfig {
  return {
    path: '/repo/aiter',
    name: 'aiter',
    lastOpenedAt: '2026-11-24T00:00:00Z',
    gitBranch: 'main',
    autoLaunchPresetId: null,
    sidebarWidth: 240,
    sidebarCollapsed: false,
    lastLayout: { activeTabId, tabs },
    customPresets: [],
    trustLocalBinaries: false,
  };
}

describe('useTerminalStore tab lifecycle and dead-PTY guards', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useTerminalStore.setState({
      tabs: [],
      activeTabId: null,
      panes: {},
      viewportSize: null,
    });
    useToastStore.getState().clearToast();
  });

  it('prevents tab-3 ID collision after initForProject and closes only the new launcher tab', () => {
    const cfg = makeConfig(
      [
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
        {
          id: 'tab-3',
          title: 'Dup',
          customTitle: false,
          focusedLeafIndex: 0,
          zoomedLeafIndex: null,
          root: {
            type: 'leaf',
            presetId: null,
            title: 'Dup',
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
      'tab-3',
    );
    const store = useTerminalStore.getState();
    store.initForProject(cfg, [CODEX_PRESET]);

    const initialTabs = useTerminalStore.getState().tabs;
    expect(initialTabs).toHaveLength(2);
    expect(new Set(initialTabs.map((t) => t.id)).size).toBe(2);

    const codexTab = initialTabs[0];
    expect(codexTab).toBeDefined();
    if (!codexTab) return;
    const codexPaneId = codexTab.focusedPaneId;
    useTerminalStore.getState().launchPanePreset(codexPaneId, CODEX_PRESET, false);
    useTerminalStore.getState().setPanePty(codexPaneId, 'pty-codex-live', 'Codex');

    useTerminalStore.getState().createTab(null);
    useTerminalStore.getState().createTab(null);
    useTerminalStore.getState().createTab(null);

    const afterCreate = useTerminalStore.getState();
    expect(afterCreate.tabs).toHaveLength(5);
    expect(new Set(afterCreate.tabs.map((t) => t.id)).size).toBe(5);
    expect(new Set(afterCreate.tabs.map((t) => t.focusedPaneId)).size).toBe(5);

    const newestTab = afterCreate.tabs[4];
    expect(newestTab).toBeDefined();
    if (!newestTab) return;
    expect(afterCreate.activeTabId).toBe(newestTab.id);
    expect(afterCreate.activeTabId).not.toBe(codexTab.id);
    expect(canCloseTabInWorkspace(afterCreate.tabs, afterCreate.panes, newestTab.id)).toBe(true);
    expect(useTerminalStore.getState().countBusyInTab(newestTab.id)).toBe(0);

    ipcMocks.ptyKill.mockClear();
    useTerminalStore.getState().closeTabForce(newestTab.id);

    const afterClose = useTerminalStore.getState();
    expect(afterClose.tabs.some((t) => t.id === newestTab.id)).toBe(false);
    expect(afterClose.tabs.some((t) => t.id === codexTab.id)).toBe(true);
    expect(ipcMocks.ptyKill).not.toHaveBeenCalledWith('pty-codex-live');
    expect(afterClose.activeTabId).toBe(afterClose.tabs[0]?.id ?? null);
  });

  it('enforces sole-launcher vs running-tab and split-pane closing invariants', () => {
    const store = useTerminalStore.getState();
    store.initForProject(makeConfig([], null), [CODEX_PRESET]);

    const soleTab = useTerminalStore.getState().tabs[0];
    expect(soleTab).toBeDefined();
    if (!soleTab) return;
    const paneId = soleTab.focusedPaneId;

    expect(
      canCloseTabInWorkspace(
        useTerminalStore.getState().tabs,
        useTerminalStore.getState().panes,
        soleTab.id,
      ),
    ).toBe(false);
    expect(
      canClosePaneInWorkspace(
        useTerminalStore.getState().tabs,
        useTerminalStore.getState().panes,
        paneId,
      ),
    ).toBe(false);

    useTerminalStore.getState().closeTabForce(soleTab.id);
    expect(useTerminalStore.getState().tabs[0]?.id).toBe(soleTab.id);

    useTerminalStore.getState().launchPanePreset(paneId, CODEX_PRESET, false);
    useTerminalStore.getState().setPanePty(paneId, 'pty-run-1', 'Codex');
    useTerminalStore.getState().splitPane(paneId, 'horizontal');

    const splitState = useTerminalStore.getState();
    const newPaneId = splitState.tabs[0]?.focusedPaneId;
    expect(newPaneId).toBeDefined();
    if (!newPaneId || newPaneId === paneId) return;

    useTerminalStore.getState().closePaneForce(newPaneId);
    expect(ipcMocks.ptyKill).not.toHaveBeenCalledWith('pty-run-1');

    useTerminalStore.getState().closeTabForce(soleTab.id);
    expect(ipcMocks.ptyKill).toHaveBeenCalledWith('pty-run-1');
    const replacedTab = useTerminalStore.getState().tabs[0];
    expect(replacedTab?.id).not.toBe(soleTab.id);
    expect(useTerminalStore.getState().panes[replacedTab?.focusedPaneId ?? '']?.mode).toBe(
      'launcher',
    );
  });

  it('clears ptyId on exit event, blocks writes to exited panes, and assigns monotonic toast IDs', async () => {
    useTerminalStore.getState().initForProject(makeConfig([], null), [CODEX_PRESET]);
    const paneId = useTerminalStore.getState().tabs[0]?.focusedPaneId ?? '';
    useTerminalStore.getState().launchPanePreset(paneId, CODEX_PRESET, false);
    useTerminalStore.getState().setPanePty(paneId, 'pty-exit-1', 'Codex');
    useTerminalStore.getState().applyExitEvent({ ptyId: 'pty-exit-1', exitCode: 0, signal: null });

    const exitedPane = useTerminalStore.getState().panes[paneId];
    expect(exitedPane?.status).toBe('exited');
    expect(exitedPane?.ptyId).toBeNull();

    const store = useTerminalStore.getState();
    expect(store.injectPathToPane(paneId, 'src/a.ts', '/repo/aiter/src/a.ts')).toBe(false);
    expect(
      await store.injectLineRefToTarget('active', 'src/a.ts', '/repo/aiter/src/a.ts', 1, 2),
    ).toBe(0);
    expect((await store.injectDraftToTarget('active', 'hi')).sent).toBe(0);
    expect((await store.injectDraftToTarget('all', 'hi')).sent).toBe(0);
    expect(ipcMocks.ptyWrite).not.toHaveBeenCalled();
  });

  it('supports tab rename, tab reorder, zoom pane auto-restore, project-root default CWD, and failure AI diagnostics', () => {
    useDraftStore.setState({ open: false, text: '' });
    const store = useTerminalStore.getState();
    store.initForProject(makeConfig([], null), [CODEX_PRESET]);

    const tab1 = useTerminalStore.getState().tabs[0];
    expect(tab1).toBeDefined();
    if (!tab1) return;
    const p1 = tab1.focusedPaneId;

    // Single-pane zoom stays null
    store.toggleZoomPane(p1);
    expect(useTerminalStore.getState().tabs[0]?.zoomedPaneId).toBeNull();

    // New splits default to project root instead of inheriting subdirectory liveCwd
    store.setPanePty(p1, 'pty-shell-1', 'zsh', '/repo/aiter');
    store.setPaneLiveCwd(p1, '/repo/aiter/src-tauri');
    store.splitPane(p1, 'horizontal');
    const p2 = useTerminalStore.getState().tabs[0]?.focusedPaneId ?? '';
    expect(p2).not.toBe(p1);
    expect(useTerminalStore.getState().panes[p2]?.initialCwd).toBeNull();

    // Zoom multi-pane tab, then focus sibling auto-clears zoom
    store.toggleZoomPane(p2);
    expect(useTerminalStore.getState().tabs[0]?.zoomedPaneId).toBe(p2);
    store.focusPane(p1);
    expect(useTerminalStore.getState().tabs[0]?.zoomedPaneId).toBeNull();

    // Custom tab title persists across preset launch and clears when blank
    store.renameTab(tab1.id, 'Backend Shell');
    expect(useTerminalStore.getState().tabs[0]?.title).toBe('Backend Shell');
    expect(useTerminalStore.getState().tabs[0]?.customTitle).toBe(true);
    store.launchPanePreset(p1, CODEX_PRESET, false);
    expect(useTerminalStore.getState().tabs[0]?.title).toBe('Backend Shell');
    store.renameTab(tab1.id, '   ');
    expect(useTerminalStore.getState().tabs[0]?.customTitle).toBe(false);

    // Tab reordering preserves activeTabId and new tabs start from project root
    store.createTab(null);
    const tabsBefore = useTerminalStore.getState().tabs;
    expect(tabsBefore).toHaveLength(2);
    const secondTab = tabsBefore[1];
    if (!secondTab) return;
    expect(useTerminalStore.getState().panes[secondTab.focusedPaneId]?.initialCwd).toBeNull();
    store.reorderTab(secondTab.id, tab1.id);
    expect(useTerminalStore.getState().tabs[0]?.id).toBe(secondTab.id);
    expect(useTerminalStore.getState().activeTabId).toBe(secondTab.id);

    // Failure diagnosis routes to draft when no live AI CLI, or injects to live AI CLI
    expect(store.diagnoseFailedCommand(p2, 'cargo test', 101, 'err line', '/repo/aiter')).toBe(
      'draft',
    );
    expect(useDraftStore.getState().open).toBe(true);
    expect(useDraftStore.getState().text).toContain('cargo test');

    store.setPanePty(p1, 'pty-codex-ai', 'Codex');
    ipcMocks.ptyWrite.mockClear();
    expect(store.diagnoseFailedCommand(p2, 'cargo check', 1, 'bad type', '/repo/aiter')).toBe(
      'sent',
    );
    expect(ipcMocks.ptyWrite).toHaveBeenCalledTimes(1);
    expect(useTerminalStore.getState().activeTabId).toBe(tab1.id);
  });

  it('resumePane kills active pty and switches launchSpec to preset.resumeArgs when supported', () => {
    const store = useTerminalStore.getState();
    const codex: CliPreset = {
      ...CODEX_PRESET,
      resumeArgs: ['resume', '--last'],
    };
    const shell: CliPreset = {
      ...CODEX_PRESET,
      id: 'shell',
      name: 'Shell',
      shortLabel: 'Shell',
      command: '',
      resumeArgs: null,
    };

    store.initForScratch([codex, shell], '/repo/aiter');
    const paneId = useTerminalStore.getState().tabs[0]?.focusedPaneId ?? '';
    store.launchPanePreset(paneId, codex, false);
    store.setPanePty(paneId, 'pty-old-codex', 'Codex');
    ipcMocks.ptyKill.mockClear();

    // Non-resumable preset safely no-ops
    store.resumePane(paneId, shell);
    expect(useTerminalStore.getState().panes[paneId]?.ptyId).toBe('pty-old-codex');

    // Resumable preset kills live PTY and rebuilds launchSpec with resumeArgs
    store.resumePane(paneId, codex);
    expect(ipcMocks.ptyKill).toHaveBeenCalledWith('pty-old-codex');
    const updated = useTerminalStore.getState().panes[paneId];
    expect(updated?.ptyId).toBeNull();
    expect(updated?.launchSpec?.args).toEqual(['resume', '--last']);
  });

  it('launches foundOutsidePath presets via resolved binPath and AITER_EXTRA_PATH_DIR', () => {
    const claude: CliPreset = {
      ...CODEX_PRESET,
      id: 'claude',
      name: 'Claude Code',
      shortLabel: 'Claude',
      command: 'claude',
      args: ['--model', 'sonnet'],
      env: { FORCE_COLOR: '1' },
    };
    const spec = createLaunchSpec(claude, false, {
      installed: true,
      status: 'foundOutsidePath',
      binPath: '/Users/test/.local/bin/claude',
      missingPathDir: '/Users/test/.local/bin',
    });
    expect(spec.command).toBe('/Users/test/.local/bin/claude');
    expect(spec.args).toEqual(['--model', 'sonnet']);
    expect(spec.env).toEqual({
      FORCE_COLOR: '1',
      AITER_EXTRA_PATH_DIR: '/Users/test/.local/bin',
    });
  });

  const npmRecipe = {
    id: 'codex-npm',
    label: 'npm',
    manager: 'npm',
    command: 'npm install -g @openai/codex',
    available: true,
    recommended: true,
  };

  it('launchInstallCommand equips white-box PTY install env and installTarget metadata', () => {
    const store = useTerminalStore.getState();
    store.initForScratch([CODEX_PRESET], '/repo/aiter');
    const paneId = useTerminalStore.getState().tabs[0]?.focusedPaneId ?? '';
    store.setPanePty(paneId, 'pty-prev', 'Shell');
    ipcMocks.ptyKill.mockClear();

    store.launchInstallCommand(paneId, CODEX_PRESET, npmRecipe, true);
    expect(ipcMocks.ptyKill).toHaveBeenCalledWith('pty-prev');

    const pane = useTerminalStore.getState().panes[paneId];
    expect(pane?.mode).toBe('terminal');
    expect(pane?.ptyId).toBeNull();
    expect(pane?.launchSpec?.command).toBeNull();
    expect(pane?.launchSpec?.args).toEqual([]);
    expect(pane?.launchSpec?.env).toBeNull();
    expect(pane?.launchSpec?.installTarget).toEqual({
      recipeId: 'codex-npm',
      presetId: 'codex',
      presetName: 'Codex CLI',
      autoRegisterPath: true,
    });
  });

  it('guards splitPane when pane area is too narrow or MAX_PANES_PER_TAB is reached', () => {
    const store = useTerminalStore.getState();
    store.initForScratch([CODEX_PRESET], '/repo/aiter');
    const firstPaneId = useTerminalStore.getState().tabs[0]?.focusedPaneId ?? '';

    useToastStore.getState().clearToast();
    store.setViewportSize({ width: 480, height: 600 });
    expect(store.splitPane(firstPaneId, 'horizontal')).toBe(false);
    expect(useTerminalStore.getState().tabs[0]?.root.type).toBe('leaf');
    expect(useToastStore.getState().toast?.tone).toBe('info');

    // Vertical split succeeds at height 600 >= 288
    expect(store.splitPane(firstPaneId, 'vertical')).toBe(true);
    expect(Object.keys(useTerminalStore.getState().panes)).toHaveLength(2);

    // Abundant viewport allows splitting up to 9 panes, then blocks the 10th by MAX_PANES_PER_TAB
    store.setViewportSize({ width: 200000, height: 100000 });
    for (let i = 2; i < 9; i += 1) {
      const focused = useTerminalStore.getState().tabs[0]?.focusedPaneId ?? '';
      expect(useTerminalStore.getState().splitPane(focused, 'horizontal')).toBe(true);
    }
    expect(Object.keys(useTerminalStore.getState().panes)).toHaveLength(9);

    const ninthFocused = useTerminalStore.getState().tabs[0]?.focusedPaneId ?? '';
    useToastStore.getState().clearToast();
    expect(useTerminalStore.getState().splitPane(ninthFocused, 'horizontal')).toBe(false);
    expect(Object.keys(useTerminalStore.getState().panes)).toHaveLength(9);
    expect(useToastStore.getState().toast?.tone).toBe('info');
  });

  it('keeps the last 20 closed items and restores the selected project layout', async () => {
    const store = useTerminalStore.getState();
    store.initForProject(makeConfig([], null), [CODEX_PRESET]);

    const initialTab = useTerminalStore.getState().tabs[0];
    if (!initialTab) return;
    store.launchPanePreset(initialTab.focusedPaneId, CODEX_PRESET, false);
    store.setPanePty(initialTab.focusedPaneId, 'pty-main', 'Codex', '/repo/aiter');

    // Create 22 tabs with active presets and close them to verify 20-item FIFO trim
    for (let i = 0; i < 22; i += 1) {
      useTerminalStore.getState().createTab(CODEX_PRESET);
      const tab = useTerminalStore.getState().tabs.at(-1);
      if (!tab) continue;
      useTerminalStore.getState().setPaneLiveCwd(tab.focusedPaneId, `/repo/aiter/pkg-${i}`);
      useTerminalStore.getState().closeTabForce(tab.id);
    }

    expect(peekClosedHistoryLength()).toBe(20);
    expect(await popAndRestoreClosedHistory()).toBe(true);
    const reopenedTab = useTerminalStore.getState().tabs[1];
    expect(reopenedTab).toBeDefined();
    if (!reopenedTab) return;
    expect(useTerminalStore.getState().panes[reopenedTab.focusedPaneId]?.mode).toBe(
      'resume-skeleton',
    );
    expect(useTerminalStore.getState().panes[reopenedTab.focusedPaneId]?.liveCwd).toBe(
      '/repo/aiter/pkg-21',
    );

    store.initForProject(
      makeConfig(
        [
          {
            id: 'snap-1',
            title: 'TimeMachine Tab',
            customTitle: true,
            focusedLeafIndex: 0,
            zoomedLeafIndex: null,
            root: {
              type: 'leaf',
              presetId: 'codex',
              title: 'Codex',
              customTitle: false,
              liveCwd: '/repo/aiter/packages/core',
              worktreeRoot: null,
              worktreeBranch: null,
              aiSessionId: 'sess-xyz',
              ghostTailLines: ['prev line 1', 'prev line 2'],
              workbenchState: null,
            },
          },
        ],
        'snap-1',
      ),
      [CODEX_PRESET],
    );
    const snapped = useTerminalStore.getState();
    expect(snapped.tabs).toHaveLength(1);
    expect(snapped.tabs[0]?.customTitle).toBe(true);
    const snappedPane = snapped.panes[snapped.tabs[0]?.focusedPaneId ?? ''];
    expect(snappedPane?.liveCwd).toBe('/repo/aiter/packages/core');
    expect(snappedPane?.ghostTailLines).toEqual(['prev line 1', 'prev line 2']);
  });

  it('撤回按钮只消费本次关闭，其他对象仍按关闭顺序由快捷键找回', async () => {
    const store = useTerminalStore.getState();
    store.initForProject(makeConfig([], null), []);
    store.createTab();
    const id = useTerminalStore.getState().activeTabId ?? '';
    store.renameTab(id, '联调');
    store.closeTabForce(id);
    const undo = useToastStore.getState().toast?.action;
    expect(undo?.shortcut).toBe('terminal.reopenClosed');
    const reopenFile = vi.fn(() => true);
    pushClosedHistory({ source: 'peek', restore: reopenFile });
    expect(useToastStore.getState().toast).toBeNull();

    undo?.onClick();
    expect(useTerminalStore.getState().tabs.map((tab) => tab.title)).toContain('联调');
    expect(reopenFile).not.toHaveBeenCalled();
    undo?.onClick();
    expect(useTerminalStore.getState().tabs).toHaveLength(2);
    expect(await popAndRestoreClosedHistory()).toBe(true);
    expect(reopenFile).toHaveBeenCalledTimes(1);
    expect(await popAndRestoreClosedHistory()).toBe(false);
  });

  it('批量关闭可一次恢复原标题、顺序和焦点', async () => {
    const store = useTerminalStore.getState();
    store.initForProject(makeConfig([], null), []);
    for (const name of ['A', 'B', 'C', 'D']) {
      if (name !== 'A') store.createTab();
      store.renameTab(useTerminalStore.getState().activeTabId ?? '', name);
    }
    const keep = useTerminalStore.getState().tabs[1];
    if (!keep) throw new Error('缺少第二个视图');
    store.closeOtherTabsForce(keep.id);
    expect(useTerminalStore.getState().tabs).toEqual([keep]);
    expect(await popAndRestoreClosedHistory()).toBe(true);
    const restored = useTerminalStore.getState();
    expect(restored.tabs.map((tab) => tab.title)).toEqual(['A', 'B', 'C', 'D']);
    expect(restored.activeTabId).toBe(restored.tabs[3]?.id);
    expect(peekClosedHistoryLength()).toBe(0);
  });

  it('关闭最后窗格后撤回原视图，保住已经使用的新视图，跨项目的旧撤回失效', () => {
    const store = useTerminalStore.getState();
    const config = makeConfig([], null);
    store.initForProject(config, [CODEX_PRESET]);
    const first = useTerminalStore.getState().tabs[0];
    if (!first) throw new Error('缺少活动视图');
    store.renameTab(first.id, '原来的视图');
    store.launchPanePreset(first.focusedPaneId, CODEX_PRESET);
    store.closePaneForce(first.focusedPaneId);
    useToastStore.getState().toast?.action?.onClick();
    expect(useTerminalStore.getState().tabs.map((tab) => tab.title)).toEqual(['原来的视图']);
    store.closeTabForce(useTerminalStore.getState().activeTabId ?? '');
    const undo = useToastStore.getState().toast?.action;
    store.renameTab(useTerminalStore.getState().activeTabId ?? '', '新工作');
    undo?.onClick();
    expect(useTerminalStore.getState().tabs.map((tab) => tab.title)).toEqual([
      '原来的视图',
      '新工作',
    ]);
    store.closeTabForce(useTerminalStore.getState().activeTabId ?? '');
    const oldUndo = useToastStore.getState().toast?.action;
    store.initForProject({ ...config, path: '/repo/other' }, []);
    expect(useToastStore.getState().toast).toBeNull();
    oldUndo?.onClick();
    expect(useTerminalStore.getState().tabs).toHaveLength(1);
    expect(useTerminalStore.getState().tabs.map((tab) => tab.title)).not.toContain('原来的视图');

    store.createTab();
    store.closeTabForce(useTerminalStore.getState().activeTabId ?? '');
    const projectUndo = useToastStore.getState().toast?.action;
    store.initForScratch([], '/tmp');
    expect(useToastStore.getState().toast).toBeNull();
    projectUndo?.onClick();
    expect(useTerminalStore.getState().tabs).toHaveLength(1);
    expect(peekClosedHistoryLength()).toBe(0);
  });

  it('builds exact aiSessionId resume args, launches exact AI sessions, and writes raw commands', () => {
    const claudePreset: CliPreset = {
      ...CODEX_PRESET,
      id: 'claude',
      name: 'Claude Code',
      shortLabel: 'Claude',
      command: 'claude',
      args: ['--permission-mode', 'plan'],
      resumeArgs: ['--continue'],
    };
    const codexWithFlags: CliPreset = {
      ...CODEX_PRESET,
      args: ['--disable', 'tui_workspace'],
      resumeArgs: ['resume', '--last'],
    };

    expect(createLaunchSpec(claudePreset, true, undefined, 'sess-claude-1').args).toEqual([
      '--permission-mode',
      'plan',
      '--resume',
      'sess-claude-1',
    ]);
    expect(createLaunchSpec(codexWithFlags, true, undefined, 'sess-codex-9').args).toEqual([
      '--disable',
      'tui_workspace',
      'resume',
      'sess-codex-9',
    ]);
    const agyPreset: CliPreset = {
      ...CODEX_PRESET,
      id: 'antigravity',
      name: 'Antigravity CLI',
      shortLabel: 'Antigravity',
      command: 'agy',
      args: [],
      resumeArgs: ['--continue'],
    };
    const opencodePreset: CliPreset = {
      ...CODEX_PRESET,
      id: 'opencode',
      name: 'OpenCode',
      shortLabel: 'OpenCode',
      command: 'opencode',
      args: [],
      resumeArgs: ['--continue'],
    };
    for (const cols of [40, 79, 80, 120]) {
      for (const resume of [false, true]) {
        const launchSpec = createLaunchSpec(
          agyPreset,
          resume,
          undefined,
          resume ? 'conv-agy-1' : null,
        );
        expect(
          buildPtySpawnRequest({
            launchSpec,
            windowLabel: 'main',
            paneId: 'p1',
            cwd: '/repo',
            cols,
            rows: 24,
            pixelWidth: cols * 8,
            pixelHeight: 480,
            colorFgBg: '15;0',
          }),
        ).toMatchObject({ cols, args: resume ? ['--resume', 'conv-agy-1'] : null });
      }
    }
    expect(createLaunchSpec(opencodePreset, true, undefined, 'ses_1').args).toEqual([
      '--session',
      'ses_1',
    ]);
    const resume = createLaunchSpec(opencodePreset, true, undefined, 'ses_1');
    expect(
      buildPtySpawnRequest({
        launchSpec: resume,
        windowLabel: 'main',
        paneId: 'p1',
        cwd: '/repo',
        cols: 80,
        rows: 24,
        pixelWidth: 640,
        pixelHeight: 480,
        colorFgBg: '15;0',
      }),
    ).toMatchObject({ args: ['--session', 'ses_1'] });

    const store = useTerminalStore.getState();
    store.initForProject(makeConfig([], null), [claudePreset, codexWithFlags]);
    expect(store.launchExactAiSession(codexWithFlags, 'sess-codex-9', '/repo/aiter')).toBe(true);

    const focusedId = useTerminalStore.getState().tabs[0]?.focusedPaneId ?? '';
    const resumedPane = useTerminalStore.getState().panes[focusedId];
    expect(resumedPane?.mode).toBe('terminal');
    expect(resumedPane?.aiSessionId).toBe('sess-codex-9');
    expect(resumedPane?.launchSpec?.args).toEqual([
      '--disable',
      'tui_workspace',
      'resume',
      'sess-codex-9',
    ]);

    useTerminalStore.getState().setPanePty(focusedId, 'pty-cmd-1', 'Codex', '/repo/aiter');
    ipcMocks.ptyWrite.mockClear();
    expect(useTerminalStore.getState().writeRawToActivePane('git status\r')).toBe(true);
    expect(ipcMocks.ptyWrite).toHaveBeenCalledTimes(1);
    const written = ipcMocks.ptyWrite.mock.calls[0]?.[1] as Uint8Array | undefined;
    expect(new TextDecoder().decode(written)).toBe('git status\r');
  });

  it('routes launchInstallInAvailablePane into idle launcher or fresh tab without killing active PTY', () => {
    const store = useTerminalStore.getState();
    store.initForProject(makeConfig([], null), [CODEX_PRESET]);

    // 1. Reuses idle focused launcher pane
    const initialTab = useTerminalStore.getState().tabs[0];
    expect(initialTab).toBeDefined();
    if (!initialTab) return;
    useTerminalStore.getState().launchInstallCommand(null, CODEX_PRESET, npmRecipe, true);

    expect(useTerminalStore.getState().tabs).toHaveLength(1);
    const reusedPane = useTerminalStore.getState().panes[initialTab.focusedPaneId];
    expect(reusedPane?.mode).toBe('terminal');
    expect(reusedPane?.launchSpec?.command).toBeNull();
    expect(reusedPane?.launchSpec?.args).toEqual([]);
    expect(reusedPane?.launchSpec?.installTarget?.presetId).toBe('codex');

    store.launchInstallCommand(null, CODEX_PRESET, npmRecipe, true);
    expect(useTerminalStore.getState().tabs).toHaveLength(1);
    if (!reusedPane?.launchSpec) throw new Error('Expected install');
    store.finishPaneInstall(reusedPane.id, reusedPane.launchSpec);
    // 2. When active pane is already running a live PTY, opens a new tab instead of killing it
    useTerminalStore
      .getState()
      .setPanePty(initialTab.focusedPaneId, 'pty-live-1', 'Codex', '/repo/aiter');
    ipcMocks.ptyKill.mockClear();
    useTerminalStore.getState().launchInstallCommand(null, CODEX_PRESET, npmRecipe, false);

    expect(ipcMocks.ptyKill).not.toHaveBeenCalled();
    expect(useTerminalStore.getState().tabs).toHaveLength(2);
    const secondTab = useTerminalStore.getState().tabs[1];
    expect(secondTab).toBeDefined();
    if (!secondTab) return;
    const newPane = useTerminalStore.getState().panes[secondTab.focusedPaneId];
    expect(newPane?.launchSpec?.command).toBeNull();
    expect(newPane?.launchSpec?.installTarget?.recipeId).toBe('codex-npm');
  });

  it('prevents double-opening an already open AI session until it exits', () => {
    const store = useTerminalStore.getState();
    store.initForProject(makeConfig([], null), [CODEX_PRESET]);

    expect(
      store.launchExactAiSession(CODEX_PRESET, 'sess-open-1', '/repo/aiter', {
        title: 'Open Codex Session',
      }),
    ).toBe(true);
    expect(useTerminalStore.getState().tabs).toHaveLength(1);
    const firstTab = useTerminalStore.getState().tabs[0];
    expect(firstTab).toBeDefined();
    if (!firstTab) return;
    const firstPaneId = firstTab.focusedPaneId;

    // Bind a live PTY and switch to a new empty tab so tab 0 is inactive in background
    useTerminalStore.getState().setPanePty(firstPaneId, 'pty-open-1', 'Codex', '/repo/aiter');
    useTerminalStore.getState().createTab(null);
    const secondTabId = useTerminalStore.getState().tabs[1]?.id ?? '';
    expect(secondTabId).not.toBe('');
    expect(useTerminalStore.getState().activeTabId).toBe(secondTabId);
    expect(useTerminalStore.getState().tabs).toHaveLength(2);

    // Trying to exact-resume the same sessionId must focus the existing pane instead of double-opening
    expect(
      useTerminalStore.getState().launchExactAiSession(CODEX_PRESET, 'sess-open-1', '/repo/aiter'),
    ).toBe(true);
    expect(useTerminalStore.getState().tabs).toHaveLength(2);
    expect(useTerminalStore.getState().activeTabId).toBe(firstTab.id);
    expect(useTerminalStore.getState().tabs[0]?.focusedPaneId).toBe(firstPaneId);

    // Exited panes no longer block resuming into a new pane/tab
    useTerminalStore.getState().applyExitEvent({
      ptyId: 'pty-open-1',
      exitCode: 0,
      signal: null,
    });
    useTerminalStore.getState().selectTab(secondTabId);
    expect(
      useTerminalStore.getState().launchExactAiSession(CODEX_PRESET, 'sess-open-1', '/repo/aiter'),
    ).toBe(true);
    expect(useTerminalStore.getState().activeTabId).toBe(secondTabId);
  });

  it('auto-resumes active exact-session AI panes, lazy-loads inactive tabs, and falls back safely without ID or on early exit', () => {
    const shellPreset: CliPreset = {
      ...CODEX_PRESET,
      id: 'shell',
      name: 'Default Shell',
      shortLabel: 'Shell',
      icon: 'cli-shell',
      command: '',
      resumeArgs: null,
      detectBin: null,
    };
    const detectMap = {
      codex: {
        installed: true,
        status: 'inPath' as const,
        binPath: '/usr/bin/codex',
        missingPathDir: null,
      },
    };

    // 1. Active AI tab with exact aiSessionId resumes immediately into live terminal;
    //    active AI tab without aiSessionId stays in slim fallback to avoid `--last` collision;
    //    inactive AI tab with exact aiSessionId stays lazy until selected.
    const cfg = makeConfig(
      [
        {
          id: 't-active-ai',
          title: '重构历史中心',
          customTitle: false,
          focusedLeafIndex: 0,
          zoomedLeafIndex: null,
          root: {
            type: 'split',
            direction: 'horizontal',
            ratio: 0.5,
            first: {
              type: 'leaf',
              presetId: 'codex',
              title: '重构历史中心',
              customTitle: false,
              liveCwd: '/repo/aiter',
              worktreeRoot: null,
              worktreeBranch: null,
              aiSessionId: 'sess-codex-77',
              ghostTailLines: ['> done'],
              workbenchState: null,
            },
            second: {
              type: 'leaf',
              presetId: 'codex',
              title: 'Codex',
              customTitle: false,
              liveCwd: '/repo/aiter',
              worktreeRoot: null,
              worktreeBranch: null,
              aiSessionId: null,
              ghostTailLines: ['> legacy'],
              workbenchState: null,
            },
          },
        },
        {
          id: 't-bg-ai',
          title: '后台分析',
          customTitle: false,
          focusedLeafIndex: 0,
          zoomedLeafIndex: null,
          root: {
            type: 'leaf',
            presetId: 'codex',
            title: '后台分析',
            customTitle: false,
            liveCwd: '/repo/aiter/src',
            worktreeRoot: null,
            worktreeBranch: null,
            aiSessionId: 'sess-codex-88',
            ghostTailLines: [],
            workbenchState: null,
          },
        },
        {
          id: 't-shell',
          title: 'Shell',
          customTitle: false,
          focusedLeafIndex: 0,
          zoomedLeafIndex: null,
          root: {
            type: 'leaf',
            presetId: 'shell',
            title: 'Shell',
            customTitle: false,
            liveCwd: '/repo/aiter/src',
            worktreeRoot: null,
            worktreeBranch: null,
            aiSessionId: null,
            ghostTailLines: [],
            workbenchState: null,
          },
        },
      ],
      't-active-ai',
    );

    const store = useTerminalStore.getState();
    store.initForProject(cfg, [shellPreset, CODEX_PRESET], detectMap);
    const next = useTerminalStore.getState();
    expect(next.tabs).toHaveLength(3);

    const activeTab = next.tabs[0];
    const bgTab = next.tabs[1];
    const shellTab = next.tabs[2];
    expect(activeTab).toBeDefined();
    expect(bgTab).toBeDefined();
    expect(shellTab).toBeDefined();
    if (!activeTab || !bgTab || !shellTab) return;

    const activeFirstId = activeTab.focusedPaneId;
    const exactPane = next.panes[activeFirstId];
    const missingIdPane = Object.values(next.panes).find(
      (p) => p.id !== activeFirstId && p.aiSessionId === null && p.presetId === 'codex',
    );
    const bgPaneBefore = next.panes[bgTab.focusedPaneId];
    const shellPaneBefore = next.panes[shellTab.focusedPaneId];

    expect(exactPane?.mode).toBe('terminal');
    expect(exactPane?.launchSpec?.autoResumed).toBe(true);
    expect(exactPane?.launchSpec?.args).toEqual(['resume', 'sess-codex-77']);
    expect(exactPane?.launchSpec?.title).toBe('重构历史中心');
    expect(missingIdPane?.mode).toBe('resume-skeleton');
    expect(missingIdPane?.resumeFallbackReason).toBe('missing-session-id');
    expect(bgPaneBefore?.mode).toBe('resume-skeleton');
    expect(bgPaneBefore?.resumeFallbackReason).toBe('pending-tab');
    expect(shellPaneBefore?.mode).toBe('resume-skeleton');
    expect(shellPaneBefore?.resumeFallbackReason).toBe('pending-tab');

    // Hydrating a single background resume-skeleton pane wakes ONLY that pane without changing activeTabId
    expect(store.hydratePane(bgTab.focusedPaneId)).toBe(true);
    const afterSingleHydrate = useTerminalStore.getState();
    expect(afterSingleHydrate.activeTabId).toBe(activeTab.id);
    expect(afterSingleHydrate.panes[bgTab.focusedPaneId]?.mode).toBe('terminal');
    expect(afterSingleHydrate.panes[bgTab.focusedPaneId]?.launchSpec?.args).toEqual([
      'resume',
      'sess-codex-88',
    ]);
    expect(afterSingleHydrate.panes[shellTab.focusedPaneId]?.mode).toBe('resume-skeleton');

    // 2. Selecting lazy background tab promotes exact AI pane immediately
    store.selectTab(bgTab.id);
    const afterBgSelect = useTerminalStore.getState();
    const bgPaneAfter = afterBgSelect.panes[bgTab.focusedPaneId];
    expect(bgPaneAfter?.mode).toBe('terminal');
    expect(bgPaneAfter?.resumeFallbackReason).toBeNull();
    expect(bgPaneAfter?.launchSpec?.args).toEqual(['resume', 'sess-codex-88']);

    store.selectTab(shellTab.id);
    expect(useTerminalStore.getState().panes[shellTab.focusedPaneId]?.mode).toBe('terminal');

    // 3. Early non-zero exit (< 8s) on an autoResumed pane degrades cleanly to resume-failed
    store.setPanePty(activeFirstId, 'pty-auto-1', '重构历史中心', '/repo/aiter');
    store.applyExitEvent({ ptyId: 'pty-auto-1', exitCode: 1, signal: null });
    const failedFallback = useTerminalStore.getState().panes[activeFirstId];
    expect(failedFallback?.mode).toBe('resume-skeleton');
    expect(failedFallback?.ptyId).toBeNull();
    expect(failedFallback?.resumeFallbackReason).toBe('resume-failed');
    expect(failedFallback?.aiSessionId).toBe('sess-codex-77');

    // 4. Clean exit (exitCode 0) stays in normal exited terminal state
    store.launchPanePreset(
      bgTab.focusedPaneId,
      CODEX_PRESET,
      true,
      detectMap.codex,
      'sess-codex-88',
    );
    store.setPanePty(bgTab.focusedPaneId, 'pty-auto-2', '后台分析', '/repo/aiter/src');
    store.applyExitEvent({ ptyId: 'pty-auto-2', exitCode: 0, signal: null });
    const normalExited = useTerminalStore.getState().panes[bgTab.focusedPaneId];
    expect(normalExited?.mode).toBe('terminal');
    expect(normalExited?.status).toBe('exited');

    // 5. Wrapped CLI exit OSC (shell stays alive) also degrades auto-resume (CLI-UX-01)
    store.launchPanePreset(
      activeFirstId,
      CODEX_PRESET,
      true,
      detectMap.codex,
      'sess-codex-77',
    );
    store.setPanePty(activeFirstId, 'pty-auto-3', '再续', '/repo/aiter');
    useTerminalStore.setState((state) => {
      const pane = state.panes[activeFirstId];
      if (!pane?.launchSpec) return state;
      return {
        panes: {
          ...state.panes,
          [activeFirstId]: {
            ...pane,
            launchSpec: { ...pane.launchSpec, autoResumed: true },
          },
        },
      };
    });
    store.applyStatusEvent({
      ptyId: 'pty-auto-3',
      state: 'attention',
      bell: false,
      notice: 'AITER_CLI_EXIT:2',
      detectedPorts: [],
      progress: null,
      attentionKind: null,
      statusDetail: null,
      structuredProtocol: false,
    });
    const oscFailed = useTerminalStore.getState().panes[activeFirstId];
    expect(oscFailed?.mode).toBe('resume-skeleton');
    expect(oscFailed?.resumeFallbackReason).toBe('resume-failed');
  });

  it('updates pane session title without overwriting numbered view title and supports view rename/close others/workbench split', () => {
    const store = useTerminalStore.getState();
    store.initForProject(makeConfig([], null), [CODEX_PRESET]);
    const tab = useTerminalStore.getState().tabs[0];
    expect(tab).toBeDefined();
    if (!tab) return;

    const initialViewTitle = tab.title;
    store.setPaneAiSessionId(tab.focusedPaneId, 'sess-99', '重构历史中心');
    expect(useTerminalStore.getState().panes[tab.focusedPaneId]?.title).toBe('重构历史中心');
    expect(useTerminalStore.getState().tabs[0]?.title).toBe(initialViewTitle);

    store.renameTab(tab.id, '我的固定视图');
    store.setPaneAiSessionId(tab.focusedPaneId, 'sess-100', '新对话标题');
    expect(useTerminalStore.getState().panes[tab.focusedPaneId]?.title).toBe('新对话标题');
    expect(useTerminalStore.getState().tabs[0]?.title).toBe('我的固定视图');

    store.renameTab(tab.id, '  ');
    expect(useTerminalStore.getState().tabs[0]?.customTitle).toBe(false);
    expect(useTerminalStore.getState().tabs[0]?.title).toBe(initialViewTitle);

    // Creating a second view yields an incremented numbered view title
    store.createTab(null);
    expect(useTerminalStore.getState().tabs).toHaveLength(2);
    expect(useTerminalStore.getState().tabs[1]?.title).not.toBe(initialViewTitle);

    // Close other views keeps only the chosen view
    const secondViewId = useTerminalStore.getState().tabs[1]?.id ?? '';
    store.closeOtherTabsForce(secondViewId);
    expect(useTerminalStore.getState().tabs).toHaveLength(1);
    expect(useTerminalStore.getState().activeTabId).toBe(secondViewId);

    // Insert embedded workbench pane in all 4 directions without mutating view title
    const rootPaneId = useTerminalStore.getState().tabs[0]?.focusedPaneId ?? '';
    const wbRight = store.insertWorkbenchPane(rootPaneId, 'right', 'db.rs');
    expect(wbRight).toBeTruthy();
    expect(useTerminalStore.getState().panes[wbRight ?? '']?.mode).toBe('workbench');
    const wbTop = store.insertWorkbenchPane(rootPaneId, 'top', 'top.rs');
    const wbLeft = store.insertWorkbenchPane(rootPaneId, 'left', 'left.rs');
    const wbBottom = store.insertWorkbenchPane(rootPaneId, 'bottom', 'bottom.rs');
    expect(wbTop && wbLeft && wbBottom).toBeTruthy();

    store.setPendingExactLaunch({
      cliType: 'codex',
      sessionId: 'sess-welcome-1',
      cwd: '/repo/aiter',
      title: '从欢迎页续接的会话',
    });
    store.initForProject(makeConfig([], null), [CODEX_PRESET]);
    const afterBoot = useTerminalStore.getState();
    expect(afterBoot.pendingExactLaunch).toBeNull();
    const launchedPane = afterBoot.panes[afterBoot.tabs[0]?.focusedPaneId ?? ''];
    expect(launchedPane?.mode).toBe('terminal');
    expect(launchedPane?.aiSessionId).toBe('sess-welcome-1');
    expect(launchedPane?.title).toBe('从欢迎页续接的会话');
    expect(afterBoot.tabs[0]?.customTitle).toBe(false);
  });

  it('skips remote SSH panes on broadcast by default unless explicitly included', async () => {
    const store = useTerminalStore.getState();
    store.initForProject(makeConfig([], null), [CODEX_PRESET]);
    const tab = useTerminalStore.getState().tabs[0];
    expect(tab).toBeDefined();
    if (!tab) return;

    store.launchPanePreset(tab.focusedPaneId, CODEX_PRESET, false);
    store.setPanePty(tab.focusedPaneId, 'pty-local-1', 'Claude', '/repo/aiter');

    store.openSshSession(
      {
        id: 'ssh-prod-1',
        name: 'prod-api',
        group: null,
        host: '10.0.1.8',
        port: 22,
        username: 'deploy',
        authMethod: 'agent',
        privateKeyPath: null,
        secretRefId: null,
        jumpHostId: null,
        defaultRemoteDir: '/srv/app',
        envTag: 'prod',
        env: null,
        source: 'aiter',
        role: 'server',
        roleOverride: null,
        pinnedProjectRoots: [],
        workbenchVisible: true,
        lastConnectedAtMs: null,
      },
      'split-right',
    );
    const updatedTab = useTerminalStore.getState().tabs[0];
    const sshPaneId = updatedTab?.focusedPaneId ?? '';
    useTerminalStore.getState().setPanePty(sshPaneId, 'pty-ssh-1', 'prod-api', '/srv/app');

    expect(useTerminalStore.getState().countActiveTabBroadcastTargets()).toEqual({
      localRunning: 1,
      remoteSshRunning: 1,
    });

    expect((await store.injectDraftToTarget('all', 'refactor this')).sent).toBe(1);
    expect(await store.injectSnippetToTarget('all', 'src/a.ts', 1, 2, 'x')).toBe(1);
    expect((await store.injectDraftToTarget('all', 'check logs', true)).sent).toBe(2);

    ipcMocks.ptyWrite.mockClear();
    let finish = () => {};
    ipcMocks.ptyWrite
      .mockImplementationOnce(
        () =>
          new Promise<void>((resolve) => {
            finish = resolve;
          }),
      )
      .mockRejectedValueOnce(new Error('closed'));
    const pending = store.injectDraftToTarget('all', 'partial', true);
    expect(ipcMocks.ptyWrite.mock.calls.map(([id]) => id)).toEqual(['pty-local-1', 'pty-ssh-1']);
    finish();
    const delivery = await pending;
    expect(delivery).toEqual({ sent: 1, failed: [sshPaneId] });
    ipcMocks.ptyWrite.mockClear();
    expect(await store.injectDraftToTarget('all', 'partial', true, delivery.failed)).toEqual({
      sent: 1,
      failed: [],
    });
    expect(ipcMocks.ptyWrite.mock.calls.map(([id]) => id)).toEqual(['pty-ssh-1']);
  });

  it('tracks OSC 9;4 progress without raising Attention and tracks OSC 0/2 micro-title', () => {
    const store = useTerminalStore.getState();
    store.initForProject(makeConfig([], null), [CODEX_PRESET]);
    const paneId = useTerminalStore.getState().tabs[0]?.focusedPaneId ?? '';
    store.launchPanePreset(paneId, CODEX_PRESET, false);
    store.setPanePty(paneId, 'pty-prog-1', 'Codex');

    store.applyStatusEvent({
      ptyId: 'pty-prog-1',
      state: 'running',
      bell: false,
      notice: null,
      detectedPorts: [],
      progress: { state: 'normal', percent: 55 },
      attentionKind: null,
      statusDetail: null,
      structuredProtocol: false,
    });

    let pane = useTerminalStore.getState().panes[paneId];
    expect(pane?.status).toBe('running');
    expect(pane?.unreadAttention).toBe(false);
    expect(pane?.progress).toEqual({ state: 'normal', percent: 55 });

    store.applyStatusEvent({
      ptyId: 'pty-prog-1',
      state: 'running',
      bell: false,
      notice: null,
      detectedPorts: [],
      progress: { state: 'clear', percent: null },
      attentionKind: null,
      statusDetail: null,
      structuredProtocol: false,
    });
    store.setPaneOscTitle(paneId, 'Indexing tests...');

    pane = useTerminalStore.getState().panes[paneId];
    expect(pane?.progress).toBeNull();
    expect(pane?.oscTitle).toBe('Indexing tests...');
  });

  it('orders attention panes FIFO across tabs, jumps with Cmd+Shift+U, and dequeues on user input', () => {
    const store = useTerminalStore.getState();
    store.initForProject(makeConfig([], null), [CODEX_PRESET]);
    const tab1 = useTerminalStore.getState().tabs[0];
    if (!tab1) return;
    const p1 = tab1.focusedPaneId;
    store.launchPanePreset(p1, CODEX_PRESET, false);
    store.setPanePty(p1, 'pty-fifo-1', 'Claude');

    store.createTab(CODEX_PRESET);
    const tab2 = useTerminalStore.getState().tabs[1];
    if (!tab2) return;
    const p2 = tab2.focusedPaneId;
    store.setPanePty(p2, 'pty-fifo-2', 'Codex');

    // Currently viewing tab2/p2, make p1 and p2 request attention cleanly in order
    useTerminalStore.setState((s) => {
      const pane1 = s.panes[p1];
      const pane2 = s.panes[p2];
      if (!pane1 || !pane2) return s;
      return {
        panes: {
          ...s.panes,
          [p2]: { ...pane2, status: 'attention', attentionSinceMs: 200, attentionKind: 'question' },
          [p1]: {
            ...pane1,
            status: 'attention',
            unreadAttention: true,
            attentionSinceMs: 100,
            attentionKind: 'permission',
          },
        },
      };
    });

    const queue = listAttentionPanes(
      useTerminalStore.getState().tabs,
      useTerminalStore.getState().panes,
    );
    expect(queue.map((q) => q.paneId)).toEqual([p1, p2]);

    expect(useTerminalStore.getState().jumpNextAttention()).toBe(true);
    expect(useTerminalStore.getState().activeTabId).toBe(tab1.id);

    // User input immediately dequeues p1, leaving only p2
    useTerminalStore.getState().markPaneUserInput(p1);
    const afterInput = listAttentionPanes(
      useTerminalStore.getState().tabs,
      useTerminalStore.getState().panes,
    );
    expect(afterInput.map((q) => q.paneId)).toEqual([p2]);

    expect(useTerminalStore.getState().jumpNextAttention()).toBe(true);
    expect(useTerminalStore.getState().activeTabId).toBe(tab2.id);
  });

  it('supports prompt/OSC auto-title, manual renamePane persistence, and preset default title sync for Antigravity panes', () => {
    const agyPreset = {
      ...CODEX_PRESET,
      id: 'antigravity',
      name: 'Antigravity CLI',
      shortLabel: 'Antigravity',
      icon: 'cli-antigravity' as const,
      command: 'agy',
      args: [],
      resumeArgs: ['--continue'],
    };
    const store = useTerminalStore.getState();
    store.initForProject(makeConfig([], null), [agyPreset]);
    const tab = useTerminalStore.getState().tabs[0];
    if (!tab) return;
    const paneId = tab.focusedPaneId;
    store.launchPanePreset(paneId, agyPreset, false);
    const runningLaunch = useTerminalStore.getState().panes[paneId]?.launchSpec;
    store.setPanePty(paneId, 'pty-agy-1', 'Antigravity');
    expect(useTerminalStore.getState().panes[paneId]?.title).toBe('Antigravity');

    // Generic OSC title does not overwrite preset title
    store.setPaneOscTitle(paneId, 'Antigravity');
    expect(useTerminalStore.getState().panes[paneId]?.title).toBe('Antigravity');

    // First submitted prompt updates non-custom Antigravity pane title
    store.setPanePromptTitle(paneId, '查看下"dev-doc/安全审计报告与最终技术架构方案.md"');
    expect(useTerminalStore.getState().panes[paneId]?.title).toBe(
      '查看下"dev-doc/安全审计报告与最终技术架构方案.md"',
    );

    // Manual renamePane locks customTitle across OSC/session updates and layout round-trip
    store.renamePane(paneId, '合约审计终端');
    expect(useTerminalStore.getState().panes[paneId]?.launchSpec).toBe(runningLaunch);
    expect(useTerminalStore.getState().panes[paneId]?.title).toBe('合约审计终端');
    expect(useTerminalStore.getState().panes[paneId]?.customTitle).toBe(true);
    store.setPaneOscTitle(paneId, 'Other dynamic title');
    store.setPaneAiSessionId(paneId, 'sess-lock', 'Auto title should not override');
    expect(useTerminalStore.getState().panes[paneId]?.title).toBe('合约审计终端');

    // Clearing renamePane restores the current preset shortLabel
    store.renamePane(paneId, '   ');
    expect(useTerminalStore.getState().panes[paneId]?.launchSpec).toBe(runningLaunch);
    expect(useTerminalStore.getState().panes[paneId]?.customTitle).toBe(false);
    expect(useTerminalStore.getState().panes[paneId]?.title).toBe('Antigravity');
  });

  it('preserves multi-split pane order, prompt titles, worktree metadata, and OSC noise immunity across layout restore', () => {
    const agyPreset = {
      ...CODEX_PRESET,
      id: 'antigravity',
      name: 'Antigravity CLI',
      shortLabel: 'Antigravity',
      icon: 'cli-antigravity' as const,
      command: 'agy',
      args: [],
      resumeArgs: ['--continue'],
    };
    const store = useTerminalStore.getState();
    store.initForProject(makeConfig([], null), [agyPreset]);
    const tab0 = useTerminalStore.getState().tabs[0];
    expect(tab0).toBeDefined();
    if (!tab0) return;

    // Split 3 panes: Top-Left (p1), Bottom-Left (p3), Right (p2)
    const p1 = tab0.focusedPaneId;
    store.launchPanePreset(p1, agyPreset, false);
    expect(store.splitPane(p1, 'horizontal')).toBe(true);
    const p2 = useTerminalStore.getState().tabs[0]?.focusedPaneId ?? '';
    store.launchPanePreset(p2, agyPreset, false, undefined, null, {
      root: '/repo/aiter-wt',
      branch: 'feat/wt-right',
    });
    expect(store.splitPane(p1, 'vertical')).toBe(true);
    const p3 = useTerminalStore.getState().tabs[0]?.focusedPaneId ?? '';
    store.launchPanePreset(p3, agyPreset, false);

    // Oh-My-Zsh / CLI invocation OSC noise must NEVER overwrite titles or set noisy oscTitle
    store.setPaneOscTitle(p1, 'tester@MacBook-Pro: ~/aiter');
    store.setPaneOscTitle(p2, 'agy --log-file /tmp/pty-2.log');
    expect(useTerminalStore.getState().panes[p1]?.title).toBe('Antigravity');
    expect(useTerminalStore.getState().panes[p1]?.oscTitle).toBeNull();
    expect(useTerminalStore.getState().panes[p2]?.title).toBe('Antigravity');

    // User submits prompts out-of-order (p2 first, then p1; p3 left untouched)
    store.setPanePromptTitle(p2, '我感觉终端输入有点卡顿');
    store.setPanePromptTitle(p1, '如果还需要再加一个皮肤你觉得加什么？');

    // Later session binding with English summary must NOT clobber user's promptTitled Chinese title
    store.setPaneAiSessionId(p1, 'conv-top-left', 'Game Skin Addition Idea');
    store.setPaneAiSessionId(p2, 'conv-right', 'Terminal Lag Causes Discussion');
    expect(useTerminalStore.getState().panes[p1]?.title).toBe(
      '如果还需要再加一个皮肤你觉得加什么？',
    );
    expect(useTerminalStore.getState().panes[p2]?.title).toBe('我感觉终端输入有点卡顿');
    expect(useTerminalStore.getState().panes[p3]?.aiSessionId).toBeNull();
    expect(useTerminalStore.getState().panes[p3]?.title).toBe('Antigravity');

    // Serialize -> fresh initForProject restore preserves exact visual slot order [Top-Left, Bottom-Left, Right]
    const stateBeforeSave = useTerminalStore.getState();
    const savedLayout = buildLastLayout(
      stateBeforeSave.tabs,
      stateBeforeSave.activeTabId,
      stateBeforeSave.panes,
    );
    store.initForProject({ ...makeConfig([], null), lastLayout: savedLayout }, [agyPreset], {
      antigravity: {
        installed: true,
        status: 'inPath',
        binPath: '/usr/local/bin/agy',
        missingPathDir: null,
      },
    });

    const restoredState = useTerminalStore.getState();
    const restoredTab = restoredState.tabs[0];
    expect(restoredTab).toBeDefined();
    if (!restoredTab) return;
    const restoredLeaves = collectLeafPaneIds(restoredTab.root).map(
      (id) => restoredState.panes[id],
    );
    expect(restoredLeaves).toHaveLength(3);
    // Slot 0 (Top-Left): conv-top-left
    expect(restoredLeaves[0]?.aiSessionId).toBe('conv-top-left');
    expect(restoredLeaves[0]?.title).toBe('如果还需要再加一个皮肤你觉得加什么？');
    expect(restoredLeaves[0]?.mode).toBe('terminal');
    // Slot 1 (Bottom-Left): untouched -> safe resume-skeleton (never steals another pane's session!)
    expect(restoredLeaves[1]?.aiSessionId).toBeNull();
    expect(restoredLeaves[1]?.mode).toBe('resume-skeleton');
    expect(restoredLeaves[1]?.resumeFallbackReason).toBe('missing-session-id');
    // Slot 2 (Right): conv-right + preserved worktree root & branch
    expect(restoredLeaves[2]?.aiSessionId).toBe('conv-right');
    expect(restoredLeaves[2]?.title).toBe('我感觉终端输入有点卡顿');
    expect(restoredLeaves[2]?.worktreeRoot).toBe('/repo/aiter-wt');
    expect(restoredLeaves[2]?.worktreeBranch).toBe('feat/wt-right');
    expect(restoredLeaves[2]?.launchSpec?.cwdOverride).toBe('/repo/aiter-wt');
  });

  it('short-circuits applyStatusEvent without cloning panes when status, ports, and progress are unchanged', () => {
    const store = useTerminalStore.getState();
    store.initForProject(makeConfig([], null), [CODEX_PRESET], {});
    store.createTab(CODEX_PRESET);
    const activeId = useTerminalStore.getState().activeTabId;
    const tab = useTerminalStore.getState().tabs.find((t) => t.id === activeId);
    expect(tab).toBeDefined();
    if (!tab) return;
    const paneId = tab.focusedPaneId;
    store.setPanePty(paneId, 'pty-hot-1', 'Codex', '/repo/aiter', null);

    store.applyStatusEvent({
      ptyId: 'pty-hot-1',
      state: 'running',
      bell: false,
      notice: null,
      detectedPorts: [5173],
      progress: { state: 'normal', percent: 42 },
      attentionKind: null,
      statusDetail: null,
      structuredProtocol: true,
    });
    const panesRefAfterFirst = useTerminalStore.getState().panes;
    const paneEntryAfterFirst = panesRefAfterFirst[paneId];

    store.applyStatusEvent({
      ptyId: 'pty-hot-1',
      state: 'running',
      bell: false,
      notice: null,
      detectedPorts: [5173],
      progress: { state: 'normal', percent: 42 },
      attentionKind: null,
      statusDetail: null,
      structuredProtocol: true,
    });
    expect(useTerminalStore.getState().panes).toBe(panesRefAfterFirst);
    expect(useTerminalStore.getState().panes[paneId]).toBe(paneEntryAfterFirst);
  });

  it('resumes a cross-window session in a fresh tab when the focused terminal is busy', () => {
    const store = useTerminalStore.getState();
    store.initForProject(makeConfig([], null), [CODEX_PRESET]);
    const existing = useTerminalStore.getState().tabs[0]?.focusedPaneId ?? '';
    store.launchPanePreset(existing, CODEX_PRESET, false);
    const request = {
      cliType: 'codex' as const,
      sessionId: 'sess-cross-project',
      cwd: '/repo/aiter',
      title: '跨窗口续接',
    };
    expect(store.resumeCrossWindowSession(request)).toBe(true);
    const { tabs, panes } = useTerminalStore.getState();
    expect(tabs).toHaveLength(2);
    expect(tabs[0]?.focusedPaneId).toBe(existing);
    expect(panes[existing]?.mode).toBe('terminal');
    expect(tabs[1]?.id).toBe(useTerminalStore.getState().activeTabId);
    const resumed = panes[tabs[1]?.focusedPaneId ?? ''];
    expect(resumed?.aiSessionId).toBe(request.sessionId);
    expect(resumed?.launchSpec?.args.slice(-2)).toEqual(['resume', request.sessionId]);
  });

  it('matches Windows CLI presets and consumes cross-window exact launch requests', () => {
    expect(resolveSessionCliKind('custom', 'C:\\Users\\dev\\.local\\bin\\agy.exe')).toBe(
      'antigravity',
    );
    const agyPreset: CliPreset = {
      ...CODEX_PRESET,
      id: 'cli-agy-custom',
      icon: 'cli-antigravity',
      command: 'C:\\bin\\agy.cmd',
    };
    expect(findPresetForSessionCli([agyPreset], 'antigravity')?.id).toBe('cli-agy-custom');

    const subscribe = vi.fn();
    const storage = new Map<string, string>();
    vi.stubGlobal('window', {
      localStorage: {
        setItem: (k: string, v: string) => void storage.set(k, v),
        getItem: (k: string) => storage.get(k) ?? null,
        removeItem: (k: string) => void storage.delete(k),
      },
      addEventListener: subscribe,
      removeEventListener: vi.fn(),
    });
    const store = useTerminalStore.getState();
    store.resetWorkspace();
    const detach = store.subscribeCrossWindowExactLaunch();
    try {
      writeCrossWindowExactLaunch('main', {
        cliType: 'antigravity',
        sessionId: 'sess-agy-win',
        cwd: 'D:/work/repo',
        title: 'Windows 续接',
      });
      const notify = subscribe.mock.calls.find(([event]) => event === 'storage')?.[1];
      const [key, newValue] = Array.from(storage.entries())[0] ?? [];
      notify({ key, newValue });
      expect(storage.size).toBe(1);
      store.initForProject(makeConfig([], null), [agyPreset], {}, 'main');
      notify({ key, newValue });
      const stateAfter = useTerminalStore.getState();
      const pane = stateAfter.panes[stateAfter.tabs[0]?.focusedPaneId ?? ''];
      expect(pane?.mode).toBe('terminal');
      expect(pane?.aiSessionId).toBe('sess-agy-win');
      expect(pane?.title).toBe('Windows 续接');
      expect(stateAfter.tabs).toHaveLength(1);
      expect(stateAfter.tabs[0]?.root).toMatchObject({ type: 'leaf', paneId: pane?.id });
      expect(Object.keys(stateAfter.panes)).toHaveLength(1);
      expect(consumeCrossWindowExactLaunch('main')).toBeNull();
    } finally {
      detach();
      vi.unstubAllGlobals();
    }
  });
});

describe('AI session binding', () => {
  const cwd = '/repo/aiter';
  function found(cliType: AiSessionSummary['cliType'], sessionId: string): AiSessionSummary {
    return {
      id: cliType + sessionId,
      cliType,
      sessionId,
      cwd,
      gitBranch: null,
      title: 'Child',
      preview: '',
      messageCount: 1,
      pinned: false,
      archived: false,
      updatedAt: new Date().toISOString(),
    };
  }
  function launch(cli: AiSessionSummary['cliType'], initialPromptHint?: string) {
    const preset = { ...CODEX_PRESET, id: cli, command: cli };
    const state = useTerminalStore.getState();
    state.initForProject(makeConfig([], null), [preset]);
    const id = useTerminalStore.getState().tabs[0]?.focusedPaneId ?? '';
    state.launchPanePreset(id, preset, false, undefined, null, null, initialPromptHint);
    const assignedSessionId = cli === 'claude' ? 'child' : null;
    state.setPanePty(id, 'pty', cli, cwd, assignedSessionId);
    const binder = createSessionBinder(id, cli, cwd);
    binder.setSpawnContext({ ptyId: 'pty', cwd, spawnedAtMs: Date.now(), assignedSessionId });
    return { binder, id, preset, assignedSessionId };
  }
  beforeEach(() => {
    ipcMocks.bind.mockReset().mockResolvedValue(null);
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });
  it.each(['claude', 'codex', 'opencode', 'antigravity'] as const)(
    'binds confirmed %s delegated prompts without human input and restores the same task',
    async (cli) => {
      const native = cli !== 'opencode';
      const { id, binder, preset, assignedSessionId } = launch(
        cli,
        native ? 'Inspect repo' : undefined,
      );
      ipcMocks.bind.mockResolvedValueOnce(found(cli, 'child'));
      if (!native) recordAgentSubmission(id, 'pty', 'Inspect repo');
      await vi.advanceTimersByTimeAsync(600);
      expect(ipcMocks.bind).toHaveBeenCalledWith(
        expect.objectContaining({
          promptHint: 'Inspect repo',
          ptyId: 'pty',
          expectedSessionId: assignedSessionId,
        }),
      );
      binder.dispose();
      const state = useTerminalStore.getState();
      expect(state.panes[id]?.aiSessionId).toBe('child');
      const saved = buildLastLayout(state.tabs, state.activeTabId, state.panes);
      state.initForProject(makeConfig(saved.tabs, saved.activeTabId), [preset]);
      const restored = Object.values(useTerminalStore.getState().panes)[0];
      expect(restored?.launchSpec?.args).toEqual(
        createLaunchSpec(preset, true, undefined, 'child').args,
      );
    },
  );
  it('does not claim assigned IDs without a submission or after a PTY changes', async () => {
    const { binder, id } = launch('claude');
    recordAgentSubmission(id, 'other', 'Wrong pty');
    recordAgentSubmission('wrong', 'pty', 'Wrong pane');
    await vi.advanceTimersByTimeAsync(11_000);
    expect(ipcMocks.bind).not.toHaveBeenCalled();
    recordAgentSubmission(id, 'pty', 'First task');
    useTerminalStore.getState().setPanePty(id, 'new', 'Claude', cwd);
    binder.setSpawnContext({ ptyId: 'new', cwd, spawnedAtMs: Date.now() });
    recordAgentSubmission(id, 'pty', 'Old command');
    await vi.advanceTimersByTimeAsync(11_000);
    expect(ipcMocks.bind).not.toHaveBeenCalled();
    binder.dispose();
  });
  it('discards stale IPC answers after a reset or PTY replacement', async () => {
    const { binder, id } = launch('codex');
    for (const event of ['reset', 'replace']) {
      ipcMocks.bind.mockImplementationOnce(
        () => new Promise((resolve) => setTimeout(() => resolve(found('codex', 'stale')), 10)),
      );
      binder.setPromptHint('first…');
      binder.schedule([0], true);
      await vi.advanceTimersByTimeAsync(0);
      expect(ipcMocks.bind).toHaveBeenLastCalledWith(
        expect.objectContaining({ promptHint: 'first…' }),
      );
      if (event === 'reset') binder.notifySessionResetCommand();
      else useTerminalStore.getState().setPanePty(id, 'replacement', 'codex', cwd);
      await vi.advanceTimersByTimeAsync(10);
      expect(useTerminalStore.getState().panes[id]?.aiSessionId).toBeNull();
    }
    binder.dispose();
  });

  it('resumes a custom CLI preset by bound aiSessionId even when resumeArgs is empty', () => {
    const tabId = useTerminalStore.getState().activeTabId ?? '';
    const paneId =
      useTerminalStore.getState().tabs.find((t) => t.id === tabId)?.focusedPaneId ?? '';
    const customClaude = {
      id: 'custom-claude-work',
      name: 'Work Claude',
      shortLabel: 'Work Claude',
      icon: 'cli-custom' as const,
      command: '/usr/local/bin/claude',
      args: [],
      resumeArgs: [],
      env: null,
      detectBin: 'claude',
      enabled: true,
      order: 10,
      fileRefTemplate: '@{{relPath}} ',
      lineRefTemplate: '@{{relPath}}:{{startLine}}-{{endLine}} ',
      newlineSequence: '\n',
      imagePasteMode: 'path' as const,
      triggers: [],
      builtin: false,
    };
    useTerminalStore.setState((s) => ({
      panes: {
        ...s.panes,
        [paneId]: {
          ...(s.panes[paneId] as NonNullable<(typeof s.panes)[string]>),
          aiSessionId: 'sess-custom-42',
        },
      },
    }));
    useTerminalStore.getState().resumePane(paneId, customClaude);
    const updated = useTerminalStore.getState().panes[paneId];
    expect(updated?.mode).toBe('terminal');
    expect(updated?.launchSpec?.args).toEqual(['--resume', 'sess-custom-42']);
  });
});
