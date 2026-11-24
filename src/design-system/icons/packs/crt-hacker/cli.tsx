import type { CliIconId } from '@/core/contracts/generated';
import { CLI_BRAND_LABELS, renderCliBrandPaths } from '../../cliBrands';
import type { SvgIconComponent } from '../../types';

function makeCrtCliIcon(id: CliIconId): SvgIconComponent {
  return function CrtCliIcon({ size = 16, className, shapeRendering }) {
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
        <path
          d="M4.5 3H2v18h2.5M19.5 3H22v18h-2.5"
          fill="none"
          stroke="var(--accent-alt)"
          strokeWidth="1.35"
          opacity={0.75}
        />
        <g transform="translate(3.12 3.12) scale(0.74)">{renderCliBrandPaths(id)}</g>
      </svg>
    );
  };
}

export const cliIcons = {
  'cli-claude': makeCrtCliIcon('cli-claude'),
  'cli-codex': makeCrtCliIcon('cli-codex'),
  'cli-antigravity': makeCrtCliIcon('cli-antigravity'),
  'cli-aider': makeCrtCliIcon('cli-aider'),
  'cli-opencode': makeCrtCliIcon('cli-opencode'),
  'cli-shell': makeCrtCliIcon('cli-shell'),
  'cli-custom': makeCrtCliIcon('cli-custom'),
} satisfies Record<CliIconId, SvgIconComponent>;
