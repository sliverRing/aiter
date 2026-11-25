import { describe, expect, it } from 'vitest';

import { type DetachedPeekSnapshot, resolveReattachPlan } from './detachHelpers';

describe('resolveReattachPlan', () => {
  const baseSnapshot: DetachedPeekSnapshot = {
    projectRoot: '/repo/aiter',
    relPath: 'src/index.html',
    viewMode: 'code',
    targetLine: 18,
    presentation: 'pinned',
  };

  it('restores original file, mode, target line, and presentation when closed cleanly', () => {
    const plan = resolveReattachPlan(
      'peek-abc',
      baseSnapshot,
      { windowLabel: 'peek-abc', relPath: 'src/index.html', mode: 'diff', state: null },
      '/repo/aiter',
    );
    expect(plan).toEqual({
      projectRoot: '/repo/aiter',
      relPath: 'src/index.html',
      viewMode: 'diff',
      targetLine: 18,
      presentation: 'pinned',
    });
  });

  it('drops stale targetLine when detached window switched to a different file', () => {
    const plan = resolveReattachPlan(
      'peek-abc',
      baseSnapshot,
      { windowLabel: 'peek-abc', relPath: 'src/App.tsx', mode: 'code', state: null },
      '/repo/aiter',
    );
    expect(plan?.relPath).toBe('src/App.tsx');
    expect(plan?.targetLine).toBeNull();
  });

  it('falls back to snapshot path/mode on native Destroyed event without payload details', () => {
    const plan = resolveReattachPlan(
      'peek-abc',
      baseSnapshot,
      { windowLabel: 'peek-abc', relPath: null, mode: null, state: null },
      '/repo/aiter',
    );
    expect(plan).toEqual(baseSnapshot);
  });

  it('ignores mismatched or duplicate close events and project changes', () => {
    expect(
      resolveReattachPlan(
        null,
        baseSnapshot,
        { windowLabel: 'peek-abc', relPath: 'src/index.html', mode: 'code', state: null },
        '/repo/aiter',
      ),
    ).toBeNull();
    expect(
      resolveReattachPlan(
        'peek-abc',
        baseSnapshot,
        { windowLabel: 'peek-other', relPath: 'src/index.html', mode: 'code', state: null },
        '/repo/aiter',
      ),
    ).toBeNull();
    expect(
      resolveReattachPlan(
        'peek-abc',
        baseSnapshot,
        { windowLabel: 'peek-abc', relPath: 'src/index.html', mode: 'code', state: null },
        '/repo/other',
      ),
    ).toBeNull();
  });
});
