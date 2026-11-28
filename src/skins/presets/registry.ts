import type { SkinDefinition } from '@/core/contracts/generated';
import { botanicalMossSkin } from './botanical-moss';
import { cartaEinkSkin } from './carta-eink';
import { ceramicStudioSkin } from './ceramic-studio';
import { crtHackerSkin } from './crt-hacker';
import { cyberNeonSkin } from './cyber-neon';
import { famicomArcadeSkin } from './famicom-arcade';
import { nordicFrostSkin } from './nordic-frost';
import { obsidianDaySkin } from './obsidian-day';
import { obsidianProSkin } from './obsidian-pro';
import { retroPixelSkin } from './retro-pixel';
import { roseDuskSkin } from './rose-dusk';
import { titaniumFieldSkin } from './titanium-field';
import { warmPaperSkin } from './warm-paper';

export interface SkinFamily {
  id: string;
  name: string;
  variants: SkinDefinition[];
}

export const BUILTIN_SKINS: SkinDefinition[] = [
  obsidianProSkin,
  obsidianDaySkin,
  titaniumFieldSkin,
  ceramicStudioSkin,
  nordicFrostSkin,
  botanicalMossSkin,
  roseDuskSkin,
  cartaEinkSkin,
  warmPaperSkin,
  famicomArcadeSkin,
  retroPixelSkin,
  cyberNeonSkin,
  crtHackerSkin,
];

const OBSIDIAN_FAMILY: SkinFamily = {
  id: 'obsidian',
  name: 'Obsidian',
  variants: [obsidianProSkin, obsidianDaySkin],
};

export const SKIN_FAMILIES: SkinFamily[] = [
  OBSIDIAN_FAMILY,
  {
    id: 'titanium-field',
    name: 'Titanium Field',
    variants: [titaniumFieldSkin],
  },
  {
    id: 'ceramic-studio',
    name: 'Ceramic Studio',
    variants: [ceramicStudioSkin],
  },
  {
    id: 'nordic-frost',
    name: 'Nordic Frost',
    variants: [nordicFrostSkin],
  },
  {
    id: 'botanical-moss',
    name: 'Botanical Moss',
    variants: [botanicalMossSkin],
  },
  {
    id: 'rose-dusk',
    name: 'Rosé Dusk',
    variants: [roseDuskSkin],
  },
  {
    id: 'carta-eink',
    name: 'Carta E-Ink',
    variants: [cartaEinkSkin],
  },
  {
    id: 'warm-paper',
    name: 'Warm Paper',
    variants: [warmPaperSkin],
  },
  {
    id: 'famicom-arcade',
    name: 'Famicom Arcade',
    variants: [famicomArcadeSkin],
  },
  {
    id: 'retro-pixel',
    name: 'Retro Pixel',
    variants: [retroPixelSkin],
  },
  {
    id: 'cyber-neon',
    name: 'Cyber Neon',
    variants: [cyberNeonSkin],
  },
  {
    id: 'crt-hacker',
    name: 'CRT Hacker',
    variants: [crtHackerSkin],
  },
];

export function findSkinById(id: string): SkinDefinition {
  return BUILTIN_SKINS.find((skin) => skin.meta.id === id) ?? obsidianProSkin;
}

export function findSkinFamilyBySkinId(skinId: string): SkinFamily {
  return (
    SKIN_FAMILIES.find((family) => family.variants.some((v) => v.meta.id === skinId)) ??
    OBSIDIAN_FAMILY
  );
}
