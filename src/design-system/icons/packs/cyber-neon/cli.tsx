import type { CliIconId } from '@/core/contracts/generated';
import { CLI_BRAND_LABELS, renderCliBrandPaths } from '../../cliBrands';
import type { SvgIconComponent } from '../../types';

function makeNeonCliIcon(id: CliIconId): SvgIconComponent {
  return function NeonCliIcon({ size = 16, className, shapeRendering }) {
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
          d="M2 6V2h4M18 2h4v4M2 18v4h4M18 22h4v-4"
          fill="none"
          stroke="var(--accent-alt)"
          strokeWidth="1.35"
          opacity={0.7}
        />
        <g transform="translate(2.4 2.4) scale(0.8)">{renderCliBrandPaths(id)}</g>
      </svg>
    );
  };
}

export const cliIcons = {
  'cli-claude': makeNeonCliIcon('cli-claude'),
  'cli-codex': makeNeonCliIcon('cli-codex'),
  'cli-antigravity': makeNeonCliIcon('cli-antigravity'),
  'cli-aider': makeNeonCliIcon('cli-aider'),
  'cli-opencode': makeNeonCliIcon('cli-opencode'),
  'cli-shell': makeNeonCliIcon('cli-shell'),
  'cli-custom': makeNeonCliIcon('cli-custom'),
} satisfies Record<CliIconId, SvgIconComponent>;
