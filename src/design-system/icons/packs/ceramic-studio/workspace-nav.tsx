import { CeramicFrame } from '../../frames';
import type { SvgIconComponent } from '../../types';

export const workspaceNavIcons = {
  'project-folder': (p) => (
    <CeramicFrame {...p}>
      <path
        d="M2.2 4.2a1 1 0 0 1 1-1h2.8l1.2 1.4h5.6a1 1 0 0 1 1 1v5.8a1 1 0 0 1-1 1H3.2a1 1 0 0 1-1-1V4.2Z"
        fill="currentColor"
        fillOpacity={0.07}
      />
      <path d="M2.2 6.8h11.6" />
      <circle cx="11.4" cy="5.2" r="0.9" fill="var(--accent-alt)" stroke="none" />
    </CeramicFrame>
  ),
  'sidebar-toggle': (p) => (
    <CeramicFrame {...p}>
      <rect x="2" y="3" width="12" height="10" rx="1.6" />
      <rect
        x="2.6"
        y="3.6"
        width="3.6"
        height="8.8"
        rx="1"
        fill="var(--accent)"
        fillOpacity={0.14}
        stroke="none"
      />
      <path d="M6.2 3v10" />
    </CeramicFrame>
  ),
  'tree-view': (p) => (
    <CeramicFrame {...p}>
      <path d="M3.8 2.8v9.8" stroke="var(--accent)" />
      <path d="M3.8 5.2h8.2M3.8 8.8h6.6M3.8 12.4h5" />
      <circle cx="3.8" cy="5.2" r="1" fill="var(--accent-alt)" stroke="none" />
    </CeramicFrame>
  ),
  'git-changes': (p) => (
    <CeramicFrame {...p}>
      <circle cx="4.5" cy="4.2" r="1.5" fill="var(--accent)" fillOpacity={0.18} />
      <circle cx="4.5" cy="11.8" r="1.5" />
      <circle cx="11.5" cy="6.6" r="1.5" fill="var(--accent-alt)" fillOpacity={0.22} />
      <path d="M4.5 5.7v4.6M6 4.2h3.5a2 2 0 0 1 2 2v-.9" />
    </CeramicFrame>
  ),
  search: (p) => (
    <CeramicFrame {...p}>
      <circle cx="7" cy="7" r="4.2" fill="currentColor" fillOpacity={0.06} />
      <circle cx="7" cy="7" r="1.2" fill="var(--accent)" fillOpacity={0.22} stroke="none" />
      <path d="m10.2 10.2 3.3 3.3" stroke="var(--accent-alt)" />
    </CeramicFrame>
  ),
  plus: (p) => (
    <CeramicFrame {...p}>
      <path d="M8 3.2v9.6M3.2 8h9.6" />
    </CeramicFrame>
  ),
  close: (p) => (
    <CeramicFrame {...p}>
      <path d="m4.2 4.2 7.6 7.6M11.8 4.2l-7.6 7.6" />
    </CeramicFrame>
  ),
  settings: (p) => (
    <CeramicFrame {...p}>
      <rect
        x="2.6"
        y="2.6"
        width="10.8"
        height="10.8"
        rx="5.4"
        fill="currentColor"
        fillOpacity={0.06}
      />
      <circle cx="8" cy="8" r="2.1" stroke="var(--accent)" />
      <path d="M8 2.6v2.2" stroke="var(--accent-alt)" />
      <path d="M8 11.8v1.6M2.6 8h1.6M11.8 8h1.6" strokeOpacity={0.6} />
    </CeramicFrame>
  ),
  'skin-switcher': (p) => (
    <CeramicFrame {...p}>
      <rect
        x="2.5"
        y="2.5"
        width="11"
        height="11"
        rx="2.2"
        fill="currentColor"
        fillOpacity={0.06}
      />
      <path d="M8 2.5v11" />
      <circle cx="5.3" cy="8" r="1.2" fill="var(--accent)" stroke="none" />
      <circle cx="10.7" cy="8" r="1.2" fill="var(--accent-alt)" stroke="none" />
    </CeramicFrame>
  ),
  'keyboard-shortcuts': (p) => (
    <CeramicFrame {...p}>
      <rect
        x="1.8"
        y="3.5"
        width="12.4"
        height="9"
        rx="1.6"
        fill="currentColor"
        fillOpacity={0.06}
      />
      <path d="M4.2 6.5h1.5M7.2 6.5h1.6M10.3 6.5h1.5" stroke="var(--accent)" />
      <path d="M4.8 9.7h6.4" />
    </CeramicFrame>
  ),
  'draft-box': (p) => (
    <CeramicFrame {...p}>
      <rect
        x="2.2"
        y="3"
        width="11.6"
        height="10"
        rx="1.6"
        fill="currentColor"
        fillOpacity={0.06}
      />
      <path d="M4.8 6.3h6.4M4.8 9.3h4" />
      <circle cx="10.8" cy="9.3" r="0.9" fill="var(--accent-alt)" stroke="none" />
    </CeramicFrame>
  ),
} satisfies Record<string, SvgIconComponent>;
