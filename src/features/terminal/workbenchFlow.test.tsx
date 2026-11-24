import { renderToString } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const ipcMocks = vi.hoisted(() => ({
  ptyKill: vi.fn(() => Promise.resolve()),
}));

vi.mock('@/core/ipc', () => ({
  getCurrentWindowLabel: () => 'main',
  ptyKill: ipcMocks.ptyKill,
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
    }),
  ),
  windowNotify: vi.fn(() => Promise.resolve()),
  openExternalUrl: vi.fn(() => Promise.resolve()),
  presetsList: vi.fn(() => Promise.resolve([])),
  presetsDetect: vi.fn(() => Promise.resolve({})),
  presetsSave: vi.fn(() => Promise.resolve()),
  pickProjectFolder: vi.fn(() => Promise.resolve(null)),
  projectGetConfig: vi.fn(),
  projectListRecent: vi.fn(() => Promise.resolve([])),
  projectRemoveRecent: vi.fn(() => Promise.resolve()),
  projectSaveConfig: vi.fn(() => Promise.resolve()),
  windowOpenProject: vi.fn(),
  windowRegisterProject: vi.fn(() => Promise.resolve(null)),
  clipboardWriteText: vi.fn(() => Promise.resolve()),
}));

vi.mock('zustand', async () => {
  const React = await import('react');
  const actual = await vi.importActual<typeof import('zustand')>('zustand');
  const { createStore } =
    await vi.importActual<typeof import('zustand/vanilla')>('zustand/vanilla');
  const buildStore = <T,>(initializer: import('zustand/vanilla').StateCreator<T>) => {
    const api = createStore<T>(initializer);
    const useBound = <U = T>(selector: (state: T) => U = (s) => s as unknown as U) =>
      React.useSyncExternalStore(
        api.subscribe,
        () => selector(api.getState()),
        () => selector(api.getState()),
      );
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
vi.mock('@xterm/addon-webgl', () => ({ WebglAddon: class {} }));

import type { CliPreset, ProjectConfig } from '@/core/contracts/generated';
import { createTranslator, formatAppError, useI18nStore } from '@/core/i18n';
import { usePresetStore } from '@/features/presets';
import { Titlebar, ToastOverlay } from '@/features/shell';
import { SplitTreeView, useTerminalStore } from '@/features/terminal';
import { useWorkspaceStore } from '@/features/workspace';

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
      { id: 'tab-3', title: 'Codex', root: { type: 'leaf', presetId: 'codex', title: 'Codex' } },
    ],
  },
  customPresets: [],
};

describe('workbench tab switching and toast render flows', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useI18nStore.getState().setPreference('zh-CN');
    useTerminalStore.setState({ tabs: [], activeTabId: null, panes: {}, toast: null });
    useWorkspaceStore.setState({ projectRoot: '/repo/aiter', projectConfig: SAVED_CONFIG });
    usePresetStore.setState({
      presets: [CODEX_PRESET],
      detectMap: { codex: { installed: true, binPath: '/usr/bin/codex' } },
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
    expect(activeTabBlock).toContain('新会话');
    expect(activeTabBlock).not.toContain('Codex');
    expect(titlebarHtml.match(/aria-label="关闭标签页"/g)).toHaveLength(2);
    expect(treeHtml).toContain('class="tab-stage-enter flex h-full w-full"');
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
    expect(closedTitlebar).not.toContain('新会话');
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
    useTerminalStore.getState().showToast(text, 'error');

    const html = renderToString(<ToastOverlay />);
    expect(html).toContain('top-[calc(var(--dim-titlebar-h)+10px)] right-3');
    expect(html).toContain('data-tone="error"');
    expect(html).toContain('aria-label="关闭提示"');
    expect(html).toContain('终端会话已关闭或不可用');
    expect(html).not.toContain('uuid-1234');
  });
});
