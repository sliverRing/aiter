import type { SkinDefinition } from '@/core/contracts/generated';
import { crtHackerSkin } from './crt-hacker';
import { cyberNeonSkin } from './cyber-neon';
import { famicomArcadeSkin } from './famicom-arcade';
import { obsidianDaySkin } from './obsidian-day';
import { obsidianProSkin } from './obsidian-pro';
import { retroPixelSkin } from './retro-pixel';
import { warmPaperSkin } from './warm-paper';

export type SkinDescKey =
  | 'skin.desc.obsidian'
  | 'skin.desc.famicomArcade'
  | 'skin.desc.retroPixel'
  | 'skin.desc.cyberNeon'
  | 'skin.desc.crtHacker'
  | 'skin.desc.warmPaper';

export interface SkinFamily {
  id: string;
  name: string;
  descKey: SkinDescKey;
  variants: SkinDefinition[];
}

export const BUILTIN_SKINS: SkinDefinition[] = [
  obsidianProSkin,
  obsidianDaySkin,
  famicomArcadeSkin,
  retroPixelSkin,
  cyberNeonSkin,
  crtHackerSkin,
  warmPaperSkin,
];

const OBSIDIAN_FAMILY: SkinFamily = {
  id: 'obsidian',
  name: 'Obsidian',
  descKey: 'skin.desc.obsidian',
  variants: [obsidianProSkin, obsidianDaySkin],
};

export const SKIN_FAMILIES: SkinFamily[] = [
  OBSIDIAN_FAMILY,
  {
    id: 'famicom-arcade',
    name: 'Famicom Arcade',
    descKey: 'skin.desc.famicomArcade',
    variants: [famicomArcadeSkin],
  },
  {
    id: 'retro-pixel',
    name: 'Retro Pixel',
    descKey: 'skin.desc.retroPixel',
    variants: [retroPixelSkin],
  },
  {
    id: 'cyber-neon',
    name: 'Cyber Neon',
    descKey: 'skin.desc.cyberNeon',
    variants: [cyberNeonSkin],
  },
  {
    id: 'crt-hacker',
    name: 'CRT Hacker',
    descKey: 'skin.desc.crtHacker',
    variants: [crtHackerSkin],
  },
  {
    id: 'warm-paper',
    name: 'Warm Paper',
    descKey: 'skin.desc.warmPaper',
    variants: [warmPaperSkin],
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
