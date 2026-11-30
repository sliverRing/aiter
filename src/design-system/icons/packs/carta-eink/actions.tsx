import { EinkFrame } from '../../frames';
import type { SvgIconComponent } from '../../types';

export const einkActionIcons = {
  'project-folder': (p) => (
    <EinkFrame {...p}>
      <path d="M2 3.4h4l1.2 1.4H14v7.8H2V3.4Z" fill="currentColor" fillOpacity={0.07} />
      <path d="M2 7h12" stroke="var(--accent-alt)" />
    </EinkFrame>
  ),
  'sidebar-toggle': (p) => (
    <EinkFrame {...p}>
      <rect x="2" y="3" width="12" height="10" />
      <rect
        x="2.6"
        y="3.6"
        width="3.6"
        height="8.8"
        fill="var(--accent-alt)"
        fillOpacity={0.16}
        stroke="none"
      />
      <path d="M6.2 3v10" />
    </EinkFrame>
  ),
  'tree-view': (p) => (
    <EinkFrame {...p}>
      <path d="M3.8 2.8v9.8" stroke="var(--accent-alt)" />
      <path d="M3.8 5.4h8.4M3.8 9h6.8M3.8 12.6h5.2" />
    </EinkFrame>
  ),
  'git-changes': (p) => (
    <EinkFrame {...p}>
      <rect x="3.2" y="2.8" width="2.6" height="2.6" fill="var(--accent-alt)" fillOpacity={0.18} />
      <rect x="3.2" y="10.6" width="2.6" height="2.6" />
      <rect x="10.2" y="5.2" width="2.6" height="2.6" fill="var(--accent)" fillOpacity={0.18} />
      <path d="M4.5 5.4v5.2M5.8 4.1h5.7v1.1" />
    </EinkFrame>
  ),
  search: (p) => (
    <EinkFrame {...p}>
      <circle cx="7" cy="7" r="4.2" fill="currentColor" fillOpacity={0.06} />
      <path d="m10.1 10.1 3.4 3.4" stroke="var(--accent)" />
    </EinkFrame>
  ),
  plus: (p) => (
    <EinkFrame {...p}>
      <path d="M8 3v10M3 8h10" />
    </EinkFrame>
  ),
  close: (p) => (
    <EinkFrame {...p}>
      <path d="m4.1 4.1 7.8 7.8M11.9 4.1l-7.8 7.8" />
    </EinkFrame>
  ),
  settings: (p) => (
    <EinkFrame {...p}>
      <rect x="3" y="3" width="10" height="10" fill="currentColor" fillOpacity={0.06} />
      <rect x="6.2" y="6.2" width="3.6" height="3.6" stroke="var(--accent)" />
    </EinkFrame>
  ),
  'skin-switcher': (p) => (
    <EinkFrame {...p}>
      <rect x="2.8" y="2.8" width="10.4" height="10.4" />
      <path d="M8 2.8v10.4" />
      <rect
        x="8"
        y="2.8"
        width="5.2"
        height="10.4"
        fill="currentColor"
        fillOpacity={0.16}
        stroke="none"
      />
    </EinkFrame>
  ),
  'keyboard-shortcuts': (p) => (
    <EinkFrame {...p}>
      <rect x="1.8" y="3.5" width="12.4" height="9" fill="currentColor" fillOpacity={0.06} />
      <path d="M4.2 6.5h1.5M7.2 6.5h1.6M10.3 6.5h1.5" stroke="var(--accent-alt)" />
      <path d="M4.8 9.7h6.4" />
    </EinkFrame>
  ),
  'draft-box': (p) => (
    <EinkFrame {...p}>
      <rect x="2.2" y="3" width="11.6" height="10" fill="currentColor" fillOpacity={0.06} />
      <path d="M4.8 6.3h6.4M4.8 9.3h4.2" />
      <rect x="10" y="8.6" width="1.6" height="1.6" fill="var(--accent)" stroke="none" />
    </EinkFrame>
  ),
  'pin-default': (p) => (
    <EinkFrame {...p}>
      <path
        d="M5.4 2.8h5.2l-.7 3.5 1.8 1.8H4.3l1.8-1.8-.7-3.5Z"
        fill="var(--accent)"
        fillOpacity={0.14}
      />
      <path d="M8 8.1v5.1" />
    </EinkFrame>
  ),
  'chevron-right': (p) => (
    <EinkFrame {...p}>
      <path d="m5.8 3.8 4.4 4.2-4.4 4.2" />
    </EinkFrame>
  ),
  'chevron-down': (p) => (
    <EinkFrame {...p}>
      <path d="m3.8 5.8 4.2 4.4 4.2-4.4" />
    </EinkFrame>
  ),
  'scroll-bottom': (p) => (
    <EinkFrame {...p}>
      <path d="M8 2.8v7.6M4.7 7.4 8 10.7l3.3-3.3" />
      <path d="M3.8 13h8.4" stroke="var(--accent)" />
    </EinkFrame>
  ),
  'split-horizontal': (p) => (
    <EinkFrame {...p}>
      <rect x="2.2" y="3" width="11.6" height="10" fill="currentColor" fillOpacity={0.06} />
      <path d="M8 3v10" stroke="var(--accent-alt)" />
    </EinkFrame>
  ),
  'split-vertical': (p) => (
    <EinkFrame {...p}>
      <rect x="2.2" y="3" width="11.6" height="10" fill="currentColor" fillOpacity={0.06} />
      <path d="M2.2 8h11.6" stroke="var(--accent-alt)" />
    </EinkFrame>
  ),
  broadcast: (p) => (
    <EinkFrame {...p}>
      <rect x="6.8" y="7.2" width="2.4" height="2.4" fill="var(--accent)" stroke="none" />
      <path d="M5 10.8V6M11 6v4.8" stroke="var(--accent-alt)" />
      <path d="M3 12.6V4.2M13 4.2v8.4" />
    </EinkFrame>
  ),
  'command-palette': (p) => (
    <EinkFrame {...p}>
      <rect x="2.2" y="3" width="11.6" height="10" fill="currentColor" fillOpacity={0.06} />
      <path d="m4.8 6.2 2.2 1.8-2.2 1.8" stroke="var(--accent)" />
      <path d="M8.2 9.8h3" stroke="var(--accent-alt)" />
    </EinkFrame>
  ),
  'resume-session': (p) => (
    <EinkFrame {...p}>
      <path d="M3.2 7.5A4.8 4.8 0 1 1 5.1 11.8" />
      <path d="M2.8 4.5v3.2H6" stroke="var(--accent)" />
      <path d="M8 5.6v2.7l1.9 1.1" stroke="var(--accent-alt)" />
    </EinkFrame>
  ),
  snippet: (p) => (
    <EinkFrame {...p}>
      <path d="M5.4 4.4 2.3 8l3.1 3.6M10.6 4.4 13.7 8l-3.1 3.6" />
      <path d="M8.8 3.4 7.2 12.6" stroke="var(--accent)" />
    </EinkFrame>
  ),
  eye: (p) => (
    <EinkFrame {...p}>
      <path
        d="M1.8 8 5.2 4.2h5.6L14.2 8l-3.4 3.8H5.2L1.8 8Z"
        fill="currentColor"
        fillOpacity={0.06}
      />
      <rect x="6.8" y="6.8" width="2.4" height="2.4" fill="var(--accent-alt)" fillOpacity={0.3} />
    </EinkFrame>
  ),
  'eye-off': (p) => (
    <EinkFrame {...p}>
      <path d="M2 8 5.2 4.4h5.6L14 8" />
      <path d="M2.6 2.6 13.4 13.4" stroke="var(--accent)" />
    </EinkFrame>
  ),
  'pane-zoom': (p) => (
    <EinkFrame {...p}>
      <path d="M9.5 3H13v3.5M6.5 13H3V9.5" stroke="var(--accent-alt)" />
      <path d="M13 3 9.2 6.8M3 13l3.8-3.8" />
    </EinkFrame>
  ),
  'pane-unzoom': (p) => (
    <EinkFrame {...p}>
      <path d="M6.8 3.3v3.5H3.3M9.2 12.7V9.2h3.5" stroke="var(--accent-alt)" />
      <path d="M2.6 2.6 6.8 6.8M13.4 13.4 9.2 9.2" />
    </EinkFrame>
  ),
  'remote-server': (p) => (
    <EinkFrame {...p}>
      <rect x="2.5" y="2.8" width="11" height="4.2" fill="currentColor" fillOpacity={0.07} />
      <rect x="2.5" y="9" width="11" height="4.2" fill="currentColor" fillOpacity={0.05} />
      <rect x="4.1" y="4.2" width="1.4" height="1.4" fill="var(--accent)" stroke="none" />
      <rect x="4.1" y="10.4" width="1.4" height="1.4" fill="var(--accent-alt)" stroke="none" />
      <path d="M7.4 4.9h4.2M7.4 11.1h4.2" />
    </EinkFrame>
  ),
  'docker-container': (p) => (
    <EinkFrame {...p}>
      <path d="M2.3 8.2h11.4l-1.3 4.4H3.6L2.3 8.2Z" fill="currentColor" fillOpacity={0.07} />
      <rect x="4" y="5.4" width="2" height="2" />
      <rect x="6.8" y="5.4" width="2" height="2" />
      <rect x="9.6" y="5.4" width="2" height="2" />
      <rect x="6.8" y="3" width="2" height="2" stroke="var(--accent-alt)" />
    </EinkFrame>
  ),
  'tunnel-link': (p) => (
    <EinkFrame {...p}>
      <path d="M6.5 10.2 4.8 11.9H2.5V9.6l2-2h2.2M9.5 5.8 11.2 4.1h2.3v2.3l-2 2H9.3" />
      <path d="m5.8 10.2 4.4-4.4" stroke="var(--accent)" />
    </EinkFrame>
  ),
  database: (p) => (
    <EinkFrame {...p}>
      <rect x="2.8" y="2.8" width="10.4" height="3.2" fill="var(--accent-alt)" fillOpacity={0.14} />
      <rect x="2.8" y="6.4" width="10.4" height="3.2" />
      <rect x="2.8" y="10" width="10.4" height="3.2" />
    </EinkFrame>
  ),
  'db-table': (p) => (
    <EinkFrame {...p}>
      <rect x="2.4" y="2.8" width="11.2" height="10.4" />
      <path d="M2.4 6.2h11.2" stroke="var(--accent-alt)" />
      <path d="M6.4 6.2v7" />
    </EinkFrame>
  ),
  'db-console': (p) => (
    <EinkFrame {...p}>
      <rect x="2.4" y="2.8" width="11.2" height="10.4" />
      <path d="m4.7 6.3 2.3 1.8-2.3 1.8" stroke="var(--accent)" />
      <path d="M8.4 10h2.8" stroke="var(--accent-alt)" />
    </EinkFrame>
  ),
  'db-er': (p) => (
    <EinkFrame {...p}>
      <rect x="2.4" y="3" width="4.4" height="3.6" />
      <rect x="9.2" y="9.4" width="4.4" height="3.6" stroke="var(--accent-alt)" />
      <path d="M6.8 4.8H8v6.4h1.2" stroke="var(--accent)" />
    </EinkFrame>
  ),
  'db-key': (p) => (
    <EinkFrame {...p}>
      <rect x="2.8" y="5.6" width="4.8" height="4.8" fill="var(--accent-alt)" fillOpacity={0.14} />
      <path d="M7.6 8h5.8M11.4 8v2.2M13.2 8v1.6" stroke="var(--accent)" />
    </EinkFrame>
  ),
  'settings-advanced': (p) => (
    <EinkFrame {...p}>
      <path d="M2 4.5h2.3m3.5 0H14M2 11.5h6.3m3.5 0H14" />
      <rect x="4.5" y="3.0" width="3" height="3" />
      <rect x="8.5" y="10.0" width="3" height="3" />
    </EinkFrame>
  ),
  'peer-link': (p) => (
    <EinkFrame {...p}>
      <path d="M11.3 4.4V2.5H1.6v7H5.8m-1.4 0v2.3H3" />
      <rect x="7.6" y="6.5" width="6.6" height="5" />
      <path d="M6.7 13.4h8.4" />
    </EinkFrame>
  ),
  'peer-beam': (p) => (
    <EinkFrame {...p}>
      <path d="M2.4 8.2 13.4 3l-4.2 10.4-2.1-4.1-4.7-1.1Z" />
      <path d="m7.1 9.3 6.3-6.3" stroke="var(--accent)" />
    </EinkFrame>
  ),
  'peer-shield': (p) => (
    <EinkFrame {...p}>
      <path d="M8 2.3 13 4.2v3.7c0 3-2.1 5-5 5.9-2.9-.9-5-2.9-5-5.9V4.2L8 2.3Z" />
      <path d="m5.8 8 1.5 1.5 3-3" stroke="var(--accent)" />
    </EinkFrame>
  ),
  'peer-kvm': (p) => (
    <EinkFrame {...p}>
      <rect x="2" y="3.2" width="5" height="6.4" />
      <rect x="9" y="3.2" width="5" height="6.4" stroke="var(--accent-alt)" />
      <path d="M5.6 6.4h4.8M8.8 5l1.6 1.4-1.6 1.4M3.5 12.6h9" stroke="var(--accent)" />
    </EinkFrame>
  ),
} satisfies Record<string, SvgIconComponent>;
