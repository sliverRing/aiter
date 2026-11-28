import { createContext, useContext } from 'react';

import { botanicalMossIcons } from './packs/botanical-moss';
import { cartaEinkIcons } from './packs/carta-eink';
import { ceramicStudioIcons } from './packs/ceramic-studio';
import { crtHackerIcons } from './packs/crt-hacker';
import { cyberNeonIcons } from './packs/cyber-neon';
import { famicomArcadeIcons } from './packs/famicom-arcade';
import { nordicFrostIcons } from './packs/nordic-frost';
import { obsidianProIcons } from './packs/obsidian-pro';
import { retroPixelIcons } from './packs/retro-pixel';
import { roseDuskIcons } from './packs/rose-dusk';
import { titaniumFieldIcons } from './packs/titanium-field';
import { warmPaperIcons } from './packs/warm-paper';
import type { IconPack, SemanticIconId, SvgIconProps } from './types';

export const IconPackContext = createContext<string>('obsidian-pro');
export const IconPackProvider = IconPackContext.Provider;

export const ICON_PACKS: Record<string, IconPack> = {
  'obsidian-pro': obsidianProIcons,
  'titanium-field': titaniumFieldIcons,
  'ceramic-studio': ceramicStudioIcons,
  'nordic-frost': nordicFrostIcons,
  'botanical-moss': botanicalMossIcons,
  'rose-dusk': roseDuskIcons,
  'carta-eink': cartaEinkIcons,
  'famicom-arcade': famicomArcadeIcons,
  'retro-pixel': retroPixelIcons,
  'cyber-neon': cyberNeonIcons,
  'crt-hacker': crtHackerIcons,
  'warm-paper': warmPaperIcons,
};

export const REGISTERED_ICON_PACK_IDS = Object.keys(ICON_PACKS);

export interface SkinIconProps {
  name: SemanticIconId;
  packId?: string | undefined;
  size?: SvgIconProps['size'];
  className?: string | undefined;
  strokeWidth?: number | undefined;
  shapeRendering?: 'geometricPrecision' | 'crispEdges' | undefined;
}

export function SkinIcon({
  name,
  packId,
  size = 16,
  className,
  strokeWidth,
  shapeRendering,
}: SkinIconProps) {
  const ctxPackId = useContext(IconPackContext);
  const resolvedPackId = packId ?? ctxPackId;
  const pack = ICON_PACKS[resolvedPackId] ?? obsidianProIcons;
  const Icon = pack[name];
  return (
    <Icon
      size={size}
      className={className}
      strokeWidth={strokeWidth}
      shapeRendering={shapeRendering}
    />
  );
}
