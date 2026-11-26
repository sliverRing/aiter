// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

import { createTranslator } from '@/core/i18n';
import { SidebarViewTabs } from './SidebarViewTabs';
import type { SidebarViewMode } from './store';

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

  it('triggers FLIP Web Animations on thumb, neighboring icons, and active label when switching views', async () => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    const animateCalls: Keyframe[][] = [];
    const origAnimate = HTMLElement.prototype.animate;
    HTMLElement.prototype.animate = vi.fn(
      (keyframes: Keyframe[] | PropertyIndexedKeyframes | null) => {
        if (Array.isArray(keyframes)) animateCalls.push(keyframes);
        return { cancel: vi.fn() } as unknown as Animation;
      },
    );

    const origGetRect = HTMLElement.prototype.getBoundingClientRect;
    HTMLElement.prototype.getBoundingClientRect = function mockRect(this: HTMLElement) {
      if (this.getAttribute('role') === 'tablist') {
        return new DOMRect(0, 0, 240, 26);
      }
      if (this.classList.contains('skin-segmented-thumb')) {
        const parentBtn = this.parentElement;
        const label = parentBtn?.getAttribute('aria-label');
        return label === '文件' ? new DOMRect(2, 2, 118, 22) : new DOMRect(32, 2, 124, 22);
      }
      const btn = this.closest('button[role="tab"]');
      const aria = btn?.getAttribute('aria-label');
      if (aria === '搜索') return new DOMRect(160, 2, 28, 22);
      return new DOMRect(4, 2, 48, 22);
    };

    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);

    const renderView = async (view: SidebarViewMode) => {
      await act(async () => {
        root.render(
          <SidebarViewTabs
            activeView={view}
            isGitRepo={true}
            changeCount={146}
            packId="classic-minimal"
            t={t}
            onChangeView={vi.fn()}
          />,
        );
      });
    };

    try {
      await renderView('tree');
      expect(animateCalls.length).toBe(0);

      await renderView('changes');
      // At least thumb glide+width morph and active label entrance should animate
      expect(animateCalls.length).toBeGreaterThanOrEqual(2);
      expect(animateCalls[0]?.[0]).toMatchObject({
        transform: 'translate3d(-30px, 0, 0)',
        width: '118px',
      });
      expect(animateCalls[0]?.[1]).toMatchObject({
        transform: 'translate3d(0, 0, 0)',
        width: '124px',
      });
    } finally {
      await act(async () => {
        root.unmount();
      });
      host.remove();
      HTMLElement.prototype.animate = origAnimate;
      HTMLElement.prototype.getBoundingClientRect = origGetRect;
    }
  });
});
