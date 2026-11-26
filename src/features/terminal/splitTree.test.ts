import { describe, expect, it } from 'vitest';

import {
  MAX_PANES_PER_TAB,
  MIN_PANE_HEIGHT_PX,
  MIN_PANE_WIDTH_PX,
  SPLIT_GUTTER_PX,
  canSplitPaneInTree,
  collectLeafPaneIds,
  computePaneRects,
  computeSplitOverlayLayout,
  computeSplitRatioBounds,
  containsPane,
  formatLinearDim,
  hydrateLayout,
  linearRectToStyle,
  measureSubtreeMinSize,
  removeLeaf,
  resolveLinearDimPx,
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
      a: {
        presetId: 'claude',
        title: 'Claude',
        liveCwd: '/repo/app',
        aiSessionId: 'sess-123',
        ghostTailLines: ['line 1', 'line 2'],
      },
      b: { presetId: 'codex', title: 'Codex' },
    });
    const hydrated = hydrateLayout(saved, nextId);
    expect(hydrated.leaves).toHaveLength(2);
    expect(hydrated.leaves[0]?.presetId).toBe('claude');
    expect(hydrated.leaves[0]?.liveCwd).toBe('/repo/app');
    expect(hydrated.leaves[0]?.aiSessionId).toBe('sess-123');
    expect(hydrated.leaves[0]?.ghostTailLines).toEqual(['line 1', 'line 2']);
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
    resumeFallbackReason: null,
    launchSpec: null,
    status: 'idle',
    initialCwd: null,
    liveCwd: null,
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
    latestCheckpointId: null,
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

  it('computes flat calc rects and gutters without unmounting on split or zoom', () => {
    const single = { type: 'leaf' as const, paneId: 'p1' };
    const singleLayout = computeSplitOverlayLayout(single, null);
    expect(singleLayout.gutters).toHaveLength(0);
    const singleP1 = singleLayout.panes.p1;
    expect(singleP1).toBeDefined();
    if (!singleP1) return;
    expect(linearRectToStyle(singleP1.rect)).toEqual({
      left: '0%',
      top: '0%',
      width: '100%',
      height: '100%',
    });

    const two = splitLeaf(single, 'p1', 'p2', 'horizontal', 's1');
    const twoLayout = computeSplitOverlayLayout(two, null);
    expect(twoLayout.gutters).toHaveLength(1);
    expect(twoLayout.gutters[0]?.splitId).toBe('s1');
    const twoP1 = twoLayout.panes.p1;
    const twoP2 = twoLayout.panes.p2;
    expect(twoP1).toBeDefined();
    expect(twoP2).toBeDefined();
    if (!twoP1 || !twoP2) return;
    expect(linearRectToStyle(twoP1.rect).width).toBe('calc(50% - 4px)');
    expect(linearRectToStyle(twoP2.rect).left).toBe('calc(50% + 4px)');

    // Nested 3-pane split (horizontal root -> vertical left) resolves exact pixels summing to parent
    const three = splitLeaf(two, 'p1', 'p3', 'vertical', 's2');
    const threeLayout = computeSplitOverlayLayout(three, null);
    expect(threeLayout.gutters).toHaveLength(2);
    const W = 1008;
    const H = 608;
    const p1 = threeLayout.panes.p1?.rect;
    const p2 = threeLayout.panes.p2?.rect;
    const p3 = threeLayout.panes.p3?.rect;
    expect(p1).toBeDefined();
    expect(p2).toBeDefined();
    expect(p3).toBeDefined();
    if (!p1 || !p2 || !p3) return;
    expect(resolveLinearDimPx(p1.width, W)).toBeCloseTo(500, 4);
    expect(resolveLinearDimPx(p2.width, W)).toBeCloseTo(500, 4);
    expect(resolveLinearDimPx(p1.height, H)).toBeCloseTo(300, 4);
    expect(resolveLinearDimPx(p3.height, H)).toBeCloseTo(300, 4);
    expect(formatLinearDim({ pct: 25, px: 0 })).toBe('25%');

    // Zoom hides siblings, drops gutters, and stretches zoomed pane to 100%
    const zoomed = computeSplitOverlayLayout(three, 'p3');
    expect(zoomed.gutters).toHaveLength(0);
    expect(zoomed.panes.p1?.hidden).toBe(true);
    expect(zoomed.panes.p2?.hidden).toBe(true);
    const zoomedP3 = zoomed.panes.p3;
    expect(zoomedP3?.hidden).toBe(false);
    if (!zoomedP3) return;
    expect(linearRectToStyle(zoomedP3.rect)).toEqual({
      left: '0%',
      top: '0%',
      width: '100%',
      height: '100%',
    });
  });
});

describe('splitTree viewport bounds and pane limits', () => {
  it('measures nested subtree minimum dimensions and derives drag ratio bounds', () => {
    const leftSplit = splitLeaf({ type: 'leaf', paneId: 'p1' }, 'p1', 'p2', 'horizontal', 's-left');
    const nested = {
      type: 'split' as const,
      id: 's-root',
      direction: 'horizontal' as const,
      ratio: 0.6,
      first: leftSplit,
      second: { type: 'leaf' as const, paneId: 'p3' },
    };

    const minSize = measureSubtreeMinSize(nested);
    expect(minSize).toEqual({
      width: MIN_PANE_WIDTH_PX * 3 + SPLIT_GUTTER_PX * 2,
      height: MIN_PANE_HEIGHT_PX,
    });

    const containerW = 1008; // available = 1000px; left needs 488px, right needs 240px
    const bounds = computeSplitRatioBounds(nested, containerW);
    expect(bounds.min).toBeCloseTo((MIN_PANE_WIDTH_PX * 2 + SPLIT_GUTTER_PX) / 1000, 4);
    expect(bounds.max).toBeCloseTo(1 - MIN_PANE_WIDTH_PX / 1000, 4);

    const clampedLow = updateSplitRatio(nested, 's-root', 0.1, bounds);
    expect(clampedLow.type === 'split' ? clampedLow.ratio : 0).toBeCloseTo(bounds.min, 4);

    const lockedBounds = computeSplitRatioBounds(nested, 600);
    expect(lockedBounds.min).toBeCloseTo(lockedBounds.max, 4);
  });

  it('computes logical pane rects and enforces space and MAX_PANES_PER_TAB guards', () => {
    const leaf = { type: 'leaf', paneId: 'p1' } as const;
    const two = splitLeaf(leaf, 'p1', 'p2', 'horizontal', 's1');
    const rects = computePaneRects(two, { width: 1008, height: 600 });
    expect(rects.p1).toEqual({ width: 500, height: 600 });
    expect(rects.p2).toEqual({ width: 500, height: 600 });

    const exactHorizontal = MIN_PANE_WIDTH_PX * 2 + SPLIT_GUTTER_PX; // 488
    const exactVertical = MIN_PANE_HEIGHT_PX * 2 + SPLIT_GUTTER_PX; // 288
    expect(
      canSplitPaneInTree(leaf, 'p1', 'horizontal', { width: exactHorizontal, height: 200 }),
    ).toEqual({ allowed: true });
    expect(
      canSplitPaneInTree(leaf, 'p1', 'horizontal', { width: exactHorizontal - 1, height: 500 }),
    ).toEqual({ allowed: false, reason: 'insufficient-space' });
    expect(
      canSplitPaneInTree(leaf, 'p1', 'vertical', { width: 400, height: exactVertical - 1 }),
    ).toEqual({ allowed: false, reason: 'insufficient-space' });
    expect(
      canSplitPaneInTree(leaf, 'p1', 'vertical', { width: 400, height: exactVertical }),
    ).toEqual({ allowed: true });

    let tree: ReturnType<typeof splitLeaf> = { type: 'leaf', paneId: 'p1' };
    for (let i = 2; i <= MAX_PANES_PER_TAB; i += 1) {
      tree = splitLeaf(tree, `p${i - 1}`, `p${i}`, 'horizontal', `s-${i}`);
    }
    expect(collectLeafPaneIds(tree)).toHaveLength(MAX_PANES_PER_TAB);
    expect(canSplitPaneInTree(tree, 'p1', 'horizontal', null)).toEqual({
      allowed: false,
      reason: 'max-panes',
    });
  });
});
