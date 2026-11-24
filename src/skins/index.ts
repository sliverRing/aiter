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
export type { SkinDescKey, SkinFamily } from './presets/registry';
export { useSkinStore } from './store';
