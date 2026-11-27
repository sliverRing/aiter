import { ArcadeFrame } from '../../frames';
import type { SvgIconComponent } from '../../types';

export const workspaceNavIcons = {
  'project-folder': (p) => (
    <ArcadeFrame {...p}>
      <path d="M2 3h5l1.5 2H14v8H2V3Z" fill="currentColor" fillOpacity={0.14} />
      <rect x="2.6" y="5.6" width="10.8" height="1.5" fill="var(--accent-alt)" stroke="none" />
    </ArcadeFrame>
  ),
  'sidebar-toggle': (p) => (
    <ArcadeFrame {...p}>
      <path d="M2 3h12v10H2z" />
      <rect
        x="2.5"
        y="3.5"
        width="4"
        height="9"
        fill="var(--accent)"
        fillOpacity={0.22}
        stroke="none"
      />
      <path d="M6.5 3v10" />
    </ArcadeFrame>
  ),
  'tree-view': (p) => (
    <ArcadeFrame {...p}>
      <path d="M3.5 2.5v10.5M3.5 5H12M3.5 8.5H10.5M3.5 12H9" />
      <rect x="11" y="4" width="2" height="2" fill="var(--accent-alt)" stroke="none" />
    </ArcadeFrame>
  ),
  'git-changes': (p) => (
    <ArcadeFrame {...p}>
      <rect x="3" y="2.5" width="3" height="3" fill="var(--accent)" fillOpacity={0.28} />
      <rect x="3" y="10.5" width="3" height="3" />
      <rect x="10" y="5.5" width="3" height="3" fill="var(--accent-alt)" fillOpacity={0.35} />
      <path d="M4.5 5.5v5M6 4h3.5l2 1.5" />
    </ArcadeFrame>
  ),
  search: (p) => (
    <ArcadeFrame {...p}>
      <path
        d="M4.5 2.5h5L11.5 4.5v5L9.5 11.5h-5L2.5 9.5v-5z"
        fill="currentColor"
        fillOpacity={0.12}
      />
      <path d="M10.5 10.5 13.8 13.8" stroke="var(--accent-alt)" />
    </ArcadeFrame>
  ),
  plus: (p) => (
    <ArcadeFrame {...p}>
      <path d="M6.5 2.5h3v4h4v3h-4v4h-3v-4h-4v-3h4z" fill="var(--accent)" fillOpacity={0.18} />
    </ArcadeFrame>
  ),
  close: (p) => (
    <ArcadeFrame {...p}>
      <path d="M3.5 3.5 12.5 12.5M12.5 3.5 3.5 12.5" />
      <rect x="7" y="7" width="2" height="2" fill="var(--accent)" stroke="none" />
    </ArcadeFrame>
  ),
  settings: (p) => (
    <ArcadeFrame {...p}>
      <path d="M5 2.5h6l2.5 5.5L11 13.5H5L2.5 8z" fill="currentColor" fillOpacity={0.1} />
      <rect x="6.5" y="6.5" width="3" height="3" fill="var(--accent-alt)" fillOpacity={0.55} />
    </ArcadeFrame>
  ),
  'skin-switcher': (p) => (
    <ArcadeFrame {...p}>
      <path d="M2.5 3h11v10h-11z" />
      <rect x="3" y="3.5" width="10" height="3" fill="var(--accent)" stroke="none" />
      <rect x="3" y="6.5" width="10" height="1.5" fill="var(--accent-alt)" stroke="none" />
      <path d="M5.5 10.2h5" />
    </ArcadeFrame>
  ),
  'keyboard-shortcuts': (p) => (
    <ArcadeFrame {...p}>
      <path d="M2 3.5h12v9H2z" fill="currentColor" fillOpacity={0.12} />
      <rect x="4" y="5.5" width="1.8" height="1.8" fill="var(--accent)" stroke="none" />
      <rect x="7.1" y="5.5" width="1.8" height="1.8" fill="var(--accent)" stroke="none" />
      <rect x="10.2" y="5.5" width="1.8" height="1.8" fill="var(--accent)" stroke="none" />
      <rect x="4.8" y="9" width="6.4" height="1.6" fill="var(--accent-alt)" stroke="none" />
    </ArcadeFrame>
  ),
  'draft-box': (p) => (
    <ArcadeFrame {...p}>
      <path d="M2.5 2.5h11v11h-11z" fill="currentColor" fillOpacity={0.1} />
      <path d="M2.5 5h11" stroke="var(--accent)" />
      <path d="M5 8h6M5 10.8h4" />
    </ArcadeFrame>
  ),
} satisfies Record<string, SvgIconComponent>;
