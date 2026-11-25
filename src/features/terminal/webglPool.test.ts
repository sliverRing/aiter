import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  MAX_ACTIVE_WEBGL_CONTEXTS,
  acquireWebgl,
  getActiveWebglPaneIds,
  isWebglBlocked,
  isWebkitWebglAtlasUnsafe,
  markWebglContextLost,
  releaseWebgl,
  resetWebglPoolForTests,
  touchWebgl,
} from './webglPool';

describe('webglPool', () => {
  afterEach(() => {
    resetWebglPoolForTests();
  });

  it('caps active WebGL contexts via LRU eviction and invokes onEvict', () => {
    const evicted: string[] = [];
    const disposed = new Map<string, ReturnType<typeof vi.fn>>();

    for (let i = 1; i <= MAX_ACTIVE_WEBGL_CONTEXTS; i += 1) {
      const id = `p${i}`;
      const disp = vi.fn();
      disposed.set(id, disp);
      acquireWebgl(
        id,
        () => ({ dispose: disp }),
        () => evicted.push(id),
      );
    }

    // Touch p1 so p2 becomes least-recently-used
    touchWebgl('p1');

    const disp7 = vi.fn();
    acquireWebgl(
      'p7',
      () => ({ dispose: disp7 }),
      () => evicted.push('p7'),
    );

    expect(evicted).toEqual(['p2']);
    expect(disposed.get('p2')).toHaveBeenCalledTimes(1);
    expect(getActiveWebglPaneIds()).toHaveLength(MAX_ACTIVE_WEBGL_CONTEXTS);
    expect(getActiveWebglPaneIds()).toContain('p1');
    expect(getActiveWebglPaneIds()).toContain('p7');
  });

  it('permanently blocks WebGL reallocation for panes after hardware context loss', () => {
    const factory = vi.fn(() => ({ dispose: vi.fn() }));
    acquireWebgl('pane-a', factory, () => {});
    expect(isWebglBlocked('pane-a')).toBe(false);

    markWebglContextLost('pane-a');
    expect(isWebglBlocked('pane-a')).toBe(true);
    expect(getActiveWebglPaneIds()).not.toContain('pane-a');

    expect(acquireWebgl('pane-a', factory, () => {})).toBeNull();
    expect(factory).toHaveBeenCalledTimes(1);

    releaseWebgl('pane-a');
    expect(isWebglBlocked('pane-a')).toBe(true);
  });

  it('flags macOS WKWebView / Safari WebKit as unsafe for WebGL2 glyph atlas while allowing Chromium/Firefox', () => {
    expect(
      isWebkitWebglAtlasUnsafe(
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)',
      ),
    ).toBe(true);
    expect(
      isWebkitWebglAtlasUnsafe(
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
      ),
    ).toBe(false);
    expect(
      isWebkitWebglAtlasUnsafe(
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:132.0) Gecko/20100101 Firefox/132.0',
      ),
    ).toBe(false);
  });
});
