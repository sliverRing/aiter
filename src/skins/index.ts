export { supportsNativeGlass } from '@/core/shortcuts/registry';
export {
  applySkin,
  applySkinToDom,
  hexToRgbChannels,
  projectScopedSkinVars,
  projectSkinToCssVars,
} from './engine';
export { botanicalMossSkin } from './presets/botanical-moss';
export { cartaEinkSkin } from './presets/carta-eink';
export { ceramicStudioSkin } from './presets/ceramic-studio';
export { nordicFrostSkin } from './presets/nordic-frost';
export { obsidianProSkin } from './presets/obsidian-pro';
export { roseDuskSkin } from './presets/rose-dusk';
export { titaniumFieldSkin } from './presets/titanium-field';
export {
  BUILTIN_SKINS,
  SKIN_FAMILIES,
  findSkinById,
  findSkinFamilyBySkinId,
} from './presets/registry';
export type { SkinFamily } from './presets/registry';
export {
  TERMINAL_DARK_MIN_CONTRAST_RATIO,
  TERMINAL_LIGHT_MIN_CONTRAST_RATIO,
  TERMINAL_MIN_CONTRAST_RATIO,
  buildExtendedAnsiPalette,
  buildXtermSearchDecorations,
  buildXtermTheme,
  getAnsiPaletteColor,
  resolveEffectiveMinContrast,
} from './terminalTheme';
export {
  contrastRatioRgb,
  ensureReadableTerminalRgb,
  installTerminalContrastGuard,
  relativeLuminanceRgb,
  resolveDimTerminalRgb,
  toXtermColor,
} from './terminalContrastGuard';
export type { RgbChannels, XtermResolvedColor } from './terminalContrastGuard';
export {
  CustomBackgroundStage,
  releaseCachedBackgroundUrlIfUnused,
} from './CustomBackgroundStage';
export type { CustomBackgroundStageProps } from './CustomBackgroundStage';
export {
  DEFAULT_QUICK_TERMINAL_HEIGHT,
  DEFAULT_QUICK_TERMINAL_HOTKEY,
  DEFAULT_QUICK_TERMINAL_WIDTH,
  DEFAULT_TERMINAL_FONT_SIZE,
  useSkinStore,
} from './store';
