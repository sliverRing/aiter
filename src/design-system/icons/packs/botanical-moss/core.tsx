import type { CliIconId } from '@/core/contracts/generated';
import { renderCliBrandPaths } from '../../cliBrands';
import { MossFrame } from '../../frames';
import type { SvgIconComponent } from '../../types';

function makeMossCliIcon(id: CliIconId): SvgIconComponent {
  return function MossCliIcon({ size = 16, className, shapeRendering }) {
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
        <path
          d="M18.2 5.4C18.2 3.3 20 2 22 2c0 2-1.3 3.8-3.8 3.4Z"
          fill="var(--accent)"
          opacity={0.9}
        />
        <g transform="translate(1.2 1.8) scale(0.88)">{renderCliBrandPaths(id)}</g>
      </svg>
    );
  };
}

export const mossCoreIcons = {
  'cli-claude': makeMossCliIcon('cli-claude'),
  'cli-codex': makeMossCliIcon('cli-codex'),
  'cli-antigravity': makeMossCliIcon('cli-antigravity'),
  'cli-aider': makeMossCliIcon('cli-aider'),
  'cli-opencode': makeMossCliIcon('cli-opencode'),
  'cli-shell': makeMossCliIcon('cli-shell'),
  'cli-custom': makeMossCliIcon('cli-custom'),
  'status-running': (p) => (
    <MossFrame {...p}>
      <circle cx="8" cy="8" r="5" strokeDasharray="3.6 2.2" />
      <path
        d="M8 5.2c1.8 0 2.8 1.2 2.8 2.8S9.8 10.8 8 10.8 5.2 9.6 5.2 8"
        fill="var(--accent)"
        fillOpacity={0.35}
        stroke="var(--accent)"
      />
    </MossFrame>
  ),
  'status-waiting': (p) => (
    <MossFrame {...p}>
      <circle cx="8" cy="8" r="5" fill="var(--accent-alt)" fillOpacity={0.14} />
      <path d="M8 5v3.2l2.2 1.3" stroke="var(--accent-alt)" />
    </MossFrame>
  ),
  'status-idle': (p) => (
    <MossFrame {...p}>
      <circle cx="8" cy="8" r="4.8" strokeOpacity={0.6} />
      <circle cx="8" cy="8" r="1.5" fill="currentColor" fillOpacity={0.55} stroke="none" />
    </MossFrame>
  ),
  'bell-notice': (p) => (
    <MossFrame {...p}>
      <path
        d="M4.8 9.8V6.5a3.2 3.2 0 0 1 6.4 0v3.3c0 .7.5 1.2 1.2 1.4H3.6c.7-.2 1.2-.7 1.2-1.4Z"
        fill="var(--accent)"
        fillOpacity={0.15}
      />
      <path d="M6.6 12.8h2.8M8 2.4v.9" stroke="var(--accent-alt)" />
    </MossFrame>
  ),
  'port-live': (p) => (
    <MossFrame {...p}>
      <circle cx="8" cy="8" r="1.8" fill="var(--accent)" stroke="none" />
      <path d="M5 5.3a4.2 4.2 0 0 0 0 5.4M11 5.3a4.2 4.2 0 0 1 0 5.4" stroke="var(--accent-alt)" />
      <path d="M3 3.5a6.8 6.8 0 0 0 0 9M13 3.5a6.8 6.8 0 0 1 0 9" strokeOpacity={0.72} />
    </MossFrame>
  ),
  'folder-closed': (p) => (
    <MossFrame {...p}>
      <path
        d="M2.2 4.8A1.6 1.6 0 0 1 3.8 3.2h2.5l1.3 1.4h4.6a1.6 1.6 0 0 1 1.6 1.6v5a1.6 1.6 0 0 1-1.6 1.6H3.8a1.6 1.6 0 0 1-1.6-1.6V4.8Z"
        fill="currentColor"
        fillOpacity={0.11}
      />
    </MossFrame>
  ),
  'folder-open': (p) => (
    <MossFrame {...p}>
      <path d="M2.2 4.8A1.6 1.6 0 0 1 3.8 3.2h2.5l1.2 1.4h4.5a1.3 1.3 0 0 1 1.3 1.3v.9H4.1L2.2 12.2V4.8Z" />
      <path d="M2.4 12.8 4.2 6.8h9.7l-1.7 6H2.4Z" fill="var(--accent)" fillOpacity={0.16} />
    </MossFrame>
  ),
  'file-generic': (p) => (
    <MossFrame {...p}>
      <path
        d="M3.4 3.2a.8.8 0 0 1 .8-.8h5l3.2 3.2v7a.8.8 0 0 1-.8.8H4.2a.8.8 0 0 1-.8-.8V3.2Z"
        fill="currentColor"
        fillOpacity={0.09}
      />
      <path d="M9.2 2.4v3.2h3.2" stroke="var(--accent)" />
    </MossFrame>
  ),
  'file-code': (p) => (
    <MossFrame {...p}>
      <path
        d="M3.4 3.2a.8.8 0 0 1 .8-.8h5l3.2 3.2v7a.8.8 0 0 1-.8.8H4.2a.8.8 0 0 1-.8-.8V3.2Z"
        fill="currentColor"
        fillOpacity={0.09}
      />
      <path d="m6.2 7.4-1.5 1.5 1.5 1.5M9.6 7.4l1.5 1.5-1.5 1.5" stroke="var(--accent)" />
    </MossFrame>
  ),
  'file-config': (p) => (
    <MossFrame {...p}>
      <path
        d="M3.4 3.2a.8.8 0 0 1 .8-.8h5l3.2 3.2v7a.8.8 0 0 1-.8.8H4.2a.8.8 0 0 1-.8-.8V3.2Z"
        fill="currentColor"
        fillOpacity={0.09}
      />
      <path d="M5.2 7.8h5.4M5.2 10.6h3.6" />
      <circle cx="9.6" cy="7.8" r="1.1" fill="var(--accent-alt)" stroke="none" />
    </MossFrame>
  ),
  'file-markdown': (p) => (
    <MossFrame {...p}>
      <rect
        x="2.2"
        y="3.4"
        width="11.6"
        height="9.2"
        rx="1.8"
        fill="currentColor"
        fillOpacity={0.09}
      />
      <path d="M4.4 10.3V5.7l2 2.2 2-2.2v4.6M11.3 5.8v4.3m0 0-1.2-1.2m1.2 1.2 1.2-1.2" />
    </MossFrame>
  ),
  'file-image': (p) => (
    <MossFrame {...p}>
      <rect
        x="2.5"
        y="2.8"
        width="11"
        height="10.4"
        rx="1.8"
        fill="currentColor"
        fillOpacity={0.09}
      />
      <circle cx="5.7" cy="6" r="1" fill="var(--accent-alt)" stroke="none" />
      <path d="m3.5 11.5 3-3 2 1.9 1.8-1.7 2.2 2.8" />
    </MossFrame>
  ),
  'file-new': (p) => (
    <MossFrame {...p}>
      <path
        d="M3.4 3.2a.8.8 0 0 1 .8-.8h5l3.2 3.2v7a.8.8 0 0 1-.8.8H4.2a.8.8 0 0 1-.8-.8V3.2Z"
        fill="currentColor"
        fillOpacity={0.09}
      />
      <path d="M7.9 6.6v4.2M5.8 8.7h4.2" stroke="var(--accent)" />
    </MossFrame>
  ),
  'folder-new': (p) => (
    <MossFrame {...p}>
      <path
        d="M2.2 4.8A1.6 1.6 0 0 1 3.8 3.2h2.5l1.3 1.4h4.6a1.6 1.6 0 0 1 1.6 1.6v5a1.6 1.6 0 0 1-1.6 1.6H3.8a1.6 1.6 0 0 1-1.6-1.6V4.8Z"
        fill="currentColor"
        fillOpacity={0.11}
      />
      <path d="M8 6.8v3.8M6.1 8.7h3.8" stroke="var(--accent)" />
    </MossFrame>
  ),
  trash: (p) => (
    <MossFrame {...p}>
      <path
        d="M3.2 4.5h9.6M6 4.5V2.9h4v1.6M4.5 4.5l.6 8.4h5.8l.6-8.4"
        fill="currentColor"
        fillOpacity={0.08}
      />
      <path d="M6.8 6.8v4.2M9.2 6.8v4.2" />
    </MossFrame>
  ),
  'reveal-os': (p) => (
    <MossFrame {...p}>
      <path d="M9.4 2.8h3.8v3.8M13.2 2.8 7.6 8.4" stroke="var(--accent-alt)" />
      <path d="M12.6 9.2v3a1 1 0 0 1-1 1H3.8a1 1 0 0 1-1-1V4.6a1 1 0 0 1 1-1h3" />
    </MossFrame>
  ),
  'view-code': (p) => (
    <MossFrame {...p}>
      <path d="M5.5 4.3 2.2 8l3.3 3.7M10.5 4.3 13.8 8l-3.3 3.7" />
      <circle cx="8" cy="8" r="1.2" fill="var(--accent)" stroke="none" />
    </MossFrame>
  ),
  'view-diff': (p) => (
    <MossFrame {...p}>
      <rect
        x="2.2"
        y="3"
        width="11.6"
        height="10"
        rx="1.8"
        fill="currentColor"
        fillOpacity={0.08}
      />
      <path d="M4.9 6.2h2.6M6.2 4.9v2.6" stroke="var(--accent)" />
      <path d="M8.7 9.8h2.6" stroke="var(--accent-alt)" />
    </MossFrame>
  ),
  discard: (p) => (
    <MossFrame {...p}>
      <path d="M4.2 5.5h5.6a2.4 2.4 0 0 1 0 4.8H5.6" />
      <path d="M6.1 3.5 3.8 5.5l2.3 2" stroke="var(--accent-alt)" />
    </MossFrame>
  ),
  'send-to-terminal': (p) => (
    <MossFrame {...p}>
      <rect
        x="2.2"
        y="3.4"
        width="11.6"
        height="9.2"
        rx="1.8"
        fill="currentColor"
        fillOpacity={0.08}
      />
      <path d="M4.8 8h5.8M8.4 5.7 10.8 8l-2.4 2.3" stroke="var(--accent)" />
    </MossFrame>
  ),
  save: (p) => (
    <MossFrame {...p}>
      <path
        d="M3 3.2a.8.8 0 0 1 .8-.8h6.6l2.6 2.6v7.6a.8.8 0 0 1-.8.8H3.8a.8.8 0 0 1-.8-.8V3.2Z"
        fill="currentColor"
        fillOpacity={0.09}
      />
      <path d="M5.4 2.6v3.1h4.4V2.6" stroke="var(--accent)" />
      <path d="M5.2 13.4v-4h5.6v4" />
    </MossFrame>
  ),
  'copy-path': (p) => (
    <MossFrame {...p}>
      <rect
        x="5.4"
        y="4.8"
        width="7.6"
        height="8.4"
        rx="1.4"
        fill="currentColor"
        fillOpacity={0.09}
      />
      <path d="M3.2 10.6V3.8a1 1 0 0 1 1-1h5.8" stroke="var(--accent)" />
    </MossFrame>
  ),
  pin: (p) => (
    <MossFrame {...p}>
      <path
        d="m9.5 2.6 3.9 3.9-1.7 1.7-2.4-.5-2.5 2.5.6 2L6 13.5 3.5 11l1.3-1.3 2 .6 2.5-2.5-.5-2.4 1.7-1.8Z"
        fill="var(--accent-alt)"
        fillOpacity={0.18}
      />
      <path d="M4.2 11.8 2.2 13.8" />
    </MossFrame>
  ),
  'detach-window': (p) => (
    <MossFrame {...p}>
      <rect
        x="2.2"
        y="5.2"
        width="8.6"
        height="8"
        rx="1.4"
        fill="currentColor"
        fillOpacity={0.09}
      />
      <path d="M8.6 2.6h4.8v4.8M13.4 2.6 8 8" stroke="var(--accent)" />
    </MossFrame>
  ),
  'dock-left': (p) => (
    <MossFrame {...p}>
      <rect x="2.2" y="3" width="11.6" height="10" rx="1.5" />
      <rect x="3.1" y="3.9" width="3.8" height="8.2" rx="0.8" fill="var(--accent)" stroke="none" />
    </MossFrame>
  ),
  'dock-right': (p) => (
    <MossFrame {...p}>
      <rect x="2.2" y="3" width="11.6" height="10" rx="1.5" />
      <rect x="9.1" y="3.9" width="3.8" height="8.2" rx="0.8" fill="var(--accent)" stroke="none" />
    </MossFrame>
  ),
  'dock-bottom': (p) => (
    <MossFrame {...p}>
      <rect x="2.2" y="3" width="11.6" height="10" rx="1.5" />
      <rect x="3.1" y="8.5" width="9.8" height="3.6" rx="0.8" fill="var(--accent)" stroke="none" />
    </MossFrame>
  ),
  'dock-float': (p) => (
    <MossFrame {...p}>
      <rect x="2.2" y="3" width="11.6" height="10" rx="1.5" strokeOpacity={0.55} />
      <rect
        x="4.6"
        y="4.9"
        width="6.8"
        height="6.2"
        rx="1.2"
        fill="var(--accent-alt)"
        fillOpacity={0.3}
      />
    </MossFrame>
  ),
} satisfies Record<string, SvgIconComponent>;
