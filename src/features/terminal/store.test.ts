import { beforeEach, describe, expect, it, vi } from 'vitest';

const ipcMocks = vi.hoisted(() => ({
  ptyKill: vi.fn(() => Promise.resolve()),
  ptyWrite: vi.fn(() => Promise.resolve()),
  ptyWriteBatch: vi.fn(() => Promise.resolve()),
  windowNotify: vi.fn(() => Promise.resolve()),
}));

vi.mock('@/core/ipc', () => ({
  getCurrentWindowLabel: () => 'main',
  ptyKill: ipcMocks.ptyKill,
  ptyWrite: ipcMocks.ptyWrite,
  ptyWriteBatch: ipcMocks.ptyWriteBatch,
  windowNotify: ipcMocks.windowNotify,
  settingsSave: vi.fn(() => Promise.resolve()),
  openExternalUrl: vi.fn(() => Promise.resolve()),
}));

import type { CliPreset, ProjectConfig } from '@/core/contracts/generated';
import { useSkinStore } from '@/skins';
import { useDraftStore } from './draftStore';
import { useTerminalStore } from './store';
import { canClosePaneInWorkspace, canCloseTabInWorkspace, createLaunchSpec } from './storeHelpers';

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
  };
}

describe('useTerminalStore tab lifecycle and dead-PTY guards', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useTerminalStore.setState({
      tabs: [],
      activeTabId: null,
      panes: {},
      toast: null,
      viewportSize: null,
    });
  });

  it('prevents tab-3 ID collision after initForProject and closes only the new launcher tab', () => {
    const cfg = makeConfig(
      [
        {
          id: 'tab-3',
          title: 'Codex',
          root: { type: 'leaf', presetId: 'codex', title: 'Codex' },
        },
        {
          id: 'tab-3',
          title: 'Dup',
          root: { type: 'leaf', presetId: null, title: 'Dup' },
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

  it('clears ptyId on exit event, blocks writes to exited panes, and assigns monotonic toast IDs', () => {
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
    expect(store.injectLineRefToTarget('active', 'src/a.ts', '/repo/aiter/src/a.ts', 1, 2)).toBe(0);
    expect(store.sendBracketedTextToActivePane('hi')).toBe(false);
    expect(store.broadcastBracketedTextToActiveTab('hi')).toBe(0);
    expect(ipcMocks.ptyWrite).not.toHaveBeenCalled();

    store.showToast('first', 'info');
    const firstId = useTerminalStore.getState().toast?.id ?? 0;
    store.showToast('second', 'error');
    const secondId = useTerminalStore.getState().toast?.id ?? 0;
    expect(secondId).toBeGreaterThan(firstId);
    store.clearToast();
    expect(useTerminalStore.getState().toast).toBeNull();
  });

  it('supports tab rename, tab reorder, zoom pane auto-restore, liveCwd inheritance, and failure AI diagnostics', () => {
    useSkinStore.setState({ inheritPaneCwd: true });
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

    // Inherit liveCwd into new split and new tab
    store.setPanePty(p1, 'pty-shell-1', 'zsh', '/repo/aiter');
    store.setPaneLiveCwd(p1, '/repo/aiter/src-tauri');
    store.splitPane(p1, 'horizontal');
    const p2 = useTerminalStore.getState().tabs[0]?.focusedPaneId ?? '';
    expect(p2).not.toBe(p1);
    expect(useTerminalStore.getState().panes[p2]?.initialCwd).toBe('/repo/aiter/src-tauri');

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

    // Tab reordering preserves activeTabId
    store.createTab(null);
    const tabsBefore = useTerminalStore.getState().tabs;
    expect(tabsBefore).toHaveLength(2);
    const secondTab = tabsBefore[1];
    if (!secondTab) return;
    expect(useTerminalStore.getState().panes[secondTab.focusedPaneId]?.initialCwd).toBe(
      '/repo/aiter/src-tauri',
    );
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

  it('launchInstallCommand equips white-box PTY install env and installTarget metadata', () => {
    const store = useTerminalStore.getState();
    store.initForScratch([CODEX_PRESET], '/repo/aiter');
    const paneId = useTerminalStore.getState().tabs[0]?.focusedPaneId ?? '';
    store.setPanePty(paneId, 'pty-prev', 'Shell');
    ipcMocks.ptyKill.mockClear();

    store.launchInstallCommand(paneId, CODEX_PRESET, 'npm install -g @openai/codex', true);
    expect(ipcMocks.ptyKill).toHaveBeenCalledWith('pty-prev');

    const pane = useTerminalStore.getState().panes[paneId];
    expect(pane?.mode).toBe('terminal');
    expect(pane?.ptyId).toBeNull();
    expect(pane?.launchSpec?.command).toBe('eval');
    expect(pane?.launchSpec?.args).toEqual(['npm install -g @openai/codex']);
    expect(pane?.launchSpec?.env).toEqual({ AITER_NOTIFY_INITIAL_CMD: '1' });
    expect(pane?.launchSpec?.installTarget).toEqual({
      presetId: 'codex',
      presetName: 'Codex CLI',
      autoRegisterPath: true,
    });
  });

  it('guards splitPane when pane area is too narrow or MAX_PANES_PER_TAB is reached', () => {
    const store = useTerminalStore.getState();
    store.initForScratch([CODEX_PRESET], '/repo/aiter');
    const firstPaneId = useTerminalStore.getState().tabs[0]?.focusedPaneId ?? '';

    store.setViewportSize({ width: 480, height: 600 });
    expect(store.splitPane(firstPaneId, 'horizontal')).toBe(false);
    expect(useTerminalStore.getState().tabs[0]?.root.type).toBe('leaf');
    expect(useTerminalStore.getState().toast?.tone).toBe('info');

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
    useTerminalStore.getState().clearToast();
    expect(useTerminalStore.getState().splitPane(ninthFocused, 'horizontal')).toBe(false);
    expect(Object.keys(useTerminalStore.getState().panes)).toHaveLength(9);
    expect(useTerminalStore.getState().toast?.tone).toBe('info');
  });
});
