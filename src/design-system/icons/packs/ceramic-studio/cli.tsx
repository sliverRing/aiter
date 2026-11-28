import type { CliIconId } from '@/core/contracts/generated';
import { renderCliBrandPaths } from '../../cliBrands';
import type { SvgIconComponent } from '../../types';

function makeCeramicCliIcon(id: CliIconId): SvgIconComponent {
  return function CeramicCliIcon({ size = 16, className, shapeRendering }) {
    return (
      <svg
        width={size}
        height={size}
        viewBox="0 0 24 24"
        fill="currentColor"
        shapeRendering={shapeRendering}
        className={className}
        aria-hidden="true"
      >
        <rect
          x="18.6"
          y="2.8"
          width="2.6"
          height="2.6"
          rx="0.8"
          fill="var(--accent-alt)"
          opacity={0.9}
        />
        <g transform="translate(1.2 1.8) scale(0.88)">{renderCliBrandPaths(id)}</g>
      </svg>
    );
  };
}

export const cliIcons = {
  'cli-claude': makeCeramicCliIcon('cli-claude'),
  'cli-codex': makeCeramicCliIcon('cli-codex'),
  'cli-antigravity': makeCeramicCliIcon('cli-antigravity'),
  'cli-aider': makeCeramicCliIcon('cli-aider'),
  'cli-opencode': makeCeramicCliIcon('cli-opencode'),
  'cli-shell': makeCeramicCliIcon('cli-shell'),
  'cli-custom': makeCeramicCliIcon('cli-custom'),
} satisfies Record<CliIconId, SvgIconComponent>;
