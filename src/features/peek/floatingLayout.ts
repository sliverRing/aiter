import type { FloatingRect, PeekDockSide } from './detachHelpers';

export const MIN_FLOATING_WIDTH = 360;
export const MIN_FLOATING_HEIGHT = 260;
export const OUTER_DOCK_THRESHOLD_PX = 24;
export const PANE_EDGE_RATIO = 0.28;

export type SplitSnapSide = 'left' | 'right' | 'top' | 'bottom';

export type DropZone =
  | { kind: 'dock'; side: PeekDockSide; previewRect: FloatingRect }
  | { kind: 'split'; targetPaneId: string; side: SplitSnapSide; previewRect: FloatingRect };

export interface ContainerRectLike {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface PaneSlotRectInput {
  paneId: string;
  rect: ContainerRectLike;
}

export function clampFloatingRect(
  rect: FloatingRect,
  container: { width: number; height: number },
): FloatingRect {
  const maxW = Math.max(MIN_FLOATING_WIDTH, container.width);
  const maxH = Math.max(MIN_FLOATING_HEIGHT, container.height);
  const width = Math.min(maxW, Math.max(MIN_FLOATING_WIDTH, Math.round(rect.width)));
  const height = Math.min(maxH, Math.max(MIN_FLOATING_HEIGHT, Math.round(rect.height)));
  const minX = -Math.max(0, width - 120);
  const maxX = Math.max(0, container.width - 120);
  const x = Math.min(maxX, Math.max(minX, Math.round(rect.x)));
  const maxY = Math.max(0, container.height - 44);
  const y = Math.min(maxY, Math.max(0, Math.round(rect.y)));
  return { x, y, width, height };
}

export function detectDropZone(
  pointer: { x: number; y: number },
  mainRect: ContainerRectLike,
  paneSlots: readonly PaneSlotRectInput[],
): DropZone | null {
  if (mainRect.width <= 0 || mainRect.height <= 0) return null;

  const relX = pointer.x - mainRect.left;
  const relY = pointer.y - mainRect.top;
  if (relX < 0 || relY < 0 || relX > mainRect.width || relY > mainRect.height) {
    return null;
  }

  const distLeft = relX;
  const distRight = mainRect.width - relX;
  const distBottom = mainRect.height - relY;

  const outerCandidates: Array<{ side: PeekDockSide; dist: number }> = [
    { side: 'left', dist: distLeft },
    { side: 'right', dist: distRight },
    { side: 'bottom', dist: distBottom },
  ];
  outerCandidates.sort((a, b) => a.dist - b.dist);
  const bestOuter = outerCandidates[0];
  if (bestOuter && bestOuter.dist <= OUTER_DOCK_THRESHOLD_PX) {
    if (bestOuter.side === 'left') {
      const w = Math.min(520, Math.round(mainRect.width * 0.42));
      return {
        kind: 'dock',
        side: 'left',
        previewRect: { x: 0, y: 0, width: w, height: mainRect.height },
      };
    }
    if (bestOuter.side === 'right') {
      const w = Math.min(520, Math.round(mainRect.width * 0.42));
      return {
        kind: 'dock',
        side: 'right',
        previewRect: {
          x: Math.max(0, mainRect.width - w),
          y: 0,
          width: w,
          height: mainRect.height,
        },
      };
    }
    const h = Math.min(340, Math.round(mainRect.height * 0.42));
    return {
      kind: 'dock',
      side: 'bottom',
      previewRect: { x: 0, y: Math.max(0, mainRect.height - h), width: mainRect.width, height: h },
    };
  }

  for (const slot of paneSlots) {
    const { rect } = slot;
    if (
      rect.width <= 0 ||
      rect.height <= 0 ||
      pointer.x < rect.left ||
      pointer.x > rect.left + rect.width ||
      pointer.y < rect.top ||
      pointer.y > rect.top + rect.height
    ) {
      continue;
    }

    const slotRelX = rect.left - mainRect.left;
    const slotRelY = rect.top - mainRect.top;
    const localX = pointer.x - rect.left;
    const localY = pointer.y - rect.top;

    const edgeLimitX = Math.min(rect.width * 0.4, Math.max(rect.width * PANE_EDGE_RATIO, 72));
    const edgeLimitY = Math.min(rect.height * 0.4, Math.max(rect.height * PANE_EDGE_RATIO, 56));

    const candidates: Array<{ side: SplitSnapSide; ratioDist: number }> = [];
    if (localX <= edgeLimitX) {
      candidates.push({ side: 'left', ratioDist: localX / Math.max(1, rect.width) });
    }
    if (rect.width - localX <= edgeLimitX) {
      candidates.push({
        side: 'right',
        ratioDist: (rect.width - localX) / Math.max(1, rect.width),
      });
    }
    if (localY <= edgeLimitY) {
      candidates.push({ side: 'top', ratioDist: localY / Math.max(1, rect.height) });
    }
    if (rect.height - localY <= edgeLimitY) {
      candidates.push({
        side: 'bottom',
        ratioDist: (rect.height - localY) / Math.max(1, rect.height),
      });
    }

    if (candidates.length === 0) return null;
    candidates.sort((a, b) => a.ratioDist - b.ratioDist);
    const chosen = candidates[0];
    if (!chosen) return null;

    if (chosen.side === 'left') {
      return {
        kind: 'split',
        targetPaneId: slot.paneId,
        side: 'left',
        previewRect: {
          x: slotRelX,
          y: slotRelY,
          width: Math.round(rect.width * 0.5),
          height: rect.height,
        },
      };
    }
    if (chosen.side === 'right') {
      const halfW = Math.round(rect.width * 0.5);
      return {
        kind: 'split',
        targetPaneId: slot.paneId,
        side: 'right',
        previewRect: {
          x: slotRelX + rect.width - halfW,
          y: slotRelY,
          width: halfW,
          height: rect.height,
        },
      };
    }
    if (chosen.side === 'top') {
      return {
        kind: 'split',
        targetPaneId: slot.paneId,
        side: 'top',
        previewRect: {
          x: slotRelX,
          y: slotRelY,
          width: rect.width,
          height: Math.round(rect.height * 0.5),
        },
      };
    }
    const halfH = Math.round(rect.height * 0.5);
    return {
      kind: 'split',
      targetPaneId: slot.paneId,
      side: 'bottom',
      previewRect: {
        x: slotRelX,
        y: slotRelY + rect.height - halfH,
        width: rect.width,
        height: halfH,
      },
    };
  }

  return null;
}
