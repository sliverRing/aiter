import type { CliIconId } from '@/core/contracts/generated';
import { CLI_BRAND_LABELS, renderCliBrandPaths } from '../../cliBrands';
import type { SvgIconComponent } from '../../types';

function makeCliIcon(id: CliIconId): SvgIconComponent {
  return function CliPackIcon({ size = 16, className, shapeRendering }) {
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
        {renderCliBrandPaths(id)}
      </svg>
    );
  };
}

export const cliIcons = {
  'cli-claude': makeCliIcon('cli-claude'),
  'cli-codex': makeCliIcon('cli-codex'),
  'cli-antigravity': makeCliIcon('cli-antigravity'),
  'cli-aider': makeCliIcon('cli-aider'),
  'cli-opencode': makeCliIcon('cli-opencode'),
  'cli-shell': makeCliIcon('cli-shell'),
  'cli-custom': makeCliIcon('cli-custom'),
} satisfies Record<CliIconId, SvgIconComponent>;
