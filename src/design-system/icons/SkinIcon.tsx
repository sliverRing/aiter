import { crtHackerIcons } from './packs/crt-hacker';
import { cyberNeonIcons } from './packs/cyber-neon';
import { famicomArcadeIcons } from './packs/famicom-arcade';
import { obsidianProIcons } from './packs/obsidian-pro';
import { retroPixelIcons } from './packs/retro-pixel';
import { warmPaperIcons } from './packs/warm-paper';
import type { IconPack, SemanticIconId, SvgIconProps } from './types';

export const ICON_PACKS: Record<string, IconPack> = {
  'obsidian-pro': obsidianProIcons,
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
  packId = 'obsidian-pro',
  size = 16,
  className,
  strokeWidth,
  shapeRendering,
}: SkinIconProps) {
  const pack = ICON_PACKS[packId] ?? obsidianProIcons;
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
