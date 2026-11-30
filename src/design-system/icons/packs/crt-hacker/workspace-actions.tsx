import { CrtFrame } from '../../frames';
import type { SvgIconComponent } from '../../types';

export const workspaceActionIcons = {
  'pin-default': (p) => (
    <CrtFrame {...p}>
      <path
        d="M5.2 2.5h5.6l-.8 3.8 1.8 2H4.2l1.8-2-.8-3.8z"
        fill="var(--accent)"
        fillOpacity={0.18}
      />
      <path d="M8 8.3v5.2" />
    </CrtFrame>
  ),
  'chevron-right': (p) => (
    <CrtFrame {...p}>
      <path d="M5.8 3.5 10.3 8l-4.5 4.5" />
    </CrtFrame>
  ),
  'chevron-down': (p) => (
    <CrtFrame {...p}>
      <path d="M3.5 5.8 8 10.3l4.5-4.5" />
    </CrtFrame>
  ),
  'scroll-bottom': (p) => (
    <CrtFrame {...p}>
      <path d="M8 2.5v8M4.8 7.5 8 10.7l3.2-3.2M3.5 13.5h9" />
    </CrtFrame>
  ),
  'split-horizontal': (p) => (
    <CrtFrame {...p}>
      <rect x="2" y="3" width="12" height="10" fill="var(--accent)" fillOpacity={0.07} />
      <path d="M8 3v10" stroke="var(--accent-alt)" />
    </CrtFrame>
  ),
  'split-vertical': (p) => (
    <CrtFrame {...p}>
      <rect x="2" y="3" width="12" height="10" fill="var(--accent)" fillOpacity={0.07} />
      <path d="M2 8h12" stroke="var(--accent-alt)" />
    </CrtFrame>
  ),
  broadcast: (p) => (
    <CrtFrame {...p}>
      <rect x="6.8" y="7.2" width="2.4" height="2.4" fill="var(--accent-alt)" stroke="none" />
      <path d="M4.8 11.2V5.2M11.2 5.2v6M2.5 13V3.4M13.5 3.4V13" />
    </CrtFrame>
  ),
  'command-palette': (p) => (
    <CrtFrame {...p}>
      <rect x="2" y="3" width="12" height="10" fill="var(--accent)" fillOpacity={0.08} />
      <path d="M4.8 6 7.3 8 4.8 10" stroke="var(--accent-alt)" />
      <rect x="8.5" y="9" width="3" height="1.5" fill="var(--accent-alt)" stroke="none" />
    </CrtFrame>
  ),
  'resume-session': (p) => (
    <CrtFrame {...p}>
      <path d="M3.2 7.5V3h9.6v10H4.5" />
      <path d="M2.5 5 3.2 7.5 5.5 6" stroke="var(--accent-alt)" />
      <path d="M7.5 5.6v2.8l2 1.2" />
    </CrtFrame>
  ),
  snippet: (p) => (
    <CrtFrame {...p}>
      <path d="M5 4 2.2 8 5 12M11 4l2.8 4L11 12" />
      <path d="M8.8 3.5 7.2 12.5" stroke="var(--accent-alt)" />
    </CrtFrame>
  ),
  eye: (p) => (
    <CrtFrame {...p}>
      <path d="M2 8V5.5L4.5 4h7L14 5.5V8l-2.5 4h-7L2 8Z" fill="var(--accent)" fillOpacity={0.08} />
      <rect x="6.7" y="6.7" width="2.6" height="2.6" fill="var(--accent-alt)" stroke="none" />
    </CrtFrame>
  ),
  'eye-off': (p) => (
    <CrtFrame {...p}>
      <path d="M2 8V5.5L4.5 4h7L14 5.5V8" />
      <path d="M4.5 12h7" />
      <path d="M2.5 2.5 13.5 13.5" stroke="var(--accent-alt)" />
    </CrtFrame>
  ),
  'pane-zoom': (p) => (
    <CrtFrame {...p}>
      <path d="M9.5 2.8h3.7v3.7M6.5 13.2H2.8V9.5" stroke="var(--accent)" />
      <path d="M13 3 9 7M3 13l4-4" />
    </CrtFrame>
  ),
  'pane-unzoom': (p) => (
    <CrtFrame {...p}>
      <path d="M6.8 3.2v3.6H3.2M9.2 12.8V9.2h3.6" stroke="var(--accent-alt)" />
      <path d="M2.6 2.6 6.8 6.8M13.4 13.4 9.2 9.2" />
    </CrtFrame>
  ),
  'remote-server': (p) => (
    <CrtFrame {...p}>
      <rect x="2.4" y="2.6" width="11.2" height="4.4" fill="var(--accent)" fillOpacity={0.09} />
      <rect x="2.4" y="9" width="11.2" height="4.4" fill="var(--accent)" fillOpacity={0.09} />
      <rect x="4" y="4.2" width="1.5" height="1.2" fill="var(--accent-alt)" stroke="none" />
      <rect x="4" y="10.6" width="1.5" height="1.2" fill="var(--accent-alt)" stroke="none" />
      <path d="M7.5 4.8h4M7.5 11.2h4" />
    </CrtFrame>
  ),
  'docker-container': (p) => (
    <CrtFrame {...p}>
      <path d="M2.2 8.2h11.6V11l-2 2H4.2l-2-2V8.2Z" fill="var(--accent)" fillOpacity={0.09} />
      <rect x="4" y="5.4" width="2" height="2" />
      <rect x="6.8" y="5.4" width="2" height="2" stroke="var(--accent-alt)" />
      <rect x="9.6" y="5.4" width="2" height="2" />
      <rect x="6.8" y="2.8" width="2" height="2" />
    </CrtFrame>
  ),
  'tunnel-link': (p) => (
    <CrtFrame {...p}>
      <path d="M6.4 10.4 4.8 12H2.5V9.7L4.8 7.4h2.1" />
      <path d="M9.6 5.6 11.2 4h2.3v2.3l-2.3 2.3H9.1" />
      <path d="m5.8 10.2 4.4-4.4" stroke="var(--accent-alt)" />
    </CrtFrame>
  ),
  database: (p) => (
    <CrtFrame {...p}>
      <rect x="2.8" y="2.8" width="10.4" height="10.4" fill="var(--accent)" fillOpacity={0.08} />
      <path d="M2.8 6.2h10.4M2.8 9.6h10.4" stroke="var(--accent-alt)" />
    </CrtFrame>
  ),
  'db-table': (p) => (
    <CrtFrame {...p}>
      <rect x="2.4" y="2.8" width="11.2" height="10.4" />
      <path d="M2.4 6.2h11.2M6.4 6.2v7" stroke="var(--accent-alt)" />
    </CrtFrame>
  ),
  'db-console': (p) => (
    <CrtFrame {...p}>
      <rect x="2.4" y="2.8" width="11.2" height="10.4" />
      <path d="m4.8 6.4 2.2 1.8-2.2 1.8M8.4 10h2.8" stroke="var(--accent-alt)" />
    </CrtFrame>
  ),
  'db-er': (p) => (
    <CrtFrame {...p}>
      <rect x="2.4" y="3" width="4.4" height="3.6" />
      <rect x="9.2" y="9.4" width="4.4" height="3.6" />
      <path d="M6.8 4.8H8v6.4h1.2" stroke="var(--accent-alt)" />
    </CrtFrame>
  ),
  'db-key': (p) => (
    <CrtFrame {...p}>
      <rect x="2.8" y="5.8" width="4.4" height="4.4" />
      <path d="M7.2 8h6.2M11.6 8v2.2M13.2 8v1.6" stroke="var(--accent-alt)" />
    </CrtFrame>
  ),
  'settings-advanced': (p) => (
    <CrtFrame {...p}>
      <path d="M2 4.5h2.3m3.5 0H14M2 11.5h6.3m3.5 0H14" />
      <rect x="4.5" y="3.0" width="3" height="3" />
      <rect x="8.5" y="10.0" width="3" height="3" stroke="var(--accent-alt)" />
    </CrtFrame>
  ),
  'peer-link': (p) => (
    <CrtFrame {...p}>
      <path d="M11.3 4.4V2.5H1.6v7H5.8m-1.4 0v2.3H3" />
      <rect x="7.6" y="6.5" width="6.6" height="5" stroke="var(--accent-alt)" />
      <path d="M6.7 13.4h8.4" stroke="var(--accent-alt)" />
    </CrtFrame>
  ),
  'peer-beam': (p) => (
    <CrtFrame {...p}>
      <path d="M2.4 8.2 13.4 3l-4.2 10.4-2.1-4.1-4.7-1.1Z" />
      <path d="m7.1 9.3 6.3-6.3" stroke="var(--accent-alt)" />
    </CrtFrame>
  ),
  'peer-shield': (p) => (
    <CrtFrame {...p}>
      <path d="M8 2.3 13 4.2v3.7c0 3-2.1 5-5 5.9-2.9-.9-5-2.9-5-5.9V4.2L8 2.3Z" />
      <path d="m5.8 8 1.5 1.5 3-3" stroke="var(--accent-alt)" />
    </CrtFrame>
  ),
  'peer-kvm': (p) => (
    <CrtFrame {...p}>
      <rect x="2" y="3.2" width="5" height="6.4" />
      <rect x="9" y="3.2" width="5" height="6.4" />
      <path d="M5.6 6.4h4.8M8.8 5l1.6 1.4-1.6 1.4M3.5 12.6h9" stroke="var(--accent-alt)" />
    </CrtFrame>
  ),
} satisfies Record<string, SvgIconComponent>;
