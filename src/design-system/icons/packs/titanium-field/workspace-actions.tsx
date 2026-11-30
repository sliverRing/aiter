import { FieldFrame } from '../../frames';
import type { SvgIconComponent } from '../../types';

export const workspaceActionIcons = {
  'pin-default': (p) => (
    <FieldFrame {...p}>
      <path
        d="M5.4 2.8h5.2l-.7 3.5 1.8 1.8H4.3l1.8-1.8-.7-3.5Z"
        fill="var(--accent)"
        fillOpacity={0.18}
      />
      <path d="M8 8.1v5.1" />
    </FieldFrame>
  ),
  'chevron-right': (p) => (
    <FieldFrame {...p}>
      <path d="m5.8 3.8 4.4 4.2-4.4 4.2" />
    </FieldFrame>
  ),
  'chevron-down': (p) => (
    <FieldFrame {...p}>
      <path d="m3.8 5.8 4.2 4.4 4.2-4.4" />
    </FieldFrame>
  ),
  'scroll-bottom': (p) => (
    <FieldFrame {...p}>
      <path d="M8 2.8v7.6M4.7 7.4 8 10.7l3.3-3.3" />
      <path d="M3.8 13h8.4" stroke="var(--accent)" />
    </FieldFrame>
  ),
  'split-horizontal': (p) => (
    <FieldFrame {...p}>
      <path
        d="M2.2 3.8 3 3h10l.8.8v8.4l-.8.8H3l-.8-.8V3.8Z"
        fill="currentColor"
        fillOpacity={0.08}
      />
      <path d="M8 3v10" stroke="var(--accent-alt)" />
    </FieldFrame>
  ),
  'split-vertical': (p) => (
    <FieldFrame {...p}>
      <path
        d="M2.2 3.8 3 3h10l.8.8v8.4l-.8.8H3l-.8-.8V3.8Z"
        fill="currentColor"
        fillOpacity={0.08}
      />
      <path d="M2.2 8h11.6" stroke="var(--accent-alt)" />
    </FieldFrame>
  ),
  broadcast: (p) => (
    <FieldFrame {...p}>
      <circle cx="8" cy="8.4" r="1.5" fill="var(--accent)" stroke="none" />
      <path d="M5.1 10.9V5.9M10.9 5.9v5" stroke="var(--accent-alt)" />
      <path d="M3.1 12.6V4.2M12.9 4.2v8.4" />
    </FieldFrame>
  ),
  'command-palette': (p) => (
    <FieldFrame {...p}>
      <path
        d="M2.2 3.8 3 3h10l.8.8v8.4l-.8.8H3l-.8-.8V3.8Z"
        fill="currentColor"
        fillOpacity={0.09}
      />
      <path d="m4.8 6.2 2.2 1.8-2.2 1.8" stroke="var(--accent)" />
      <path d="M8.2 9.8h3" stroke="var(--accent-alt)" />
    </FieldFrame>
  ),
  'resume-session': (p) => (
    <FieldFrame {...p}>
      <path d="M3.2 7.5A4.8 4.8 0 1 1 5.1 11.8" />
      <path d="M2.8 4.5v3.2H6" stroke="var(--accent)" />
      <path d="M8 5.6v2.7l1.9 1.1" stroke="var(--accent-alt)" />
    </FieldFrame>
  ),
  snippet: (p) => (
    <FieldFrame {...p}>
      <path d="M5.4 4.4 2.3 8l3.1 3.6M10.6 4.4 13.7 8l-3.1 3.6" />
      <path d="M8.8 3.4 7.2 12.6" stroke="var(--accent)" />
    </FieldFrame>
  ),
  eye: (p) => (
    <FieldFrame {...p}>
      <path
        d="M1.8 8 5.2 4.2h5.6L14.2 8l-3.4 3.8H5.2L1.8 8Z"
        fill="currentColor"
        fillOpacity={0.08}
      />
      <circle cx="8" cy="8" r="1.8" fill="var(--accent-alt)" fillOpacity={0.35} />
    </FieldFrame>
  ),
  'eye-off': (p) => (
    <FieldFrame {...p}>
      <path d="M2 8 5.2 4.4h5.6L14 8" />
      <path d="M3.4 10.1 5.2 11.8h5.6l1.8-1.7" strokeOpacity={0.7} />
      <path d="M2.6 2.6 13.4 13.4" stroke="var(--accent)" />
    </FieldFrame>
  ),
  'pane-zoom': (p) => (
    <FieldFrame {...p}>
      <path d="M9.5 3H13v3.5M6.5 13H3V9.5" stroke="var(--accent-alt)" />
      <path d="M13 3 9.2 6.8M3 13l3.8-3.8" />
    </FieldFrame>
  ),
  'pane-unzoom': (p) => (
    <FieldFrame {...p}>
      <path d="M6.8 3.3v3.5H3.3M9.2 12.7V9.2h3.5" stroke="var(--accent-alt)" />
      <path d="M2.6 2.6 6.8 6.8M13.4 13.4 9.2 9.2" />
    </FieldFrame>
  ),
  'remote-server': (p) => (
    <FieldFrame {...p}>
      <rect x="2.5" y="2.8" width="11" height="4.2" fill="currentColor" fillOpacity={0.11} />
      <rect x="2.5" y="9" width="11" height="4.2" fill="currentColor" fillOpacity={0.08} />
      <rect x="4.1" y="4.2" width="1.4" height="1.4" fill="var(--accent)" stroke="none" />
      <rect x="4.1" y="10.4" width="1.4" height="1.4" fill="var(--accent-alt)" stroke="none" />
      <path d="M7.4 4.9h4.2M7.4 11.1h4.2" />
    </FieldFrame>
  ),
  'docker-container': (p) => (
    <FieldFrame {...p}>
      <path d="M2.3 8.2h11.4l-1.3 4.4H3.6L2.3 8.2Z" fill="currentColor" fillOpacity={0.11} />
      <rect x="4" y="5.4" width="2" height="2" />
      <rect x="6.8" y="5.4" width="2" height="2" />
      <rect x="9.6" y="5.4" width="2" height="2" />
      <rect x="6.8" y="3" width="2" height="2" stroke="var(--accent-alt)" />
    </FieldFrame>
  ),
  'tunnel-link': (p) => (
    <FieldFrame {...p}>
      <path d="M6.5 10.2 4.8 11.9H2.5V9.6l2-2h2.2" />
      <path d="M9.5 5.8 11.2 4.1h2.3v2.3l-2 2H9.3" />
      <path d="m5.8 10.2 4.4-4.4" stroke="var(--accent)" />
    </FieldFrame>
  ),
  database: (p) => (
    <FieldFrame {...p}>
      <polygon
        points="4.2,2.6 11.8,2.6 13.2,4.2 11.8,5.8 4.2,5.8 2.8,4.2"
        fill="var(--accent-alt)"
        fillOpacity={0.16}
      />
      <path d="M2.8 4.2v7.6l1.4 1.6h7.6l1.4-1.6V4.2" />
      <path d="M2.8 8l1.4 1.5h7.6L13.2 8" />
    </FieldFrame>
  ),
  'db-table': (p) => (
    <FieldFrame {...p}>
      <rect x="2.4" y="2.8" width="11.2" height="10.4" />
      <path d="M2.4 6.2h11.2" stroke="var(--accent-alt)" />
      <path d="M6.4 6.2v7" />
    </FieldFrame>
  ),
  'db-console': (p) => (
    <FieldFrame {...p}>
      <rect x="2.4" y="2.8" width="11.2" height="10.4" />
      <path d="m4.7 6.3 2.3 1.8-2.3 1.8" stroke="var(--accent)" />
      <path d="M8.4 10h2.8" stroke="var(--accent-alt)" />
    </FieldFrame>
  ),
  'db-er': (p) => (
    <FieldFrame {...p}>
      <rect x="2.4" y="3" width="4.4" height="3.6" />
      <rect x="9.2" y="9.4" width="4.4" height="3.6" stroke="var(--accent-alt)" />
      <path d="M6.8 4.8H8v6.4h1.2" stroke="var(--accent)" />
    </FieldFrame>
  ),
  'db-key': (p) => (
    <FieldFrame {...p}>
      <polygon
        points="4,5.6 6.8,5.6 8,6.8 8,9.2 6.8,10.4 4,10.4 2.8,9.2 2.8,6.8"
        fill="var(--accent-alt)"
        fillOpacity={0.18}
      />
      <path d="M8 8h5.6M11.5 8v2.2M13.3 8v1.6" stroke="var(--accent)" />
    </FieldFrame>
  ),
  'settings-advanced': (p) => (
    <FieldFrame {...p}>
      <path d="M2 4.5h2.3m3.5 0H14M2 11.5h6.3m3.5 0H14" />
      <rect x="4.5" y="3.0" width="3" height="3" />
      <rect x="8.5" y="10.0" width="3" height="3" stroke="var(--accent-alt)" />
    </FieldFrame>
  ),
  'peer-link': (p) => (
    <FieldFrame {...p}>
      <path d="M11.3 4.4V2.5H1.6v7H5.8m-1.4 0v2.3H3" />
      <rect x="7.6" y="6.5" width="6.6" height="5" stroke="var(--accent-alt)" />
      <path d="M6.7 13.4h8.4" stroke="var(--accent-alt)" />
    </FieldFrame>
  ),
  'peer-beam': (p) => (
    <FieldFrame {...p}>
      <path d="M2.4 8.2 13.4 3l-4.2 10.4-2.1-4.1-4.7-1.1Z" />
      <path d="m7.1 9.3 6.3-6.3" stroke="var(--accent)" />
    </FieldFrame>
  ),
  'peer-shield': (p) => (
    <FieldFrame {...p}>
      <path d="M8 2.3 13 4.2v3.7c0 3-2.1 5-5 5.9-2.9-.9-5-2.9-5-5.9V4.2L8 2.3Z" />
      <path d="m5.8 8 1.5 1.5 3-3" stroke="var(--accent)" />
    </FieldFrame>
  ),
  'peer-kvm': (p) => (
    <FieldFrame {...p}>
      <rect x="2" y="3.2" width="5" height="6.4" />
      <rect x="9" y="3.2" width="5" height="6.4" stroke="var(--accent-alt)" />
      <path d="M5.6 6.4h4.8M8.8 5l1.6 1.4-1.6 1.4M3.5 12.6h9" stroke="var(--accent)" />
    </FieldFrame>
  ),
} satisfies Record<string, SvgIconComponent>;
