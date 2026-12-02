import { beforeEach, describe, expect, it, vi } from 'vitest';

const { ptyWriteMock, openWorkspaceFileMock } = vi.hoisted(() => ({
  ptyWriteMock: vi.fn(() => Promise.resolve()),
  openWorkspaceFileMock: vi.fn(() => Promise.resolve()),
}));

vi.mock('@/core/ipc', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/core/ipc')>();
  return {
    ...actual,
    ptyWrite: ptyWriteMock,
    projectSaveConfig: vi.fn(() => Promise.resolve()),
  };
});

vi.mock('@/features/peek', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/features/peek')>();
  return {
    ...actual,
    openWorkspaceFile: openWorkspaceFileMock,
  };
});

import type { OmniActionEvent } from '@/core/contracts/generated';
import { usePeekStore } from '@/features/peek';
import { usePresetStore } from '@/features/presets';
import { useTreeStore } from '@/features/sidebar';
import { useTerminalStore } from '@/features/terminal';
import { useWorkspaceStore } from '@/features/workspace';
import { handleOmniAction } from './handleOmniAction';

function baseEvent(kind: string, patch: Partial<OmniActionEvent> = {}): OmniActionEvent {
  return {
    kind,
    tabId: null,
    paneId: null,
    targetPaneId: null,
    title: null,
    presetId: null,
    direction: null,
    cwd: null,
    worktreeRoot: null,
    worktreeBranch: null,
    role: null,
    initialPrompt: null,
    sidebarTab: null,
    path: null,
    startLine: null,
    endLine: null,
    baseRef: null,
    markdown: null,
    presentation: null,
    ...patch,
  };
}

describe('handleOmniAction', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useWorkspaceStore.setState({ projectRoot: '/repo/demo', sidebarCollapsed: false });
    usePeekStore.getState().reset();
    useTerminalStore.setState({
      tabs: [],
      activeTabId: null,
      panes: {},
      viewportSize: null,
    });
    useTreeStore.setState({ isGitRepo: true });
    useTreeStore.getState().setActiveView('tree');
  });

  it('handles glass preview/mode/open and sidebar switch', () => {
    useWorkspaceStore.setState({ projectRoot: '/repo/demo', sidebarCollapsed: true });
    handleOmniAction(baseEvent('window_sidebar', { sidebarTab: 'changes' }));
    expect(useTreeStore.getState().activeView).toBe('changes');
    expect(useWorkspaceStore.getState().sidebarCollapsed).toBe(false);

    handleOmniAction(baseEvent('glass_preview', { title: 'Plan 24', markdown: '# Hello' }));
    const peek = usePeekStore.getState();
    expect(peek.isOpen).toBe(true);
    expect(peek.viewMode).toBe('preview');
    expect(peek.tabs[0]?.relPath).toBe('__omni_preview__/plan-24.md');

    handleOmniAction(baseEvent('glass_mode', { presentation: 'pinned' }));
    expect(usePeekStore.getState().presentation).toBe('pinned');

    handleOmniAction(baseEvent('glass_open', { path: 'src/lib.rs', startLine: 15 }));
    expect(openWorkspaceFileMock).toHaveBeenCalledWith('src/lib.rs', {
      projectRoot: '/repo/demo',
      mode: 'code',
      line: 15,
    });
  });

  it('handles tab_create/rename and pane_spawn with preset and override paneId', () => {
    usePresetStore.setState({
      presets: [
        {
          id: 'shell',
          name: 'Shell',
          shortLabel: 'Shell',
          icon: 'cli-shell',
          command: '',
          args: [],
          resumeArgs: null,
          env: null,
          detectBin: null,
          fileRefTemplate: '@{{relPath}} ',
          lineRefTemplate: '@{{relPath}}:{{startLine}}-{{endLine}} ',
          newlineSequence: '\n',
          imagePasteMode: 'path',
          triggers: [],
          builtin: true,
          enabled: true,
          order: 1,
        },
      ],
      detectMap: {},
    });

    handleOmniAction(
      baseEvent('tab_create', {
        tabId: 'omni-tab-1234',
        paneId: 'omni-pane-root1',
        title: 'Backend',
      }),
    );
    const term1 = useTerminalStore.getState();
    expect(term1.tabs.length).toBe(1);
    expect(term1.tabs[0]?.id).toBe('omni-tab-1234');
    expect(term1.tabs[0]?.title).toBe('Backend');

    const rootPaneId = term1.tabs[0]?.focusedPaneId ?? '';
    expect(rootPaneId).toBe('omni-pane-root1');

    handleOmniAction(
      baseEvent('pane_spawn', {
        paneId: 'omni-pane-deadbeef',
        targetPaneId: rootPaneId,
        direction: 'horizontal',
        presetId: 'shell',
        worktreeRoot: '/repo/.aiter-worktrees/demo/feat-x',
        worktreeBranch: 'feat-x',
      }),
    );

    const term2 = useTerminalStore.getState();
    const spawned = term2.panes['omni-pane-deadbeef'];
    expect(spawned).toBeDefined();
    expect(spawned?.mode).toBe('terminal');
    expect(spawned?.launchSpec?.cwdOverride).toBe('/repo/.aiter-worktrees/demo/feat-x');
    expect(spawned?.launchSpec?.worktreeBranch).toBe('feat-x');

    handleOmniAction(baseEvent('pane_close', { paneId: 'omni-pane-deadbeef' }));
    expect(useTerminalStore.getState().panes['omni-pane-deadbeef']).toBeUndefined();
    expect(useTerminalStore.getState().panes['omni-pane-root1']).toBeDefined();
  });
});
