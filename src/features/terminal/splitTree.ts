import type { HotExitState, LayoutDirection, SplitLayoutNode } from '@/core/contracts/generated';

export const SPLIT_GUTTER_PX = 8;
export const MIN_PANE_WIDTH_PX = 240;
export const MIN_PANE_HEIGHT_PX = 140;
export const MAX_PANES_PER_TAB = 9;

export interface SplitViewportSize {
  width: number;
  height: number;
}

export type SplitGuardReason = 'max-panes' | 'insufficient-space';

export type SplitCheckResult = { allowed: true } | { allowed: false; reason: SplitGuardReason };

export type SplitNode =
  | { type: 'leaf'; paneId: string }
  | {
      type: 'split';
      id: string;
      direction: LayoutDirection;
      ratio: number;
      first: SplitNode;
      second: SplitNode;
    };

export interface HydratedLeaf {
  paneId: string;
  presetId: string | null;
  title: string | null;
  customTitle: boolean;
  liveCwd: string | null;
  worktreeRoot: string | null;
  worktreeBranch: string | null;
  aiSessionId: string | null;
  ghostTailLines: string[];
  workbenchState: HotExitState | null;
}

export function collectLeafPaneIds(node: SplitNode): string[] {
  if (node.type === 'leaf') return [node.paneId];
  return [...collectLeafPaneIds(node.first), ...collectLeafPaneIds(node.second)];
}

export function containsPane(node: SplitNode, targetPaneId: string): boolean {
  if (node.type === 'leaf') return node.paneId === targetPaneId;
  return containsPane(node.first, targetPaneId) || containsPane(node.second, targetPaneId);
}

export function splitLeaf(
  node: SplitNode,
  targetPaneId: string,
  newPaneId: string,
  direction: LayoutDirection,
  splitId: string,
  placement: 'before' | 'after' = 'after',
): SplitNode {
  if (node.type === 'leaf') {
    if (node.paneId !== targetPaneId) return node;
    const inserted: SplitNode = { type: 'leaf', paneId: newPaneId };
    return {
      type: 'split',
      id: splitId,
      direction,
      ratio: 0.5,
      first: placement === 'before' ? inserted : node,
      second: placement === 'before' ? node : inserted,
    };
  }
  return {
    ...node,
    first: splitLeaf(node.first, targetPaneId, newPaneId, direction, splitId, placement),
    second: splitLeaf(node.second, targetPaneId, newPaneId, direction, splitId, placement),
  };
}

export function removeLeaf(node: SplitNode, targetPaneId: string): SplitNode | null {
  if (node.type === 'leaf') {
    return node.paneId === targetPaneId ? null : node;
  }
  const nextFirst = removeLeaf(node.first, targetPaneId);
  const nextSecond = removeLeaf(node.second, targetPaneId);
  if (nextFirst === null) return nextSecond;
  if (nextSecond === null) return nextFirst;
  return { ...node, first: nextFirst, second: nextSecond };
}

export function measureSubtreeMinSize(node: SplitNode): SplitViewportSize {
  if (node.type === 'leaf') {
    return { width: MIN_PANE_WIDTH_PX, height: MIN_PANE_HEIGHT_PX };
  }
  const firstMin = measureSubtreeMinSize(node.first);
  const secondMin = measureSubtreeMinSize(node.second);
  if (node.direction === 'horizontal') {
    return {
      width: firstMin.width + secondMin.width + SPLIT_GUTTER_PX,
      height: Math.max(firstMin.height, secondMin.height),
    };
  }
  return {
    width: Math.max(firstMin.width, secondMin.width),
    height: firstMin.height + secondMin.height + SPLIT_GUTTER_PX,
  };
}

export function computeSplitRatioBounds(
  node: Extract<SplitNode, { type: 'split' }>,
  containerMainAxisPx: number,
): { min: number; max: number } {
  const available = containerMainAxisPx - SPLIT_GUTTER_PX;
  if (available <= 0) {
    return { min: 0.15, max: 0.85 };
  }
  const firstSize = measureSubtreeMinSize(node.first);
  const secondSize = measureSubtreeMinSize(node.second);
  const firstMin = node.direction === 'horizontal' ? firstSize.width : firstSize.height;
  const secondMin = node.direction === 'horizontal' ? secondSize.width : secondSize.height;

  if (firstMin + secondMin >= available) {
    const balanced = Math.min(0.85, Math.max(0.15, firstMin / (firstMin + secondMin)));
    return { min: balanced, max: balanced };
  }
  const min = Math.max(0.1, firstMin / available);
  const max = Math.min(0.9, 1 - secondMin / available);
  return min > max ? { min: 0.5, max: 0.5 } : { min, max };
}

export function computePaneRects(
  node: SplitNode,
  viewport: SplitViewportSize,
): Record<string, SplitViewportSize> {
  if (node.type === 'leaf') {
    return {
      [node.paneId]: {
        width: Math.max(0, viewport.width),
        height: Math.max(0, viewport.height),
      },
    };
  }
  if (node.direction === 'horizontal') {
    const available = Math.max(0, viewport.width - SPLIT_GUTTER_PX);
    const firstW = available * node.ratio;
    const secondW = available * (1 - node.ratio);
    return {
      ...computePaneRects(node.first, { width: firstW, height: viewport.height }),
      ...computePaneRects(node.second, { width: secondW, height: viewport.height }),
    };
  }
  const available = Math.max(0, viewport.height - SPLIT_GUTTER_PX);
  const firstH = available * node.ratio;
  const secondH = available * (1 - node.ratio);
  return {
    ...computePaneRects(node.first, { width: viewport.width, height: firstH }),
    ...computePaneRects(node.second, { width: viewport.width, height: secondH }),
  };
}

export function resolveLinearDimPx(dim: LinearDim, containerPx: number): number {
  return (dim.pct / 100) * containerPx + dim.px;
}

export interface LinearDim {
  pct: number;
  px: number;
}

export interface LinearRect {
  left: LinearDim;
  top: LinearDim;
  width: LinearDim;
  height: LinearDim;
}

export interface FlatPaneLayout {
  paneId: string;
  hidden: boolean;
  rect: LinearRect;
}

export interface FlatGutterLayout {
  splitId: string;
  node: Extract<SplitNode, { type: 'split' }>;
  direction: LayoutDirection;
  ratio: number;
  parentRect: LinearRect;
  rect: LinearRect;
}

export function formatLinearDim(dim: LinearDim): string {
  if (Math.abs(dim.px) < 0.001) {
    return `${Number(dim.pct.toFixed(4))}%`;
  }
  if (Math.abs(dim.pct) < 0.001) {
    return `${Number(dim.px.toFixed(2))}px`;
  }
  const sign = dim.px >= 0 ? '+' : '-';
  return `calc(${Number(dim.pct.toFixed(4))}% ${sign} ${Number(Math.abs(dim.px).toFixed(2))}px)`;
}

export function linearRectToStyle(rect: LinearRect): {
  left: string;
  top: string;
  width: string;
  height: string;
} {
  return {
    left: formatLinearDim(rect.left),
    top: formatLinearDim(rect.top),
    width: formatLinearDim(rect.width),
    height: formatLinearDim(rect.height),
  };
}

/**
 * Computes flat `calc(% + px)` rects for all leaves and gutters so splitting,
 * closing, or zooming never changes React tree depth or unmounts surviving panes.
 */
export function computeSplitOverlayLayout(
  root: SplitNode,
  zoomedPaneId: string | null,
): { panes: Record<string, FlatPaneLayout>; gutters: FlatGutterLayout[] } {
  const panes: Record<string, FlatPaneLayout> = {};
  const gutters: FlatGutterLayout[] = [];

  const visit = (node: SplitNode, rect: LinearRect, hidden: boolean): void => {
    if (node.type === 'leaf') {
      panes[node.paneId] = { paneId: node.paneId, hidden, rect };
      return;
    }

    const hideFirst = hidden || Boolean(zoomedPaneId && !containsPane(node.first, zoomedPaneId));
    const hideSecond = hidden || Boolean(zoomedPaneId && !containsPane(node.second, zoomedPaneId));

    if (hideFirst && !hideSecond) {
      visit(node.first, rect, true);
      visit(node.second, rect, false);
      return;
    }
    if (hideSecond && !hideFirst) {
      visit(node.first, rect, false);
      visit(node.second, rect, true);
      return;
    }
    if (hideFirst && hideSecond) {
      visit(node.first, rect, true);
      visit(node.second, rect, true);
      return;
    }

    if (node.direction === 'horizontal') {
      const availW: LinearDim = { pct: rect.width.pct, px: rect.width.px - SPLIT_GUTTER_PX };
      const firstW: LinearDim = { pct: availW.pct * node.ratio, px: availW.px * node.ratio };
      const secondW: LinearDim = {
        pct: availW.pct * (1 - node.ratio),
        px: availW.px * (1 - node.ratio),
      };
      const gutterLeft: LinearDim = {
        pct: rect.left.pct + firstW.pct,
        px: rect.left.px + firstW.px,
      };
      const secondLeft: LinearDim = {
        pct: gutterLeft.pct,
        px: gutterLeft.px + SPLIT_GUTTER_PX,
      };
      gutters.push({
        splitId: node.id,
        node,
        direction: node.direction,
        ratio: node.ratio,
        parentRect: rect,
        rect: {
          left: gutterLeft,
          top: rect.top,
          width: { pct: 0, px: SPLIT_GUTTER_PX },
          height: rect.height,
        },
      });
      visit(
        node.first,
        { left: rect.left, top: rect.top, width: firstW, height: rect.height },
        false,
      );
      visit(
        node.second,
        { left: secondLeft, top: rect.top, width: secondW, height: rect.height },
        false,
      );
      return;
    }

    const availH: LinearDim = { pct: rect.height.pct, px: rect.height.px - SPLIT_GUTTER_PX };
    const firstH: LinearDim = { pct: availH.pct * node.ratio, px: availH.px * node.ratio };
    const secondH: LinearDim = {
      pct: availH.pct * (1 - node.ratio),
      px: availH.px * (1 - node.ratio),
    };
    const gutterTop: LinearDim = {
      pct: rect.top.pct + firstH.pct,
      px: rect.top.px + firstH.px,
    };
    const secondTop: LinearDim = {
      pct: gutterTop.pct,
      px: gutterTop.px + SPLIT_GUTTER_PX,
    };
    gutters.push({
      splitId: node.id,
      node,
      direction: node.direction,
      ratio: node.ratio,
      parentRect: rect,
      rect: {
        left: rect.left,
        top: gutterTop,
        width: rect.width,
        height: { pct: 0, px: SPLIT_GUTTER_PX },
      },
    });
    visit(node.first, { left: rect.left, top: rect.top, width: rect.width, height: firstH }, false);
    visit(
      node.second,
      { left: rect.left, top: secondTop, width: rect.width, height: secondH },
      false,
    );
  };

  visit(
    root,
    {
      left: { pct: 0, px: 0 },
      top: { pct: 0, px: 0 },
      width: { pct: 100, px: 0 },
      height: { pct: 100, px: 0 },
    },
    false,
  );
  return { panes, gutters };
}

export function canSplitPaneInTree(
  root: SplitNode,
  paneId: string,
  direction: LayoutDirection,
  viewport: SplitViewportSize | null,
): SplitCheckResult {
  if (collectLeafPaneIds(root).length >= MAX_PANES_PER_TAB) {
    return { allowed: false, reason: 'max-panes' };
  }
  if (viewport && viewport.width > 0 && viewport.height > 0) {
    const paneRect = computePaneRects(root, viewport)[paneId];
    if (!paneRect) {
      return { allowed: false, reason: 'insufficient-space' };
    }
    const minNeeded =
      direction === 'horizontal'
        ? MIN_PANE_WIDTH_PX * 2 + SPLIT_GUTTER_PX
        : MIN_PANE_HEIGHT_PX * 2 + SPLIT_GUTTER_PX;
    const axisPx = direction === 'horizontal' ? paneRect.width : paneRect.height;
    if (axisPx < minNeeded) {
      return { allowed: false, reason: 'insufficient-space' };
    }
  }
  return { allowed: true };
}

export function updateSplitRatio(
  node: SplitNode,
  splitId: string,
  ratio: number,
  bounds?: { min: number; max: number },
): SplitNode {
  const min = bounds?.min ?? 0.15;
  const max = bounds?.max ?? 0.85;
  const clamped = Math.min(max, Math.max(min, ratio));
  if (node.type === 'leaf') return node;
  if (node.id === splitId) return { ...node, ratio: clamped };
  return {
    ...node,
    first: updateSplitRatio(node.first, splitId, clamped, bounds),
    second: updateSplitRatio(node.second, splitId, clamped, bounds),
  };
}

export interface SerializedPaneMeta {
  presetId: string | null;
  title: string;
  customTitle?: boolean | undefined;
  liveCwd?: string | null | undefined;
  worktreeRoot?: string | null | undefined;
  worktreeBranch?: string | null | undefined;
  aiSessionId?: string | null | undefined;
  ghostTailLines?: string[] | undefined;
  workbenchState?: HotExitState | null | undefined;
}

export function serializeLayout(
  node: SplitNode,
  panes: Record<string, SerializedPaneMeta>,
): SplitLayoutNode {
  if (node.type === 'leaf') {
    const pane = panes[node.paneId];
    return {
      type: 'leaf',
      presetId: pane?.presetId ?? null,
      title: pane?.title ?? null,
      customTitle: Boolean(pane?.customTitle),
      liveCwd: pane?.liveCwd ?? null,
      worktreeRoot: pane?.worktreeRoot ?? null,
      worktreeBranch: pane?.worktreeBranch ?? null,
      aiSessionId: pane?.aiSessionId ?? null,
      ghostTailLines: pane?.ghostTailLines ?? [],
      workbenchState: pane?.workbenchState ?? null,
    };
  }
  return {
    type: 'split',
    direction: node.direction,
    ratio: node.ratio,
    first: serializeLayout(node.first, panes),
    second: serializeLayout(node.second, panes),
  };
}

export function hydrateLayout(
  saved: SplitLayoutNode,
  nextId: () => string,
): { root: SplitNode; leaves: HydratedLeaf[] } {
  if (saved.type === 'leaf') {
    const paneId = nextId();
    return {
      root: { type: 'leaf', paneId },
      leaves: [
        {
          paneId,
          presetId: saved.presetId,
          title: saved.title,
          customTitle: Boolean(saved.customTitle),
          liveCwd: saved.liveCwd ?? null,
          worktreeRoot: saved.worktreeRoot ?? null,
          worktreeBranch: saved.worktreeBranch ?? null,
          aiSessionId: saved.aiSessionId ?? null,
          ghostTailLines: saved.ghostTailLines ?? [],
          workbenchState: saved.workbenchState ?? null,
        },
      ],
    };
  }
  const left = hydrateLayout(saved.first, nextId);
  const right = hydrateLayout(saved.second, nextId);
  return {
    root: {
      type: 'split',
      id: nextId(),
      direction: saved.direction,
      ratio: Math.min(0.85, Math.max(0.15, saved.ratio)),
      first: left.root,
      second: right.root,
    },
    leaves: [...left.leaves, ...right.leaves],
  };
}
