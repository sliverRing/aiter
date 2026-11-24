import { describe, expect, it } from 'vitest';

import { resolveLineJumpKey } from './CodeMirrorEditor';

describe('resolveLineJumpKey', () => {
  it('waits when content is empty for targetLine > 1 and fires once upon load', () => {
    expect(resolveLineJumpKey('src/app.ts', 42, 1, false, null)).toBeNull();
    const first = resolveLineJumpKey('src/app.ts', 42, 1, true, null);
    expect(first).toBe('src/app.ts:42:1');

    // Editing or even clearing and retyping without incrementing jumpNonce does not re-trigger.
    expect(resolveLineJumpKey('src/app.ts', 42, 1, true, first)).toBeNull();
    expect(resolveLineJumpKey('src/app.ts', 42, 1, false, first)).toBeNull();
    expect(resolveLineJumpKey('src/app.ts', 42, 1, true, first)).toBeNull();
  });

  it('re-triggers when jumpNonce increments or target changes', () => {
    const first = resolveLineJumpKey('src/app.ts', 12, 1, true, null);
    expect(first).toBe('src/app.ts:12:1');
    expect(resolveLineJumpKey('src/app.ts', 12, 2, true, first)).toBe('src/app.ts:12:2');
    expect(resolveLineJumpKey('src/other.ts', 12, 1, true, first)).toBe('src/other.ts:12:1');
    expect(resolveLineJumpKey('src/app.ts', 1, 1, false, null)).toBe('src/app.ts:1:1');
    expect(resolveLineJumpKey('src/app.ts', null, 1, true, null)).toBeNull();
  });
});
