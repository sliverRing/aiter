import { PaperFrame } from '../../frames';
import type { SvgIconComponent } from '../../types';

export const workspaceActionIcons = {
  'pin-default': (p) => (
    <PaperFrame {...p}>
      <path
        d="M5.4 2.8h5.2l-.8 3.5 1.8 1.9H4.4l1.8-1.9-.8-3.5Z"
        fill="var(--accent)"
        fillOpacity={0.16}
      />
      <path d="M8 8.2v5" />
    </PaperFrame>
  ),
  'chevron-right': (p) => (
    <PaperFrame {...p}>
      <path d="m6 3.8 4.2 4.2L6 12.2" />
    </PaperFrame>
  ),
  'chevron-down': (p) => (
    <PaperFrame {...p}>
      <path d="m3.8 6 4.2 4.2L12.2 6" />
    </PaperFrame>
  ),
  'scroll-bottom': (p) => (
    <PaperFrame {...p}>
      <path d="M8 3v7.4M4.8 7.6 8 10.8l3.2-3.2" />
      <path d="M4 13h8" stroke="var(--accent)" />
    </PaperFrame>
  ),
  'split-horizontal': (p) => (
    <PaperFrame {...p}>
      <rect x="2.2" y="3" width="11.6" height="10" rx="2" fill="var(--accent)" fillOpacity={0.09} />
      <path d="M8 3v10" />
    </PaperFrame>
  ),
  'split-vertical': (p) => (
    <PaperFrame {...p}>
      <rect x="2.2" y="3" width="11.6" height="10" rx="2" fill="var(--accent)" fillOpacity={0.09} />
      <path d="M2.2 8h11.6" />
    </PaperFrame>
  ),
  broadcast: (p) => (
    <PaperFrame {...p}>
      <circle cx="8" cy="8.5" r="1.5" fill="var(--accent)" fillOpacity={0.28} />
      <path d="M5.2 11a4 4 0 0 1 0-5M10.8 6a4 4 0 0 1 0 5M3.3 12.7a6.6 6.6 0 0 1 0-8.4M12.7 4.3a6.6 6.6 0 0 1 0 8.4" />
    </PaperFrame>
  ),
  'command-palette': (p) => (
    <PaperFrame {...p}>
      <rect x="2.2" y="3" width="11.6" height="10" rx="2" fill="var(--accent)" fillOpacity={0.1} />
      <path d="m5 6.3 2 1.7-2 1.7" />
      <path d="M8.2 9.7h2.8" stroke="var(--accent)" />
    </PaperFrame>
  ),
  'resume-session': (p) => (
    <PaperFrame {...p}>
      <path d="M3.2 7.5A4.8 4.8 0 1 1 5.1 11.8" />
      <path d="M2.8 4.6v3.1h3.1" />
      <path d="M7.5 5.6v2.6l1.8 1" stroke="var(--accent)" />
    </PaperFrame>
  ),
  snippet: (p) => (
    <PaperFrame {...p}>
      <path d="M5.4 4.5 2.4 8l3 3.5M10.6 4.5 13.6 8l-3 3.5" />
      <path d="M8.8 3.6 7.2 12.4" stroke="var(--accent)" />
    </PaperFrame>
  ),
  eye: (p) => (
    <PaperFrame {...p}>
      <path
        d="M1.8 8c1.5-2.7 3.7-4 6.2-4s4.7 1.3 6.2 4c-1.5 2.7-3.7 4-6.2 4S3.3 10.7 1.8 8Z"
        fill="var(--accent)"
        fillOpacity={0.09}
      />
      <circle cx="8" cy="8" r="1.9" fill="var(--accent)" fillOpacity={0.28} />
    </PaperFrame>
  ),
  'eye-off': (p) => (
    <PaperFrame {...p}>
      <path d="M2.2 8c1.4-2.4 3.5-3.6 5.8-3.6 2.3 0 4.4 1.2 5.8 3.6" />
      <path d="M3.2 10.2c1.4 1.2 3 1.8 4.8 1.8 1.8 0 3.4-.6 4.8-1.8" />
      <path d="M2.6 2.6 13.4 13.4" stroke="var(--accent)" />
    </PaperFrame>
  ),
  'pane-zoom': (p) => (
    <PaperFrame {...p}>
      <path d="M9.6 3h3.4v3.4M6.4 13H3V9.6" stroke="var(--accent)" />
      <path d="M13 3 9.2 6.8M3 13l3.8-3.8" />
    </PaperFrame>
  ),
  'pane-unzoom': (p) => (
    <PaperFrame {...p}>
      <path d="M6.8 3.4v3.4H3.4M9.2 12.6V9.2h3.4" stroke="var(--accent)" />
      <path d="M2.6 2.6 6.8 6.8M13.4 13.4 9.2 9.2" />
    </PaperFrame>
  ),
  'remote-server': (p) => (
    <PaperFrame {...p}>
      <rect
        x="2.6"
        y="2.8"
        width="10.8"
        height="4.2"
        rx="1.4"
        fill="var(--accent)"
        fillOpacity={0.12}
      />
      <rect
        x="2.6"
        y="9"
        width="10.8"
        height="4.2"
        rx="1.4"
        fill="var(--accent)"
        fillOpacity={0.08}
      />
      <circle cx="4.8" cy="4.9" r="0.7" fill="var(--accent)" stroke="none" />
      <circle cx="4.8" cy="11.1" r="0.7" fill="var(--accent)" stroke="none" />
      <path d="M7.5 4.9h4M7.5 11.1h4" />
    </PaperFrame>
  ),
  'docker-container': (p) => (
    <PaperFrame {...p}>
      <path
        d="M2.4 8.2h11.2c-.3 2.8-2 4.6-5.2 4.6-3.1 0-5.4-1.5-6-4.6Z"
        fill="var(--accent)"
        fillOpacity={0.14}
      />
      <rect x="4" y="5.4" width="2" height="2" rx="0.3" />
      <rect x="6.8" y="5.4" width="2" height="2" rx="0.3" />
      <rect x="9.6" y="5.4" width="2" height="2" rx="0.3" />
      <rect x="6.8" y="3" width="2" height="2" rx="0.3" stroke="var(--accent)" />
    </PaperFrame>
  ),
  'tunnel-link': (p) => (
    <PaperFrame {...p}>
      <path d="M6.5 10.2 5 11.7a2.4 2.4 0 0 1-3.4-3.4L3.8 6a2.4 2.4 0 0 1 3.4 0" />
      <path d="M9.5 5.8 11 4.3a2.4 2.4 0 0 1 3.4 3.4L12.2 10a2.4 2.4 0 0 1-3.4 0" />
      <path d="m6 10 4-4" stroke="var(--accent)" />
    </PaperFrame>
  ),
  database: (p) => (
    <PaperFrame {...p}>
      <ellipse cx="8" cy="4.2" rx="5.2" ry="2" fill="var(--accent)" fillOpacity={0.14} />
      <path d="M2.8 4.2v7.6c0 1.1 2.3 2 5.2 2s5.2-.9 5.2-2V4.2" />
      <path d="M2.8 8c0 1.1 2.3 2 5.2 2s5.2-.9 5.2-2" stroke="var(--accent)" />
    </PaperFrame>
  ),
  'db-table': (p) => (
    <PaperFrame {...p}>
      <rect x="2.4" y="2.8" width="11.2" height="10.4" rx="1.4" />
      <path d="M2.4 6.2h11.2" stroke="var(--accent)" />
      <path d="M6.4 6.2v7" />
    </PaperFrame>
  ),
  'db-console': (p) => (
    <PaperFrame {...p}>
      <rect x="2.4" y="2.8" width="11.2" height="10.4" rx="1.4" />
      <path d="m4.8 6.4 2.2 1.8-2.2 1.8M8.4 10h2.8" stroke="var(--accent)" />
    </PaperFrame>
  ),
  'db-er': (p) => (
    <PaperFrame {...p}>
      <rect x="2.4" y="3" width="4.4" height="3.6" rx="0.8" />
      <rect x="9.2" y="9.4" width="4.4" height="3.6" rx="0.8" />
      <path d="M6.8 4.8h1.2v6.4h1.2" stroke="var(--accent)" />
    </PaperFrame>
  ),
  'db-key': (p) => (
    <PaperFrame {...p}>
      <circle cx="5.4" cy="8" r="2.6" fill="var(--accent)" fillOpacity={0.14} />
      <path d="M8 8h5.6M11.6 8v2.2M13.4 8v1.6" />
    </PaperFrame>
  ),
  'settings-advanced': (p) => (
    <PaperFrame {...p}>
      <path d="M2 4.5h2.3m3.5 0H14M2 11.5h6.3m3.5 0H14" />
      <circle cx="6" cy="4.5" r="1.7" />
      <circle cx="10" cy="11.5" r="1.7" />
    </PaperFrame>
  ),
  'peer-link': (p) => (
    <PaperFrame {...p}>
      <path d="M11.3 4.4V3.3a.9.9 0 0 0-.9-.9h-8a.9.9 0 0 0-.9.9v5.3a.9.9 0 0 0 .9.9h3.4m-1.2.2v2H3" />
      <rect x="7.6" y="6.5" width="6.6" height="5" rx=".7" />
      <path d="M6.7 13.4h8.4" />
    </PaperFrame>
  ),
  'peer-beam': (p) => (
    <PaperFrame {...p}>
      <path d="M2.4 8.2 13.4 3l-4.2 10.4-2.1-4.1-4.7-1.1Z" />
      <path d="m7.1 9.3 6.3-6.3" stroke="var(--accent)" />
    </PaperFrame>
  ),
  'peer-shield': (p) => (
    <PaperFrame {...p}>
      <path d="M8 2.3 13 4.2v3.7c0 3-2.1 5-5 5.9-2.9-.9-5-2.9-5-5.9V4.2L8 2.3Z" />
      <path d="m5.8 8 1.5 1.5 3-3" stroke="var(--accent)" />
    </PaperFrame>
  ),
  'peer-kvm': (p) => (
    <PaperFrame {...p}>
      <rect x="2" y="3.2" width="5" height="6.4" rx="0.8" />
      <rect x="9" y="3.2" width="5" height="6.4" rx="0.8" />
      <path d="M5.6 6.4h4.8M8.8 5l1.6 1.4-1.6 1.4M3.5 12.6h9" stroke="var(--accent)" />
    </PaperFrame>
  ),
} satisfies Record<string, SvgIconComponent>;
