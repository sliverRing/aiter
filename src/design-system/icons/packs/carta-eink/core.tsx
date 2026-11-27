import type { CliIconId } from '@/core/contracts/generated';
import { renderCliBrandPaths } from '../../cliBrands';
import { EinkFrame } from '../../frames';
import type { SvgIconComponent } from '../../types';

function makeEinkCliIcon(id: CliIconId): SvgIconComponent {
  return function EinkCliIcon({ size = 16, className, shapeRendering }) {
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
        <rect x="18.6" y="2.6" width="2.8" height="2.8" fill="var(--accent)" />
        <g transform="translate(1.2 1.8) scale(0.88)">{renderCliBrandPaths(id)}</g>
      </svg>
    );
  };
}

export const einkCoreIcons = {
  'cli-claude': makeEinkCliIcon('cli-claude'),
  'cli-codex': makeEinkCliIcon('cli-codex'),
  'cli-antigravity': makeEinkCliIcon('cli-antigravity'),
  'cli-aider': makeEinkCliIcon('cli-aider'),
  'cli-opencode': makeEinkCliIcon('cli-opencode'),
  'cli-shell': makeEinkCliIcon('cli-shell'),
  'cli-custom': makeEinkCliIcon('cli-custom'),
  'status-running': (p) => (
    <EinkFrame {...p}>
      <rect x="3" y="3" width="10" height="10" strokeDasharray="3 1.8" />
      <rect x="6.3" y="6.3" width="3.4" height="3.4" fill="var(--accent)" stroke="none" />
    </EinkFrame>
  ),
  'status-waiting': (p) => (
    <EinkFrame {...p}>
      <rect x="3" y="3" width="10" height="10" fill="var(--accent)" fillOpacity={0.12} />
      <path d="M8 5v3.2l2.2 1.3" stroke="var(--accent)" />
    </EinkFrame>
  ),
  'status-idle': (p) => (
    <EinkFrame {...p}>
      <rect x="3.2" y="3.2" width="9.6" height="9.6" strokeOpacity={0.62} />
      <rect
        x="6.8"
        y="6.8"
        width="2.4"
        height="2.4"
        fill="currentColor"
        fillOpacity={0.6}
        stroke="none"
      />
    </EinkFrame>
  ),
  'bell-notice': (p) => (
    <EinkFrame {...p}>
      <path
        d="M4.6 10V6.2L6 4.4h4l1.4 1.8V10l1.2 1.2H3.4L4.6 10Z"
        fill="var(--accent)"
        fillOpacity={0.12}
      />
      <path d="M6.4 12.8h3.2M8 2.6v1.8" stroke="var(--accent)" />
    </EinkFrame>
  ),
  'port-live': (p) => (
    <EinkFrame {...p}>
      <rect x="6.6" y="6.6" width="2.8" height="2.8" fill="var(--accent)" stroke="none" />
      <path d="M4.6 5v6M11.4 5v6" stroke="var(--accent-alt)" />
      <path d="M2.6 3.2v9.6M13.4 3.2v9.6" strokeOpacity={0.75} />
    </EinkFrame>
  ),
  'folder-closed': (p) => (
    <EinkFrame {...p}>
      <path d="M2.2 3.4h4l1.2 1.4h6.4v7.8H2.2V3.4Z" fill="currentColor" fillOpacity={0.07} />
    </EinkFrame>
  ),
  'folder-open': (p) => (
    <EinkFrame {...p}>
      <path d="M2.2 3.4h3.8l1.2 1.4h6v2H4.2L2.2 12.6V3.4Z" />
      <path d="M2.4 12.8 4.2 6.8h9.6l-1.6 6H2.4Z" fill="var(--accent-alt)" fillOpacity={0.14} />
    </EinkFrame>
  ),
  'file-generic': (p) => (
    <EinkFrame {...p}>
      <path d="M3.4 2.4h5.8l3.2 3.2v8H3.4V2.4Z" fill="currentColor" fillOpacity={0.06} />
      <path d="M9.2 2.4v3.2h3.2" stroke="var(--accent-alt)" />
    </EinkFrame>
  ),
  'file-code': (p) => (
    <EinkFrame {...p}>
      <path d="M3.4 2.4h5.8l3.2 3.2v8H3.4V2.4Z" fill="currentColor" fillOpacity={0.06} />
      <path d="m6.2 7.4-1.5 1.5 1.5 1.5M9.6 7.4l1.5 1.5-1.5 1.5" stroke="var(--accent-alt)" />
    </EinkFrame>
  ),
  'file-config': (p) => (
    <EinkFrame {...p}>
      <path d="M3.4 2.4h5.8l3.2 3.2v8H3.4V2.4Z" fill="currentColor" fillOpacity={0.06} />
      <path d="M5.2 7.8h5.4M5.2 10.6h3.6" />
      <rect x="8.8" y="7" width="1.6" height="1.6" fill="var(--accent)" stroke="none" />
    </EinkFrame>
  ),
  'file-markdown': (p) => (
    <EinkFrame {...p}>
      <rect x="2.2" y="3.4" width="11.6" height="9.2" fill="currentColor" fillOpacity={0.06} />
      <path d="M4.4 10.3V5.7l2 2.2 2-2.2v4.6M11.3 5.8v4.3m0 0-1.2-1.2m1.2 1.2 1.2-1.2" />
    </EinkFrame>
  ),
  'file-image': (p) => (
    <EinkFrame {...p}>
      <rect x="2.5" y="2.8" width="11" height="10.4" fill="currentColor" fillOpacity={0.06} />
      <rect x="4.8" y="5.1" width="1.8" height="1.8" fill="var(--accent)" stroke="none" />
      <path d="m3.5 11.5 3-3 2 1.9 1.8-1.7 2.2 2.8" />
    </EinkFrame>
  ),
  'file-new': (p) => (
    <EinkFrame {...p}>
      <path d="M3.4 2.4h5.8l3.2 3.2v8H3.4V2.4Z" fill="currentColor" fillOpacity={0.06} />
      <path d="M7.9 6.6v4.2M5.8 8.7h4.2" stroke="var(--accent)" />
    </EinkFrame>
  ),
  'folder-new': (p) => (
    <EinkFrame {...p}>
      <path d="M2.2 3.4h4l1.2 1.4h6.4v7.8H2.2V3.4Z" fill="currentColor" fillOpacity={0.07} />
      <path d="M8 6.8v3.8M6.1 8.7h3.8" stroke="var(--accent)" />
    </EinkFrame>
  ),
  trash: (p) => (
    <EinkFrame {...p}>
      <path d="M3.2 4.5h9.6M6 4.5V2.9h4v1.6M4.5 4.5l.6 8.4h5.8l.6-8.4" />
      <path d="M6.8 6.8v4.2M9.2 6.8v4.2" />
    </EinkFrame>
  ),
  'reveal-os': (p) => (
    <EinkFrame {...p}>
      <path d="M9.4 2.8h3.8v3.8M13.2 2.8 7.6 8.4" stroke="var(--accent)" />
      <path d="M12.6 9.2v4H2.8V3.6h4" />
    </EinkFrame>
  ),
  'view-code': (p) => (
    <EinkFrame {...p}>
      <path d="M5.5 4.3 2.2 8l3.3 3.7M10.5 4.3 13.8 8l-3.3 3.7" />
      <rect x="7" y="7" width="2" height="2" fill="var(--accent)" stroke="none" />
    </EinkFrame>
  ),
  'view-diff': (p) => (
    <EinkFrame {...p}>
      <rect x="2.2" y="3" width="11.6" height="10" fill="currentColor" fillOpacity={0.06} />
      <path d="M4.9 6.2h2.6M6.2 4.9v2.6" stroke="var(--accent-alt)" />
      <path d="M8.7 9.8h2.6" stroke="var(--accent)" />
    </EinkFrame>
  ),
  discard: (p) => (
    <EinkFrame {...p}>
      <path d="M4.2 5.5h6.6v4.8H5.6" />
      <path d="M6.1 3.5 3.8 5.5l2.3 2" stroke="var(--accent)" />
    </EinkFrame>
  ),
  'send-to-terminal': (p) => (
    <EinkFrame {...p}>
      <rect x="2.2" y="3.4" width="11.6" height="9.2" fill="currentColor" fillOpacity={0.06} />
      <path d="M4.8 8h5.8M8.4 5.7 10.8 8l-2.4 2.3" stroke="var(--accent)" />
    </EinkFrame>
  ),
  save: (p) => (
    <EinkFrame {...p}>
      <path d="M3 2.6h7.4l2.6 2.6v8.2H3V2.6Z" fill="currentColor" fillOpacity={0.06} />
      <path d="M5.4 2.6v3.1h4.4V2.6" stroke="var(--accent-alt)" />
      <path d="M5.2 13.4v-4h5.6v4" />
    </EinkFrame>
  ),
  'copy-path': (p) => (
    <EinkFrame {...p}>
      <rect x="5.4" y="4.8" width="7.6" height="8.4" fill="currentColor" fillOpacity={0.06} />
      <path d="M3.2 10.6V2.8h6.8" stroke="var(--accent-alt)" />
    </EinkFrame>
  ),
  pin: (p) => (
    <EinkFrame {...p}>
      <path
        d="m9.5 2.6 3.9 3.9-1.7 1.7-2.4-.5-2.5 2.5.6 2L6 13.5 3.5 11l1.3-1.3 2 .6 2.5-2.5-.5-2.4 1.7-1.8Z"
        fill="var(--accent)"
        fillOpacity={0.14}
      />
      <path d="M4.2 11.8 2.2 13.8" />
    </EinkFrame>
  ),
  'detach-window': (p) => (
    <EinkFrame {...p}>
      <rect x="2.2" y="5.2" width="8.6" height="8" fill="currentColor" fillOpacity={0.06} />
      <path d="M8.6 2.6h4.8v4.8M13.4 2.6 8 8" stroke="var(--accent)" />
    </EinkFrame>
  ),
  'dock-left': (p) => (
    <EinkFrame {...p}>
      <rect x="2.2" y="3" width="11.6" height="10" />
      <rect x="3.1" y="3.9" width="3.8" height="8.2" fill="var(--accent)" stroke="none" />
    </EinkFrame>
  ),
  'dock-right': (p) => (
    <EinkFrame {...p}>
      <rect x="2.2" y="3" width="11.6" height="10" />
      <rect x="9.1" y="3.9" width="3.8" height="8.2" fill="var(--accent)" stroke="none" />
    </EinkFrame>
  ),
  'dock-bottom': (p) => (
    <EinkFrame {...p}>
      <rect x="2.2" y="3" width="11.6" height="10" />
      <rect x="3.1" y="8.5" width="9.8" height="3.6" fill="var(--accent)" stroke="none" />
    </EinkFrame>
  ),
  'dock-float': (p) => (
    <EinkFrame {...p}>
      <rect x="2.2" y="3" width="11.6" height="10" strokeOpacity={0.55} />
      <rect x="4.6" y="4.9" width="6.8" height="6.2" fill="var(--accent-alt)" fillOpacity={0.22} />
    </EinkFrame>
  ),
} satisfies Record<string, SvgIconComponent>;
