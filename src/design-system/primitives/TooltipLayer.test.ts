import { describe, expect, it } from 'vitest';

import { computeTooltipPosition, encodeTooltipKeys, parseTooltipKeys } from './TooltipLayer';

describe('tooltip key encoding', () => {
  it('preserves comma keycaps across encode and parse round-trip', () => {
    const encoded = encodeTooltipKeys(['Cmd', ',']);
    expect(encoded).toBe('["Cmd",","]');
    expect(parseTooltipKeys(encoded)).toEqual(['Cmd', ',']);
    expect(encodeTooltipKeys([])).toBeUndefined();
    expect(encodeTooltipKeys(undefined)).toBeUndefined();
  });

  it('supports legacy plain or comma-delimited tooltip key attributes', () => {
    expect(parseTooltipKeys('Esc')).toEqual(['Esc']);
    expect(parseTooltipKeys('Cmd, F')).toEqual(['Cmd', 'F']);
    expect(parseTooltipKeys(null)).toEqual([]);
  });
});

describe('computeTooltipPosition', () => {
  const viewport = { width: 800, height: 600 };

  it('centers below the anchor by default when space allows', () => {
    const pos = computeTooltipPosition(
      { top: 10, left: 380, right: 420, bottom: 34, width: 40, height: 24 },
      { width: 120, height: 28 },
      viewport,
      'bottom',
    );
    expect(pos).toEqual({ top: 41, left: 340, side: 'bottom' });
  });

  it('clamps horizontally inside viewport left and right margins', () => {
    const rightClamped = computeTooltipPosition(
      { top: 10, left: 770, right: 794, bottom: 34, width: 24, height: 24 },
      { width: 140, height: 28 },
      viewport,
      'bottom',
    );
    expect(rightClamped.left).toBe(652);

    const leftClamped = computeTooltipPosition(
      { top: 10, left: 6, right: 30, bottom: 34, width: 24, height: 24 },
      { width: 140, height: 28 },
      viewport,
      'bottom',
    );
    expect(leftClamped.left).toBe(8);
  });

  it('flips bottom tooltips to top near the bottom viewport edge', () => {
    const pos = computeTooltipPosition(
      { top: 566, left: 200, right: 240, bottom: 590, width: 40, height: 24 },
      { width: 100, height: 28 },
      viewport,
      'bottom',
    );
    expect(pos).toEqual({ top: 531, left: 170, side: 'top' });
  });

  it('flips top tooltips to bottom near the top viewport edge', () => {
    const pos = computeTooltipPosition(
      { top: 8, left: 200, right: 240, bottom: 32, width: 40, height: 24 },
      { width: 100, height: 28 },
      viewport,
      'top',
    );
    expect(pos).toEqual({ top: 39, left: 170, side: 'bottom' });
  });

  it('flips left and right tooltips when overflowing their preferred edge', () => {
    const flipRight = computeTooltipPosition(
      { top: 200, left: 12, right: 36, bottom: 224, width: 24, height: 24 },
      { width: 120, height: 28 },
      viewport,
      'left',
    );
    expect(flipRight.side).toBe('right');
    expect(flipRight.left).toBe(43);

    const flipLeft = computeTooltipPosition(
      { top: 200, left: 760, right: 784, bottom: 224, width: 24, height: 24 },
      { width: 120, height: 28 },
      viewport,
      'right',
    );
    expect(flipLeft.side).toBe('left');
    expect(flipLeft.left).toBe(633);
  });
});
