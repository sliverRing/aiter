import { describe, expect, it } from 'vitest';

import { hexToRgbChannels } from './engine';
import { crtHackerSkin } from './presets/crt-hacker';
import { obsidianDaySkin } from './presets/obsidian-day';
import { obsidianProSkin } from './presets/obsidian-pro';
import { BUILTIN_SKINS } from './presets/registry';
import { warmPaperSkin } from './presets/warm-paper';
import {
  TERMINAL_LIGHT_MIN_CONTRAST_RATIO,
  TERMINAL_MIN_CONTRAST_RATIO,
  buildXtermTheme,
  getAnsiPaletteColor,
  resolveEffectiveMinContrast,
} from './terminalTheme';

function luminance(hex: string): number {
  const [r = 0, g = 0, b = 0] = hexToRgbChannels(hex)
    .split(' ')
    .map((n) => Number.parseInt(n, 10) / 255)
    .map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

describe('buildXtermTheme', () => {
  it('defaults minimum contrast ratio to 1 so TrueColor/256-color CLI hierarchy stays faithful', () => {
    expect(TERMINAL_MIN_CONTRAST_RATIO).toBe(1);
  });

  it('resolves ANSI 0-15 and extended 16-255 colors via getAnsiPaletteColor', () => {
    expect(getAnsiPaletteColor(obsidianProSkin, 0)).toBe(obsidianProSkin.terminal.black);
    expect(getAnsiPaletteColor(obsidianProSkin, 15)).toBe(obsidianProSkin.terminal.brightWhite);
    expect(getAnsiPaletteColor(obsidianProSkin, 240)).toMatch(/^#[0-9a-f]{6}$/);
    expect(getAnsiPaletteColor(obsidianProSkin, -1)).toBeNull();
    expect(getAnsiPaletteColor(obsidianProSkin, 256)).toBeNull();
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

  it('emits fully transparent alpha background when custom workspace wallpaper is active', () => {
    expect(buildXtermTheme(obsidianProSkin, false).background).toBe(
      obsidianProSkin.terminal.background,
    );
    expect(buildXtermTheme(obsidianProSkin, true).background).toMatch(/^#[0-9a-f]{6}00$/);
  });

  it('enforces high contrast floor (>= 5.6:1) automatically on all light skins while preserving 1:1 default on dark skins', () => {
    expect(resolveEffectiveMinContrast(obsidianProSkin.meta.mode, 1)).toBe(1);
    expect(resolveEffectiveMinContrast(obsidianProSkin.meta.mode, 4.5)).toBe(4.5);
    expect(resolveEffectiveMinContrast(obsidianDaySkin.meta.mode, 1)).toBe(
      TERMINAL_LIGHT_MIN_CONTRAST_RATIO,
    );
    expect(resolveEffectiveMinContrast(warmPaperSkin.meta.mode, 1)).toBe(
      TERMINAL_LIGHT_MIN_CONTRAST_RATIO,
    );
    expect(TERMINAL_LIGHT_MIN_CONTRAST_RATIO).toBeGreaterThanOrEqual(5.5);
    expect(resolveEffectiveMinContrast(obsidianDaySkin.meta.mode, 7)).toBe(7);
  });
});
