import { describe, expect, it } from 'vitest';

import type { GlassTabState } from '@/features/peek';
import type { PaneModel, SplitNode, TerminalTab } from '@/features/terminal';
import { buildOmniWindowMirrorPayload, type OmniMirrorBuildInput } from './buildMirrorPayload';

function makePane(overrides: Partial<PaneModel> & { id: string }): PaneModel {
  return {
    mode: 'terminal',
    ptyId: null,
    title: 'Shell',
    presetId: null,
    resumePresetId: null,
    resumeFallbackReason: null,
    launchSpec: null,
    status: 'running',
    initialCwd: '/repo/demo',
    liveCwd: '/repo/demo',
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
    ...overrides,
  };
}

describe('buildOmniWindowMirrorPayload', () => {
  it('converts nested split trees, pane metadata, human activity, and glass summaries', () => {
    const root: SplitNode = {
      type: 'split',
      id: 's1',
      direction: 'horizontal',
      ratio: 0.5,
      first: { type: 'leaf', paneId: 'pane-1' },
      second: {
        type: 'split',
        id: 's2',
        direction: 'vertical',
        ratio: 0.5,
        first: { type: 'leaf', paneId: 'pane-2' },
        second: { type: 'leaf', paneId: 'pane-3' },
      },
    };

    const tab: TerminalTab = {
      id: 'tab-1',
      title: 'Feature',
      root,
      focusedPaneId: 'pane-2',
      zoomedPaneId: null,
      customTitle: true,
    };

    const panes: Record<string, PaneModel> = {
      'pane-1': makePane({
        id: 'pane-1',
        ptyId: 'pty-1',
        title: 'Claude Code',
        presetId: 'claude',
        worktreeRoot: '/repo/demo/.wt/feat',
        worktreeBranch: 'feat/omni',
        activePorts: [5173],
      }),
      'pane-2': makePane({
        id: 'pane-2',
        ptyId: 'pty-2',
        title: 'Prod SSH',
        launchSpec: {
          presetId: null,
          command: null,
          args: [],
          env: null,
          title: 'Prod SSH',
          fileRefTemplate: '',
          lineRefTemplate: '',
          newlineSequence: '\n',
          imagePasteMode: 'path',
          triggers: [],
          sshHostId: 'ssh-prod-1',
          sshEnvTag: 'prod',
        },
        unreadAttention: true,
        attentionKind: 'permission',
      }),
      'pane-3': makePane({
        id: 'pane-3',
        mode: 'workbench',
        title: 'Workbench',
      }),
    };

    const glassTab: GlassTabState = {
      lifetime: {},
      id: 'gt-1',
      kind: 'code',
      title: 'main.rs',
      relPath: 'src/main.rs',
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
      draftContent: 'fn main() {}',
      savedContent: 'fn main() {}',
      isDirty: true,
      diskChangedWhileDirty: false,
      chunkState: null,
    };

    const input: OmniMirrorBuildInput = {
      windowLabel: 'main',
      workspaceKind: 'local-project',
      projectRoot: '/repo/demo',
      windowFocused: true,
      sidebarView: 'tree',
      sidebarCollapsed: false,
      activeTabId: 'tab-1',
      tabs: [tab],
      panes,
      peek: {
        isOpen: true,
        presentation: 'pinned',
        tabs: [glassTab],
        activeTabId: 'gt-1',
        activeSelection: {
          startLine: 10,
          startCol: 3,
          endLine: 14,
          endCol: 9,
          text: 'let x = 1;',
          top: 0,
          left: 0,
        },
      },
      workbenchPanes: {},
      activeSurface: 'peek',
      getDiagnostics: (relPath) =>
        relPath === 'src/main.rs'
          ? [{ relPath, line: 12, severity: 'warning', message: 'unused var' }]
          : [],
      getHumanInputAtMs: (paneId) => (paneId === 'pane-1' ? 123456 : null),
      syncedAtMs: 999999,
    };
    const payload = buildOmniWindowMirrorPayload(input);

    expect(payload.tabs[0]?.paneIds).toEqual(['pane-1', 'pane-2', 'pane-3']);
    expect(payload.tabs[0]?.root.type).toBe('split');
    expect(payload.panes[0]?.worktreeBranch).toBe('feat/omni');
    expect(payload.panes[0]?.humanLastInputAtMs).toBe(123456);
    expect(payload.panes[1]?.sshHostId).toBe('ssh-prod-1');
    expect(payload.panes[1]?.sshEnvTag).toBe('prod');
    expect(payload.panes[1]?.attentionKind).toBe('permission');
    expect(payload.glass.isOpen).toBe(true);
    expect(payload.glass.activeFile).toBe('src/main.rs');
    expect(payload.glass.selectedText).toBe('let x = 1;');
    expect(payload.glass.tabs[0]?.isDirty).toBe(true);
    expect(payload.glass.diagnostics).toHaveLength(1);
    expect(payload.syncedAtMs).toBe(999999);

    let visited = 0;
    function largeMirror(text: string) {
      return buildOmniWindowMirrorPayload({
        ...input,
        peek: {
          ...input.peek,
          tabs: [glassTab, { ...glassTab, id: 'gt-2', relPath: 'other.rs' }],
          activeSelection: { startLine: 1, endLine: 1, top: 0, left: 0, text },
        },
        *getDiagnostics(relPath) {
          for (let i = 0; i < 3000; i++) {
            visited++;
            yield { relPath, line: i + 1, severity: 'warning', message: 'test' };
          }
        },
      });
    }
    const big = largeMirror('字'.repeat(100000));
    expect(visited).toBe(200);
    expect(big.glass.diagnostics).toHaveLength(200);
    expect(big.glass.selectedText).toBe('字'.repeat(10922));
    expect(JSON.stringify(big)).toBe(JSON.stringify(largeMirror('字'.repeat(10922))));
    const prefix = 'a'.repeat(32764);
    expect(largeMirror(`${prefix}𠮷b`).glass.selectedText).toBe(`${prefix}𠮷`);
    expect(largeMirror(`${prefix}a𠮷`).glass.selectedText).toBe(`${prefix}a`);
  });
});
