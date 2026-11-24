import { describe, expect, it } from 'vitest';

import {
  buildSortedGitChanges,
  collectAffectedParentDirs,
  collectAncestorPaths,
  computeDirGitStatusMap,
} from './gitTreeHelpers';

describe('gitTreeHelpers', () => {
  it('aggregates highest-priority Git status onto ancestor directories', () => {
    const aggregated = computeDirGitStatusMap({
      'src/features/peek/store.ts': 'untracked',
      'src/features/peek/panel.tsx': 'modified',
      'src/features/old.ts': 'deleted',
      'src/features/sub/conflict.ts': 'conflicted',
    });

    expect(aggregated['src/features/peek']).toBe('modified');
    expect(aggregated['src/features/sub']).toBe('conflicted');
    expect(aggregated['src/features']).toBe('conflicted');
    expect(aggregated.src).toBe('conflicted');
  });

  it('collects ancestor folders and affected parent dirs cleanly', () => {
    expect(collectAncestorPaths('a/b/c.ts')).toEqual(['a', 'a/b']);
    expect(collectAffectedParentDirs(['README.md', 'src/App.tsx', 'src/main.tsx'])).toEqual([
      '',
      'src',
    ]);
  });

  it('sorts pulsing changes first and supports query filtering', () => {
    const now = 10_000;
    const items = buildSortedGitChanges(
      {
        'src/zeta.ts': 'modified',
        'src/alpha.ts': 'added',
        'README.md': 'modified',
      },
      { 'src/zeta.ts': 35_000, 'README.md': 5_000 },
      now,
      '',
    );

    expect(items.map((item) => [item.relPath, item.pulsing])).toEqual([
      ['src/zeta.ts', true],
      ['README.md', false],
      ['src/alpha.ts', false],
    ]);

    const filtered = buildSortedGitChanges(
      { 'src/zeta.ts': 'modified', 'README.md': 'modified' },
      {},
      now,
      'readme',
    );
    expect(filtered.map((item) => item.relPath)).toEqual(['README.md']);
  });
});
