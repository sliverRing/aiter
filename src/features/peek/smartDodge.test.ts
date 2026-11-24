import { describe, expect, it } from 'vitest';

import type { SplitNode } from '@/features/terminal';
import { computeSmartDodgePlacement } from './smartDodge';

describe('computeSmartDodgePlacement', () => {
  it('docks right 52% for single-pane or vertical-only splits', () => {
    const single: SplitNode = { type: 'leaf', paneId: 'p1' };
    expect(computeSmartDodgePlacement(single, 'p1')).toEqual({
      dockSide: 'right',
      widthPercent: 52,
      maxWidthPx: 640,
      minWidthPx: 400,
    });

    const vertical: SplitNode = {
      type: 'split',
      id: 's1',
      direction: 'vertical',
      ratio: 0.5,
      first: { type: 'leaf', paneId: 'p1' },
      second: { type: 'leaf', paneId: 'p2' },
    };
    expect(computeSmartDodgePlacement(vertical, 'p2')).toEqual({
      dockSide: 'right',
      widthPercent: 52,
      maxWidthPx: 640,
      minWidthPx: 400,
    });
  });

  it('dodges to the opposite half for 2-column horizontal splits', () => {
    const twoCol: SplitNode = {
      type: 'split',
      id: 's1',
      direction: 'horizontal',
      ratio: 0.5,
      first: { type: 'leaf', paneId: 'p1' },
      second: { type: 'leaf', paneId: 'p2' },
    };

    expect(computeSmartDodgePlacement(twoCol, 'p1').dockSide).toBe('right');
    expect(computeSmartDodgePlacement(twoCol, 'p2').dockSide).toBe('left');
  });

  it('uses narrow 38% right overlay when middle pane of 3-way split is focused', () => {
    const threeCol: SplitNode = {
      type: 'split',
      id: 's1',
      direction: 'horizontal',
      ratio: 1 / 3,
      first: { type: 'leaf', paneId: 'p1' },
      second: {
        type: 'split',
        id: 's2',
        direction: 'horizontal',
        ratio: 0.5,
        first: { type: 'leaf', paneId: 'p2' },
        second: { type: 'leaf', paneId: 'p3' },
      },
    };

    expect(computeSmartDodgePlacement(threeCol, 'p1').dockSide).toBe('right');
    expect(computeSmartDodgePlacement(threeCol, 'p2')).toEqual({
      dockSide: 'right',
      widthPercent: 38,
      maxWidthPx: 520,
      minWidthPx: 340,
    });
    expect(computeSmartDodgePlacement(threeCol, 'p3').dockSide).toBe('left');
  });
});
