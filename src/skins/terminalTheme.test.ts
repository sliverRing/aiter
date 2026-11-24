import { describe, expect, it } from 'vitest';

import { hexToRgbChannels } from './engine';
import { crtHackerSkin } from './presets/crt-hacker';
import { obsidianProSkin } from './presets/obsidian-pro';
import { BUILTIN_SKINS } from './presets/registry';
import { warmPaperSkin } from './presets/warm-paper';
import { TERMINAL_MIN_CONTRAST_RATIO, buildXtermTheme } from './terminalTheme';

function luminance(hex: string): number {
  const [r = 0, g = 0, b = 0] = hexToRgbChannels(hex)
    .split(' ')
    .map((n) => Number.parseInt(n, 10) / 255)
    .map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

describe('buildXtermTheme', () => {
  it('defines a sane default minimum contrast ratio', () => {
    expect(TERMINAL_MIN_CONTRAST_RATIO).toBe(4.5);
  });

  it('builds a valid 240-entry extendedAnsi palette with monotonic grayscale luminance', () => {
    for (const skin of BUILTIN_SKINS) {
      const theme = buildXtermTheme(skin);
      const ext = theme.extendedAnsi ?? [];
      expect(ext).toHaveLength(240);
      for (const hex of ext) {
        expect(hex).toMatch(/^#[0-9a-f]{6}$/);
      }
      for (let i = 216; i < 239; i++) {
        const cur = ext[i];
        const next = ext[i + 1];
        expect(cur).toBeDefined();
        expect(next).toBeDefined();
        if (cur && next) {
          expect(luminance(next)).toBeGreaterThan(luminance(cur));
        }
      }
    }
  });

  it('harmonizes 256-color tints distinctly per skin family', () => {
    const obsidian = buildXtermTheme(obsidianProSkin).extendedAnsi ?? [];
    const paper = buildXtermTheme(warmPaperSkin).extendedAnsi ?? [];
    const crt = buildXtermTheme(crtHackerSkin).extendedAnsi ?? [];
    expect(obsidian[225]).not.toBe(paper[225]);
    expect(obsidian[225]).not.toBe(crt[225]);
    expect(paper[225]).not.toBe(crt[225]);
  });

  it('provides an explicit inactive selection background across all built-in skins', () => {
    for (const skin of BUILTIN_SKINS) {
      expect(buildXtermTheme(skin).selectionInactiveBackground).toMatch(/^#[0-9a-f]{6}24$/);
    }
  });
});
