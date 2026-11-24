import { describe, expect, it } from 'vitest';

import { computeVirtualRange } from './useVirtualRows';

describe('computeVirtualRange', () => {
  it('handles empty list cleanly', () => {
    expect(computeVirtualRange(0, 400, 0, 28)).toEqual({
      startIndex: 0,
      endIndex: 0,
      totalHeight: 0,
      offsetTop: 0,
    });
  });

  it('slices huge 100k file lists into a tight O(1) window with overscan', () => {
    const range = computeVirtualRange(28 * 500, 280, 100_000, 28, 4);
    expect(range.startIndex).toBe(496);
    expect(range.endIndex).toBe(514);
    expect(range.totalHeight).toBe(2_800_000);
    expect(range.offsetTop).toBe(496 * 28);
  });
});
