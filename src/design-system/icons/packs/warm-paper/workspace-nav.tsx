import { PaperFrame } from '../../frames';
import type { SvgIconComponent } from '../../types';

export const workspaceNavIcons = {
  'project-folder': (p) => (
    <PaperFrame {...p}>
      <path
        d="M2.2 4.5a1.2 1.2 0 0 1 1.2-1.2h2.8l1.2 1.4h5.4a1.2 1.2 0 0 1 1.2 1.2v5.8a1.2 1.2 0 0 1-1.2 1.2H3.4a1.2 1.2 0 0 1-1.2-1.2V4.5Z"
        fill="var(--accent)"
        fillOpacity={0.12}
      />
      <path d="M2.5 7.2h11" strokeOpacity={0.55} />
    </PaperFrame>
  ),
  'sidebar-toggle': (p) => (
    <PaperFrame {...p}>
      <rect x="2" y="3" width="12" height="10" rx="2.2" />
      <rect x="2" y="3" width="4.4" height="10" rx="1.8" fill="var(--accent)" fillOpacity={0.14} />
    </PaperFrame>
  ),
  'tree-view': (p) => (
    <PaperFrame {...p}>
      <path d="M4 3v9.2c0 .4.3.8.8.8H11M4 5.8h7.8M4 9.2h6.2" />
      <circle cx="12" cy="5.8" r="1" fill="var(--accent)" stroke="none" />
    </PaperFrame>
  ),
  'git-changes': (p) => (
    <PaperFrame {...p}>
      <circle cx="4.5" cy="4" r="1.5" fill="var(--accent)" fillOpacity={0.18} />
      <circle cx="4.5" cy="12" r="1.5" />
      <circle cx="11.5" cy="6.6" r="1.5" fill="var(--accent-alt)" fillOpacity={0.22} />
      <path d="M4.5 5.5v5M6 4.4c2.8 0 4.5.6 5 1.1" />
    </PaperFrame>
  ),
  search: (p) => (
    <PaperFrame {...p}>
      <circle cx="7" cy="7" r="4.3" fill="var(--accent)" fillOpacity={0.1} />
      <path d="m10.3 10.3 3.2 3.2" stroke="var(--accent)" />
    </PaperFrame>
  ),
  plus: (p) => (
    <PaperFrame {...p}>
      <path d="M8 3.2v9.6M3.2 8h9.6" />
      <circle cx="8" cy="8" r="2.8" fill="var(--accent)" fillOpacity={0.1} stroke="none" />
    </PaperFrame>
  ),
  close: (p) => (
    <PaperFrame {...p}>
      <path d="m4.2 4.2 7.6 7.6M11.8 4.2l-7.6 7.6" />
    </PaperFrame>
  ),
  settings: (p) => (
    <PaperFrame {...p}>
      <circle cx="8" cy="8" r="2.3" fill="var(--accent)" fillOpacity={0.16} />
      <path d="M8 2.2v1.3M8 12.5v1.3M2.2 8h1.3M12.5 8h1.3M3.9 3.9l.9.9M11.2 11.2l.9.9M12.1 3.9l-.9.9M4.8 11.2l-.9.9" />
    </PaperFrame>
  ),
  'skin-switcher': (p) => (
    <PaperFrame {...p}>
      <circle cx="8" cy="8" r="5.3" fill="var(--accent)" fillOpacity={0.1} />
      <path
        d="M8 2.7A5.3 5.3 0 0 0 8 13.3Z"
        fill="var(--accent)"
        fillOpacity={0.24}
        stroke="none"
      />
      <path d="M8 2.7v10.6" />
    </PaperFrame>
  ),
  'keyboard-shortcuts': (p) => (
    <PaperFrame {...p}>
      <rect
        x="1.8"
        y="3.5"
        width="12.4"
        height="9"
        rx="2.1"
        fill="var(--accent)"
        fillOpacity={0.1}
      />
      <path d="M4.3 6.5h1.3M7.3 6.5h1.4M10.4 6.5h1.3" />
      <path d="M5.1 9.6h5.8" stroke="var(--accent)" />
    </PaperFrame>
  ),
  'draft-box': (p) => (
    <PaperFrame {...p}>
      <rect x="2.2" y="3" width="11.6" height="10" rx="2" fill="var(--accent)" fillOpacity={0.1} />
      <path d="M4.8 6.4h6.4M4.8 9.4h4.2" />
    </PaperFrame>
  ),
} satisfies Record<string, SvgIconComponent>;
