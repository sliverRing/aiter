import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { WindowCaptionControls } from './WindowCaptionControls';

describe('WindowCaptionControls cross-platform rendering', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('renders nothing on macOS where native traffic lights are used', () => {
    vi.stubGlobal('navigator', { platform: 'MacIntel' });
    const html = renderToStaticMarkup(<WindowCaptionControls />);
    expect(html).toBe('');
  });

  it('renders integrated minimize, maximize, and close buttons on Windows and Linux', () => {
    vi.stubGlobal('navigator', { platform: 'Win32' });
    const html = renderToStaticMarkup(<WindowCaptionControls />);
    expect(html).toContain('data-window-controls="true"');
    expect(html).toContain('window-caption-btn-close');
    expect((html.match(/<button /g) ?? []).length).toBe(3);
  });
});
