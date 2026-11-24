import type { ITheme } from '@xterm/xterm';

import type { SkinDefinition } from '@/core/contracts/generated';
import { hexToRgbChannels } from './engine';

export const TERMINAL_MIN_CONTRAST_RATIO = 4.5;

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

export function buildXtermTheme(skin: SkinDefinition): ITheme {
  const sidebarRgb = parseHexTriplet(skin.tokens.bgSidebar);
  const accentRgb = parseHexTriplet(skin.tokens.accent);
  const tintAnchor = mixTriplet(sidebarRgb, accentRgb, 0.24);
  const selectionInactiveBackground = `${formatHexTriplet(accentRgb)}24`;

  const extendedAnsi: string[] = [];

  for (let rIdx = 0; rIdx < 6; rIdx++) {
    for (let gIdx = 0; gIdx < 6; gIdx++) {
      for (let bIdx = 0; bIdx < 6; bIdx++) {
        const base: RgbTriplet = [
          CUBE_LEVELS[rIdx] ?? 0,
          CUBE_LEVELS[gIdx] ?? 0,
          CUBE_LEVELS[bIdx] ?? 0,
        ];
        extendedAnsi.push(formatHexTriplet(mixTriplet(base, tintAnchor, 0.06)));
      }
    }
  }

  for (let step = 0; step < 24; step++) {
    const level = 8 + step * 10;
    const base: RgbTriplet = [level, level, level];
    extendedAnsi.push(formatHexTriplet(mixTriplet(base, tintAnchor, 0.12)));
  }

  return {
    ...skin.terminal,
    selectionInactiveBackground,
    extendedAnsi,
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
