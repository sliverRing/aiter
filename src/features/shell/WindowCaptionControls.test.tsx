import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { WindowCaptionControls } from './WindowCaptionControls';
import { WindowMenuBar } from './WindowMenuBar';

describe('WindowCaptionControls & WindowMenuBar cross-platform rendering', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('renders nothing on macOS where native traffic lights and menu bar are used', () => {
    vi.stubGlobal('navigator', { platform: 'MacIntel' });
    expect(renderToStaticMarkup(<WindowCaptionControls />)).toBe('');
    expect(renderToStaticMarkup(<WindowMenuBar hasSidebar />)).toBe('');
  });

  it('renders brand emblem + File/Edit/View/Help menu bar and caption buttons on Windows', () => {
    vi.stubGlobal('navigator', { platform: 'Win32' });
    const html = renderToStaticMarkup(<WindowCaptionControls />);
    expect(html).toContain('data-window-controls="true"');
    expect(html).toContain('window-caption-btn-close');
    expect((html.match(/<button /g) ?? []).length).toBe(3);

    const menuHtml = renderToStaticMarkup(<WindowMenuBar hasSidebar />);
    expect(menuHtml).toContain('data-win-menubar="true"');
    expect((menuHtml.match(/aria-haspopup="menu"/g) ?? []).length).toBe(4);
  });
});
