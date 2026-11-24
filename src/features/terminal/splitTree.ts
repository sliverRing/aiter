import type { LayoutDirection, SplitLayoutNode } from '@/core/contracts/generated';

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
): SplitNode {
  if (node.type === 'leaf') {
    if (node.paneId !== targetPaneId) return node;
    return {
      type: 'split',
      id: splitId,
      direction,
      ratio: 0.5,
      first: node,
      second: { type: 'leaf', paneId: newPaneId },
    };
  }
  return {
    ...node,
    first: splitLeaf(node.first, targetPaneId, newPaneId, direction, splitId),
    second: splitLeaf(node.second, targetPaneId, newPaneId, direction, splitId),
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

export function updateSplitRatio(node: SplitNode, splitId: string, ratio: number): SplitNode {
  const clamped = Math.min(0.85, Math.max(0.15, ratio));
  if (node.type === 'leaf') return node;
  if (node.id === splitId) return { ...node, ratio: clamped };
  return {
    ...node,
    first: updateSplitRatio(node.first, splitId, clamped),
    second: updateSplitRatio(node.second, splitId, clamped),
  };
}

export function serializeLayout(
  node: SplitNode,
  panes: Record<string, { presetId: string | null; title: string }>,
): SplitLayoutNode {
  if (node.type === 'leaf') {
    const pane = panes[node.paneId];
    return {
      type: 'leaf',
      presetId: pane?.presetId ?? null,
      title: pane?.title ?? null,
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
      leaves: [{ paneId, presetId: saved.presetId, title: saved.title }],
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
