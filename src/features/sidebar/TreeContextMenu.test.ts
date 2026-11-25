import { describe, expect, it } from 'vitest';

import { clampContextMenuPos } from './TreeContextMenu';

describe('clampContextMenuPos', () => {
  it('keeps coordinates inside normal viewport bounds', () => {
    expect(clampContextMenuPos(180, 220, 196, 280, 1280, 800)).toEqual({ x: 180, y: 220 });
  });

  it('clamps right-edge and bottom-edge overflow cleanly', () => {
    expect(clampContextMenuPos(1240, 760, 196, 280, 1280, 800)).toEqual({
      x: 1280 - 196 - 8,
      y: 800 - 280 - 8,
    });
  });

  it('guards tiny viewports with minimum margin', () => {
    expect(clampContextMenuPos(50, 50, 300, 400, 240, 320)).toEqual({ x: 8, y: 8 });
    expect(clampContextMenuPos(-20, -10, 196, 280, 1280, 800)).toEqual({ x: 8, y: 8 });
  });
});
