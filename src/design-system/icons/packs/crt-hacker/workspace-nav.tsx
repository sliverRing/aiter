import { CrtFrame } from '../../frames';
import type { SvgIconComponent } from '../../types';

export const workspaceNavIcons = {
  'project-folder': (p) => (
    <CrtFrame {...p}>
      <path d="M2 3.5h4.5l1.2 1.5H14v8H2z" fill="var(--accent)" fillOpacity={0.12} />
      <path d="M4 8.5h8" stroke="var(--accent-alt)" strokeOpacity={0.75} />
    </CrtFrame>
  ),
  'sidebar-toggle': (p) => (
    <CrtFrame {...p}>
      <rect x="2" y="3" width="12" height="10" />
      <rect
        x="2.5"
        y="3.5"
        width="4"
        height="9"
        fill="var(--accent)"
        fillOpacity={0.18}
        stroke="none"
      />
      <path d="M6.5 3v10" />
    </CrtFrame>
  ),
  'tree-view': (p) => (
    <CrtFrame {...p}>
      <path d="M3.5 2.5v10.5M3.5 5H12M3.5 8.5H10M3.5 12H8.5" />
      <path d="M12.5 4v2" stroke="var(--accent-alt)" />
    </CrtFrame>
  ),
  'git-changes': (p) => (
    <CrtFrame {...p}>
      <rect x="3" y="2.8" width="2.8" height="2.8" fill="var(--accent-alt)" fillOpacity={0.25} />
      <rect x="3" y="10.4" width="2.8" height="2.8" />
      <rect x="10.2" y="5.6" width="2.8" height="2.8" fill="var(--accent-alt)" fillOpacity={0.25} />
      <path d="M4.4 5.6v4.8M5.8 4.2h4l1.8 1.4" />
    </CrtFrame>
  ),
  search: (p) => (
    <CrtFrame {...p}>
      <rect x="3" y="3" width="7.5" height="7.5" fill="var(--accent)" fillOpacity={0.09} />
      <path d="M6.7 5v3.5M5 6.7h3.5" stroke="var(--accent-alt)" />
      <path d="m10.5 10.5 3 3" />
    </CrtFrame>
  ),
  plus: (p) => (
    <CrtFrame {...p}>
      <path d="M8 2.8v10.4M2.8 8h10.4" />
    </CrtFrame>
  ),
  close: (p) => (
    <CrtFrame {...p}>
      <path d="m3.5 3.5 9 9M12.5 3.5l-9 9" />
    </CrtFrame>
  ),
  settings: (p) => (
    <CrtFrame {...p}>
      <rect x="3" y="3" width="10" height="10" fill="var(--accent)" fillOpacity={0.08} />
      <path d="M8 5.2v5.6M5.2 8h5.6" stroke="var(--accent-alt)" />
    </CrtFrame>
  ),
  'skin-switcher': (p) => (
    <CrtFrame {...p}>
      <rect x="2.5" y="3" width="11" height="10" />
      <rect
        x="3"
        y="3.5"
        width="5"
        height="9"
        fill="var(--accent-alt)"
        fillOpacity={0.28}
        stroke="none"
      />
      <path d="M8 3v10" />
    </CrtFrame>
  ),
  'keyboard-shortcuts': (p) => (
    <CrtFrame {...p}>
      <rect x="2" y="3.5" width="12" height="9" fill="var(--accent)" fillOpacity={0.08} />
      <path d="M4.2 6.5h1.5M7.2 6.5h1.6M10.3 6.5h1.5" />
      <path d="M4.8 9.6h6.4" stroke="var(--accent-alt)" />
    </CrtFrame>
  ),
  'draft-box': (p) => (
    <CrtFrame {...p}>
      <rect x="2" y="3" width="12" height="10" fill="var(--accent)" fillOpacity={0.08} />
      <path d="M4.5 6.3h7M4.5 9.5h4.5" stroke="var(--accent-alt)" />
    </CrtFrame>
  ),
} satisfies Record<string, SvgIconComponent>;
