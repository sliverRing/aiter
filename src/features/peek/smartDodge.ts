import type { SplitNode } from '@/features/terminal';

export interface SmartDodgeLayout {
  dockSide: 'left' | 'right';
  widthPercent: number;
  maxWidthPx: number;
  minWidthPx: number;
}

function collectHorizontalSpans(
  node: SplitNode,
  x0: number,
  x1: number,
  out: Map<string, [number, number]>,
): void {
  if (node.type === 'leaf') {
    out.set(node.paneId, [x0, x1]);
    return;
  }
  if (node.direction === 'horizontal') {
    const mid = x0 + (x1 - x0) * node.ratio;
    collectHorizontalSpans(node.first, x0, mid, out);
    collectHorizontalSpans(node.second, mid, x1, out);
    return;
  }
  collectHorizontalSpans(node.first, x0, x1, out);
  collectHorizontalSpans(node.second, x0, x1, out);
}

/**
 * Computes a deterministic overlay dock side and width for Glass Peek so the
 * currently focused terminal pane stays unobstructed without resizing any PTY.
 */
export function computeSmartDodgePlacement(
  root: SplitNode | undefined,
  focusedPaneId: string | undefined,
): SmartDodgeLayout {
  if (!root || !focusedPaneId) {
    return { dockSide: 'right', widthPercent: 52, maxWidthPx: 640, minWidthPx: 400 };
  }
  const spans = new Map<string, [number, number]>();
  collectHorizontalSpans(root, 0, 1, spans);
  const span = spans.get(focusedPaneId);
  if (!span || (span[0] <= 0.02 && span[1] >= 0.98)) {
    return { dockSide: 'right', widthPercent: 52, maxWidthPx: 640, minWidthPx: 400 };
  }

  const [fx0, fx1] = span;
  if (fx0 > 0.15 && fx1 < 0.85) {
    return { dockSide: 'right', widthPercent: 38, maxWidthPx: 520, minWidthPx: 340 };
  }

  const center = (fx0 + fx1) / 2;
  if (center <= 0.5) {
    return { dockSide: 'right', widthPercent: 50, maxWidthPx: 620, minWidthPx: 380 };
  }
  return { dockSide: 'left', widthPercent: 50, maxWidthPx: 620, minWidthPx: 380 };
}
