import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { ptyWriteMock, openWorkspaceFileMock, rejectSpawnMock } = vi.hoisted(() => ({
  rejectSpawnMock: vi.fn(() => Promise.resolve()),
  ptyWriteMock: vi.fn((_ptyId: string, _data: Uint8Array) => Promise.resolve()),
  openWorkspaceFileMock: vi.fn(() => Promise.resolve()),
}));

vi.mock('@/core/ipc', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/core/ipc')>();
  return {
    ...actual,
    ptyWrite: ptyWriteMock,
    omniRejectSpawn: rejectSpawnMock,
    ptyKill: vi.fn(() => Promise.resolve()),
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
import { useOmniStore } from '@/features/omni-ui';
import { EXTERNAL_FILE_ROOT, usePeekStore } from '@/features/peek';
import { usePresetStore } from '@/features/presets';
import { useTreeStore } from '@/features/sidebar';
import { clearPaneReadiness, recordPaneOutput, useTerminalStore } from '@/features/terminal';
import { useWorkspaceStore } from '@/features/workspace';
import { handleOmniAction, openOmniReviewTarget } from './handleOmniAction';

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
      endLine: null,
      baseRef: null,
      diffScope: 'head',
    });
  });

  it('keeps the review base and range through Glass delivery', () => {
    handleOmniAction(
      baseEvent('glass_diff', { path: 'a.ts', startLine: 6, endLine: 42, baseRef: 'abc123' }),
    );
    expect(openWorkspaceFileMock).toHaveBeenCalledWith('a.ts', {
      projectRoot: '/repo/demo',
      mode: 'diff',
      line: 6,
      endLine: 42,
      baseRef: 'abc123',
      diffScope: 'head',
    });
    openOmniReviewTarget('b.ts', true, '/repo/linked', 'def456');
    expect(openWorkspaceFileMock).toHaveBeenCalledWith(
      'b.ts',
      expect.objectContaining({ projectRoot: '/repo/linked', mode: 'diff', baseRef: 'def456' }),
    );
  });

  it('rejects an unknown tab preset without creating a shell', () => {
    installShellPreset();
    handleOmniAction(baseEvent('tab_create', { presetId: 'codxe', paneId: 'missing' }));
    expect(rejectSpawnMock).toHaveBeenCalledWith('missing');
    expect(useTerminalStore.getState().tabs).toHaveLength(0);
  });

  function installShellPreset() {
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
  }

  it('never falls back to shell for a missing spawn preset', () => {
    installShellPreset();
    handleOmniAction(baseEvent('tab_create', { tabId: 'tab-1', paneId: 'root-1' }));
    for (const presetId of ['codex', 'CoDeX', 'unknown']) {
      handleOmniAction(
        baseEvent('pane_spawn', {
          targetPaneId: 'root-1',
          paneId: 'blocked',
          presetId,
          initialPrompt: 'Review',
        }),
      );
      expect(useTerminalStore.getState().panes.blocked).toBeUndefined();
    }
    expect(rejectSpawnMock).toHaveBeenCalledTimes(3);
    expect(rejectSpawnMock).toHaveBeenCalledWith('blocked');
    expect(ptyWriteMock).not.toHaveBeenCalled();
  });

  it('handles tab_create/rename and pane_spawn with preset and override paneId', () => {
    installShellPreset();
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
        role: 'worker-a',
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
    expect(useOmniStore.getState().paneRoles['omni-pane-deadbeef']).toBe('worker-a');

    handleOmniAction(baseEvent('pane_role', { paneId: 'omni-pane-deadbeef', role: 'reviewer' }));
    expect(useOmniStore.getState().paneRoles['omni-pane-deadbeef']).toBe('reviewer');

    useOmniStore
      .getState()
      .setPaneStep('omni-pane-deadbeef', { current: 1, total: 3, label: 'Build' });
    handleOmniAction(baseEvent('tab_zoom', { paneId: 'omni-pane-deadbeef' }));
    expect(useTerminalStore.getState().tabs[0]?.zoomedPaneId).toBe('omni-pane-deadbeef');
    handleOmniAction(baseEvent('tab_zoom', { paneId: 'omni-pane-deadbeef' }));
    expect(useTerminalStore.getState().tabs[0]?.zoomedPaneId).toBeNull();

    handleOmniAction(baseEvent('pane_close', { paneId: 'omni-pane-deadbeef' }));
    expect(useTerminalStore.getState().panes['omni-pane-deadbeef']).toBeUndefined();
    expect(useOmniStore.getState().paneRoles['omni-pane-deadbeef']).toBeUndefined();
    expect(useOmniStore.getState().paneSteps['omni-pane-deadbeef']).toBeUndefined();
    expect(useTerminalStore.getState().panes['omni-pane-root1']).toBeDefined();
  });

  it('guards duplicate tabIds, clears pane state on tab_close, and hashes CJK virtual previews', () => {
    useTerminalStore.getState().resetWorkspace();
    usePeekStore.getState().reset();
    useOmniStore.getState().resetOmniUi();

    handleOmniAction(
      baseEvent('tab_create', {
        tabId: 'dup-tab',
        paneId: 'dup-pane',
        title: 'First',
      }),
    );
    handleOmniAction(
      baseEvent('tab_create', {
        tabId: 'dup-tab',
        paneId: 'dup-pane',
        title: 'Second',
      }),
    );
    const tabs = useTerminalStore.getState().tabs;
    expect(tabs).toHaveLength(2);
    expect(new Set(tabs.map((t) => t.id)).size).toBe(2);
    const secondTab = tabs[1];
    expect(secondTab?.title).toBe('Second');

    const secondPaneId = secondTab?.focusedPaneId ?? '';
    useOmniStore.getState().setPaneRole(secondPaneId, 'analyst');
    useOmniStore.getState().setPaneStep(secondPaneId, { current: 1, total: 2, label: 'Step' });

    if (secondTab) {
      handleOmniAction(baseEvent('tab_close', { tabId: secondTab.id }));
    }
    expect(useOmniStore.getState().paneRoles[secondPaneId]).toBeUndefined();
    expect(useOmniStore.getState().paneSteps[secondPaneId]).toBeUndefined();

    handleOmniAction(baseEvent('glass_preview', { title: '架构审查', markdown: '# A' }));
    handleOmniAction(baseEvent('glass_preview', { title: '性能报告', markdown: '# B' }));
    const peekTabs = usePeekStore.getState().tabs;
    expect(peekTabs).toHaveLength(2);
    expect(peekTabs[0]?.relPath).not.toBe(peekTabs[1]?.relPath);
    usePeekStore.getState().closeTab(peekTabs[0]?.id ?? '');
    expect(usePeekStore.getState().closedTabs).toHaveLength(0);
  });

  describe('initialPrompt readiness & PasteBurst submission delay', () => {
    afterEach(() => {
      vi.useRealTimers();
      clearPaneReadiness('omni-pane-prompt1');
      clearPaneReadiness('omni-pane-closed');
      clearPaneReadiness('omni-pane-wait');
    });

    it('passes short initialPrompt via native CLI args for codex and antigravity', async () => {
      vi.useFakeTimers();
      useTerminalStore.getState().resetWorkspace();
      usePresetStore.setState({
        presets: [
          {
            id: 'codex',
            name: 'Codex CLI',
            shortLabel: 'Codex',
            icon: 'cli-codex',
            command: 'codex',
            args: ['--disable', 'tui_workspace'],
            resumeArgs: null,
            env: null,
            detectBin: 'codex',
            fileRefTemplate: '@{{relPath}} ',
            lineRefTemplate: '@{{relPath}}:{{startLine}}-{{endLine}} ',
            newlineSequence: '\x1b\r',
            imagePasteMode: 'template',
            triggers: [],
            builtin: true,
            enabled: true,
            order: 2,
          },
          {
            id: 'antigravity',
            name: 'Antigravity CLI',
            shortLabel: 'Antigravity',
            icon: 'cli-antigravity',
            command: 'agy',
            args: [],
            resumeArgs: null,
            env: null,
            detectBin: 'agy',
            fileRefTemplate: '@{{relPath}} ',
            lineRefTemplate: '@{{relPath}}:{{startLine}}-{{endLine}} ',
            newlineSequence: '\x1b[13;2u',
            imagePasteMode: 'template',
            triggers: [],
            builtin: true,
            enabled: true,
            order: 3,
          },
        ],
        detectMap: {},
      });

      handleOmniAction(baseEvent('tab_create', { tabId: 'tab-1', paneId: 'root-1' }));
      handleOmniAction(
        baseEvent('pane_spawn', {
          paneId: 'omni-pane-prompt1',
          targetPaneId: 'root-1',
          direction: 'horizontal',
          presetId: 'codex',
          initialPrompt: 'Inspect repo',
        }),
      );
      handleOmniAction(
        baseEvent('pane_spawn', {
          paneId: 'omni-pane-agy',
          targetPaneId: 'root-1',
          direction: 'vertical',
          presetId: 'antigravity',
          initialPrompt: 'Check tests',
        }),
      );

      expect(useTerminalStore.getState().panes['omni-pane-prompt1']?.launchSpec?.args).toEqual([
        '--disable',
        'tui_workspace',
        'Inspect repo',
      ]);
      expect(
        useTerminalStore.getState().panes['omni-pane-prompt1']?.launchSpec?.initialPromptHint,
      ).toBe('Inspect repo');
      expect(useTerminalStore.getState().panes['omni-pane-agy']?.launchSpec?.args).toEqual([
        '-i',
        'Check tests',
      ]);
      useTerminalStore
        .getState()
        .setPanePty('omni-pane-prompt1', 'pty-codex-1', 'Codex CLI', '/repo/demo');
      await vi.advanceTimersByTimeAsync(15_000);
      expect(ptyWriteMock).not.toHaveBeenCalled();
    });

    it('waits for TUI output settle and avoids premature Enter inside PasteBurst window', async () => {
      vi.useFakeTimers();
      useTerminalStore.getState().resetWorkspace();
      usePresetStore.setState({
        presets: [
          {
            id: 'opencode',
            name: 'OpenCode',
            shortLabel: 'OpenCode',
            icon: 'cli-opencode',
            command: 'opencode',
            args: [],
            resumeArgs: null,
            env: null,
            detectBin: 'opencode',
            fileRefTemplate: '@{{relPath}} ',
            lineRefTemplate: '@{{relPath}}:{{startLine}}-{{endLine}} ',
            newlineSequence: '\x1b[13;2u',
            imagePasteMode: 'template',
            triggers: [],
            builtin: true,
            enabled: true,
            order: 5,
          },
        ],
        detectMap: {},
      });

      handleOmniAction(baseEvent('tab_create', { tabId: 'tab-1', paneId: 'root-1' }));
      handleOmniAction(
        baseEvent('pane_spawn', {
          paneId: 'omni-pane-prompt1',
          targetPaneId: 'root-1',
          direction: 'horizontal',
          presetId: 'opencode',
          initialPrompt: 'Inspect repo',
        }),
      );

      useTerminalStore
        .getState()
        .setPanePty('omni-pane-prompt1', 'pty-codex-1', 'OpenCode', '/repo/demo');
      expect(ptyWriteMock).not.toHaveBeenCalled();

      // Streaming startup frames push the 450ms settle window forward cleanly.
      await vi.advanceTimersByTimeAsync(150);
      recordPaneOutput('omni-pane-prompt1', 'pty-codex-1', true);
      await vi.advanceTimersByTimeAsync(300);
      expect(ptyWriteMock).not.toHaveBeenCalled();
      recordPaneOutput('omni-pane-prompt1', 'pty-codex-1', true);
      await vi.advanceTimersByTimeAsync(400);
      expect(ptyWriteMock).not.toHaveBeenCalled();

      // Reaching 450ms quiet after the last frame sends the bracketed paste payload.
      await vi.advanceTimersByTimeAsync(50);
      expect(ptyWriteMock).toHaveBeenCalledTimes(1);
      const firstPayload = new TextDecoder().decode(ptyWriteMock.mock.calls[0]?.[1]);
      expect(firstPayload).toBe('\x1b[200~Inspect repo\x1b[201~');

      // Enter must NOT fire at 25ms (inside Codex PasteBurst window).
      await vi.advanceTimersByTimeAsync(50);
      expect(ptyWriteMock).toHaveBeenCalledTimes(1);

      // Fires once PasteBurst window (~200ms) elapses.
      await vi.advanceTimersByTimeAsync(160);
      expect(ptyWriteMock).toHaveBeenCalledTimes(2);
      const enterPayload = new TextDecoder().decode(ptyWriteMock.mock.calls[1]?.[1]);
      expect(enterPayload).toBe('\r');
    });

    it('cancels delayed initialPrompt when spawned pane closes before settle', async () => {
      installShellPreset();
      vi.useFakeTimers();
      useTerminalStore.getState().resetWorkspace();

      handleOmniAction(baseEvent('tab_create', { tabId: 'tab-1', paneId: 'root-1' }));
      handleOmniAction(
        baseEvent('pane_spawn', {
          paneId: 'omni-pane-closed',
          targetPaneId: 'root-1',
          direction: 'horizontal',
          presetId: 'shell',
          initialPrompt: 'Should cancel',
        }),
      );
      useTerminalStore.getState().setPanePty('omni-pane-closed', 'pty-closed', 'Shell', '/repo');
      recordPaneOutput('omni-pane-closed', 'pty-closed', true);

      handleOmniAction(baseEvent('pane_close', { paneId: 'omni-pane-closed' }));
      await vi.advanceTimersByTimeAsync(15_000);
      expect(ptyWriteMock).not.toHaveBeenCalled();
    });

    it('delivers when pane reaches waiting status and respects paste submit delay', async () => {
      installShellPreset();
      vi.useFakeTimers();
      useTerminalStore.getState().resetWorkspace();

      handleOmniAction(baseEvent('tab_create', { tabId: 'tab-1', paneId: 'root-1' }));
      handleOmniAction(
        baseEvent('pane_spawn', {
          paneId: 'omni-pane-wait',
          targetPaneId: 'root-1',
          direction: 'horizontal',
          presetId: 'shell',
          initialPrompt: 'Ready now',
        }),
      );
      useTerminalStore.getState().setPanePty('omni-pane-wait', 'pty-wait', 'Shell', '/repo');
      useTerminalStore.getState().applyStatusEvent({
        ptyId: 'pty-wait',
        state: 'waiting',
        bell: false,
        notice: null,
        detectedPorts: [],
        progress: null,
        attentionKind: null,
        statusDetail: null,
        structuredProtocol: false,
      });

      await vi.advanceTimersByTimeAsync(1);
      expect(ptyWriteMock).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(50);
      expect(ptyWriteMock).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(160);
      expect(ptyWriteMock).toHaveBeenCalledTimes(2);
    });

    it('hydrates a single suspended resume-skeleton pane on pane_hydrate action', () => {
      vi.useRealTimers();
      useTerminalStore.getState().resetWorkspace();
      useWorkspaceStore.setState({ projectRoot: '/repo' });
      const shellPreset = {
        id: 'shell',
        name: 'Shell',
        shortLabel: 'Shell',
        command: '/bin/zsh',
        args: [],
        env: {},
        icon: 'cli-shell' as const,
        enabled: true,
        builtin: true,
        order: 0,
        newlineSequence: '\n',
        resumeArgs: [],
        detectBin: null,
        triggers: [],
        fileRefTemplate: '@{{relPath}} ',
        lineRefTemplate: '@{{relPath}}:{{startLine}}-{{endLine}} ',
        imagePasteMode: 'template' as const,
      };
      useTerminalStore.setState({
        cachedPresets: [shellPreset],
        tabs: [
          {
            id: 't-active',
            title: 'Active',
            customTitle: false,
            root: { type: 'leaf', paneId: 'p-active' },
            focusedPaneId: 'p-active',
            zoomedPaneId: null,
          },
          {
            id: 't-bg',
            title: 'Background',
            customTitle: false,
            root: { type: 'leaf', paneId: 'p-skel' },
            focusedPaneId: 'p-skel',
            zoomedPaneId: null,
          },
        ],
        activeTabId: 't-active',
        panes: {
          'p-active': {
            id: 'p-active',
            mode: 'launcher',
            ptyId: null,
            title: 'Active',
            customTitle: false,
            presetId: null,
            resumePresetId: null,
            resumeFallbackReason: null,
            launchSpec: null,
            status: 'idle',
            initialCwd: '/repo',
            liveCwd: '/repo',
            worktreeRoot: null,
            worktreeBranch: null,
            aiSessionId: null,
            ghostTailLines: [],
            activePorts: [],
            exitInfo: null,
            ptySpawnedAtMs: null,
            unreadAttention: false,
            lastNotice: null,
            progress: null,
            attentionKind: null,
            attentionSinceMs: null,
            oscTitle: null,
            clearNonce: 0,
            searchOpen: false,
            searchFocusNonce: 0,
          },
          'p-skel': {
            id: 'p-skel',
            mode: 'resume-skeleton',
            ptyId: null,
            title: 'Shell',
            customTitle: false,
            presetId: 'shell',
            resumePresetId: 'shell',
            resumeFallbackReason: 'pending-tab',
            launchSpec: null,
            status: 'idle',
            initialCwd: '/repo',
            liveCwd: '/repo',
            worktreeRoot: null,
            worktreeBranch: null,
            aiSessionId: null,
            ghostTailLines: [],
            activePorts: [],
            exitInfo: null,
            ptySpawnedAtMs: null,
            unreadAttention: false,
            lastNotice: null,
            progress: null,
            attentionKind: null,
            attentionSinceMs: null,
            oscTitle: null,
            clearNonce: 0,
            searchOpen: false,
            searchFocusNonce: 0,
          },
        },
      });

      handleOmniAction(baseEvent('pane_hydrate', { paneId: 'p-skel' }));
      const state = useTerminalStore.getState();
      expect(state.activeTabId).toBe('t-active');
      expect(state.panes['p-skel']?.mode).toBe('terminal');
      expect(state.panes['p-skel']?.launchSpec?.command).toBe('/bin/zsh');
      expect(state.panes['p-active']?.mode).toBe('launcher');
    });

    it('spawns background tab pane without hijacking active tab focused pane (UX-01)', () => {
      vi.useRealTimers();
      useTerminalStore.getState().resetWorkspace();
      useWorkspaceStore.setState({ projectRoot: '/repo' });
      const shellPreset = {
        id: 'shell',
        name: 'Shell',
        shortLabel: 'Shell',
        command: '/bin/zsh',
        args: [],
        env: {},
        icon: 'cli-shell' as const,
        enabled: true,
        builtin: true,
        order: 0,
        newlineSequence: '\n',
        resumeArgs: [],
        detectBin: null,
        triggers: [],
        fileRefTemplate: '@{{relPath}} ',
        lineRefTemplate: '@{{relPath}}:{{startLine}}-{{endLine}} ',
        imagePasteMode: 'template' as const,
      };
      usePresetStore.setState({
        presets: [shellPreset],
        detectMap: {
          shell: {
            installed: true,
            status: 'inPath',
            binPath: '/bin/zsh',
            missingPathDir: null,
          },
        },
      });
      const makeTermPane = (id: string, ptyId: string) => ({
        id,
        mode: 'terminal' as const,
        ptyId,
        title: id,
        customTitle: false,
        presetId: 'shell',
        resumePresetId: null,
        resumeFallbackReason: null,
        launchSpec: {
          command: '/bin/zsh',
          args: [],
          env: {},
          title: id,
          presetId: 'shell',
          fileRefTemplate: '@{{relPath}} ',
          lineRefTemplate: '@{{relPath}}:{{startLine}}-{{endLine}} ',
          newlineSequence: '\n',
          imagePasteMode: 'template' as const,
          triggers: [],
          aiSessionId: null,
        },
        status: 'running' as const,
        initialCwd: '/repo',
        liveCwd: '/repo',
        worktreeRoot: null,
        worktreeBranch: null,
        aiSessionId: null,
        ghostTailLines: [],
        activePorts: [],
        exitInfo: null,
        ptySpawnedAtMs: 1,
        unreadAttention: false,
        lastNotice: null,
        progress: null,
        attentionKind: null,
        attentionSinceMs: null,
        oscTitle: null,
        clearNonce: 0,
        searchOpen: false,
        searchFocusNonce: 0,
      });

      useTerminalStore.setState({
        cachedPresets: [shellPreset],
        viewportSize: { width: 1200, height: 800 },
        tabs: [
          {
            id: 'tab-1',
            title: 'BgTab',
            customTitle: false,
            root: { type: 'leaf', paneId: 'pane-1' },
            focusedPaneId: 'pane-1',
            zoomedPaneId: null,
          },
          {
            id: 'tab-2',
            title: 'FgTab',
            customTitle: false,
            root: { type: 'leaf', paneId: 'pane-99' },
            focusedPaneId: 'pane-99',
            zoomedPaneId: null,
          },
        ],
        activeTabId: 'tab-2',
        panes: {
          'pane-1': makeTermPane('pane-1', 'pty-1'),
          'pane-99': makeTermPane('pane-99', 'pty-99'),
        },
      });

      handleOmniAction(
        baseEvent('pane_spawn', {
          paneId: 'omni-pane-7',
          targetPaneId: 'pane-1',
          presetId: 'shell',
          direction: 'horizontal',
          role: 'worker',
        }),
      );

      const state = useTerminalStore.getState();
      expect(state.activeTabId).toBe('tab-2');
      expect(state.panes['pane-99']?.ptyId).toBe('pty-99');
      expect(state.panes['pane-99']?.title).toBe('pane-99');
      expect(state.panes['omni-pane-7']).toBeDefined();
      expect(state.panes['omni-pane-7']?.launchSpec?.command).toBe('/bin/zsh');
      expect(useOmniStore.getState().paneRoles['omni-pane-7']).toBe('worker');
    });

    it('falls back to EXTERNAL_FILE_ROOT when reviewing absolute paths without projectRoot (UX-04)', () => {
      useWorkspaceStore.setState({ projectRoot: null });
      openOmniReviewTarget('/tmp/scratch-output/report.ts', true, null);
      expect(openWorkspaceFileMock).toHaveBeenCalledWith('/tmp/scratch-output/report.ts', {
        projectRoot: EXTERNAL_FILE_ROOT,
        mode: 'code',
        line: null,
      });

      openWorkspaceFileMock.mockClear();
      handleOmniAction(
        baseEvent('glass_open', {
          path: '/tmp/scratch-output/opened.ts',
          startLine: 12,
        }),
      );
      expect(openWorkspaceFileMock).toHaveBeenCalledWith('/tmp/scratch-output/opened.ts', {
        projectRoot: EXTERNAL_FILE_ROOT,
        mode: 'code',
        line: 12,
        endLine: null,
        baseRef: null,
        diffScope: 'head',
      });
    });
  });
});
