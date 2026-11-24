import type { ReactNode } from 'react';

import type { CliIconId } from '@/core/contracts/generated';

/** Accessible brand display labels for every built-in and custom CLI preset icon. */
export const CLI_BRAND_LABELS: Record<CliIconId, string> = {
  'cli-claude': 'Claude Code',
  'cli-codex': 'Codex CLI',
  'cli-antigravity': 'Antigravity CLI',
  'cli-aider': 'Aider',
  'cli-opencode': 'OpenCode',
  'cli-shell': 'Shell',
  'cli-custom': 'Custom CLI',
};

/**
 * Single source of truth for authentic filled brand vector paths on a 24x24 grid.
 * Shared across rich frosted-glass emblems and compact 14px/16px SkinIcon slots.
 */
export function renderCliBrandPaths(icon: CliIconId): ReactNode {
  switch (icon) {
    case 'cli-claude':
      return (
        <>
          <path d="M12.47 9.58L12.52 2.53A0.85 0.85 0 0 0 10.82 2.59L11.37 9.62Z M13.63 10.17L16.83 5.16A0.76 0.76 0 0 0 15.51 4.4L12.77 9.67Z M14.34 11.24L20.29 7.97A0.82 0.82 0 0 0 19.45 6.57L13.77 10.29Z M14.42 12.37L20.18 12.32A0.75 0.75 0 0 0 20.1 10.82L14.37 11.38Z M13.89 13.58L19.96 17A0.84 0.84 0 0 0 20.72 15.5L14.39 12.6Z M12.85 14.3L15.74 19.39A0.75 0.75 0 0 0 17.01 18.6L13.7 13.77Z M11.53 14.42L11.48 21.47A0.85 0.85 0 0 0 13.18 21.41L12.63 14.38Z M10.4 13.86L7.24 19.01A0.76 0.76 0 0 0 8.57 19.75L11.27 14.34Z M9.66 12.76L3.63 16.06A0.83 0.83 0 0 0 4.48 17.49L10.23 13.71Z M9.58 11.58L3.83 11.53A0.75 0.75 0 0 0 3.88 13.03L9.62 12.58Z M10.14 10.39L4.28 6.97A0.82 0.82 0 0 0 3.51 8.41L9.62 11.36Z M11.19 9.69L8.36 4.46A0.76 0.76 0 0 0 7.05 5.24L10.34 10.2Z" />
          <circle cx="12" cy="12" r="2.9" />
        </>
      );
    case 'cli-codex':
      return (
        <g transform="translate(1.44 1.44) scale(0.88)">
          <path d="M22.282 9.821a6 6 0 0 0-.516-4.91a6.05 6.05 0 0 0-6.51-2.9A6.065 6.065 0 0 0 4.981 4.18a6 6 0 0 0-3.998 2.9a6.05 6.05 0 0 0 .743 7.097a5.98 5.98 0 0 0 .51 4.911a6.05 6.05 0 0 0 6.515 2.9A6 6 0 0 0 13.26 24a6.06 6.06 0 0 0 5.772-4.206a6 6 0 0 0 3.997-2.9a6.06 6.06 0 0 0-.747-7.073M13.26 22.43a4.48 4.48 0 0 1-2.876-1.04l.141-.081l4.779-2.758a.8.8 0 0 0 .392-.681v-6.737l2.02 1.168a.07.07 0 0 1 .038.052v5.583a4.504 4.504 0 0 1-4.494 4.494M3.6 18.304a4.47 4.47 0 0 1-.535-3.014l.142.085l4.783 2.759a.77.77 0 0 0 .78 0l5.843-3.369v2.332a.08.08 0 0 1-.033.062L9.74 19.95a4.5 4.5 0 0 1-6.14-1.646M2.34 7.896a4.5 4.5 0 0 1 2.366-1.973V11.6a.77.77 0 0 0 .388.677l5.815 3.354l-2.02 1.168a.08.08 0 0 1-.071 0l-4.83-2.786A4.504 4.504 0 0 1 2.34 7.872zm16.597 3.855l-5.833-3.387L15.119 7.2a.08.08 0 0 1 .071 0l4.83 2.791a4.494 4.494 0 0 1-.676 8.105v-5.678a.79.79 0 0 0-.407-.667m2.01-3.023l-.141-.085l-4.774-2.782a.78.78 0 0 0-.785 0L9.409 9.23V6.897a.07.07 0 0 1 .028-.061l4.83-2.787a4.5 4.5 0 0 1 6.68 4.66zm-12.64 4.135l-2.02-1.164a.08.08 0 0 1-.038-.057V6.075a4.5 4.5 0 0 1 7.375-3.453l-.142.08L8.704 5.46a.8.8 0 0 0-.393.681zm1.097-2.365l2.602-1.5l2.607 1.5v2.999l-2.597 1.5l-2.607-1.5Z" />
        </g>
      );
    case 'cli-antigravity':
      return (
        <path d="M19.94 20.59c1.09.82 2.73.27 1.23-1.23C16.67 15 17.62 3 12.03 3S7.39 15 2.89 19.36c-1.64 1.64.14 2.05 1.23 1.23c4.23-2.86 3.95-7.91 7.91-7.91s3.68 5.05 7.91 7.91Z" />
      );
    case 'cli-aider':
      return (
        <>
          <path d="M10.8 3.6h2.4l6.7 16.8h-3.1L12 7.9 7.2 20.4H4.1L10.8 3.6Z" />
          <rect x="8.6" y="14.6" width="6.8" height="2.5" rx="0.7" opacity={0.68} />
        </>
      );
    case 'cli-opencode':
      return (
        <>
          <path
            fillRule="evenodd"
            clipRule="evenodd"
            d="M3.5 3.5H20.5V20.5H3.5V3.5ZM7.7 7.7V16.3H16.3V7.7H7.7Z"
          />
          <rect x="7.7" y="12.2" width="8.6" height="4.1" opacity={0.45} />
        </>
      );
    case 'cli-shell':
      return (
        <>
          <path d="M5.6 5.8a1.25 1.25 0 0 0-1.76 1.78L8.46 12l-4.62 4.42a1.25 1.25 0 0 0 1.72 1.8l5.56-5.32a1.25 1.25 0 0 0 0-1.8L5.6 5.8Z" />
          <rect x="12.2" y="15.8" width="7.2" height="2.4" rx="1.1" opacity={0.78} />
        </>
      );
    case 'cli-custom':
      return (
        <>
          <path
            fillRule="evenodd"
            clipRule="evenodd"
            d="M12 2.8 21.2 12 12 21.2 2.8 12 12 2.8Zm0 5.1L7.9 12l4.1 4.1 4.1-4.1L12 7.9Z"
          />
          <polygon points="12,9.7 14.3,12 12,14.3 9.7,12" opacity={0.55} />
        </>
      );
  }
}
