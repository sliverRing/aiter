import { describe, expect, it } from 'vitest';

import { hexToRgbChannels } from './engine';
import { crtHackerSkin } from './presets/crt-hacker';
import { obsidianDaySkin } from './presets/obsidian-day';
import { obsidianProSkin } from './presets/obsidian-pro';
import { BUILTIN_SKINS } from './presets/registry';
import { warmPaperSkin } from './presets/warm-paper';
import {
  contrastRatioRgb,
  ensureReadableTerminalRgb,
  installTerminalContrastGuard,
  MAX_CONTRAST_CACHE_ENTRIES,
  type RgbChannels,
  relativeLuminanceRgb,
  resolveDimTerminalRgb,
} from './terminalContrastGuard';
import {
  buildXtermTheme,
  getAnsiPaletteColor,
  resolveEffectiveMinContrast,
  TERMINAL_DARK_MIN_CONTRAST_RATIO,
  TERMINAL_LIGHT_MIN_CONTRAST_RATIO,
  TERMINAL_MIN_CONTRAST_RATIO,
} from './terminalTheme';

function parseHexRgb(hex: string): RgbChannels {
  const [r = 0, g = 0, b = 0] = hexToRgbChannels(hex)
    .split(' ')
    .map((n) => Number.parseInt(n, 10));
  return [r, g, b];
}

function luminance(hex: string): number {
  return relativeLuminanceRgb(parseHexRgb(hex));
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

  it('provides explicit inactive selection and scrollbar slider colors across all built-in skins', () => {
    for (const skin of BUILTIN_SKINS) {
      const theme = buildXtermTheme(skin);
      expect(theme.selectionInactiveBackground).toMatch(/^#[0-9a-f]{6}24$/);
      expect(theme.scrollbarSliderBackground).toMatch(/^#[0-9a-f]{6}2e$/);
      expect(theme.scrollbarSliderHoverBackground).toMatch(/^#[0-9a-f]{6}5c$/);
      expect(theme.scrollbarSliderActiveBackground).toMatch(/^#[0-9a-f]{6}8f$/);
      expect(theme.overviewRulerBorder).toMatch(/^#[0-9a-f]{6}00$/);
    }
  });

  it('emits fully transparent alpha background when custom workspace wallpaper is active', () => {
    expect(buildXtermTheme(obsidianProSkin, false).background).toBe(
      obsidianProSkin.terminal.background,
    );
    expect(buildXtermTheme(obsidianProSkin, true).background).toMatch(/^#[0-9a-f]{6}00$/);
  });

  it('enforces adaptive polarity contrast floors across both dark and light skins', () => {
    expect(resolveEffectiveMinContrast(obsidianProSkin.meta.mode, 1)).toBe(
      TERMINAL_DARK_MIN_CONTRAST_RATIO,
    );
    expect(resolveEffectiveMinContrast(obsidianProSkin.meta.mode, 3)).toBe(3.5);
    expect(resolveEffectiveMinContrast(obsidianProSkin.meta.mode, 4.5)).toBe(5.8);
    expect(resolveEffectiveMinContrast(obsidianDaySkin.meta.mode, 1)).toBe(
      TERMINAL_LIGHT_MIN_CONTRAST_RATIO,
    );
    expect(resolveEffectiveMinContrast(warmPaperSkin.meta.mode, 1)).toBe(
      TERMINAL_LIGHT_MIN_CONTRAST_RATIO,
    );
    expect(TERMINAL_DARK_MIN_CONTRAST_RATIO).toBeGreaterThanOrEqual(4.5);
    expect(TERMINAL_LIGHT_MIN_CONTRAST_RATIO).toBeGreaterThanOrEqual(5.8);
    expect(resolveEffectiveMinContrast(obsidianDaySkin.meta.mode, 4.5)).toBe(7);
  });

  it('guarantees readable normal & SGR-2 dim contrast for all 4 CLIs across all 12 skins', () => {
    const cliForegroundSamples: RgbChannels[] = [
      [153, 153, 153], // Claude Code subtle gray
      [136, 136, 136], // Ink mid-gray
      [215, 215, 215], // Claude / Codex dark-theme primary on light switch
      [215, 119, 87], // Claude terracotta accent
      [177, 185, 249], // Claude lavender accent
      [0, 255, 255], // ANSI bright cyan sample
      [50, 255, 50], // ANSI bright green sample
      [0, 0, 255], // ANSI pure blue sample on dark skins
      [68, 68, 68], // zsh-autosuggestions / ANSI 238 dark gray
      [26, 24, 22], // Light-theme dark ink on dark switch
    ];

    for (const skin of BUILTIN_SKINS) {
      const bgRgb = parseHexRgb(skin.terminal.background);
      const fgPrimary = parseHexRgb(skin.terminal.foreground);
      const brightBlack = parseHexRgb(skin.terminal.brightBlack);
      const minNormal = resolveEffectiveMinContrast(skin.meta.mode, 1);
      const expectedDimFloor = skin.meta.mode === 'light' ? 4.5 : 3.8;

      // Native ANSI brightBlack and cursor must already be crisp without fallback
      expect(contrastRatioRgb(bgRgb, brightBlack)).toBeGreaterThanOrEqual(5.8);
      expect(contrastRatioRgb(bgRgb, parseHexRgb(skin.terminal.cursor))).toBeGreaterThanOrEqual(
        5.4,
      );

      // Light skins must keep ANSI 7/15 light so \x1b[30;47m pills and OSC 4;15;? match COLORFGBG=0;15
      if (skin.meta.mode === 'light') {
        expect(luminance(skin.terminal.white)).toBeGreaterThan(0.7);
        expect(luminance(skin.terminal.brightWhite)).toBeGreaterThan(0.84);
        expect(
          contrastRatioRgb(parseHexRgb(skin.terminal.white), parseHexRgb(skin.terminal.black)),
        ).toBeGreaterThanOrEqual(11);
      }

      // SGR 2 dim on primary foreground and brightBlack stays legible while preserving hierarchy
      const dimFg = resolveDimTerminalRgb(bgRgb, fgPrimary, minNormal);
      const dimGray = resolveDimTerminalRgb(bgRgb, brightBlack, minNormal);
      expect(contrastRatioRgb(bgRgb, dimFg)).toBeGreaterThanOrEqual(expectedDimFloor);
      expect(contrastRatioRgb(bgRgb, dimFg)).toBeLessThan(contrastRatioRgb(bgRgb, fgPrimary) - 4);
      expect(contrastRatioRgb(bgRgb, dimGray)).toBeGreaterThanOrEqual(expectedDimFloor);

      for (const sample of cliForegroundSamples) {
        const normalOut = ensureReadableTerminalRgb(bgRgb, sample, minNormal) ?? sample;
        const dimOut = resolveDimTerminalRgb(bgRgb, sample, minNormal);
        expect(contrastRatioRgb(bgRgb, normalOut)).toBeGreaterThanOrEqual(minNormal - 0.08);
        expect(contrastRatioRgb(bgRgb, dimOut)).toBeGreaterThanOrEqual(expectedDimFloor - 0.05);
      }
    }
  });

  it('bounds TrueColor contrast cache entries across long-running 24-bit color streams', () => {
    const colorSet = {
      foreground: { css: '#ffffff', rgba: 0xffffffff },
      background: { css: '#000000', rgba: 0x000000ff },
      ansi: [],
      contrastCache: null as unknown,
      halfContrastCache: null as unknown,
    };
    const fakeTerm = {
      options: { minimumContrastRatio: 4.5, drawBoldTextInBrightColors: false },
      _core: { _themeService: { colors: colorSet } },
    };
    const guard = installTerminalContrastGuard(fakeTerm as never);
    const cache = colorSet.contrastCache as {
      getColor: (bg: number, fg: number) => { rgba: number } | null | undefined;
      setCss: (bg: number, fg: number, value: string | null) => void;
      getEntryCounts: () => { colors: number; css: number };
    };
    const cmRgb = 0x03000000;
    for (let i = 0; i < MAX_CONTRAST_CACHE_ENTRIES + 250; i += 1) {
      cache.getColor(cmRgb | 0x101010, cmRgb | (i & 0xffffff));
      cache.setCss(cmRgb | 0x101010, cmRgb | (i & 0xffffff), '#eeeeee');
    }
    const counts = cache.getEntryCounts();
    expect(counts.colors).toBeLessThanOrEqual(MAX_CONTRAST_CACHE_ENTRIES);
    expect(counts.css).toBeLessThanOrEqual(MAX_CONTRAST_CACHE_ENTRIES);
    guard.dispose();
  });
});
