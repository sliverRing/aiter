import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { GlassPeekTabBar } from './GlassPeekTabBar';
import type { GlassTabState } from './tabHelpers';

function makeGlassTab(id: string, relPath: string): GlassTabState {
  const parts = relPath.split('/');
  return {
    lifetime: {},
    id,
    kind: 'code',
    relPath,
    title: parts[parts.length - 1] ?? relPath,
    viewMode: 'code',
    diffLayout: 'unified',
    diffScope: 'head',
    commitHash: null,
    commitShortHash: null,
    targetLine: null,
    jumpNonce: 0,
    loading: false,
    saving: false,
    error: null,
    fileData: null,
    diffData: null,
    draftContent: '',
    savedContent: '',
    isDirty: false,
    diskChangedWhileDirty: false,
    chunkState: null,
  };
}

describe('GlassPeekTabBar horizontal scroll markers & tab buttons', () => {
  it('renders tab-strip-scroll markers and full-bleed clickable tab buttons across many tabs', () => {
    const tabs = [
      makeGlassTab('t1', 'internal/logic/batch_resolve.go'),
      makeGlassTab('t2', 'internal/logic/delete.go'),
      makeGlassTab('t3', 'internal/attendance/attendance.go'),
      makeGlassTab('t4', 'api/v1/attendance.go'),
      makeGlassTab('t5', 'internal/logic/current_user.go'),
    ];
    const html = renderToString(
      <GlassPeekTabBar
        tabs={tabs}
        activeTabId="t5"
        onSelectTab={() => {}}
        onCloseTab={() => {}}
        onReorderTab={() => {}}
      />,
    );

    expect(html).toContain('tab-strip-scroll');
    expect(html).toContain('data-overflow="none"');
    expect(html).toContain('data-strip-item="t5"');
    expect(html).toContain('current_user.go');
  });
});
