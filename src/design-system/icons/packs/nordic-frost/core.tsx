import type { CliIconId } from '@/core/contracts/generated';
import { renderCliBrandPaths } from '../../cliBrands';
import { FrostFrame } from '../../frames';
import type { SvgIconComponent } from '../../types';

function makeFrostCliIcon(id: CliIconId): SvgIconComponent {
  return function FrostCliIcon({ size = 16, className, shapeRendering }) {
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
        <polygon points="20,2.2 21.8,4 20,5.8 18.2,4" fill="var(--accent)" opacity={0.85} />
        <g transform="translate(1.2 1.8) scale(0.88)">{renderCliBrandPaths(id)}</g>
      </svg>
    );
  };
}

export const frostCoreIcons = {
  'cli-claude': makeFrostCliIcon('cli-claude'),
  'cli-codex': makeFrostCliIcon('cli-codex'),
  'cli-antigravity': makeFrostCliIcon('cli-antigravity'),
  'cli-aider': makeFrostCliIcon('cli-aider'),
  'cli-opencode': makeFrostCliIcon('cli-opencode'),
  'cli-shell': makeFrostCliIcon('cli-shell'),
  'cli-custom': makeFrostCliIcon('cli-custom'),
  'status-running': (p) => (
    <FrostFrame {...p}>
      <circle cx="8" cy="8" r="5.1" strokeDasharray="4 2" />
      <polygon points="8,5.5 10.5,8 8,10.5 5.5,8" fill="var(--accent)" stroke="none" />
    </FrostFrame>
  ),
  'status-waiting': (p) => (
    <FrostFrame {...p}>
      <polygon points="8,2.4 13.6,8 8,13.6 2.4,8" fill="var(--accent-alt)" fillOpacity={0.14} />
      <path d="M8 5.2v3l2 1.2" stroke="var(--accent)" />
    </FrostFrame>
  ),
  'status-idle': (p) => (
    <FrostFrame {...p}>
      <circle cx="8" cy="8" r="4.8" strokeOpacity={0.6} />
      <polygon
        points="8,6.4 9.6,8 8,9.6 6.4,8"
        fill="currentColor"
        fillOpacity={0.55}
        stroke="none"
      />
    </FrostFrame>
  ),
  'bell-notice': (p) => (
    <FrostFrame {...p}>
      <path
        d="M4.8 9.8V6.4a3.2 3.2 0 0 1 6.4 0v3.4l1.3 1.4H3.5l1.3-1.4Z"
        fill="var(--accent)"
        fillOpacity={0.14}
      />
      <path d="M6.6 12.8h2.8M8 2.4v.8" stroke="var(--accent)" />
    </FrostFrame>
  ),
  'port-live': (p) => (
    <FrostFrame {...p}>
      <polygon points="8,6 10,8 8,10 6,8" fill="var(--accent)" stroke="none" />
      <path d="M5 5.2a4.2 4.2 0 0 0 0 5.6M11 5.2a4.2 4.2 0 0 1 0 5.6" stroke="var(--accent-alt)" />
      <path d="M3.1 3.4a6.8 6.8 0 0 0 0 9.2M12.9 3.4a6.8 6.8 0 0 1 0 9.2" strokeOpacity={0.7} />
    </FrostFrame>
  ),
  'folder-closed': (p) => (
    <FrostFrame {...p}>
      <path
        d="M2.2 4.4A1.2 1.2 0 0 1 3.4 3.2h2.8l1.3 1.4h5.1a1.2 1.2 0 0 1 1.2 1.2v5.8a1.2 1.2 0 0 1-1.2 1.2H3.4a1.2 1.2 0 0 1-1.2-1.2V4.4Z"
        fill="currentColor"
        fillOpacity={0.1}
      />
    </FrostFrame>
  ),
  'folder-open': (p) => (
    <FrostFrame {...p}>
      <path d="M2.2 4.4A1.2 1.2 0 0 1 3.4 3.2h2.8l1.2 1.4h4.8a1.1 1.1 0 0 1 1.1 1.1v1.1H4.1L2.2 12.4V4.4Z" />
      <path d="M2.4 12.8 4.2 6.8h9.8l-1.7 6H2.4Z" fill="var(--accent)" fillOpacity={0.16} />
    </FrostFrame>
  ),
  'file-generic': (p) => (
    <FrostFrame {...p}>
      <path d="M3.4 2.5h5.8l3.2 3.2v7.8H3.4V2.5Z" fill="currentColor" fillOpacity={0.09} />
      <path d="M9.2 2.5v3.2h3.2" stroke="var(--accent-alt)" />
    </FrostFrame>
  ),
  'file-code': (p) => (
    <FrostFrame {...p}>
      <path d="M3.4 2.5h5.8l3.2 3.2v7.8H3.4V2.5Z" fill="currentColor" fillOpacity={0.09} />
      <path d="m6.2 7.4-1.5 1.5 1.5 1.5M9.6 7.4l1.5 1.5-1.5 1.5" stroke="var(--accent)" />
    </FrostFrame>
  ),
  'file-config': (p) => (
    <FrostFrame {...p}>
      <path d="M3.4 2.5h5.8l3.2 3.2v7.8H3.4V2.5Z" fill="currentColor" fillOpacity={0.09} />
      <path d="M5.2 7.8h5.4M5.2 10.6h3.6" />
      <circle cx="9.6" cy="7.8" r="1.1" fill="var(--accent)" stroke="none" />
    </FrostFrame>
  ),
  'file-markdown': (p) => (
    <FrostFrame {...p}>
      <rect
        x="2.2"
        y="3.4"
        width="11.6"
        height="9.2"
        rx="1.4"
        fill="currentColor"
        fillOpacity={0.09}
      />
      <path d="M4.4 10.3V5.7l2 2.2 2-2.2v4.6M11.3 5.8v4.3m0 0-1.2-1.2m1.2 1.2 1.2-1.2" />
    </FrostFrame>
  ),
  'file-image': (p) => (
    <FrostFrame {...p}>
      <rect
        x="2.5"
        y="2.8"
        width="11"
        height="10.4"
        rx="1.4"
        fill="currentColor"
        fillOpacity={0.09}
      />
      <circle cx="5.7" cy="6" r="1" fill="var(--accent)" stroke="none" />
      <path d="m3.5 11.5 3-3 2 1.9 1.8-1.7 2.2 2.8" />
    </FrostFrame>
  ),
  'file-new': (p) => (
    <FrostFrame {...p}>
      <path d="M3.4 2.5h5.6l3.2 3.2v7.8H3.4V2.5Z" fill="currentColor" fillOpacity={0.09} />
      <path d="M7.9 6.6v4.2M5.8 8.7h4.2" stroke="var(--accent)" />
    </FrostFrame>
  ),
  'folder-new': (p) => (
    <FrostFrame {...p}>
      <path
        d="M2.2 4.4A1.2 1.2 0 0 1 3.4 3.2h2.8l1.2 1.4h5.2a1.2 1.2 0 0 1 1.2 1.2v5.8a1.2 1.2 0 0 1-1.2 1.2H3.4a1.2 1.2 0 0 1-1.2-1.2V4.4Z"
        fill="currentColor"
        fillOpacity={0.1}
      />
      <path d="M8 6.8v3.8M6.1 8.7h3.8" stroke="var(--accent)" />
    </FrostFrame>
  ),
  trash: (p) => (
    <FrostFrame {...p}>
      <path
        d="M3.2 4.5h9.6M6 4.5V2.9h4v1.6M4.5 4.5l.6 8.4h5.8l.6-8.4"
        fill="currentColor"
        fillOpacity={0.08}
      />
      <path d="M6.8 6.8v4.2M9.2 6.8v4.2" />
    </FrostFrame>
  ),
  'reveal-os': (p) => (
    <FrostFrame {...p}>
      <path d="M9.4 2.8h3.8v3.8M13.2 2.8 7.6 8.4" stroke="var(--accent)" />
      <path d="M12.6 9.2v3.2a.8.8 0 0 1-.8.8H3.6a.8.8 0 0 1-.8-.8V4.4a.8.8 0 0 1 .8-.8h3.2" />
    </FrostFrame>
  ),
  'view-code': (p) => (
    <FrostFrame {...p}>
      <path d="M5.5 4.3 2.2 8l3.3 3.7M10.5 4.3 13.8 8l-3.3 3.7" />
      <polygon points="8,6.6 9.4,8 8,9.4 6.6,8" fill="var(--accent)" stroke="none" />
    </FrostFrame>
  ),
  'view-diff': (p) => (
    <FrostFrame {...p}>
      <rect
        x="2.2"
        y="3"
        width="11.6"
        height="10"
        rx="1.4"
        fill="currentColor"
        fillOpacity={0.08}
      />
      <path d="M4.9 6.2h2.6M6.2 4.9v2.6" stroke="var(--accent)" />
      <path d="M8.7 9.8h2.6" stroke="var(--accent-alt)" />
    </FrostFrame>
  ),
  discard: (p) => (
    <FrostFrame {...p}>
      <path d="M4.2 5.5h5.6a2.4 2.4 0 0 1 0 4.8H5.6" />
      <path d="M6.1 3.5 3.8 5.5l2.3 2" stroke="var(--accent)" />
    </FrostFrame>
  ),
  'send-to-terminal': (p) => (
    <FrostFrame {...p}>
      <rect
        x="2.2"
        y="3.4"
        width="11.6"
        height="9.2"
        rx="1.4"
        fill="currentColor"
        fillOpacity={0.08}
      />
      <path d="M4.8 8h5.8M8.4 5.7 10.8 8l-2.4 2.3" stroke="var(--accent)" />
    </FrostFrame>
  ),
  save: (p) => (
    <FrostFrame {...p}>
      <path d="M3 2.6h7.4l2.6 2.6v8.2H3V2.6Z" fill="currentColor" fillOpacity={0.09} />
      <path d="M5.4 2.6v3.1h4.4V2.6" stroke="var(--accent)" />
      <path d="M5.2 13.4v-4h5.6v4" />
    </FrostFrame>
  ),
  'copy-path': (p) => (
    <FrostFrame {...p}>
      <rect
        x="5.4"
        y="4.8"
        width="7.6"
        height="8.4"
        rx="1.2"
        fill="currentColor"
        fillOpacity={0.09}
      />
      <path d="M3.2 10.6V3.6a.8.8 0 0 1 .8-.8h6" stroke="var(--accent)" />
    </FrostFrame>
  ),
  pin: (p) => (
    <FrostFrame {...p}>
      <path
        d="m9.5 2.6 3.9 3.9-1.7 1.7-2.4-.5-2.5 2.5.6 2L6 13.5 3.5 11l1.3-1.3 2 .6 2.5-2.5-.5-2.4 1.7-1.8Z"
        fill="var(--accent)"
        fillOpacity={0.18}
      />
      <path d="M4.2 11.8 2.2 13.8" />
    </FrostFrame>
  ),
  'detach-window': (p) => (
    <FrostFrame {...p}>
      <rect
        x="2.2"
        y="5.2"
        width="8.6"
        height="8"
        rx="1.2"
        fill="currentColor"
        fillOpacity={0.09}
      />
      <path d="M8.6 2.6h4.8v4.8M13.4 2.6 8 8" stroke="var(--accent)" />
    </FrostFrame>
  ),
  'dock-left': (p) => (
    <FrostFrame {...p}>
      <rect x="2.2" y="3" width="11.6" height="10" rx="1.2" />
      <rect x="3.1" y="3.9" width="3.8" height="8.2" rx="0.6" fill="var(--accent)" stroke="none" />
    </FrostFrame>
  ),
  'dock-right': (p) => (
    <FrostFrame {...p}>
      <rect x="2.2" y="3" width="11.6" height="10" rx="1.2" />
      <rect x="9.1" y="3.9" width="3.8" height="8.2" rx="0.6" fill="var(--accent)" stroke="none" />
    </FrostFrame>
  ),
  'dock-bottom': (p) => (
    <FrostFrame {...p}>
      <rect x="2.2" y="3" width="11.6" height="10" rx="1.2" />
      <rect x="3.1" y="8.5" width="9.8" height="3.6" rx="0.6" fill="var(--accent)" stroke="none" />
    </FrostFrame>
  ),
  'dock-float': (p) => (
    <FrostFrame {...p}>
      <rect x="2.2" y="3" width="11.6" height="10" rx="1.2" strokeOpacity={0.55} />
      <rect
        x="4.6"
        y="4.9"
        width="6.8"
        height="6.2"
        rx="1"
        fill="var(--accent-alt)"
        fillOpacity={0.3}
      />
    </FrostFrame>
  ),
} satisfies Record<string, SvgIconComponent>;
