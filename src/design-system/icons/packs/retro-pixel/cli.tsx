import type { CliIconId } from '@/core/contracts/generated';
import { CLI_BRAND_LABELS } from '../../cliBrands';
import { PixelFrame } from '../../frames';
import type { SvgIconComponent } from '../../types';

export const cliIcons = {
  'cli-claude': (p) => (
    <PixelFrame {...p}>
      <title>{CLI_BRAND_LABELS['cli-claude']}</title>
      <rect x="7" y="2" width="2" height="12" />
      <rect x="2" y="7" width="12" height="2" />
      <rect x="4" y="4" width="2" height="2" />
      <rect x="10" y="4" width="2" height="2" />
      <rect x="4" y="10" width="2" height="2" />
      <rect x="10" y="10" width="2" height="2" />
      <rect x="6" y="6" width="4" height="4" fill="var(--accent)" />
    </PixelFrame>
  ),
  'cli-codex': (p) => (
    <PixelFrame {...p}>
      <title>{CLI_BRAND_LABELS['cli-codex']}</title>
      <rect x="5" y="2" width="6" height="2" />
      <rect x="3" y="4" width="2" height="2" />
      <rect x="11" y="4" width="2" height="2" />
      <rect x="2" y="6" width="2" height="4" />
      <rect x="12" y="6" width="2" height="4" />
      <rect x="3" y="10" width="2" height="2" />
      <rect x="11" y="10" width="2" height="2" />
      <rect x="5" y="12" width="6" height="2" />
      <rect x="6" y="6" width="4" height="4" fill="var(--accent-alt)" />
    </PixelFrame>
  ),
  'cli-antigravity': (p) => (
    <PixelFrame {...p}>
      <title>{CLI_BRAND_LABELS['cli-antigravity']}</title>
      <rect x="7" y="2" width="2" height="4" fill="var(--accent-alt)" />
      <rect x="5" y="5" width="2" height="4" />
      <rect x="9" y="5" width="2" height="4" />
      <rect x="3" y="9" width="2" height="4" />
      <rect x="11" y="9" width="2" height="4" />
      <rect x="7" y="9" width="2" height="2" fill="var(--accent)" />
    </PixelFrame>
  ),
  'cli-aider': (p) => (
    <PixelFrame {...p}>
      <title>{CLI_BRAND_LABELS['cli-aider']}</title>
      <rect x="6" y="2" width="4" height="2" />
      <rect x="4" y="4" width="2" height="9" />
      <rect x="10" y="4" width="2" height="9" />
      <rect x="6" y="9" width="4" height="2" fill="var(--accent-alt)" />
    </PixelFrame>
  ),
  'cli-opencode': (p) => (
    <PixelFrame {...p}>
      <title>{CLI_BRAND_LABELS['cli-opencode']}</title>
      <rect x="2" y="2" width="12" height="2" />
      <rect x="2" y="12" width="12" height="2" />
      <rect x="2" y="4" width="2" height="8" />
      <rect x="12" y="4" width="2" height="8" />
      <rect x="6" y="6" width="4" height="4" fill="var(--accent)" fillOpacity={0.75} />
    </PixelFrame>
  ),
  'cli-shell': (p) => (
    <PixelFrame {...p}>
      <title>{CLI_BRAND_LABELS['cli-shell']}</title>
      <rect x="3" y="4" width="2" height="2" />
      <rect x="5" y="6" width="2" height="2" />
      <rect x="3" y="8" width="2" height="2" />
      <rect x="8" y="10" width="5" height="2" fill="var(--accent)" />
    </PixelFrame>
  ),
  'cli-custom': (p) => (
    <PixelFrame {...p}>
      <title>{CLI_BRAND_LABELS['cli-custom']}</title>
      <rect x="7" y="2" width="2" height="2" />
      <rect x="5" y="4" width="2" height="2" />
      <rect x="9" y="4" width="2" height="2" />
      <rect x="3" y="6" width="2" height="4" />
      <rect x="11" y="6" width="2" height="4" />
      <rect x="5" y="10" width="2" height="2" />
      <rect x="9" y="10" width="2" height="2" />
      <rect x="7" y="12" width="2" height="2" />
      <rect x="7" y="7" width="2" height="2" fill="var(--accent-alt)" />
    </PixelFrame>
  ),
} satisfies Record<CliIconId, SvgIconComponent>;
