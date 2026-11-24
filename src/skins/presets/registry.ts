import type { SkinDefinition } from '@/core/contracts/generated';
import { crtHackerSkin } from './crt-hacker';
import { cyberNeonSkin } from './cyber-neon';
import { famicomArcadeSkin } from './famicom-arcade';
import { obsidianDaySkin } from './obsidian-day';
import { obsidianProSkin } from './obsidian-pro';
import { retroPixelSkin } from './retro-pixel';
import { warmPaperSkin } from './warm-paper';

export interface SkinFamily {
  id: string;
  name: string;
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
  variants: [obsidianProSkin, obsidianDaySkin],
};

export const SKIN_FAMILIES: SkinFamily[] = [
  OBSIDIAN_FAMILY,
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
  {
    id: 'warm-paper',
    name: 'Warm Paper',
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
