import { DuskFrame } from '../../frames';
import type { SvgIconComponent } from '../../types';

export const duskActionIcons = {
  'project-folder': (p) => (
    <DuskFrame {...p}>
      <path
        d="M2 5A1.8 1.8 0 0 1 3.8 3.2h2.5l1.2 1.4h4.7A1.8 1.8 0 0 1 14 6.4v4.6a1.8 1.8 0 0 1-1.8 1.8H3.8A1.8 1.8 0 0 1 2 11V5Z"
        fill="currentColor"
        fillOpacity={0.11}
      />
      <path d="M2 7.1h12" stroke="var(--accent)" />
    </DuskFrame>
  ),
  'sidebar-toggle': (p) => (
    <DuskFrame {...p}>
      <rect x="2" y="3" width="12" height="10" rx="2" />
      <rect
        x="2.6"
        y="3.6"
        width="3.6"
        height="8.8"
        rx="1.2"
        fill="var(--accent)"
        fillOpacity={0.2}
        stroke="none"
      />
      <path d="M6.2 3v10" />
    </DuskFrame>
  ),
  'tree-view': (p) => (
    <DuskFrame {...p}>
      <path d="M4 2.8v9.8" stroke="var(--accent)" />
      <path d="M4 5.4h8.2M4 9h6.6M4 12.6h5" />
    </DuskFrame>
  ),
  'git-changes': (p) => (
    <DuskFrame {...p}>
      <circle cx="4.5" cy="4.1" r="1.4" fill="var(--accent)" fillOpacity={0.25} />
      <circle cx="4.5" cy="11.9" r="1.4" />
      <circle cx="11.5" cy="6.6" r="1.4" fill="var(--accent-alt)" fillOpacity={0.25} />
      <path d="M4.5 5.5v5M5.9 4.1c2.4 0 3.8.6 4.8 1.4" />
    </DuskFrame>
  ),
  search: (p) => (
    <DuskFrame {...p}>
      <circle cx="7" cy="7" r="4.2" fill="currentColor" fillOpacity={0.09} />
      <path d="m10.1 10.1 3.4 3.4" stroke="var(--accent)" />
    </DuskFrame>
  ),
  plus: (p) => (
    <DuskFrame {...p}>
      <path d="M8 3v10M3 8h10" />
    </DuskFrame>
  ),
  close: (p) => (
    <DuskFrame {...p}>
      <path d="m4.1 4.1 7.8 7.8M11.9 4.1l-7.8 7.8" />
    </DuskFrame>
  ),
  settings: (p) => (
    <DuskFrame {...p}>
      <circle cx="8" cy="8" r="5" fill="currentColor" fillOpacity={0.09} />
      <circle cx="8" cy="8" r="1.9" fill="var(--accent)" fillOpacity={0.28} />
      <path d="M8 3v1.4M8 11.6V13M3 8h1.4M11.6 8H13" stroke="var(--accent-alt)" />
    </DuskFrame>
  ),
  'skin-switcher': (p) => (
    <DuskFrame {...p}>
      <circle cx="8" cy="8" r="5.2" fill="currentColor" fillOpacity={0.09} />
      <path
        d="M8 4.4 Q8.7 7.3 11.6 8 Q8.7 8.7 8 11.6 Q7.3 8.7 4.4 8 Q7.3 7.3 8 4.4 Z"
        fill="var(--accent)"
        stroke="none"
      />
    </DuskFrame>
  ),
  'keyboard-shortcuts': (p) => (
    <DuskFrame {...p}>
      <rect x="1.8" y="3.5" width="12.4" height="9" rx="2" fill="currentColor" fillOpacity={0.09} />
      <path d="M4.2 6.5h1.5M7.2 6.5h1.6M10.3 6.5h1.5" stroke="var(--accent)" />
      <path d="M4.8 9.7h6.4" />
    </DuskFrame>
  ),
  'draft-box': (p) => (
    <DuskFrame {...p}>
      <rect x="2.2" y="3" width="11.6" height="10" rx="2" fill="currentColor" fillOpacity={0.09} />
      <path d="M4.8 6.3h6.4M4.8 9.3h4.2" />
      <circle cx="10.8" cy="9.3" r="0.9" fill="var(--accent-alt)" stroke="none" />
    </DuskFrame>
  ),
  'pin-default': (p) => (
    <DuskFrame {...p}>
      <path
        d="M5.4 2.8h5.2l-.7 3.5 1.8 1.8H4.3l1.8-1.8-.7-3.5Z"
        fill="var(--accent)"
        fillOpacity={0.18}
      />
      <path d="M8 8.1v5.1" />
    </DuskFrame>
  ),
  'chevron-right': (p) => (
    <DuskFrame {...p}>
      <path d="m5.8 3.8 4.4 4.2-4.4 4.2" />
    </DuskFrame>
  ),
  'chevron-down': (p) => (
    <DuskFrame {...p}>
      <path d="m3.8 5.8 4.2 4.4 4.2-4.4" />
    </DuskFrame>
  ),
  'scroll-bottom': (p) => (
    <DuskFrame {...p}>
      <path d="M8 2.8v7.6M4.7 7.4 8 10.7l3.3-3.3" />
      <path d="M3.8 13h8.4" stroke="var(--accent)" />
    </DuskFrame>
  ),
  'split-horizontal': (p) => (
    <DuskFrame {...p}>
      <rect x="2.2" y="3" width="11.6" height="10" rx="2" fill="currentColor" fillOpacity={0.08} />
      <path d="M8 3v10" stroke="var(--accent)" />
    </DuskFrame>
  ),
  'split-vertical': (p) => (
    <DuskFrame {...p}>
      <rect x="2.2" y="3" width="11.6" height="10" rx="2" fill="currentColor" fillOpacity={0.08} />
      <path d="M2.2 8h11.6" stroke="var(--accent)" />
    </DuskFrame>
  ),
  broadcast: (p) => (
    <DuskFrame {...p}>
      <circle cx="8" cy="8.4" r="1.5" fill="var(--accent)" stroke="none" />
      <path d="M5.1 10.9a3.8 3.8 0 0 1 0-5M10.9 5.9a3.8 3.8 0 0 1 0 5" stroke="var(--accent-alt)" />
      <path d="M3.1 12.6a6.4 6.4 0 0 1 0-8.4M12.9 4.2a6.4 6.4 0 0 1 0 8.4" />
    </DuskFrame>
  ),
  'command-palette': (p) => (
    <DuskFrame {...p}>
      <rect x="2.2" y="3" width="11.6" height="10" rx="2" fill="currentColor" fillOpacity={0.09} />
      <path d="m4.8 6.2 2.2 1.8-2.2 1.8" stroke="var(--accent)" />
      <path d="M8.2 9.8h3" stroke="var(--accent-alt)" />
    </DuskFrame>
  ),
  'resume-session': (p) => (
    <DuskFrame {...p}>
      <path d="M3.2 7.5A4.8 4.8 0 1 1 5.1 11.8" />
      <path d="M2.8 4.5v3.2H6" stroke="var(--accent)" />
      <path d="M8 5.6v2.7l1.9 1.1" stroke="var(--accent-alt)" />
    </DuskFrame>
  ),
  snippet: (p) => (
    <DuskFrame {...p}>
      <path d="M5.4 4.4 2.3 8l3.1 3.6M10.6 4.4 13.7 8l-3.1 3.6" />
      <path d="M8.8 3.4 7.2 12.6" stroke="var(--accent)" />
    </DuskFrame>
  ),
  eye: (p) => (
    <DuskFrame {...p}>
      <path
        d="M1.8 8C3.3 5 5.4 3.8 8 3.8S12.7 5 14.2 8c-1.5 3-3.6 4.2-6.2 4.2S3.3 11 1.8 8Z"
        fill="currentColor"
        fillOpacity={0.08}
      />
      <circle cx="8" cy="8" r="1.8" fill="var(--accent)" fillOpacity={0.35} />
    </DuskFrame>
  ),
  'eye-off': (p) => (
    <DuskFrame {...p}>
      <path d="M2 8c1.5-2.8 3.6-4 6-4s4.5 1.2 6 4" />
      <path d="M2.6 2.6 13.4 13.4" stroke="var(--accent)" />
    </DuskFrame>
  ),
  'pane-zoom': (p) => (
    <DuskFrame {...p}>
      <path d="M9.5 3H13v3.5M6.5 13H3V9.5" stroke="var(--accent)" />
      <path d="M13 3 9.2 6.8M3 13l3.8-3.8" />
    </DuskFrame>
  ),
  'pane-unzoom': (p) => (
    <DuskFrame {...p}>
      <path d="M6.8 3.3v3.5H3.3M9.2 12.7V9.2h3.5" stroke="var(--accent)" />
      <path d="M2.6 2.6 6.8 6.8M13.4 13.4 9.2 9.2" />
    </DuskFrame>
  ),
  'remote-server': (p) => (
    <DuskFrame {...p}>
      <rect
        x="2.5"
        y="2.8"
        width="11"
        height="4.2"
        rx="1.4"
        fill="currentColor"
        fillOpacity={0.1}
      />
      <rect x="2.5" y="9" width="11" height="4.2" rx="1.4" fill="currentColor" fillOpacity={0.08} />
      <circle cx="4.8" cy="4.9" r="0.9" fill="var(--accent)" stroke="none" />
      <circle cx="4.8" cy="11.1" r="0.9" fill="var(--accent-alt)" stroke="none" />
      <path d="M7.4 4.9h4.2M7.4 11.1h4.2" />
    </DuskFrame>
  ),
  'docker-container': (p) => (
    <DuskFrame {...p}>
      <path d="M2.3 8.2h11.4l-1.3 4.4H3.6L2.3 8.2Z" fill="currentColor" fillOpacity={0.1} />
      <rect x="4" y="5.4" width="2" height="2" rx="0.5" />
      <rect x="6.8" y="5.4" width="2" height="2" rx="0.5" />
      <rect x="9.6" y="5.4" width="2" height="2" rx="0.5" />
      <rect x="6.8" y="3" width="2" height="2" rx="0.5" stroke="var(--accent)" />
    </DuskFrame>
  ),
  'tunnel-link': (p) => (
    <DuskFrame {...p}>
      <path d="M6.5 10.2 4.8 11.9a2.1 2.1 0 0 1-3-3l1.7-1.7M9.5 5.8l1.7-1.7a2.1 2.1 0 0 1 3 3l-1.7 1.7" />
      <path d="m5.8 10.2 4.4-4.4" stroke="var(--accent)" />
    </DuskFrame>
  ),
  database: (p) => (
    <DuskFrame {...p}>
      <ellipse cx="8" cy="4.2" rx="5.2" ry="1.8" fill="var(--accent)" fillOpacity={0.16} />
      <path d="M2.8 4.2v7.6c0 1 2.3 1.8 5.2 1.8s5.2-.8 5.2-1.8V4.2" />
      <path d="M2.8 8c0 1 2.3 1.8 5.2 1.8s5.2-.8 5.2-1.8" />
    </DuskFrame>
  ),
  'db-table': (p) => (
    <DuskFrame {...p}>
      <rect x="2.4" y="2.8" width="11.2" height="10.4" rx="1.6" />
      <path d="M2.4 6.2h11.2" stroke="var(--accent)" />
      <path d="M6.4 6.2v7" />
    </DuskFrame>
  ),
  'db-console': (p) => (
    <DuskFrame {...p}>
      <rect x="2.4" y="2.8" width="11.2" height="10.4" rx="1.6" />
      <path d="m4.7 6.3 2.3 1.8-2.3 1.8" stroke="var(--accent)" />
      <path d="M8.4 10h2.8" stroke="var(--accent-alt)" />
    </DuskFrame>
  ),
  'db-er': (p) => (
    <DuskFrame {...p}>
      <rect x="2.4" y="3" width="4.4" height="3.6" rx="1" />
      <rect x="9.2" y="9.4" width="4.4" height="3.6" rx="1" stroke="var(--accent)" />
      <path d="M6.8 4.8H8v6.4h1.2" stroke="var(--accent-alt)" />
    </DuskFrame>
  ),
  'db-key': (p) => (
    <DuskFrame {...p}>
      <circle cx="5.4" cy="8" r="2.4" fill="var(--accent)" fillOpacity={0.16} />
      <path d="M7.8 8h5.6M11.4 8v2.2M13.2 8v1.6" stroke="var(--accent-alt)" />
    </DuskFrame>
  ),
  'settings-advanced': (p) => (
    <DuskFrame {...p}>
      <path d="M2 4.5h2.3m3.5 0H14M2 11.5h6.3m3.5 0H14" />
      <circle cx="6" cy="4.5" r="1.7" />
      <circle cx="10" cy="11.5" r="1.7" stroke="var(--accent)" />
    </DuskFrame>
  ),
  'peer-link': (p) => (
    <DuskFrame {...p}>
      <path d="M11.3 4.4V3.3a.9.9 0 0 0-.9-.9h-8a.9.9 0 0 0-.9.9v5.3a.9.9 0 0 0 .9.9h3.4m-1.2.2v2H3" />
      <rect x="7.6" y="6.5" width="6.6" height="5" rx=".7" stroke="var(--accent)" />
      <path d="M6.7 13.4h8.4" stroke="var(--accent)" />
    </DuskFrame>
  ),
  'peer-beam': (p) => (
    <DuskFrame {...p}>
      <path d="M2.4 8.2 13.4 3l-4.2 10.4-2.1-4.1-4.7-1.1Z" />
      <path d="m7.1 9.3 6.3-6.3" stroke="var(--accent)" />
    </DuskFrame>
  ),
  'peer-shield': (p) => (
    <DuskFrame {...p}>
      <path d="M8 2.3 13 4.2v3.7c0 3-2.1 5-5 5.9-2.9-.9-5-2.9-5-5.9V4.2L8 2.3Z" />
      <path d="m5.8 8 1.5 1.5 3-3" stroke="var(--accent)" />
    </DuskFrame>
  ),
  'peer-kvm': (p) => (
    <DuskFrame {...p}>
      <rect x="2" y="3.2" width="5" height="6.4" rx="1.4" />
      <rect x="9" y="3.2" width="5" height="6.4" rx="1.4" stroke="var(--accent)" />
      <path d="M5.6 6.4h4.8M8.8 5l1.6 1.4-1.6 1.4M3.5 12.6h9" stroke="var(--accent-alt)" />
    </DuskFrame>
  ),
} satisfies Record<string, SvgIconComponent>;
