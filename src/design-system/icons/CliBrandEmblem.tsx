import { useId } from 'react';

import type { CliIconId } from '@/core/contracts/generated';
import { CLI_BRAND_LABELS, renderCliBrandPaths } from './cliBrands';

const SIZE_MAP = {
  sm: { tile: 26, glyph: 15 },
  md: { tile: 36, glyph: 20 },
  lg: { tile: 48, glyph: 26 },
} as const;

export interface CliBrandEmblemProps {
  icon: CliIconId;
  size?: 'sm' | 'md' | 'lg' | undefined;
  muted?: boolean | undefined;
  showReadyDot?: boolean | undefined;
  className?: string | undefined;
}

/**
 * Skin-harmonized CLI brand tile adapting silhouette, radius, and chamfer geometry
 * per active skin without hard-coded rounded corners or synthetic glare strips.
 */
export function CliBrandEmblem({
  icon,
  size = 'md',
  muted = false,
  showReadyDot = false,
  className,
}: CliBrandEmblemProps) {
  const { tile, glyph } = SIZE_MAP[size];
  const gradId = `cli-grad-${useId().replaceAll(':', '')}`;

  return (
    <div
      data-cli-brand={icon}
      data-muted={muted ? 'true' : 'false'}
      style={{ width: `${tile}px`, height: `${tile}px` }}
      className={[
        'cli-emblem-tile relative inline-flex shrink-0 items-center justify-center overflow-hidden select-none',
        className ?? '',
      ].join(' ')}
    >
      <svg
        width={glyph}
        height={glyph}
        viewBox="0 0 24 24"
        aria-hidden="true"
        className="relative z-10"
      >
        <title>{CLI_BRAND_LABELS[icon]}</title>
        <defs>
          <linearGradient id={gradId} x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" style={{ stopColor: 'var(--cli-brand-stop-start)' }} />
            <stop offset="100%" style={{ stopColor: 'var(--cli-brand-stop-end)' }} />
          </linearGradient>
        </defs>
        <g fill={`url(#${gradId})`}>{renderCliBrandPaths(icon)}</g>
      </svg>
      {showReadyDot && !muted ? (
        <span className="cli-emblem-dot absolute right-1.5 bottom-1.5 z-20 h-[6px] w-[6px] rounded-full" />
      ) : null}
    </div>
  );
}
