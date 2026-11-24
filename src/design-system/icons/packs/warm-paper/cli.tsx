import type { CliIconId } from '@/core/contracts/generated';
import { CLI_BRAND_LABELS, renderCliBrandPaths } from '../../cliBrands';
import type { SvgIconComponent } from '../../types';

function makePaperCliIcon(id: CliIconId): SvgIconComponent {
  return function PaperCliIcon({ size = 16, className, shapeRendering }) {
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
        <circle
          cx="12"
          cy="12"
          r="10.2"
          fill="var(--accent)"
          fillOpacity={0.08}
          stroke="var(--accent)"
          strokeOpacity={0.35}
          strokeWidth="1"
        />
        <g transform="translate(3.12 3.12) scale(0.74)">{renderCliBrandPaths(id)}</g>
      </svg>
    );
  };
}

export const cliIcons = {
  'cli-claude': makePaperCliIcon('cli-claude'),
  'cli-codex': makePaperCliIcon('cli-codex'),
  'cli-antigravity': makePaperCliIcon('cli-antigravity'),
  'cli-aider': makePaperCliIcon('cli-aider'),
  'cli-opencode': makePaperCliIcon('cli-opencode'),
  'cli-shell': makePaperCliIcon('cli-shell'),
  'cli-custom': makePaperCliIcon('cli-custom'),
} satisfies Record<CliIconId, SvgIconComponent>;
