import { describe, expect, it } from 'vitest';

import {
  collectLeafPaneIds,
  containsPane,
  hydrateLayout,
  removeLeaf,
  serializeLayout,
  splitLeaf,
  updateSplitRatio,
} from './splitTree';
import {
  type PaneMode,
  type PaneModel,
  type TerminalTab,
  canClosePaneInWorkspace,
  canCloseTabInWorkspace,
} from './storeHelpers';

let seq = 0;
const nextId = () => `id-${++seq}`;

describe('splitTree pure layout operations', () => {
  it('splits leaves, updates ratios, removes leaves cleanly', () => {
    const root = { type: 'leaf', paneId: 'p1' } as const;
    const two = splitLeaf(root, 'p1', 'p2', 'horizontal', 's1');
    expect(collectLeafPaneIds(two)).toEqual(['p1', 'p2']);
    expect(containsPane(two, 'p1')).toBe(true);
    expect(containsPane(two, 'p2')).toBe(true);
    expect(containsPane(two, 'p3')).toBe(false);

    const resized = updateSplitRatio(two, 's1', 0.99);
    expect(resized.type === 'split' ? resized.ratio : 0).toBe(0.85);

    const collapsed = removeLeaf(resized, 'p1');
    expect(collapsed).toEqual({ type: 'leaf', paneId: 'p2' });
    expect(removeLeaf({ type: 'leaf', paneId: 'p2' }, 'p2')).toBeNull();
  });

  it('round-trips layout serialization and hydration', () => {
    const tree = splitLeaf({ type: 'leaf', paneId: 'a' }, 'a', 'b', 'horizontal', 's1');
    const saved = serializeLayout(tree, {
      a: { presetId: 'claude', title: 'Claude' },
      b: { presetId: 'codex', title: 'Codex' },
    });
    const hydrated = hydrateLayout(saved, nextId);
    expect(hydrated.leaves).toHaveLength(2);
    expect(hydrated.leaves[0]?.presetId).toBe('claude');
    expect(hydrated.leaves[1]?.presetId).toBe('codex');
  });
});

function makeMockPane(id: string, mode: PaneMode): PaneModel {
  return {
    id,
    mode,
    ptyId: null,
    title: id,
    presetId: null,
    resumePresetId: null,
    launchSpec: null,
    status: 'idle',
    initialCwd: null,
    liveCwd: null,
    activePorts: [],
    exitInfo: null,
    unreadAttention: false,
    lastNotice: null,
    clearNonce: 0,
    searchOpen: false,
    searchFocusNonce: 0,
  };
}

describe('workspace close-guard for sole empty launcher', () => {
  it('blocks closing sole tab and pane when it is the only empty launcher', () => {
    const tab: TerminalTab = {
      id: 't1',
      title: 'New Pane',
      root: { type: 'leaf', paneId: 'p1' },
      focusedPaneId: 'p1',
      zoomedPaneId: null,
      customTitle: false,
    };
    const panes = { p1: makeMockPane('p1', 'launcher') };
    expect(canClosePaneInWorkspace([tab], panes, 'p1')).toBe(false);
    expect(canCloseTabInWorkspace([tab], panes, 't1')).toBe(false);
  });

  it('allows closing sole terminal or resume-skeleton pane and tab', () => {
    const tab: TerminalTab = {
      id: 't1',
      title: 'Claude',
      root: { type: 'leaf', paneId: 'p1' },
      focusedPaneId: 'p1',
      zoomedPaneId: null,
      customTitle: false,
    };
    expect(canClosePaneInWorkspace([tab], { p1: makeMockPane('p1', 'terminal') }, 'p1')).toBe(true);
    expect(canCloseTabInWorkspace([tab], { p1: makeMockPane('p1', 'terminal') }, 't1')).toBe(true);
    expect(
      canClosePaneInWorkspace([tab], { p1: makeMockPane('p1', 'resume-skeleton') }, 'p1'),
    ).toBe(true);
    expect(canCloseTabInWorkspace([tab], { p1: makeMockPane('p1', 'resume-skeleton') }, 't1')).toBe(
      true,
    );
  });

  it('allows closing panes inside a split tab even when all leaves are launchers', () => {
    const tab: TerminalTab = {
      id: 't1',
      title: 'Split',
      root: {
        type: 'split',
        id: 's1',
        direction: 'horizontal',
        ratio: 0.5,
        first: { type: 'leaf', paneId: 'p1' },
        second: { type: 'leaf', paneId: 'p2' },
      },
      focusedPaneId: 'p1',
      zoomedPaneId: null,
      customTitle: false,
    };
    const panes = {
      p1: makeMockPane('p1', 'launcher'),
      p2: makeMockPane('p2', 'launcher'),
    };
    expect(canClosePaneInWorkspace([tab], panes, 'p1')).toBe(true);
    expect(canCloseTabInWorkspace([tab], panes, 't1')).toBe(true);
  });

  it('allows closing an empty launcher tab/pane when another tab exists', () => {
    const tab1: TerminalTab = {
      id: 't1',
      title: 'New Pane',
      root: { type: 'leaf', paneId: 'p1' },
      focusedPaneId: 'p1',
      zoomedPaneId: null,
      customTitle: false,
    };
    const tab2: TerminalTab = {
      id: 't2',
      title: 'Claude',
      root: { type: 'leaf', paneId: 'p2' },
      focusedPaneId: 'p2',
      zoomedPaneId: null,
      customTitle: false,
    };
    const panes = {
      p1: makeMockPane('p1', 'launcher'),
      p2: makeMockPane('p2', 'terminal'),
    };
    expect(canClosePaneInWorkspace([tab1, tab2], panes, 'p1')).toBe(true);
    expect(canCloseTabInWorkspace([tab1, tab2], panes, 't1')).toBe(true);
  });
});
