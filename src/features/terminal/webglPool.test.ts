import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  MAX_ACTIVE_WEBGL_CONTEXTS,
  acquireWebgl,
  getActiveWebglPaneIds,
  installWebgl2PrecisionPatch,
  isWebglBlocked,
  markWebglContextLost,
  releaseWebgl,
  resetWebglPoolForTests,
  touchWebgl,
  upgradeWebgl2FragmentPrecision,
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

  it('keeps the least recently used visible renderer when a hidden one can be recycled', () => {
    const evict = vi.fn();
    const visible = new Set(['p0', 'p1', 'p2', 'p3', 'p4']);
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
    expect(evict).toHaveBeenCalledWith('p5');
    expect(getActiveWebglPaneIds()).toContain('p0');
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
});
