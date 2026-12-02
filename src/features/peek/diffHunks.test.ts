import { describe, expect, it } from 'vitest';

import { parseUnifiedPatchHunks } from './diffHunks';

const MULTI_HUNK_PATCH = [
  'diff --git a/src/app.ts b/src/app.ts',
  'index 1111111..2222222 100644',
  '--- a/src/app.ts',
  '+++ b/src/app.ts',
  '@@ -2,3 +2,4 @@ export function init() {',
  ' const a = 1;',
  '-const b = 2;',
  '+const b = 20;',
  '+const c = 30;',
  '@@ -18,2 +19,2 @@ export function shutdown() {',
  '-return false;',
  '+return true;',
  '',
].join('\n');

describe('parseUnifiedPatchHunks', () => {
  it('splits multi-hunk unified diff into standalone applyable patches', () => {
    const hunks = parseUnifiedPatchHunks(MULTI_HUNK_PATCH);
    expect(hunks).toHaveLength(2);
    expect(hunks[0]).toMatchObject({
      index: 0,
      oldStart: 2,
      newStart: 2,
      addedLines: 2,
      removedLines: 1,
    });
    expect(hunks[0]?.patch).toContain('--- a/src/app.ts');
    expect(hunks[0]?.patch).toContain('+++ b/src/app.ts');
    expect(hunks[0]?.patch).toContain('+const c = 30;');
    expect(hunks[0]?.patch).not.toContain('+return true;');
    expect(hunks[0]?.patch.endsWith('\n')).toBe(true);

    expect(hunks[1]).toMatchObject({
      index: 1,
      oldStart: 18,
      newStart: 19,
      addedLines: 1,
      removedLines: 1,
    });
    expect(hunks[1]?.patch).toContain('diff --git a/src/app.ts b/src/app.ts');
    expect(hunks[1]?.patch).not.toContain('+const c = 30;');
  });

  it('handles single-line no-comma hunks and empty input safely', () => {
    expect(parseUnifiedPatchHunks('')).toEqual([]);
    const single = [
      'diff --git a/new.txt b/new.txt',
      'new file mode 100644',
      '--- /dev/null',
      '+++ b/new.txt',
      '@@ -0,0 +1 @@',
      '+hello',
    ].join('\n');
    const hunks = parseUnifiedPatchHunks(single);
    expect(hunks).toHaveLength(1);
    expect(hunks[0]?.newStart).toBe(1);
    expect(hunks[0]?.addedLines).toBe(1);
    expect(hunks[0]?.removedLines).toBe(0);
  });

  it('preserves CRLF endings in hunk body lines while stripping CR from headers', () => {
    const crlfBodyPatch = [
      'diff --git a/win.txt b/win.txt',
      'index 1111111..2222222 100644',
      '--- a/win.txt\r',
      '+++ b/win.txt\r',
      '@@ -1,2 +1,2 @@\r',
      ' line1\r',
      '-old\r',
      '+new\r',
      '',
    ].join('\n');
    const hunks = parseUnifiedPatchHunks(crlfBodyPatch);
    expect(hunks).toHaveLength(1);
    expect(hunks[0]?.header).toBe('@@ -1,2 +1,2 @@');
    expect(hunks[0]?.patch).toContain('--- a/win.txt\n+++ b/win.txt\n@@ -1,2 +1,2 @@\n');
    expect(hunks[0]?.patch).toContain(' line1\r\n-old\r\n+new\r\n');
  });
});
