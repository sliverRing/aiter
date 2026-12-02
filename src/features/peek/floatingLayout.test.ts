import { describe, expect, it } from 'vitest';

import {
  clampFloatingRect,
  detectDropZone,
  MIN_FLOATING_HEIGHT,
  MIN_FLOATING_WIDTH,
} from './floatingLayout';

describe('floatingLayout', () => {
  it('clamps floating rect size and keeps header reachable within container bounds', () => {
    const clampedMin = clampFloatingRect(
      { x: -500, y: -40, width: 120, height: 80 },
      { width: 1000, height: 700 },
    );
    expect(clampedMin.width).toBe(MIN_FLOATING_WIDTH);
    expect(clampedMin.height).toBe(MIN_FLOATING_HEIGHT);
    expect(clampedMin.x).toBe(-(MIN_FLOATING_WIDTH - 120));
    expect(clampedMin.y).toBe(0);

    const clampedMax = clampFloatingRect(
      { x: 1500, y: 900, width: 2000, height: 1500 },
      { width: 900, height: 600 },
    );
    expect(clampedMax.width).toBe(900);
    expect(clampedMax.height).toBe(600);
    expect(clampedMax.x).toBe(900 - 120);
    expect(clampedMax.y).toBe(600 - 44);
  });

  it('detects outer left, right, and bottom global dock drop zones', () => {
    const mainRect = { left: 100, top: 50, width: 1000, height: 600 };
    const paneSlots = [{ paneId: 'p1', rect: { left: 100, top: 50, width: 1000, height: 600 } }];

    expect(detectDropZone({ x: 110, y: 300 }, mainRect, paneSlots)).toMatchObject({
      kind: 'dock',
      side: 'left',
    });
    expect(detectDropZone({ x: 1090, y: 300 }, mainRect, paneSlots)).toMatchObject({
      kind: 'dock',
      side: 'right',
    });
    expect(detectDropZone({ x: 600, y: 640 }, mainRect, paneSlots)).toMatchObject({
      kind: 'dock',
      side: 'bottom',
    });
  });

  it('detects 4-side split snap zones inside a pane slot and returns null in center', () => {
    const mainRect = { left: 0, top: 0, width: 1000, height: 600 };
    const paneSlots = [
      { paneId: 'pane-1', rect: { left: 0, top: 0, width: 500, height: 600 } },
      { paneId: 'pane-2', rect: { left: 508, top: 0, width: 492, height: 600 } },
    ];

    expect(detectDropZone({ x: 40, y: 300 }, mainRect, paneSlots)).toMatchObject({
      kind: 'split',
      targetPaneId: 'pane-1',
      side: 'left',
    });
    expect(detectDropZone({ x: 460, y: 300 }, mainRect, paneSlots)).toMatchObject({
      kind: 'split',
      targetPaneId: 'pane-1',
      side: 'right',
    });
    expect(detectDropZone({ x: 750, y: 40 }, mainRect, paneSlots)).toMatchObject({
      kind: 'split',
      targetPaneId: 'pane-2',
      side: 'top',
    });
    expect(detectDropZone({ x: 750, y: 550 }, mainRect, paneSlots)).toMatchObject({
      kind: 'split',
      targetPaneId: 'pane-2',
      side: 'bottom',
    });
    expect(detectDropZone({ x: 250, y: 300 }, mainRect, paneSlots)).toBeNull();
  });
});
