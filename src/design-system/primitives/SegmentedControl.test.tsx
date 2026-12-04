import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { SegmentedControl } from './SegmentedControl';

describe('SegmentedControl', () => {
  it('wraps string and number labels in truncate while keeping JSX labels unboxed for vertical centering', () => {
    const html = renderToStaticMarkup(
      <SegmentedControl
        value="code"
        onChange={vi.fn()}
        ariaLabel="mode"
        options={[
          {
            id: 'code',
            label: (
              <span className="inline-flex items-center gap-1" data-testid="jsx-label">
                <span>代码</span>
              </span>
            ),
          },
          {
            id: 'text',
            label: '纯文本',
          },
          {
            id: 'num',
            label: 42,
          },
        ]}
      />,
    );

    expect(html).toContain('leading-[1.2]');
    expect(html).toContain('overflow-hidden whitespace-nowrap');
    expect(html).not.toContain('gap-1 truncate whitespace-nowrap');
    expect(html).toContain('<span class="truncate">纯文本</span>');
    expect(html).toContain('<span class="truncate">42</span>');
    expect(html).not.toContain('<span class="truncate"><span class="inline-flex');
    expect(html).toContain('data-testid="jsx-label"');
  });

  it('applies 30px height, 12px font, and px-3 padding when size is md', () => {
    const html = renderToStaticMarkup(
      <SegmentedControl
        size="md"
        value="project"
        onChange={vi.fn()}
        ariaLabel="scope"
        options={[
          { id: 'project', label: '仅当前项目' },
          { id: 'global', label: '全部项目' },
        ]}
      />,
    );

    expect(html).toContain('h-[30px] text-[12px]');
    expect(html).toContain('px-3');
  });
});
