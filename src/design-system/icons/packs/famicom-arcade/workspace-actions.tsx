import { ArcadeFrame } from '../../frames';
import type { SvgIconComponent } from '../../types';

export const workspaceActionIcons = {
  'pin-default': (p) => (
    <ArcadeFrame {...p}>
      <path d="M5 2.5h6l-1 4 2 2H4l2-2-1-4z" fill="var(--accent-alt)" fillOpacity={0.32} />
      <path d="M8 8.5v5" />
    </ArcadeFrame>
  ),
  'chevron-right': (p) => (
    <ArcadeFrame {...p}>
      <path d="M6 3.5 10.5 8 6 12.5" />
    </ArcadeFrame>
  ),
  'chevron-down': (p) => (
    <ArcadeFrame {...p}>
      <path d="M3.5 6 8 10.5 12.5 6" />
    </ArcadeFrame>
  ),
  'scroll-bottom': (p) => (
    <ArcadeFrame {...p}>
      <path d="M8 2.5v8M4.5 7.5 8 11l3.5-3.5" />
      <path d="M3.5 13.5h9" stroke="var(--accent)" />
    </ArcadeFrame>
  ),
  'split-horizontal': (p) => (
    <ArcadeFrame {...p}>
      <path d="M2 3h12v10H2z" fill="currentColor" fillOpacity={0.08} />
      <path d="M8 3v10" stroke="var(--accent-alt)" />
    </ArcadeFrame>
  ),
  'split-vertical': (p) => (
    <ArcadeFrame {...p}>
      <path d="M2 3h12v10H2z" fill="currentColor" fillOpacity={0.08} />
      <path d="M2 8h12" stroke="var(--accent-alt)" />
    </ArcadeFrame>
  ),
  broadcast: (p) => (
    <ArcadeFrame {...p}>
      <rect x="6.5" y="7" width="3" height="3" fill="var(--accent)" stroke="none" />
      <path d="M4.5 11.5v-6M11.5 5.5v6M2.5 13V4M13.5 4v9" />
    </ArcadeFrame>
  ),
  'command-palette': (p) => (
    <ArcadeFrame {...p}>
      <path d="M2 3h12v10H2z" fill="currentColor" fillOpacity={0.1} />
      <path d="M4.8 6 7.5 8 4.8 10" />
      <path d="M8.5 10h3" stroke="var(--accent-alt)" />
    </ArcadeFrame>
  ),
  'resume-session': (p) => (
    <ArcadeFrame {...p}>
      <path d="M3.5 5.5V3h9v10h-9v-2.5" />
      <path d="M3.5 5.5H6M3.5 5.5 2 4M7.5 5.8v3l2 1.2" stroke="var(--accent-alt)" />
    </ArcadeFrame>
  ),
  snippet: (p) => (
    <ArcadeFrame {...p}>
      <path d="M5 4 2 8l3 4M11 4l3 4-3 4" />
      <path d="M9 3.5 7 12.5" stroke="var(--accent)" />
    </ArcadeFrame>
  ),
  eye: (p) => (
    <ArcadeFrame {...p}>
      <path d="M1.8 8 4.5 4.2h7L14.2 8l-2.7 3.8h-7L1.8 8Z" fill="currentColor" fillOpacity={0.08} />
      <rect x="6.6" y="6.6" width="2.8" height="2.8" fill="var(--accent-alt)" stroke="none" />
    </ArcadeFrame>
  ),
  'eye-off': (p) => (
    <ArcadeFrame {...p}>
      <path d="M2 8 4.5 4.5h7L14 8" />
      <path d="M4.5 11.5h7" />
      <path d="M2.5 2.5 13.5 13.5" stroke="var(--accent)" />
    </ArcadeFrame>
  ),
  'pane-zoom': (p) => (
    <ArcadeFrame {...p}>
      <path d="M9.5 2.8h3.7v3.7M6.5 13.2H2.8V9.5" stroke="var(--accent)" />
      <path d="M13.2 2.8 9.2 6.8M2.8 13.2l4-4" />
    </ArcadeFrame>
  ),
  'pane-unzoom': (p) => (
    <ArcadeFrame {...p}>
      <path d="M6.8 3.2v3.6H3.2M9.2 12.8V9.2h3.6" stroke="var(--accent-alt)" />
      <path d="M2.6 2.6 6.8 6.8M13.4 13.4 9.2 9.2" />
    </ArcadeFrame>
  ),
  'remote-server': (p) => (
    <ArcadeFrame {...p}>
      <path d="M2.5 3h11v4h-11z" fill="currentColor" fillOpacity={0.12} />
      <path d="M2.5 9h11v4h-11z" fill="currentColor" fillOpacity={0.12} />
      <rect x="4" y="4.3" width="1.6" height="1.4" fill="var(--accent)" stroke="none" />
      <rect x="4" y="10.3" width="1.6" height="1.4" fill="var(--accent-alt)" stroke="none" />
      <path d="M7.5 5h4M7.5 11h4" />
    </ArcadeFrame>
  ),
  'docker-container': (p) => (
    <ArcadeFrame {...p}>
      <path d="M2.2 8.2h11.6v2.6L12 13H4l-1.8-2.2V8.2Z" fill="currentColor" fillOpacity={0.12} />
      <rect x="4" y="5.4" width="2" height="2" />
      <rect x="6.8" y="5.4" width="2" height="2" stroke="var(--accent-alt)" />
      <rect x="9.6" y="5.4" width="2" height="2" />
      <rect x="6.8" y="2.8" width="2" height="2" stroke="var(--accent)" />
    </ArcadeFrame>
  ),
  'tunnel-link': (p) => (
    <ArcadeFrame {...p}>
      <path d="M6.4 10.4 4.8 12H2.5V9.7L4.8 7.4h2.1" />
      <path d="M9.6 5.6 11.2 4h2.3v2.3l-2.3 2.3H9.1" stroke="var(--accent-alt)" />
      <path d="m5.8 10.2 4.4-4.4" stroke="var(--accent)" />
    </ArcadeFrame>
  ),
  database: (p) => (
    <ArcadeFrame {...p}>
      <path d="M2.8 3.2h10.4v2.6H2.8z" fill="currentColor" fillOpacity={0.18} />
      <path d="M2.8 5.8v6.8L4.2 13.6h7.6l1.4-1V5.8" />
      <path d="M2.8 9.2h10.4" stroke="var(--accent-alt)" />
    </ArcadeFrame>
  ),
  'db-table': (p) => (
    <ArcadeFrame {...p}>
      <path d="M2.4 2.8h11.2v10.4H2.4z" />
      <path d="M2.4 6h11.2" stroke="var(--accent-alt)" />
      <path d="M6.4 6v7.2" />
    </ArcadeFrame>
  ),
  'db-console': (p) => (
    <ArcadeFrame {...p}>
      <path d="M2.4 2.8h11.2v10.4H2.4z" />
      <path d="m4.8 6.4 2 1.8-2 1.8" stroke="var(--accent)" />
      <path d="M8.4 10h2.8" stroke="var(--accent-alt)" />
    </ArcadeFrame>
  ),
  'db-er': (p) => (
    <ArcadeFrame {...p}>
      <path d="M2.4 3h4.4v3.6H2.4z" />
      <path d="M9.2 9.4h4.4V13H9.2z" stroke="var(--accent-alt)" />
      <path d="M6.8 4.8H8v6.4h1.2" stroke="var(--accent)" />
    </ArcadeFrame>
  ),
  'db-key': (p) => (
    <ArcadeFrame {...p}>
      <path d="M2.8 6h4v4h-4z" stroke="var(--accent)" />
      <path d="M6.8 8h6.6M11.4 8v2.2M13.2 8v1.6" stroke="var(--accent-alt)" />
    </ArcadeFrame>
  ),
  'settings-advanced': (p) => (
    <ArcadeFrame {...p}>
      <path d="M2 4.5h2.3m3.5 0H14M2 11.5h6.3m3.5 0H14" />
      <rect x="4.5" y="3.0" width="3" height="3" />
      <rect x="8.5" y="10.0" width="3" height="3" stroke="var(--accent-alt)" />
    </ArcadeFrame>
  ),
  'peer-link': (p) => (
    <ArcadeFrame {...p}>
      <path d="M11.3 4.4V2.5H1.6v7H5.8m-1.4 0v2.3H3" />
      <rect x="7.6" y="6.5" width="6.6" height="5" stroke="var(--accent-alt)" />
      <path d="M6.7 13.4h8.4" stroke="var(--accent-alt)" />
    </ArcadeFrame>
  ),
  'peer-beam': (p) => (
    <ArcadeFrame {...p}>
      <path d="M2.4 8.2 13.4 3l-4.2 10.4-2.1-4.1-4.7-1.1Z" stroke="var(--accent)" />
      <path d="m7.1 9.3 6.3-6.3" stroke="var(--accent-alt)" />
    </ArcadeFrame>
  ),
  'peer-shield': (p) => (
    <ArcadeFrame {...p}>
      <path d="M8 2.3 13 4.2v3.7c0 3-2.1 5-5 5.9-2.9-.9-5-2.9-5-5.9V4.2L8 2.3Z" />
      <path d="m5.8 8 1.5 1.5 3-3" stroke="var(--accent)" />
    </ArcadeFrame>
  ),
  'peer-kvm': (p) => (
    <ArcadeFrame {...p}>
      <path d="M2 3.2h5v6.4H2z" />
      <path d="M9 3.2h5v6.4H9z" stroke="var(--accent)" />
      <path d="M5.6 6.4h4.8M8.8 5l1.6 1.4-1.6 1.4M3.5 12.6h9" stroke="var(--accent-alt)" />
    </ArcadeFrame>
  ),
} satisfies Record<string, SvgIconComponent>;
