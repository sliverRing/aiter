import { describe, expect, it } from 'vitest';

import {
  computeHorizontalOverflowSide,
  computeHorizontalRevealScrollLeft,
  computeWheelHorizontalDelta,
} from './useHorizontalTabStrip';

describe('useHorizontalTabStrip pure scroll & overflow math', () => {
  it('translates vertical mouse wheel deltas to horizontal scroll across pixel/line/page modes', () => {
    expect(computeWheelHorizontalDelta({ deltaX: 0, deltaY: 64, deltaMode: 0 }, 500)).toBe(64);
    expect(computeWheelHorizontalDelta({ deltaX: 0, deltaY: -3, deltaMode: 1 }, 500)).toBe(-96);
    expect(computeWheelHorizontalDelta({ deltaX: 0, deltaY: 1, deltaMode: 2 }, 400)).toBe(340);
  });

  it('preserves native horizontal trackpad gestures when |deltaX| >= |deltaY|', () => {
    expect(computeWheelHorizontalDelta({ deltaX: 48, deltaY: 6, deltaMode: 0 }, 500)).toBeNull();
    expect(computeWheelHorizontalDelta({ deltaX: -20, deltaY: 20, deltaMode: 0 }, 500)).toBeNull();
    expect(computeWheelHorizontalDelta({ deltaX: 0, deltaY: 0, deltaMode: 0 }, 500)).toBeNull();
  });

  it('computes left/right/both/none overflow states with subpixel tolerance', () => {
    expect(computeHorizontalOverflowSide(0, 500, 500)).toBe('none');
    expect(computeHorizontalOverflowSide(0, 501.5, 500)).toBe('none');
    expect(computeHorizontalOverflowSide(0, 820, 500)).toBe('right');
    expect(computeHorizontalOverflowSide(140, 820, 500)).toBe('both');
    expect(computeHorizontalOverflowSide(320, 820, 500)).toBe('left');
  });

  it('pulls right-clipped and left-clipped tabs into view with peek margin clamped to bounds', () => {
    expect(
      computeHorizontalRevealScrollLeft({
        scrollLeft: 0,
        scrollWidth: 680,
        clientWidth: 600,
        stripLeft: 100,
        itemLeft: 590,
        itemRight: 740,
      }),
    ).toBe(68);

    expect(
      computeHorizontalRevealScrollLeft({
        scrollLeft: 0,
        scrollWidth: 645,
        clientWidth: 600,
        stripLeft: 0,
        itemLeft: 500,
        itemRight: 640,
      }),
    ).toBe(45);

    expect(
      computeHorizontalRevealScrollLeft({
        scrollLeft: 180,
        scrollWidth: 900,
        clientWidth: 600,
        stripLeft: 50,
        itemLeft: 30,
        itemRight: 170,
      }),
    ).toBe(132);

    expect(
      computeHorizontalRevealScrollLeft({
        scrollLeft: 120,
        scrollWidth: 900,
        clientWidth: 600,
        stripLeft: 50,
        itemLeft: 240,
        itemRight: 390,
      }),
    ).toBeNull();
  });
});
