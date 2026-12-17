import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  acquireWebgl,
  cancelHiddenWebglRelease,
  getActiveWebglPaneIds,
  installWebgl2PrecisionPatch,
  isWebglBlocked,
  MAX_ACTIVE_WEBGL_CONTEXTS,
  MAX_WEBGL_LOSS_RETRIES,
  markWebglContextLost,
  releaseWebgl,
  resetWebglPoolForTests,
  scheduleHiddenWebglRelease,
  touchWebgl,
  upgradeWebgl2FragmentPrecision,
  WEBGL_LOSS_COOLDOWN_MS,
} from './webglPool';
import {
  HIDPI_WEBGL_TRANSPARENCY_MIN_DPR,
  isFractionalDpr,
  shouldAllowWebglForDisplay,
  shouldAllowWebglWithTransparency,
} from './xtermRenderer';

describe('webglPool', () => {
  afterEach(() => {
    resetWebglPoolForTests();
  });

  it('evicts hidden LRU contexts at the soft floor before growing for visibles', () => {
    const evicted: string[] = [];
    const disposed = new Map<string, ReturnType<typeof vi.fn>>();
    // p2 is hidden so it remains the preferred eviction victim at the soft floor.
    const visible = new Set(['p1', 'p3', 'p4']);

    for (let i = 1; i <= MAX_ACTIVE_WEBGL_CONTEXTS; i += 1) {
      const id = `p${i}`;
      const disp = vi.fn();
      disposed.set(id, disp);
      acquireWebgl(
        id,
        () => ({ dispose: disp }),
        () => evicted.push(id),
        () => visible.has(id),
      );
    }

    // Touch p1 so p2 stays least-recently-used among hidden candidates
    touchWebgl('p1');

    const disp7 = vi.fn();
    acquireWebgl(
      'p7',
      () => ({ dispose: disp7 }),
      () => evicted.push('p7'),
      () => true,
    );

    expect(evicted).toEqual(['p2']);
    expect(disposed.get('p2')).toHaveBeenCalledTimes(1);
    expect(getActiveWebglPaneIds()).toHaveLength(MAX_ACTIVE_WEBGL_CONTEXTS);
    expect(getActiveWebglPaneIds()).toContain('p1');
    expect(getActiveWebglPaneIds()).toContain('p7');
  });

  it('cools down transient WebGL context losses then self-heals until retry limit is exceeded', () => {
    const factory = vi.fn(() => ({ dispose: vi.fn() }));
    const t0 = 1_000;
    acquireWebgl(
      'pane-a',
      factory,
      () => {},
      () => true,
      t0,
    );
    expect(isWebglBlocked('pane-a', t0)).toBe(false);

    // 1st loss: blocked during cooldown, recovers once cooldown elapses
    markWebglContextLost('pane-a', t0);
    expect(isWebglBlocked('pane-a', t0 + 100)).toBe(true);
    expect(
      acquireWebgl(
        'pane-a',
        factory,
        () => {},
        () => true,
        t0 + 100,
      ),
    ).toBeNull();
    expect(
      acquireWebgl(
        'pane-a',
        factory,
        () => {},
        () => true,
        t0 + WEBGL_LOSS_COOLDOWN_MS + 1,
      ),
    ).not.toBeNull();

    // Exceed MAX_WEBGL_LOSS_RETRIES -> permanently blocked
    for (let i = 0; i < MAX_WEBGL_LOSS_RETRIES; i += 1) {
      markWebglContextLost('pane-a', t0 + (i + 2) * WEBGL_LOSS_COOLDOWN_MS);
    }
    expect(isWebglBlocked('pane-a', t0 + 10_000_000)).toBe(true);
    expect(
      acquireWebgl(
        'pane-a',
        factory,
        () => {},
        () => true,
        t0 + 10_000_000,
      ),
    ).toBeNull();
  });

  it('keeps the least recently used visible renderer when a hidden one can be recycled', () => {
    const evict = vi.fn();
    const hiddenIdx = MAX_ACTIVE_WEBGL_CONTEXTS - 1;
    const visible = new Set(Array.from({ length: hiddenIdx }, (_, i) => `p${i}`));
    for (let index = 0; index < MAX_ACTIVE_WEBGL_CONTEXTS; index++) {
      const id = `p${index}`;
      acquireWebgl(
        id,
        () => ({ dispose: vi.fn() }),
        () => evict(id),
        () => visible.has(id),
      );
    }
    acquireWebgl(
      'new',
      () => ({ dispose: vi.fn() }),
      () => {},
    );
    expect(evict).toHaveBeenCalledWith(`p${hiddenIdx}`);
    expect(getActiveWebglPaneIds()).toContain('p0');
  });

  it('raises the WebGL cap for additional visible panes instead of thrashing (TERM-UX-05)', () => {
    const evict = vi.fn();
    const visible = new Set<string>();
    for (let i = 0; i < MAX_ACTIVE_WEBGL_CONTEXTS + 2; i += 1) {
      const id = `vis-${i}`;
      visible.add(id);
      acquireWebgl(
        id,
        () => ({ dispose: vi.fn() }),
        () => evict(id),
        () => visible.has(id),
      );
    }
    expect(evict).not.toHaveBeenCalled();
    expect(getActiveWebglPaneIds()).toHaveLength(MAX_ACTIVE_WEBGL_CONTEXTS + 2);
  });

  it('defers hidden WebGL release cleanly and clears loss cooldown on permanent close', () => {
    vi.useFakeTimers();
    try {
      const dispose = vi.fn();
      const onReleased = vi.fn();
      acquireWebgl(
        'pane-bg',
        () => ({ dispose }),
        () => {},
      );

      const cancel = scheduleHiddenWebglRelease('pane-bg', onReleased, 5_000);
      vi.advanceTimersByTime(2_000);
      expect(getActiveWebglPaneIds()).toContain('pane-bg');

      // Cancelling (e.g. rapid tab return) keeps WebGL alive without recompile
      cancel();
      vi.advanceTimersByTime(10_000);
      expect(dispose).not.toHaveBeenCalled();
      expect(onReleased).not.toHaveBeenCalled();

      // Re-schedule and let timer expire -> releases WebGL addon without tearing down cooldown record
      scheduleHiddenWebglRelease('pane-bg', onReleased, 5_000);
      vi.advanceTimersByTime(5_000);
      expect(dispose).toHaveBeenCalledTimes(1);
      expect(onReleased).toHaveBeenCalledTimes(1);
      expect(getActiveWebglPaneIds()).not.toContain('pane-bg');

      // Permanent close clears loss cooldown records too
      markWebglContextLost('pane-lost', 1_000);
      expect(isWebglBlocked('pane-lost', 1_100)).toBe(true);
      releaseWebgl('pane-lost');
      expect(isWebglBlocked('pane-lost', 1_100)).toBe(false);
    } finally {
      cancelHiddenWebglRelease('pane-bg');
      vi.useRealTimers();
    }
  });

  it('upgrades WebGL2 fragment shader lowp float precision to highp and locks LINEAR atlas filtering', () => {
    const glyphFrag = `#version 300 es
precision lowp float;

in vec2 v_texcoord;
flat in int v_texpage;
out vec4 outColor;`;
    expect(upgradeWebgl2FragmentPrecision(glyphFrag)).toContain('precision highp float;');
    expect(upgradeWebgl2FragmentPrecision(glyphFrag)).not.toContain('precision lowp float;');

    const vertexShader = `#version 300 es
layout (location = 0) in vec2 a_unitquad;
void main() {}`;
    expect(upgradeWebgl2FragmentPrecision(vertexShader)).toBe(vertexShader);

    const compiledSources: string[] = [];
    const texParams: Array<[number, number, number]> = [];
    const mockProto = {
      shaderSource(_shader: WebGLShader, source: string) {
        compiledSources.push(source);
      },
      generateMipmap(_target: number) {},
      texParameteri(target: number, pname: number, param: number) {
        texParams.push([target, pname, param]);
      },
    };

    expect(installWebgl2PrecisionPatch(mockProto)).toBe(true);
    // Idempotent second install must not double-wrap
    expect(installWebgl2PrecisionPatch(mockProto)).toBe(true);

    mockProto.shaderSource({} as WebGLShader, glyphFrag);
    expect(compiledSources).toHaveLength(1);
    expect(compiledSources[0]).toContain('precision highp float;');

    mockProto.generateMipmap(0x0de1);
    expect(texParams).toEqual([
      [0x0de1, 0x2801, 0x2601],
      [0x0de1, 0x2800, 0x2601],
    ]);
  });

  it('keeps WebGL enabled with custom wallpaper transparency on HiDPI displays only', () => {
    expect(shouldAllowWebglWithTransparency(HIDPI_WEBGL_TRANSPARENCY_MIN_DPR)).toBe(true);
    expect(shouldAllowWebglWithTransparency(2)).toBe(true);
    expect(shouldAllowWebglWithTransparency(1.25)).toBe(false);
    expect(shouldAllowWebglWithTransparency(1)).toBe(false);
  });

  it('keeps WebGL2 on Windows fractional DPI scales (COMPAT-05; DOM fallback is too slow)', () => {
    expect(isFractionalDpr(1.25)).toBe(true);
    expect(isFractionalDpr(1.5)).toBe(true);
    expect(isFractionalDpr(1.75)).toBe(true);
    expect(isFractionalDpr(2)).toBe(false);

    expect(shouldAllowWebglForDisplay({ transparent: false, dpr: 1.25, isWindows: true })).toBe(
      true,
    );
    expect(shouldAllowWebglForDisplay({ transparent: false, dpr: 1.5, isWindows: true })).toBe(
      true,
    );
    expect(shouldAllowWebglForDisplay({ transparent: false, dpr: 1.75, isWindows: true })).toBe(
      true,
    );
    expect(shouldAllowWebglForDisplay({ transparent: false, dpr: 2, isWindows: true })).toBe(true);
    expect(shouldAllowWebglForDisplay({ transparent: true, dpr: 2, isWindows: false })).toBe(true);
    // Transparent wallpaper on low-DPR still demotes (atlas filtering artifact risk).
    expect(shouldAllowWebglForDisplay({ transparent: true, dpr: 1.25, isWindows: true })).toBe(
      false,
    );
  });
});
