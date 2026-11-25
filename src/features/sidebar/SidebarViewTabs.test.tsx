import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

import { createTranslator } from '@/core/i18n';
import { SidebarViewTabs } from './SidebarViewTabs';

describe('SidebarViewTabs', () => {
  const t = createTranslator('zh-CN');

  it('expands active tab with full label, keeps inactive tabs icon-only, keeps git count badge, and attaches full tooltips', () => {
    const html = renderToStaticMarkup(
      <SidebarViewTabs
        activeView="tree"
        isGitRepo={true}
        changeCount={148}
        packId="classic-minimal"
        t={t}
        onChangeView={vi.fn()}
      />,
    );

    expect(html).toContain('data-tooltip="文件"');
    expect(html).toContain('data-tooltip="变更 (148)"');
    expect(html).toContain('data-tooltip="搜索"');
    expect(html).toContain('data-tooltip="数据库"');

    expect(html).toContain('>文件<');
    expect(html).not.toContain('>变更<');
    expect(html).not.toContain('>搜索<');
    expect(html).not.toContain('>数据库<');
    expect(html).toContain('>148<');
    expect(html.match(/skin-segmented-thumb-inline/g)?.length).toBe(1);
  });

  it('expands git changes tab when active with full label and change badge', () => {
    const html = renderToStaticMarkup(
      <SidebarViewTabs
        activeView="changes"
        isGitRepo={true}
        changeCount={148}
        packId="classic-minimal"
        t={t}
        onChangeView={vi.fn()}
      />,
    );

    expect(html).toContain('>变更<');
    expect(html).toContain('>148<');
    expect(html).not.toContain('>文件<');
    expect(html).not.toContain('>搜索<');
    expect(html).not.toContain('>数据库<');
  });
});
