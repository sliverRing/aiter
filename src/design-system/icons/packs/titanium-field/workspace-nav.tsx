import { FieldFrame } from '../../frames';
import type { SvgIconComponent } from '../../types';

export const workspaceNavIcons = {
  'project-folder': (p) => (
    <FieldFrame {...p}>
      <path
        d="M2 4.2 3 3.2h3.1l1.2 1.4H13l1 1v6.2l-1 1H3l-1-1V4.2Z"
        fill="currentColor"
        fillOpacity={0.11}
      />
      <path d="M2 7h12" />
      <rect x="10.6" y="4.8" width="1.8" height="1.2" fill="var(--accent)" stroke="none" />
    </FieldFrame>
  ),
  'sidebar-toggle': (p) => (
    <FieldFrame {...p}>
      <path d="M2 3.8 2.8 3h10.4l.8.8v8.4l-.8.8H2.8l-.8-.8V3.8Z" />
      <rect
        x="2.6"
        y="3.6"
        width="3.6"
        height="8.8"
        fill="var(--accent-alt)"
        fillOpacity={0.18}
        stroke="none"
      />
      <path d="M6.2 3v10" />
    </FieldFrame>
  ),
  'tree-view': (p) => (
    <FieldFrame {...p}>
      <path d="M3.8 2.8v9.8" stroke="var(--accent-alt)" />
      <path d="M3.8 5.4h8.4M3.8 9h6.8M3.8 12.6h5.2" />
    </FieldFrame>
  ),
  'git-changes': (p) => (
    <FieldFrame {...p}>
      <rect x="3.2" y="2.8" width="2.6" height="2.6" fill="var(--accent-alt)" fillOpacity={0.22} />
      <rect x="3.2" y="10.6" width="2.6" height="2.6" />
      <rect x="10.2" y="5.2" width="2.6" height="2.6" fill="var(--accent)" fillOpacity={0.25} />
      <path d="M4.5 5.4v5.2M5.8 4.1h4.2l1.5 1.1" />
    </FieldFrame>
  ),
  search: (p) => (
    <FieldFrame {...p}>
      <circle cx="7" cy="7" r="4.2" fill="currentColor" fillOpacity={0.09} />
      <path d="M7 4.2v1.2" stroke="var(--accent-alt)" />
      <path d="m10.1 10.1 3.4 3.4" stroke="var(--accent)" />
    </FieldFrame>
  ),
  plus: (p) => (
    <FieldFrame {...p}>
      <path d="M8 3v10M3 8h10" />
    </FieldFrame>
  ),
  close: (p) => (
    <FieldFrame {...p}>
      <path d="m4.1 4.1 7.8 7.8M11.9 4.1l-7.8 7.8" />
    </FieldFrame>
  ),
  settings: (p) => (
    <FieldFrame {...p}>
      <circle cx="8" cy="8" r="5" fill="currentColor" fillOpacity={0.09} />
      <circle cx="8" cy="8" r="1.8" fill="var(--accent-alt)" fillOpacity={0.28} />
      <path d="M8 3v2.2" stroke="var(--accent)" />
      <path d="M8 12.2v.8M3 8h.8M12.2 8h.8" strokeOpacity={0.65} />
    </FieldFrame>
  ),
  'skin-switcher': (p) => (
    <FieldFrame {...p}>
      <polygon
        points="4.8,2.6 11.2,2.6 13.4,4.8 13.4,11.2 11.2,13.4 4.8,13.4 2.6,11.2 2.6,4.8"
        fill="currentColor"
        fillOpacity={0.09}
      />
      <path d="M8 2.6v10.8" />
      <circle cx="5.5" cy="8" r="1.2" fill="var(--accent)" stroke="none" />
      <circle cx="10.5" cy="8" r="1.2" fill="var(--accent-alt)" stroke="none" />
    </FieldFrame>
  ),
  'keyboard-shortcuts': (p) => (
    <FieldFrame {...p}>
      <path
        d="M1.8 4.3 2.6 3.5h10.8l.8.8v7.4l-.8.8H2.6l-.8-.8V4.3Z"
        fill="currentColor"
        fillOpacity={0.09}
      />
      <path d="M4.2 6.5h1.5M7.2 6.5h1.6M10.3 6.5h1.5" stroke="var(--accent-alt)" />
      <path d="M4.8 9.7h6.4" />
    </FieldFrame>
  ),
  'draft-box': (p) => (
    <FieldFrame {...p}>
      <path
        d="M2.2 3.8 3 3h10l.8.8v8.4l-.8.8H3l-.8-.8V3.8Z"
        fill="currentColor"
        fillOpacity={0.09}
      />
      <path d="M4.8 6.3h6.4M4.8 9.3h4" />
      <rect x="10" y="8.6" width="1.4" height="1.4" fill="var(--accent)" stroke="none" />
    </FieldFrame>
  ),
} satisfies Record<string, SvgIconComponent>;
