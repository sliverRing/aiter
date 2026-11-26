export {
  applySkin,
  applySkinToDom,
  hexToRgbChannels,
  projectScopedSkinVars,
  projectSkinToCssVars,
} from './engine';
export { obsidianProSkin } from './presets/obsidian-pro';
export {
  BUILTIN_SKINS,
  SKIN_FAMILIES,
  findSkinById,
  findSkinFamilyBySkinId,
} from './presets/registry';
export type { SkinFamily } from './presets/registry';
export {
  TERMINAL_LIGHT_MIN_CONTRAST_RATIO,
  TERMINAL_MIN_CONTRAST_RATIO,
  buildExtendedAnsiPalette,
  buildXtermSearchDecorations,
  buildXtermTheme,
  getAnsiPaletteColor,
  resolveEffectiveMinContrast,
} from './terminalTheme';
export {
  DEFAULT_QUICK_TERMINAL_HEIGHT,
  DEFAULT_QUICK_TERMINAL_HOTKEY,
  DEFAULT_QUICK_TERMINAL_WIDTH,
  DEFAULT_TERMINAL_FONT_SIZE,
  useSkinStore,
} from './store';
