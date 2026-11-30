import { CeramicFrame } from '../../frames';
import type { SvgIconComponent } from '../../types';

export const workspaceActionIcons = {
  'pin-default': (p) => (
    <CeramicFrame {...p}>
      <path
        d="M5.4 2.8h5.2l-.7 3.5 1.8 1.8H4.3l1.8-1.8-.7-3.5Z"
        fill="var(--accent)"
        fillOpacity={0.14}
      />
      <path d="M8 8.1v5.1" />
    </CeramicFrame>
  ),
  'chevron-right': (p) => (
    <CeramicFrame {...p}>
      <path d="m5.8 3.8 4.4 4.2-4.4 4.2" />
    </CeramicFrame>
  ),
  'chevron-down': (p) => (
    <CeramicFrame {...p}>
      <path d="m3.8 5.8 4.2 4.4 4.2-4.4" />
    </CeramicFrame>
  ),
  'scroll-bottom': (p) => (
    <CeramicFrame {...p}>
      <path d="M8 2.8v7.6M4.7 7.4 8 10.7l3.3-3.3" />
      <path d="M3.8 13h8.4" stroke="var(--accent-alt)" />
    </CeramicFrame>
  ),
  'split-horizontal': (p) => (
    <CeramicFrame {...p}>
      <rect
        x="2.2"
        y="3"
        width="11.6"
        height="10"
        rx="1.6"
        fill="currentColor"
        fillOpacity={0.06}
      />
      <path d="M8 3v10" stroke="var(--accent)" />
    </CeramicFrame>
  ),
  'split-vertical': (p) => (
    <CeramicFrame {...p}>
      <rect
        x="2.2"
        y="3"
        width="11.6"
        height="10"
        rx="1.6"
        fill="currentColor"
        fillOpacity={0.06}
      />
      <path d="M2.2 8h11.6" stroke="var(--accent)" />
    </CeramicFrame>
  ),
  broadcast: (p) => (
    <CeramicFrame {...p}>
      <circle cx="8" cy="8.2" r="1.5" fill="var(--accent-alt)" stroke="none" />
      <path d="M5.2 10.8a3.8 3.8 0 0 1 0-5.2M10.8 5.6a3.8 3.8 0 0 1 0 5.2" stroke="var(--accent)" />
      <path d="M3.3 12.4a6.4 6.4 0 0 1 0-8.4M12.7 4a6.4 6.4 0 0 1 0 8.4" />
    </CeramicFrame>
  ),
  'command-palette': (p) => (
    <CeramicFrame {...p}>
      <rect
        x="2.2"
        y="3"
        width="11.6"
        height="10"
        rx="1.6"
        fill="currentColor"
        fillOpacity={0.06}
      />
      <path d="m4.8 6.2 2.2 1.8-2.2 1.8" stroke="var(--accent)" />
      <path d="M8.2 9.8h3" stroke="var(--accent-alt)" />
    </CeramicFrame>
  ),
  'resume-session': (p) => (
    <CeramicFrame {...p}>
      <path d="M3.2 7.5A4.8 4.8 0 1 1 5.1 11.8" />
      <path d="M2.8 4.5v3.2H6" stroke="var(--accent)" />
      <path d="M8 5.6v2.7l1.9 1.1" stroke="var(--accent-alt)" />
    </CeramicFrame>
  ),
  snippet: (p) => (
    <CeramicFrame {...p}>
      <path d="M5.4 4.4 2.3 8l3.1 3.6M10.6 4.4 13.7 8l-3.1 3.6" />
      <path d="M8.8 3.4 7.2 12.6" stroke="var(--accent-alt)" />
    </CeramicFrame>
  ),
  eye: (p) => (
    <CeramicFrame {...p}>
      <path
        d="M1.8 8C3.2 5.2 5.4 4 8 4s4.8 1.2 6.2 4c-1.4 2.8-3.6 4-6.2 4S3.2 10.8 1.8 8Z"
        fill="currentColor"
        fillOpacity={0.06}
      />
      <circle cx="8" cy="8" r="1.8" fill="var(--accent)" fillOpacity={0.25} />
    </CeramicFrame>
  ),
  'eye-off': (p) => (
    <CeramicFrame {...p}>
      <path d="M2 8c1.3-2.6 3.5-3.8 6-3.8S12.7 5.4 14 8" />
      <path d="M3.4 10.2C4.6 11.4 6.2 12 8 12s3.4-.6 4.6-1.8" strokeOpacity={0.7} />
      <path d="M2.6 2.6 13.4 13.4" stroke="var(--accent-alt)" />
    </CeramicFrame>
  ),
  'pane-zoom': (p) => (
    <CeramicFrame {...p}>
      <path d="M9.5 3H13v3.5M6.5 13H3V9.5" stroke="var(--accent)" />
      <path d="M13 3 9.2 6.8M3 13l3.8-3.8" />
    </CeramicFrame>
  ),
  'pane-unzoom': (p) => (
    <CeramicFrame {...p}>
      <path d="M6.8 3.3v3.5H3.3M9.2 12.7V9.2h3.5" stroke="var(--accent)" />
      <path d="M2.6 2.6 6.8 6.8M13.4 13.4 9.2 9.2" />
    </CeramicFrame>
  ),
  'remote-server': (p) => (
    <CeramicFrame {...p}>
      <rect x="2.5" y="2.8" width="11" height="4.2" rx="1" fill="currentColor" fillOpacity={0.07} />
      <rect x="2.5" y="9" width="11" height="4.2" rx="1" fill="currentColor" fillOpacity={0.05} />
      <circle cx="4.8" cy="4.9" r="0.8" fill="var(--accent)" stroke="none" />
      <circle cx="4.8" cy="11.1" r="0.8" fill="var(--accent-alt)" stroke="none" />
      <path d="M7.4 4.9h4.2M7.4 11.1h4.2" />
    </CeramicFrame>
  ),
  'docker-container': (p) => (
    <CeramicFrame {...p}>
      <path d="M2.3 8.2h11.4l-1.2 4.4H3.5L2.3 8.2Z" fill="currentColor" fillOpacity={0.07} />
      <rect x="4" y="5.4" width="2" height="2" rx="0.4" />
      <rect x="6.8" y="5.4" width="2" height="2" rx="0.4" />
      <rect x="9.6" y="5.4" width="2" height="2" rx="0.4" />
      <rect x="6.8" y="3" width="2" height="2" rx="0.4" stroke="var(--accent)" />
    </CeramicFrame>
  ),
  'tunnel-link': (p) => (
    <CeramicFrame {...p}>
      <path d="M6.5 10.2 4.8 11.9a1.6 1.6 0 0 1-2.3-2.3l1.7-1.7" />
      <path d="M9.5 5.8 11.2 4.1a1.6 1.6 0 0 1 2.3 2.3l-1.7 1.7" />
      <path d="m5.8 10.2 4.4-4.4" stroke="var(--accent-alt)" />
    </CeramicFrame>
  ),
  database: (p) => (
    <CeramicFrame {...p}>
      <ellipse cx="8" cy="4.2" rx="5" ry="1.7" fill="var(--accent)" fillOpacity={0.12} />
      <path d="M3 4.2v7.6c0 .94 2.24 1.7 5 1.7s5-.76 5-1.7V4.2" />
      <path d="M3 8c0 .94 2.24 1.7 5 1.7S13 8.94 13 8" />
    </CeramicFrame>
  ),
  'db-table': (p) => (
    <CeramicFrame {...p}>
      <rect x="2.4" y="2.8" width="11.2" height="10.4" rx="1.4" />
      <path d="M2.4 6.2h11.2" stroke="var(--accent)" />
      <path d="M6.4 6.2v7" />
    </CeramicFrame>
  ),
  'db-console': (p) => (
    <CeramicFrame {...p}>
      <rect x="2.4" y="2.8" width="11.2" height="10.4" rx="1.4" />
      <path d="m4.7 6.3 2.3 1.8-2.3 1.8" stroke="var(--accent)" />
      <path d="M8.4 10h2.8" stroke="var(--accent-alt)" />
    </CeramicFrame>
  ),
  'db-er': (p) => (
    <CeramicFrame {...p}>
      <rect x="2.4" y="3" width="4.4" height="3.6" rx="0.8" />
      <rect x="9.2" y="9.4" width="4.4" height="3.6" rx="0.8" stroke="var(--accent)" />
      <path d="M6.8 4.8H8v6.4h1.2" stroke="var(--accent-alt)" />
    </CeramicFrame>
  ),
  'db-key': (p) => (
    <CeramicFrame {...p}>
      <circle cx="5.4" cy="8" r="2.4" fill="var(--accent)" fillOpacity={0.14} />
      <path d="M7.8 8h5.6M11.4 8v2.2M13.2 8v1.6" stroke="var(--accent-alt)" />
    </CeramicFrame>
  ),
  'settings-advanced': (p) => (
    <CeramicFrame {...p}>
      <path d="M2 4.5h2.3m3.5 0H14M2 11.5h6.3m3.5 0H14" />
      <circle cx="6" cy="4.5" r="1.7" />
      <circle cx="10" cy="11.5" r="1.7" stroke="var(--accent)" />
    </CeramicFrame>
  ),
  'peer-link': (p) => (
    <CeramicFrame {...p}>
      <path d="M11.3 4.4V3.3a.9.9 0 0 0-.9-.9h-8a.9.9 0 0 0-.9.9v5.3a.9.9 0 0 0 .9.9h3.4m-1.2.2v2H3" />
      <rect x="7.6" y="6.5" width="6.6" height="5" rx=".7" stroke="var(--accent)" />
      <path d="M6.7 13.4h8.4" stroke="var(--accent)" />
    </CeramicFrame>
  ),
  'peer-beam': (p) => (
    <CeramicFrame {...p}>
      <path d="M2.4 8.2 13.4 3l-4.2 10.4-2.1-4.1-4.7-1.1Z" />
      <path d="m7.1 9.3 6.3-6.3" stroke="var(--accent)" />
    </CeramicFrame>
  ),
  'peer-shield': (p) => (
    <CeramicFrame {...p}>
      <path d="M8 2.3 13 4.2v3.7c0 3-2.1 5-5 5.9-2.9-.9-5-2.9-5-5.9V4.2L8 2.3Z" />
      <path d="m5.8 8 1.5 1.5 3-3" stroke="var(--accent)" />
    </CeramicFrame>
  ),
  'peer-kvm': (p) => (
    <CeramicFrame {...p}>
      <rect x="2" y="3.2" width="5" height="6.4" rx="1" />
      <rect x="9" y="3.2" width="5" height="6.4" rx="1" stroke="var(--accent)" />
      <path d="M5.6 6.4h4.8M8.8 5l1.6 1.4-1.6 1.4M3.5 12.6h9" stroke="var(--accent-alt)" />
    </CeramicFrame>
  ),
} satisfies Record<string, SvgIconComponent>;
