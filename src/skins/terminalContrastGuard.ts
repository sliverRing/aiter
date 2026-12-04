import type { IDisposable, Terminal } from '@xterm/xterm';

export type RgbChannels = readonly [number, number, number];

export interface XtermResolvedColor {
  readonly css: string;
  readonly rgba: number;
}

interface XtermContrastCacheLike {
  clear(): void;
  getCss(bg: number, fg: number): string | undefined;
  setCss(bg: number, fg: number, value: string | null): void;
  getColor(bg: number, fg: number): XtermResolvedColor | null | undefined;
  setColor(bg: number, fg: number, value: XtermResolvedColor | null): void;
  getEntryCounts?: () => { colors: number; css: number };
}

interface XtermColorSetLike {
  foreground: XtermResolvedColor;
  background: XtermResolvedColor;
  ansi: XtermResolvedColor[];
  contrastCache: XtermContrastCacheLike;
  halfContrastCache: XtermContrastCacheLike;
}

const CM_MASK = 0x03000000;
const CM_P16 = 0x01000000;
const CM_P256 = 0x02000000;
const CM_RGB = 0x03000000;
const RGB_MASK = 0x00ffffff;
const PCOLOR_MASK = 0xff;
const FG_INVERSE = 0x04000000;
const FG_BOLD = 0x08000000;
export const MAX_CONTRAST_CACHE_ENTRIES = 4_096;

/** WCAG crossover where contrast(L, #000000) === contrast(L, #ffffff). */
const LUMINANCE_POLARITY_CROSSOVER = 0.17913;

function clampByte(n: number): number {
  return Math.min(255, Math.max(0, Math.round(n)));
}

export function relativeLuminanceRgb([r, g, b]: RgbChannels): number {
  const rs = r / 255;
  const gs = g / 255;
  const bs = b / 255;
  const rl = rs <= 0.03928 ? rs / 12.92 : ((rs + 0.055) / 1.055) ** 2.4;
  const gl = gs <= 0.03928 ? gs / 12.92 : ((gs + 0.055) / 1.055) ** 2.4;
  const bl = bs <= 0.03928 ? bs / 12.92 : ((bs + 0.055) / 1.055) ** 2.4;
  return 0.2126 * rl + 0.7152 * gl + 0.0722 * bl;
}

export function contrastRatioRgb(a: RgbChannels, b: RgbChannels): number {
  const l1 = relativeLuminanceRgb(a);
  const l2 = relativeLuminanceRgb(b);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

function rgbToHsl([r, g, b]: RgbChannels): readonly [number, number, number] {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const l = (max + min) / 2;
  const d = max - min;
  if (d === 0) return [0, 0, l];
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h = 0;
  if (max === rn) h = ((gn - bn) / d + (gn < bn ? 6 : 0)) / 6;
  else if (max === gn) h = ((bn - rn) / d + 2) / 6;
  else h = ((rn - gn) / d + 4) / 6;
  return [h, s, l];
}

function hueToChannel(p: number, q: number, tInput: number): number {
  let t = tInput;
  if (t < 0) t += 1;
  if (t > 1) t -= 1;
  if (t < 1 / 6) return p + (q - p) * 6 * t;
  if (t < 1 / 2) return q;
  if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
  return p;
}

function hslToRgb(h: number, s: number, l: number): RgbChannels {
  if (s <= 0.0001) {
    const v = clampByte(l * 255);
    return [v, v, v];
  }
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  return [
    clampByte(hueToChannel(p, q, h + 1 / 3) * 255),
    clampByte(hueToChannel(p, q, h) * 255),
    clampByte(hueToChannel(p, q, h - 1 / 3) * 255),
  ];
}

export function toXtermColor([r, g, b]: RgbChannels): XtermResolvedColor {
  const hex = `${String.fromCharCode(35)}${r.toString(16).padStart(2, '0')}${g
    .toString(16)
    .padStart(2, '0')}${b.toString(16).padStart(2, '0')}`;
  const rgba = (((r & 0xff) << 24) | ((g & 0xff) << 16) | ((b & 0xff) << 8) | 0xff) >>> 0;
  return { css: hex, rgba };
}

function rgbaIntToRgb(rgba: number): RgbChannels {
  return [(rgba >>> 24) & 0xff, (rgba >>> 16) & 0xff, (rgba >>> 8) & 0xff];
}

/**
 * Hue-preserving WCAG contrast solver. Returns `null` when `fgRgb` already
 * meets `targetRatio` against `bgRgb`; otherwise adjusts lightness along the
 * optimal polarity direction while preserving chromaticity.
 */
export function ensureReadableTerminalRgb(
  bgRgb: RgbChannels,
  fgRgb: RgbChannels,
  targetRatio: number,
): RgbChannels | null {
  if (targetRatio <= 1) return null;
  const bgLum = relativeLuminanceRgb(bgRgb);
  const fgLum = relativeLuminanceRgb(fgRgb);
  const current = (Math.max(bgLum, fgLum) + 0.05) / (Math.min(bgLum, fgLum) + 0.05);
  if (current >= targetRatio) return null;

  const [h, s, l] = rgbToHsl(fgRgb);
  const darken = bgLum > LUMINANCE_POLARITY_CROSSOVER;
  const boostedS = s > 0.08 ? Math.min(1, s * (darken ? 1.08 : 1.04)) : s;

  let low = darken ? 0 : l;
  let high = darken ? l : 1;
  // If fg was on the wrong side of bg (e.g. white text on off-white bg), expand search across [0, 1].
  if (darken && fgLum >= bgLum) high = Math.max(l, 0.5);
  if (!darken && fgLum <= bgLum) low = Math.min(l, 0.5);

  let best: RgbChannels = darken ? [0, 0, 0] : [255, 255, 255];
  for (let iter = 0; iter < 14; iter += 1) {
    const mid = (low + high) / 2;
    const candidate = hslToRgb(h, boostedS, mid);
    const candLum = relativeLuminanceRgb(candidate);
    const candRatio = (Math.max(bgLum, candLum) + 0.05) / (Math.min(bgLum, candLum) + 0.05);
    if (candRatio >= targetRatio) {
      best = candidate;
      if (darken) low = mid;
      else high = mid;
    } else if (darken) {
      high = mid;
    } else {
      low = mid;
    }
  }
  return best;
}

/**
 * Computes an opaque color for `SGR 2` (`dim` / faint) cells so secondary text
 * in Ink / Ratatui / Charm / Rich CLIs maintains clear visual hierarchy below
 * primary text while never dropping below a crisp readability floor.
 */
export function resolveDimTerminalRgb(
  bgRgb: RgbChannels,
  fgRgb: RgbChannels,
  normalMinRatio: number,
): RgbChannels {
  const bgLum = relativeLuminanceRgb(bgRgb);
  const isLightBg = bgLum > LUMINANCE_POLARITY_CROSSOVER;
  const baseReadable =
    ensureReadableTerminalRgb(bgRgb, fgRgb, Math.max(1, normalMinRatio)) ?? fgRgb;
  const dimWeight = isLightBg ? 0.34 : 0.36;
  const blended: RgbChannels = [
    clampByte(baseReadable[0] * (1 - dimWeight) + bgRgb[0] * dimWeight),
    clampByte(baseReadable[1] * (1 - dimWeight) + bgRgb[1] * dimWeight),
    clampByte(baseReadable[2] * (1 - dimWeight) + bgRgb[2] * dimWeight),
  ];
  const dimFloor = isLightBg
    ? Math.max(4.55, normalMinRatio * 0.78)
    : Math.max(3.85, normalMinRatio * 0.84);
  return ensureReadableTerminalRgb(bgRgb, blended, dimFloor) ?? blended;
}

function resolveAttrBgRgb(
  colors: XtermColorSetLike,
  bgMode: number,
  bgVal: number,
  inverse: boolean,
): RgbChannels {
  if (bgMode === CM_P16 || bgMode === CM_P256) {
    const entry = colors.ansi[bgVal & PCOLOR_MASK];
    return entry ? rgbaIntToRgb(entry.rgba) : rgbaIntToRgb(colors.background.rgba);
  }
  if (bgMode === CM_RGB) {
    return [(bgVal >>> 16) & 0xff, (bgVal >>> 8) & 0xff, bgVal & 0xff];
  }
  return rgbaIntToRgb(inverse ? colors.foreground.rgba : colors.background.rgba);
}

function resolveAttrFgRgb(
  colors: XtermColorSetLike,
  fgMode: number,
  fgVal: number,
  inverse: boolean,
  bold: boolean,
  drawBoldInBright: boolean,
): RgbChannels {
  if (fgMode === CM_P16 || fgMode === CM_P256) {
    let idx = fgVal & PCOLOR_MASK;
    if (drawBoldInBright && bold && idx < 8) idx += 8;
    const entry = colors.ansi[idx];
    return entry ? rgbaIntToRgb(entry.rgba) : rgbaIntToRgb(colors.foreground.rgba);
  }
  if (fgMode === CM_RGB) {
    return [(fgVal >>> 16) & 0xff, (fgVal >>> 8) & 0xff, fgVal & 0xff];
  }
  return rgbaIntToRgb(inverse ? colors.background.rgba : colors.foreground.rgba);
}

function createSmartContrastCache(
  isDimCache: boolean,
  getColorSet: () => XtermColorSetLike | null,
  getMinRatio: () => number,
  getDrawBoldInBright: () => boolean,
): XtermContrastCacheLike {
  const colorMap = new Map<number, Map<number, XtermResolvedColor | null>>();
  const cssMap = new Map<number, Map<number, string | null>>();
  let colorEntries = 0;
  let cssEntries = 0;

  const lookupCached = (bg: number, fg: number): XtermResolvedColor | null | undefined =>
    colorMap.get(bg)?.get(fg);

  const storeCached = (bg: number, fg: number, val: XtermResolvedColor | null): void => {
    let inner = colorMap.get(bg);
    if (!inner || (!inner.has(fg) && colorEntries >= MAX_CONTRAST_CACHE_ENTRIES)) {
      if (colorEntries >= MAX_CONTRAST_CACHE_ENTRIES) {
        colorMap.clear();
        colorEntries = 0;
        inner = undefined;
      }
      if (!inner) {
        inner = new Map();
        colorMap.set(bg, inner);
      }
    }
    if (!inner.has(fg)) colorEntries += 1;
    inner.set(fg, val);
  };

  return {
    clear() {
      colorMap.clear();
      cssMap.clear();
      colorEntries = 0;
      cssEntries = 0;
    },
    getEntryCounts: () => ({ colors: colorEntries, css: cssEntries }),
    getCss(bg, fg) {
      const hit = cssMap.get(bg)?.get(fg);
      return hit === null ? undefined : hit;
    },
    setCss(bg, fg, value) {
      let inner = cssMap.get(bg);
      if (!inner || (!inner.has(fg) && cssEntries >= MAX_CONTRAST_CACHE_ENTRIES)) {
        if (cssEntries >= MAX_CONTRAST_CACHE_ENTRIES) {
          cssMap.clear();
          cssEntries = 0;
          inner = undefined;
        }
        if (!inner) {
          inner = new Map();
          cssMap.set(bg, inner);
        }
      }
      if (!inner.has(fg)) cssEntries += 1;
      inner.set(fg, value);
    },
    setColor(bg, fg, value) {
      storeCached(bg, fg, value);
    },
    getColor(bg, fg) {
      const existing = lookupCached(bg, fg);
      if (existing !== undefined) return existing;

      const colors = getColorSet();
      const minRatio = getMinRatio();
      if (!colors || minRatio <= 1) return undefined;

      const inverse = (fg & FG_INVERSE) !== 0;
      const bold = (fg & FG_BOLD) !== 0;
      let fgMode = fg & CM_MASK;
      let fgVal = fg & RGB_MASK;
      let bgMode = bg & CM_MASK;
      let bgVal = bg & RGB_MASK;
      if (inverse) {
        const tmpMode = fgMode;
        const tmpVal = fgVal;
        fgMode = bgMode;
        fgVal = bgVal;
        bgMode = tmpMode;
        bgVal = tmpVal;
      }

      const bgRgb = resolveAttrBgRgb(colors, bgMode, bgVal, inverse);
      const fgRgb = resolveAttrFgRgb(colors, fgMode, fgVal, inverse, bold, getDrawBoldInBright());

      if (isDimCache) {
        const dimResolved = toXtermColor(resolveDimTerminalRgb(bgRgb, fgRgb, minRatio));
        storeCached(bg, fg, dimResolved);
        return dimResolved;
      }

      const normalRgb = ensureReadableTerminalRgb(bgRgb, fgRgb, minRatio);
      const resolved = normalRgb ? toXtermColor(normalRgb) : null;
      storeCached(bg, fg, resolved);
      return resolved;
    },
  };
}

function isDecorativeBlockGlyph(code: number): boolean {
  return (
    code === 0x20 ||
    (code >= 0x2580 && code <= 0x259f) ||
    (code >= 0xe0b0 && code <= 0xe0bf) ||
    (code >= 0x1fb00 && code <= 0x1fbff)
  );
}

/**
 * Installs Aiter's perceptual contrast & `SGR 2` dim guard onto a live `Terminal`
 * instance, covering both `@xterm/addon-webgl` (`contrastCache` / `halfContrastCache`)
 * and `@xterm/xterm`'s fallback `DomRenderer`.
 */
export function installTerminalContrastGuard(term: Terminal): {
  invalidate: () => void;
  patchDomRendererIfPresent: () => void;
} & IDisposable {
  const core = (
    term as unknown as {
      _core?: {
        _themeService?: { colors?: XtermColorSetLike };
        _renderService?: {
          _renderer?: {
            value?: {
              _rowFactory?: {
                _applyMinimumContrast?: (
                  el: HTMLElement,
                  bg: XtermResolvedColor,
                  fg: XtermResolvedColor,
                  cell: { getCode(): number; isDim(): number },
                  modBg?: XtermResolvedColor,
                  modFg?: XtermResolvedColor,
                ) => boolean;
                __aiterPatched?: boolean;
              };
            };
          };
        };
      };
    }
  )._core;

  const getColorSet = (): XtermColorSetLike | null => core?._themeService?.colors ?? null;
  const getMinRatio = (): number => term.options.minimumContrastRatio ?? 1;
  const getDrawBoldInBright = (): boolean => Boolean(term.options.drawBoldTextInBrightColors);

  const normalCache = createSmartContrastCache(
    false,
    getColorSet,
    getMinRatio,
    getDrawBoldInBright,
  );
  const dimCache = createSmartContrastCache(true, getColorSet, getMinRatio, getDrawBoldInBright);

  const colors = getColorSet();
  if (colors) {
    colors.contrastCache = normalCache;
    colors.halfContrastCache = dimCache;
  }

  const patchDomRendererIfPresent = () => {
    const rowFactory = core?._renderService?._renderer?.value?._rowFactory;
    if (!rowFactory || rowFactory.__aiterPatched || !rowFactory._applyMinimumContrast) return;
    rowFactory.__aiterPatched = true;
    rowFactory._applyMinimumContrast = (el, bg, fg, cell, modBg, modFg) => {
      const minRatio = getMinRatio();
      if (minRatio <= 1 || isDecorativeBlockGlyph(cell.getCode())) return false;
      const isDim = Boolean(cell.isDim());
      // Upstream DomRenderer has a bug where `modBg` multiplies `bg` opacity by 0.5 on dim cells;
      // use `bg` directly when `isDim` is true so background luminance stays accurate.
      const bgSource = !isDim && modBg ? modBg : bg;
      const fgSource = modFg ?? fg;
      const bgRgb = rgbaIntToRgb(bgSource.rgba);
      const fgRgb = rgbaIntToRgb(fgSource.rgba);
      const outRgb = isDim
        ? resolveDimTerminalRgb(bgRgb, fgRgb, minRatio)
        : ensureReadableTerminalRgb(bgRgb, fgRgb, minRatio);
      if (!outRgb) return false;
      const css = toXtermColor(outRgb).css;
      el.setAttribute('style', `${el.getAttribute('style') || ''}color:${css};`);
      return true;
    };
  };

  patchDomRendererIfPresent();

  return {
    invalidate() {
      normalCache.clear();
      dimCache.clear();
      const liveColors = getColorSet();
      if (liveColors) {
        liveColors.contrastCache = normalCache;
        liveColors.halfContrastCache = dimCache;
      }
      patchDomRendererIfPresent();
    },
    patchDomRendererIfPresent,
    dispose() {
      normalCache.clear();
      dimCache.clear();
    },
  };
}
