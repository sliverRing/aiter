import type { BackgroundCoverage, SkinDefinition } from '@/core/contracts/generated';
import { windowSetVibrancy } from '@/core/ipc';
import { supportsNativeGlass } from '@/core/shortcuts/registry';

export interface SkinProjectionOptions {
  glassEnabled: boolean;
  fxEnabled: boolean;
  monoFont?: string | null | undefined;
}

export function hexToRgbChannels(hex: string): string {
  const clean = hex.trim().replace(/^#/, '');
  const full =
    clean.length === 3
      ? `${clean[0]}${clean[0]}${clean[1]}${clean[1]}${clean[2]}${clean[2]}`
      : clean.slice(0, 6);
  const r = Number.parseInt(full.slice(0, 2), 16);
  const g = Number.parseInt(full.slice(2, 4), 16);
  const b = Number.parseInt(full.slice(4, 6), 16);
  if (Number.isNaN(r) || Number.isNaN(g) || Number.isNaN(b)) {
    return '14 16 20';
  }
  return `${r} ${g} ${b}`;
}

export function projectSkinToCssVars(
  skin: SkinDefinition,
  { glassEnabled, fxEnabled, monoFont }: SkinProjectionOptions,
): Record<string, string> {
  const scanlineOpacity =
    fxEnabled && skin.fx.scanlines ? Math.min(0.08, Math.max(0, skin.fx.scanlineOpacity)) : 0;
  const fontBadge =
    skin.meta.chromeStyle === 'arcade' || skin.meta.chromeStyle === 'pixel'
      ? '"Silkscreen", "Segoe UI", "PingFang SC", "Microsoft YaHei UI", "Microsoft YaHei", sans-serif'
      : skin.meta.chromeStyle === 'field' ||
          skin.meta.chromeStyle === 'ceramic' ||
          skin.meta.chromeStyle === 'eink'
        ? '"JetBrains Mono", "SF Mono", "Cascadia Mono", "Cascadia Code", Consolas, ui-monospace, Menlo, monospace'
        : skin.typography.displayFont;

  return {
    '--rgb-bg-app': hexToRgbChannels(skin.tokens.bgApp),
    '--rgb-bg-sidebar': hexToRgbChannels(skin.tokens.bgSidebar),
    '--rgb-bg-terminal': hexToRgbChannels(skin.tokens.bgTerminal),
    '--rgb-bg-drawer': hexToRgbChannels(skin.tokens.bgDrawer),
    '--rgb-bg-surface': hexToRgbChannels(skin.tokens.bgSurface),
    '--rgb-bg-hover': hexToRgbChannels(skin.tokens.bgHover),
    '--rgb-bg-active': hexToRgbChannels(skin.tokens.bgActive),
    '--rgb-accent': hexToRgbChannels(skin.tokens.accent),
    '--rgb-accent-alt': hexToRgbChannels(skin.tokens.accentAlt),
    '--rgb-text-primary': hexToRgbChannels(skin.tokens.textPrimary),
    '--rgb-status-added': hexToRgbChannels(skin.tokens.statusAdded),
    '--rgb-status-running': hexToRgbChannels(skin.tokens.statusRunning),
    '--rgb-status-waiting': hexToRgbChannels(skin.tokens.statusWaiting),
    '--rgb-status-deleted': hexToRgbChannels(skin.tokens.statusDeleted),
    '--rgb-scrollbar-thumb': hexToRgbChannels(skin.tokens.textPrimary),
    '--opacity-app': glassEnabled ? '0.86' : '1',
    '--opacity-chrome': glassEnabled ? '0.42' : '1',
    '--opacity-sidebar': glassEnabled ? String(skin.glass.sidebarOpacity) : '1',
    '--opacity-terminal': glassEnabled ? String(skin.glass.terminalOpacity) : '1',
    '--opacity-drawer': glassEnabled ? String(skin.glass.drawerOpacity) : '1',
    '--opacity-surface': glassEnabled ? String(skin.glass.surfaceOpacity) : '1',
    '--glass-blur': glassEnabled ? `${skin.glass.blurPx}px` : '0px',
    '--glass-saturate': glassEnabled ? `${skin.glass.saturatePct}%` : '100%',
    '--border-subtle': skin.tokens.border,
    '--border-strong': skin.tokens.borderStrong,
    '--border-specular': skin.glass.specularBorder,
    '--text-primary': skin.tokens.textPrimary,
    '--text-secondary': skin.tokens.textSecondary,
    '--text-muted': skin.tokens.textMuted,
    '--accent': skin.tokens.accent,
    '--accent-alt': skin.tokens.accentAlt,
    '--status-added': skin.tokens.statusAdded,
    '--status-modified': skin.tokens.statusModified,
    '--status-deleted': skin.tokens.statusDeleted,
    '--status-running': skin.tokens.statusRunning,
    '--status-waiting': skin.tokens.statusWaiting,
    '--radius-sm': skin.chrome.radiusSm,
    '--radius-md': skin.chrome.radiusMd,
    '--border-width': skin.chrome.borderWidth,
    '--font-ui': skin.typography.uiFont,
    '--font-display': skin.typography.displayFont,
    '--font-badge': fontBadge,
    '--font-mono': monoFont?.trim() || skin.typography.monoFontFallback,
    '--syntax-keyword': skin.editor.keyword,
    '--syntax-control': skin.editor.controlKeyword,
    '--syntax-string': skin.editor.string,
    '--syntax-regexp': skin.editor.regexp,
    '--syntax-number': skin.editor.number,
    '--syntax-constant': skin.editor.constant,
    '--syntax-function': skin.editor.function,
    '--syntax-macro': skin.editor.macroName,
    '--syntax-type': skin.editor.type,
    '--syntax-tag': skin.editor.tag,
    '--syntax-property': skin.editor.property,
    '--syntax-variable': skin.editor.variable,
    '--syntax-operator': skin.editor.operator,
    '--syntax-comment': skin.editor.comment,
    '--fx-scanline-opacity': String(scanlineOpacity),
  };
}

/**
 * Projects resolved Tailwind v4 theme variables so isolated miniature cards
 * and swatches render a target skin's exact palette independently of `:root`.
 */
export function projectScopedSkinVars(
  skin: SkinDefinition,
  options: SkinProjectionOptions,
): Record<string, string> {
  const radiusLg = skin.chrome.radiusMd === '0px' ? '0px' : `calc(${skin.chrome.radiusMd} + 2px)`;
  return {
    ...projectSkinToCssVars(skin, options),
    '--bg-app': skin.tokens.bgApp,
    '--bg-sidebar': skin.tokens.bgSidebar,
    '--bg-terminal': skin.tokens.bgTerminal,
    '--bg-drawer': skin.tokens.bgDrawer,
    '--bg-surface': skin.tokens.bgSurface,
    '--color-app': skin.tokens.bgApp,
    '--color-sidebar': skin.tokens.bgSidebar,
    '--color-terminal': skin.tokens.bgTerminal,
    '--color-drawer': skin.tokens.bgDrawer,
    '--color-surface': skin.tokens.bgSurface,
    '--color-primary': skin.tokens.textPrimary,
    '--color-secondary': skin.tokens.textSecondary,
    '--color-muted': skin.tokens.textMuted,
    '--color-accent': skin.tokens.accent,
    '--color-accent-alt': skin.tokens.accentAlt,
    '--color-subtle': skin.tokens.border,
    '--color-strong': skin.tokens.borderStrong,
    '--color-specular': skin.glass.specularBorder,
    '--color-hover': skin.tokens.bgHover,
    '--color-active': skin.tokens.bgActive,
    '--radius-skin-sm': skin.chrome.radiusSm,
    '--radius-skin-md': skin.chrome.radiusMd,
    '--radius-skin-lg': radiusLg,
  };
}

let skinSwitchTimer: ReturnType<typeof setTimeout> | null = null;

export function applySkinToDom(
  skin: SkinDefinition,
  glassEnabled: boolean,
  fxEnabled: boolean,
  monoFont?: string | null,
): void {
  if (typeof document === 'undefined') return;
  const effectiveGlass = glassEnabled && supportsNativeGlass();
  const root = document.documentElement;
  const prevSkin = root.getAttribute('data-skin');
  if (prevSkin && prevSkin !== skin.meta.id) {
    root.setAttribute('data-skin-switching', 'true');
    if (skinSwitchTimer !== null) clearTimeout(skinSwitchTimer);
    skinSwitchTimer = setTimeout(() => {
      skinSwitchTimer = null;
      root.removeAttribute('data-skin-switching');
    }, 260);
  }
  root.setAttribute('data-skin', skin.meta.id);
  root.setAttribute('data-mode', skin.meta.mode);
  root.setAttribute('data-chrome-style', skin.meta.chromeStyle);
  root.setAttribute('data-glass', effectiveGlass ? 'on' : 'off');
  root.setAttribute('data-fx', fxEnabled ? 'on' : 'off');

  const vars = projectSkinToCssVars(skin, { glassEnabled: effectiveGlass, fxEnabled, monoFont });
  for (const [key, value] of Object.entries(vars)) {
    root.style.setProperty(key, value);
  }
}

export async function applySkin(
  skin: SkinDefinition,
  glassEnabled: boolean,
  fxEnabled: boolean,
  windowLabel = 'main',
  monoFont?: string | null,
): Promise<void> {
  const effectiveGlass = glassEnabled && supportsNativeGlass();
  applySkinToDom(skin, effectiveGlass, fxEnabled, monoFont);
  try {
    await windowSetVibrancy(
      windowLabel,
      skin.glass.vibrancyMaterial,
      effectiveGlass,
      skin.meta.mode,
    );
  } catch {
    // Non-fatal in headless tests or unsupported compositors; CSS solid fallback already applies.
  }
}

export function syncCustomBackgroundDom(
  enabled: boolean,
  hasMedia: boolean,
  coverage: BackgroundCoverage,
): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  if (typeof window !== 'undefined') {
    const params = new URLSearchParams(window.location.search);
    if (params.get('quick') === '1' || params.get('peek') === '1') {
      root.removeAttribute('data-custom-bg');
      return;
    }
  }
  if (enabled && hasMedia) {
    root.setAttribute('data-custom-bg', coverage);
  } else {
    root.removeAttribute('data-custom-bg');
  }
}
