import type { ITheme } from '@xterm/xterm';

import type { SkinDefinition } from '@/core/contracts/generated';
import { hexToRgbChannels } from './engine';

export const TERMINAL_MIN_CONTRAST_RATIO = 1;
export const TERMINAL_DARK_MIN_CONTRAST_RATIO = 4.5;
export const TERMINAL_LIGHT_MIN_CONTRAST_RATIO = 5.8;

/**
 * Computes the effective `@xterm/xterm` minimum contrast ratio.
 *
 * Stored preference presets (`1` = Auto, `3` = Soft, `4.5` = High) map to
 * skin-polarity-aware contrast floors so both dark skins (`>= 4.5:1` default)
 * and light skins (`>= 5.8:1` default) stay crisp across all 5 built-in CLIs,
 * `SGR 2` dim metadata, and live dark↔light theme switches.
 */
export function resolveEffectiveMinContrast(
  mode: SkinDefinition['meta']['mode'],
  configuredRatio: number,
): number {
  const safe = Number.isFinite(configuredRatio)
    ? Math.max(TERMINAL_MIN_CONTRAST_RATIO, configuredRatio)
    : TERMINAL_MIN_CONTRAST_RATIO;
  if (Math.abs(safe - 3) < 0.25) {
    return mode === 'light' ? 4.8 : 3.5;
  }
  if (safe >= 4.4 && safe <= 4.6) {
    return mode === 'light' ? 7.0 : 5.8;
  }
  if (safe <= 1.2) {
    return mode === 'light' ? TERMINAL_LIGHT_MIN_CONTRAST_RATIO : TERMINAL_DARK_MIN_CONTRAST_RATIO;
  }
  return mode === 'light' ? Math.max(TERMINAL_LIGHT_MIN_CONTRAST_RATIO, safe) : safe;
}

const CUBE_LEVELS = [0, 95, 135, 175, 215, 255] as const;

type RgbTriplet = readonly [number, number, number];

function parseHexTriplet(hex: string): RgbTriplet {
  const parts = hexToRgbChannels(hex)
    .split(' ')
    .map((n) => Number.parseInt(n, 10));
  return [parts[0] ?? 0, parts[1] ?? 0, parts[2] ?? 0];
}

function clampChannel(value: number): number {
  return Math.min(255, Math.max(0, Math.round(value)));
}

function mixTriplet(a: RgbTriplet, b: RgbTriplet, weight: number): RgbTriplet {
  const inv = 1 - weight;
  return [
    clampChannel(a[0] * inv + b[0] * weight),
    clampChannel(a[1] * inv + b[1] * weight),
    clampChannel(a[2] * inv + b[2] * weight),
  ];
}

function formatHexTriplet(rgb: RgbTriplet): string {
  const toByte = (n: number) => clampChannel(n).toString(16).padStart(2, '0');
  return `${String.fromCharCode(35)}${toByte(rgb[0])}${toByte(rgb[1])}${toByte(rgb[2])}`;
}

export function buildExtendedAnsiPalette(skin: SkinDefinition): string[] {
  const sidebarRgb = parseHexTriplet(skin.tokens.bgSidebar);
  const accentRgb = parseHexTriplet(skin.tokens.accent);
  const surfaceAnchor = mixTriplet(sidebarRgb, accentRgb, 0.16);
  const extendedAnsi: string[] = [];

  for (let rIdx = 0; rIdx < 6; rIdx++) {
    for (let gIdx = 0; gIdx < 6; gIdx++) {
      for (let bIdx = 0; bIdx < 6; bIdx++) {
        const base: RgbTriplet = [
          CUBE_LEVELS[rIdx] ?? 0,
          CUBE_LEVELS[gIdx] ?? 0,
          CUBE_LEVELS[bIdx] ?? 0,
        ];
        extendedAnsi.push(formatHexTriplet(mixTriplet(base, surfaceAnchor, 0.03)));
      }
    }
  }

  for (let step = 0; step < 24; step++) {
    const level = 8 + step * 10;
    const base: RgbTriplet = [level, level, level];
    extendedAnsi.push(formatHexTriplet(mixTriplet(base, surfaceAnchor, 0.06)));
  }

  return extendedAnsi;
}

const ANSI_16_KEYS = [
  'black',
  'red',
  'green',
  'yellow',
  'blue',
  'magenta',
  'cyan',
  'white',
  'brightBlack',
  'brightRed',
  'brightGreen',
  'brightYellow',
  'brightBlue',
  'brightMagenta',
  'brightCyan',
  'brightWhite',
] as const;

export function getAnsiPaletteColor(skin: SkinDefinition, index: number): string | null {
  if (!Number.isInteger(index) || index < 0 || index > 255) return null;
  if (index < 16) {
    const key = ANSI_16_KEYS[index];
    return key ? skin.terminal[key] : null;
  }
  const ext = buildExtendedAnsiPalette(skin);
  return ext[index - 16] ?? null;
}

export function buildXtermTheme(skin: SkinDefinition, transparentBg = false): ITheme {
  const accentRgb = parseHexTriplet(skin.tokens.accent);
  const termBgRgb = parseHexTriplet(skin.terminal.background);
  const thumbHex = formatHexTriplet(parseHexTriplet(skin.tokens.textPrimary));
  const selectionInactiveBackground = `${formatHexTriplet(accentRgb)}24`;

  const transparentTermBg = `${formatHexTriplet(termBgRgb)}00`;

  return {
    ...skin.terminal,
    background: transparentBg ? transparentTermBg : skin.terminal.background,
    selectionInactiveBackground,
    scrollbarSliderBackground: `${thumbHex}2e`,
    scrollbarSliderHoverBackground: `${thumbHex}5c`,
    scrollbarSliderActiveBackground: `${thumbHex}8f`,
    overviewRulerBorder: transparentTermBg,
    extendedAnsi: buildExtendedAnsiPalette(skin),
  };
}

export interface XtermSearchDecorations {
  matchBackground: string;
  matchBorder: string;
  matchOverviewRuler: string;
  activeMatchBackground: string;
  activeMatchBorder: string;
  activeMatchColorOverviewRuler: string;
}

export function buildXtermSearchDecorations(skin: SkinDefinition): XtermSearchDecorations {
  const termBg = parseHexTriplet(skin.terminal.background);
  const accent = parseHexTriplet(skin.tokens.accent);
  const accentAlt = parseHexTriplet(skin.tokens.accentAlt);
  const accentHex = formatHexTriplet(accent);
  const accentAltHex = formatHexTriplet(accentAlt);
  return {
    matchBackground: formatHexTriplet(mixTriplet(termBg, accentAlt, 0.28)),
    matchBorder: accentAltHex,
    matchOverviewRuler: accentAltHex,
    activeMatchBackground: formatHexTriplet(mixTriplet(termBg, accent, 0.52)),
    activeMatchBorder: accentHex,
    activeMatchColorOverviewRuler: accentHex,
  };
}
