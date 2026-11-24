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
  openExternalUrl: vi.fn(() => Promise.resolve()),
}));

import type { CliPreset, ProjectConfig } from '@/core/contracts/generated';
import { useTerminalStore } from './store';
import { canClosePaneInWorkspace, canCloseTabInWorkspace } from './storeHelpers';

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
    useTerminalStore.setState({ tabs: [], activeTabId: null, panes: {}, toast: null });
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
});
