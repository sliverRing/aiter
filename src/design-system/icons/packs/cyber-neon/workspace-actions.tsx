import { NeonFrame } from '../../frames';
import type { SvgIconComponent } from '../../types';

export const workspaceActionIcons = {
  'pin-default': (p) => (
    <NeonFrame {...p}>
      <path d="M5 2.5h6l-1 3.8 2 2H4l2-2-1-3.8z" fill="var(--accent-alt)" fillOpacity={0.22} />
      <path d="M8 8.3v5.2" stroke="var(--accent)" />
    </NeonFrame>
  ),
  'chevron-right': (p) => (
    <NeonFrame {...p}>
      <path d="m5.8 3.6 4.4 4.4-4.4 4.4" />
      <path d="M9.8 8h1.5" stroke="var(--accent-alt)" />
    </NeonFrame>
  ),
  'chevron-down': (p) => (
    <NeonFrame {...p}>
      <path d="m3.6 5.8 4.4 4.4 4.4-4.4" />
      <path d="M8 9.8v1.5" stroke="var(--accent-alt)" />
    </NeonFrame>
  ),
  'scroll-bottom': (p) => (
    <NeonFrame {...p}>
      <path d="M8 2.5v7.8M4.8 7.5 8 10.7l3.2-3.2" />
      <path d="M3.5 13.5h9" stroke="var(--accent-alt)" />
    </NeonFrame>
  ),
  'split-horizontal': (p) => (
    <NeonFrame {...p}>
      <path d="M2 4.5 3.5 3H14v8.5L12.5 13H2z" fill="var(--accent)" fillOpacity={0.07} />
      <path d="M8 3v10" stroke="var(--accent)" />
    </NeonFrame>
  ),
  'split-vertical': (p) => (
    <NeonFrame {...p}>
      <path d="M2 4.5 3.5 3H14v8.5L12.5 13H2z" fill="var(--accent)" fillOpacity={0.07} />
      <path d="M2 8h12" stroke="var(--accent)" />
    </NeonFrame>
  ),
  broadcast: (p) => (
    <NeonFrame {...p}>
      <polygon points="8,6.5 9.8,8.3 8,10.1 6.2,8.3" fill="var(--accent-alt)" stroke="none" />
      <path
        d="M4.8 11 3.5 9.7v-3L4.8 5.4M11.2 5.4l1.3 1.3v3L11.2 11M2.5 12.6V3.8M13.5 3.8v8.8"
        stroke="var(--accent)"
      />
    </NeonFrame>
  ),
  'command-palette': (p) => (
    <NeonFrame {...p}>
      <path d="M2 4.5 3.5 3H14v8.5L12.5 13H2z" fill="var(--accent)" fillOpacity={0.08} />
      <path d="m4.8 6 2.5 2-2.5 2" stroke="var(--accent)" />
      <path d="M8.5 10h3" stroke="var(--accent-alt)" />
    </NeonFrame>
  ),
  'resume-session': (p) => (
    <NeonFrame {...p}>
      <path d="M3.5 5.8 5.2 3h6.3L13.5 5v6.5L11.5 13H4.5" />
      <path d="M3 3.2v3h3" stroke="var(--accent)" />
      <path d="M7.8 5.8v2.7l2 1.2" stroke="var(--accent-alt)" />
    </NeonFrame>
  ),
  snippet: (p) => (
    <NeonFrame {...p}>
      <path d="M5 4.2 2.2 8 5 11.8M11 4.2 13.8 8 11 11.8" />
      <path d="m8.8 3.5-1.6 9" stroke="var(--accent-alt)" />
    </NeonFrame>
  ),
  eye: (p) => (
    <NeonFrame {...p}>
      <path
        d="M1.8 8 4.4 4.4h7.2L14.2 8l-2.6 3.6H4.4L1.8 8Z"
        fill="var(--accent)"
        fillOpacity={0.08}
      />
      <polygon points="8,6.2 9.8,8 8,9.8 6.2,8" fill="var(--accent)" stroke="none" />
    </NeonFrame>
  ),
  'eye-off': (p) => (
    <NeonFrame {...p}>
      <path d="M2 8 4.5 4.5h7L14 8" />
      <path d="M4.5 11.5h7" />
      <path d="M2.5 2.5 13.5 13.5" stroke="var(--accent-alt)" />
    </NeonFrame>
  ),
  'pane-zoom': (p) => (
    <NeonFrame {...p}>
      <path d="M9.6 2.8h3.6v3.6M6.4 13.2H2.8V9.6" stroke="var(--accent)" />
      <path d="M13.2 2.8 9 7M2.8 13.2 7 9" stroke="var(--accent-alt)" />
    </NeonFrame>
  ),
  'pane-unzoom': (p) => (
    <NeonFrame {...p}>
      <path d="M6.8 3.2v3.6H3.2M9.2 12.8V9.2h3.6" stroke="var(--accent-alt)" />
      <path d="M2.6 2.6 6.8 6.8M13.4 13.4 9.2 9.2" stroke="var(--accent)" />
    </NeonFrame>
  ),
  'remote-server': (p) => (
    <NeonFrame {...p}>
      <path d="M2.4 3.6 3.6 2.6H13.6v4.4H2.4z" fill="var(--accent)" fillOpacity={0.09} />
      <path d="M2.4 9h11.2v4.4l-1.2 1H2.4z" fill="var(--accent-alt)" fillOpacity={0.08} />
      <path d="M4.6 4.8h1M7.6 4.8h3.8" stroke="var(--accent-alt)" />
      <path d="M4.6 11.2h1M7.6 11.2h3.8" stroke="var(--accent)" />
    </NeonFrame>
  ),
  'docker-container': (p) => (
    <NeonFrame {...p}>
      <path d="M2.2 8.2h11.6l-1.5 4.4H3.8l-1.6-4.4Z" fill="var(--accent)" fillOpacity={0.1} />
      <rect x="4" y="5.4" width="2" height="2" />
      <rect x="6.8" y="5.4" width="2" height="2" stroke="var(--accent-alt)" />
      <rect x="9.6" y="5.4" width="2" height="2" />
      <rect x="6.8" y="2.8" width="2" height="2" stroke="var(--accent)" />
    </NeonFrame>
  ),
  'tunnel-link': (p) => (
    <NeonFrame {...p}>
      <path d="M6.4 10.4 4.8 12H2.5V9.7L4.8 7.4h2.1" stroke="var(--accent)" />
      <path d="M9.6 5.6 11.2 4h2.3v2.3l-2.3 2.3H9.1" stroke="var(--accent-alt)" />
      <path d="m5.8 10.2 4.4-4.4" />
    </NeonFrame>
  ),
  database: (p) => (
    <NeonFrame {...p}>
      <path
        d="M3 4.2 4.4 2.6h7.2L13 4.2v7.6l-1.4 1.6H4.4L3 11.8z"
        fill="var(--accent)"
        fillOpacity={0.08}
      />
      <path d="M3 6.2h10M3 9.8h10" stroke="var(--accent-alt)" />
    </NeonFrame>
  ),
  'db-table': (p) => (
    <NeonFrame {...p}>
      <path d="M2.4 2.8h11.2v10.4H2.4z" />
      <path d="M2.4 6.2h11.2" stroke="var(--accent)" />
      <path d="M6.4 6.2v7" stroke="var(--accent-alt)" />
    </NeonFrame>
  ),
  'db-console': (p) => (
    <NeonFrame {...p}>
      <path d="M2.4 2.8h11.2v10.4H2.4z" />
      <path d="m4.8 6.4 2.2 1.8-2.2 1.8" stroke="var(--accent)" />
      <path d="M8.4 10h2.8" stroke="var(--accent-alt)" />
    </NeonFrame>
  ),
  'db-er': (p) => (
    <NeonFrame {...p}>
      <path d="M2.4 3h4.4v3.6H2.4z" stroke="var(--accent)" />
      <path d="M9.2 9.4h4.4V13H9.2z" stroke="var(--accent-alt)" />
      <path d="M6.8 4.8H8v6.4h1.2" />
    </NeonFrame>
  ),
  'db-key': (p) => (
    <NeonFrame {...p}>
      <circle cx="5.4" cy="8" r="2.6" stroke="var(--accent)" />
      <path d="M8 8h5.6M11.6 8v2.2M13.4 8v1.6" stroke="var(--accent-alt)" />
    </NeonFrame>
  ),
  'settings-advanced': (p) => (
    <NeonFrame {...p}>
      <path d="M2 4.5h2.3m3.5 0H14M2 11.5h6.3m3.5 0H14" />
      <circle cx="6" cy="4.5" r="1.7" />
      <circle cx="10" cy="11.5" r="1.7" stroke="var(--accent-alt)" />
    </NeonFrame>
  ),
  'peer-link': (p) => (
    <NeonFrame {...p}>
      <path d="M11.3 4.4V3.3a.9.9 0 0 0-.9-.9h-8a.9.9 0 0 0-.9.9v5.3a.9.9 0 0 0 .9.9h3.4m-1.2.2v2H3" />
      <rect x="7.6" y="6.5" width="6.6" height="5" rx=".7" stroke="var(--accent-alt)" />
      <path d="M6.7 13.4h8.4" stroke="var(--accent-alt)" />
    </NeonFrame>
  ),
  'peer-beam': (p) => (
    <NeonFrame {...p}>
      <path d="M2.4 8.2 13.4 3l-4.2 10.4-2.1-4.1-4.7-1.1Z" stroke="var(--accent)" />
      <path d="m7.1 9.3 6.3-6.3" stroke="var(--accent-alt)" />
    </NeonFrame>
  ),
  'peer-shield': (p) => (
    <NeonFrame {...p}>
      <path
        d="M8 2.3 13 4.2v3.7c0 3-2.1 5-5 5.9-2.9-.9-5-2.9-5-5.9V4.2L8 2.3Z"
        stroke="var(--accent)"
      />
      <path d="m5.8 8 1.5 1.5 3-3" stroke="var(--accent-alt)" />
    </NeonFrame>
  ),
  'peer-kvm': (p) => (
    <NeonFrame {...p}>
      <rect x="2" y="3.2" width="5" height="6.4" />
      <rect x="9" y="3.2" width="5" height="6.4" stroke="var(--accent)" />
      <path d="M5.6 6.4h4.8M8.8 5l1.6 1.4-1.6 1.4M3.5 12.6h9" stroke="var(--accent-alt)" />
    </NeonFrame>
  ),
} satisfies Record<string, SvgIconComponent>;
