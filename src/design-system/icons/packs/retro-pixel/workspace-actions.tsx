import { PixelFrame } from '../../frames';
import type { SvgIconComponent } from '../../types';

export const workspaceActionIcons = {
  'pin-default': (p) => (
    <PixelFrame {...p}>
      <rect x="5" y="2" width="6" height="2" fill="var(--accent)" />
      <rect x="6" y="4" width="4" height="3" fillOpacity={0.65} />
      <rect x="4" y="7" width="8" height="2" />
      <rect x="7" y="9" width="2" height="5" />
    </PixelFrame>
  ),
  'chevron-right': (p) => (
    <PixelFrame {...p}>
      <rect x="6" y="4" width="1" height="2" />
      <rect x="7" y="5" width="2" height="2" />
      <rect x="9" y="7" width="2" height="2" fill="var(--accent)" />
      <rect x="7" y="9" width="2" height="2" />
      <rect x="6" y="10" width="1" height="2" />
    </PixelFrame>
  ),
  'chevron-down': (p) => (
    <PixelFrame {...p}>
      <rect x="4" y="6" width="2" height="1" />
      <rect x="5" y="7" width="2" height="2" />
      <rect x="7" y="9" width="2" height="2" fill="var(--accent)" />
      <rect x="9" y="7" width="2" height="2" />
      <rect x="10" y="6" width="2" height="1" />
    </PixelFrame>
  ),
  'scroll-bottom': (p) => (
    <PixelFrame {...p}>
      <rect x="7" y="2" width="2" height="7" />
      <rect x="5" y="7" width="2" height="2" />
      <rect x="9" y="7" width="2" height="2" />
      <rect x="7" y="9" width="2" height="2" fill="var(--accent)" />
      <rect x="4" y="13" width="8" height="1" />
    </PixelFrame>
  ),
  'split-horizontal': (p) => (
    <PixelFrame {...p}>
      <rect x="2" y="3" width="12" height="1" />
      <rect x="2" y="12" width="12" height="1" />
      <rect x="2" y="4" width="1" height="8" />
      <rect x="13" y="4" width="1" height="8" />
      <rect x="7" y="4" width="2" height="8" fill="var(--accent-alt)" />
    </PixelFrame>
  ),
  'split-vertical': (p) => (
    <PixelFrame {...p}>
      <rect x="2" y="3" width="12" height="1" />
      <rect x="2" y="12" width="12" height="1" />
      <rect x="2" y="4" width="1" height="8" />
      <rect x="13" y="4" width="1" height="8" />
      <rect x="3" y="7" width="10" height="2" fill="var(--accent-alt)" />
    </PixelFrame>
  ),
  broadcast: (p) => (
    <PixelFrame {...p}>
      <rect x="7" y="7" width="2" height="2" fill="var(--accent)" />
      <rect x="4" y="5" width="1" height="6" />
      <rect x="11" y="5" width="1" height="6" />
      <rect x="2" y="3" width="1" height="10" fill="var(--accent-alt)" />
      <rect x="13" y="3" width="1" height="10" fill="var(--accent-alt)" />
    </PixelFrame>
  ),
  'command-palette': (p) => (
    <PixelFrame {...p}>
      <rect x="2" y="3" width="12" height="1" />
      <rect x="2" y="12" width="12" height="1" />
      <rect x="2" y="4" width="1" height="8" />
      <rect x="13" y="4" width="1" height="8" />
      <rect x="4" y="6" width="2" height="1" />
      <rect x="6" y="7" width="1" height="2" />
      <rect x="4" y="9" width="2" height="1" />
      <rect x="8" y="9" width="4" height="1" fill="var(--accent)" />
    </PixelFrame>
  ),
  'resume-session': (p) => (
    <PixelFrame {...p}>
      <rect x="4" y="3" width="8" height="1" />
      <rect x="3" y="4" width="1" height="3" />
      <rect x="12" y="4" width="1" height="8" />
      <rect x="4" y="12" width="8" height="1" />
      <rect x="2" y="6" width="3" height="2" fill="var(--accent-alt)" />
      <rect x="7" y="5" width="1" height="4" />
      <rect x="8" y="8" width="2" height="1" fill="var(--accent)" />
    </PixelFrame>
  ),
  snippet: (p) => (
    <PixelFrame {...p}>
      <rect x="4" y="4" width="1" height="2" />
      <rect x="2" y="6" width="2" height="4" />
      <rect x="4" y="10" width="1" height="2" />
      <rect x="8" y="4" width="1" height="3" fill="var(--accent)" />
      <rect x="7" y="7" width="1" height="5" fill="var(--accent)" />
      <rect x="11" y="4" width="1" height="2" />
      <rect x="12" y="6" width="2" height="4" />
      <rect x="11" y="10" width="1" height="2" />
    </PixelFrame>
  ),
  eye: (p) => (
    <PixelFrame {...p}>
      <rect x="5" y="4" width="6" height="1" />
      <rect x="3" y="5" width="2" height="1" />
      <rect x="11" y="5" width="2" height="1" />
      <rect x="2" y="6" width="1" height="4" />
      <rect x="13" y="6" width="1" height="4" />
      <rect x="3" y="10" width="2" height="1" />
      <rect x="11" y="10" width="2" height="1" />
      <rect x="5" y="11" width="6" height="1" />
      <rect x="7" y="7" width="2" height="2" fill="var(--accent)" />
    </PixelFrame>
  ),
  'eye-off': (p) => (
    <PixelFrame {...p}>
      <rect x="5" y="4" width="6" height="1" />
      <rect x="2" y="6" width="2" height="2" />
      <rect x="12" y="6" width="2" height="2" />
      <rect x="5" y="11" width="6" height="1" />
      <rect x="3" y="3" width="2" height="2" fill="var(--accent)" />
      <rect x="5" y="5" width="2" height="2" fill="var(--accent)" />
      <rect x="7" y="7" width="2" height="2" fill="var(--accent)" />
      <rect x="9" y="9" width="2" height="2" fill="var(--accent)" />
      <rect x="11" y="11" width="2" height="2" fill="var(--accent)" />
    </PixelFrame>
  ),
  'pane-zoom': (p) => (
    <PixelFrame {...p}>
      <rect x="9" y="2" width="5" height="2" fill="var(--accent)" />
      <rect x="12" y="4" width="2" height="3" fill="var(--accent)" />
      <rect x="10" y="4" width="2" height="2" />
      <rect x="8" y="6" width="2" height="2" />
      <rect x="2" y="12" width="5" height="2" fill="var(--accent-alt)" />
      <rect x="2" y="9" width="2" height="3" fill="var(--accent-alt)" />
      <rect x="4" y="10" width="2" height="2" />
      <rect x="6" y="8" width="2" height="2" />
    </PixelFrame>
  ),
  'pane-unzoom': (p) => (
    <PixelFrame {...p}>
      <rect x="2" y="2" width="2" height="2" />
      <rect x="4" y="4" width="2" height="2" />
      <rect x="6" y="3" width="1" height="4" fill="var(--accent)" />
      <rect x="3" y="6" width="3" height="1" fill="var(--accent)" />
      <rect x="12" y="12" width="2" height="2" />
      <rect x="10" y="10" width="2" height="2" />
      <rect x="9" y="9" width="1" height="4" fill="var(--accent-alt)" />
      <rect x="10" y="9" width="3" height="1" fill="var(--accent-alt)" />
    </PixelFrame>
  ),
  'remote-server': (p) => (
    <PixelFrame {...p}>
      <rect x="2" y="3" width="12" height="4" fillOpacity={0.3} />
      <rect x="2" y="9" width="12" height="4" fillOpacity={0.3} />
      <rect x="4" y="4" width="2" height="2" fill="var(--accent)" />
      <rect x="4" y="10" width="2" height="2" fill="var(--accent-alt)" />
      <rect x="8" y="5" width="4" height="1" />
      <rect x="8" y="11" width="4" height="1" />
    </PixelFrame>
  ),
  'docker-container': (p) => (
    <PixelFrame {...p}>
      <rect x="7" y="3" width="2" height="2" fill="var(--accent)" />
      <rect x="4" y="6" width="2" height="2" />
      <rect x="7" y="6" width="2" height="2" />
      <rect x="10" y="6" width="2" height="2" />
      <rect x="2" y="9" width="12" height="2" fill="var(--accent-alt)" />
      <rect x="4" y="11" width="8" height="2" fill="var(--accent-alt)" />
    </PixelFrame>
  ),
  'tunnel-link': (p) => (
    <PixelFrame {...p}>
      <rect x="2" y="9" width="2" height="4" />
      <rect x="4" y="11" width="3" height="2" />
      <rect x="12" y="3" width="2" height="4" fill="var(--accent)" />
      <rect x="9" y="3" width="3" height="2" fill="var(--accent)" />
      <rect x="6" y="7" width="4" height="2" fill="var(--accent-alt)" />
    </PixelFrame>
  ),
  database: (p) => (
    <PixelFrame {...p}>
      <rect x="3" y="3" width="10" height="2" fill="var(--accent)" />
      <rect x="3" y="5" width="2" height="8" />
      <rect x="11" y="5" width="2" height="8" />
      <rect x="5" y="7" width="6" height="2" fill="var(--accent-alt)" />
      <rect x="5" y="11" width="6" height="2" />
    </PixelFrame>
  ),
  'db-table': (p) => (
    <PixelFrame {...p}>
      <rect x="2" y="3" width="12" height="2" fill="var(--accent)" />
      <rect x="2" y="5" width="2" height="8" />
      <rect x="6" y="5" width="2" height="8" />
      <rect x="12" y="5" width="2" height="8" />
      <rect x="4" y="11" width="8" height="2" />
    </PixelFrame>
  ),
  'db-console': (p) => (
    <PixelFrame {...p}>
      <rect x="2" y="3" width="12" height="2" />
      <rect x="2" y="11" width="12" height="2" />
      <rect x="4" y="6" width="2" height="2" fill="var(--accent)" />
      <rect x="6" y="8" width="2" height="2" fill="var(--accent)" />
      <rect x="9" y="8" width="3" height="2" fill="var(--accent-alt)" />
    </PixelFrame>
  ),
  'db-er': (p) => (
    <PixelFrame {...p}>
      <rect x="2" y="3" width="5" height="4" />
      <rect x="9" y="9" width="5" height="4" fill="var(--accent-alt)" />
      <rect x="7" y="4" width="2" height="6" fill="var(--accent)" />
    </PixelFrame>
  ),
  'db-key': (p) => (
    <PixelFrame {...p}>
      <rect x="3" y="6" width="4" height="4" fill="var(--accent)" />
      <rect x="7" y="7" width="7" height="2" fill="var(--accent-alt)" />
      <rect x="11" y="9" width="2" height="2" />
    </PixelFrame>
  ),
  'settings-advanced': (p) => (
    <PixelFrame {...p}>
      <path d="M2 4h3v2H2zm7 0h5v2H9zM5 3h4v4H5zM2 10h7v2H2zm11 0h1v2h-1z" />
      <path d="M9 9h4v4H9z" fill="var(--accent-alt)" />
    </PixelFrame>
  ),
  'peer-link': (p) => (
    <PixelFrame {...p}>
      <path d="M1 2h11v3h-2V4H3v5h3v2H1zm3 10h2v2H3v-1h1z" />
      <path d="M7 6h8v6H7zm2 2v2h4V8zM6 13h10v1H6z" fillRule="evenodd" fill="var(--accent-alt)" />
    </PixelFrame>
  ),
  'peer-beam': (p) => (
    <PixelFrame {...p}>
      <rect x="10" y="3" width="3" height="3" fill="var(--accent)" />
      <rect x="7" y="6" width="3" height="3" fill="var(--accent-alt)" />
      <rect x="3" y="9" width="4" height="3" />
    </PixelFrame>
  ),
  'peer-shield': (p) => (
    <PixelFrame {...p}>
      <rect x="4" y="2" width="8" height="3" fill="var(--accent)" />
      <rect x="3" y="5" width="10" height="5" />
      <rect x="5" y="10" width="6" height="3" fill="var(--accent-alt)" />
    </PixelFrame>
  ),
  'peer-kvm': (p) => (
    <PixelFrame {...p}>
      <rect x="2" y="3" width="5" height="6" />
      <rect x="9" y="3" width="5" height="6" fill="var(--accent)" />
      <rect x="6" y="5" width="4" height="2" fill="var(--accent-alt)" />
      <rect x="3" y="11" width="10" height="2" />
    </PixelFrame>
  ),
} satisfies Record<string, SvgIconComponent>;
