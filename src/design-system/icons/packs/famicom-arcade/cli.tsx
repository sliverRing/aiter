import type { CliIconId } from '@/core/contracts/generated';
import { CLI_BRAND_LABELS, renderCliBrandPaths } from '../../cliBrands';
import type { SvgIconComponent } from '../../types';

function makeArcadeCliIcon(id: CliIconId): SvgIconComponent {
  return function ArcadeCliIcon({ size = 16, className, shapeRendering }) {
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
        <title>{CLI_BRAND_LABELS[id]}</title>
        <rect x="3" y="2" width="18" height="2" fill="var(--accent-alt)" opacity={0.75} />
        <g transform="translate(2.4 3.2) scale(0.8)">{renderCliBrandPaths(id)}</g>
      </svg>
    );
  };
}

export const cliIcons = {
  'cli-claude': makeArcadeCliIcon('cli-claude'),
  'cli-codex': makeArcadeCliIcon('cli-codex'),
  'cli-antigravity': makeArcadeCliIcon('cli-antigravity'),
  'cli-aider': makeArcadeCliIcon('cli-aider'),
  'cli-opencode': makeArcadeCliIcon('cli-opencode'),
  'cli-shell': makeArcadeCliIcon('cli-shell'),
  'cli-custom': makeArcadeCliIcon('cli-custom'),
} satisfies Record<CliIconId, SvgIconComponent>;
