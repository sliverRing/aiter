import type { CliIconId } from '@/core/contracts/generated';
import { renderCliBrandPaths } from '../../cliBrands';
import type { SvgIconComponent } from '../../types';

function makeFieldCliIcon(id: CliIconId): SvgIconComponent {
  return function FieldCliIcon({ size = 16, className, shapeRendering }) {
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
        <circle cx="20" cy="4" r="1.5" fill="var(--accent)" opacity={0.85} />
        <g transform="translate(1.2 1.8) scale(0.88)">{renderCliBrandPaths(id)}</g>
      </svg>
    );
  };
}

export const cliIcons = {
  'cli-claude': makeFieldCliIcon('cli-claude'),
  'cli-codex': makeFieldCliIcon('cli-codex'),
  'cli-antigravity': makeFieldCliIcon('cli-antigravity'),
  'cli-aider': makeFieldCliIcon('cli-aider'),
  'cli-opencode': makeFieldCliIcon('cli-opencode'),
  'cli-shell': makeFieldCliIcon('cli-shell'),
  'cli-custom': makeFieldCliIcon('cli-custom'),
} satisfies Record<CliIconId, SvgIconComponent>;
