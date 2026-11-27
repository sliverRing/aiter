import { NeonFrame } from '../../frames';
import type { SvgIconComponent } from '../../types';

export const workspaceNavIcons = {
  'project-folder': (p) => (
    <NeonFrame {...p}>
      <path d="M2 4.5 3.5 3h3l1.5 2H14v6.5L12.5 13H2z" fill="var(--accent)" fillOpacity={0.1} />
      <path d="M4.5 8h4" stroke="var(--accent-alt)" />
    </NeonFrame>
  ),
  'sidebar-toggle': (p) => (
    <NeonFrame {...p}>
      <path d="M2 4.5 3.5 3H14v8.5L12.5 13H2z" />
      <rect
        x="2.5"
        y="3.5"
        width="4"
        height="9"
        fill="var(--accent)"
        fillOpacity={0.18}
        stroke="none"
      />
      <path d="M6.5 3v10" stroke="var(--accent)" />
    </NeonFrame>
  ),
  'tree-view': (p) => (
    <NeonFrame {...p}>
      <path d="M4 2.5v10.5M4 5h6M4 8.5h8.5M4 12h4.5" />
      <polygon points="11,5 12.5,3.5 14,5 12.5,6.5" fill="var(--accent-alt)" stroke="none" />
    </NeonFrame>
  ),
  'git-changes': (p) => (
    <NeonFrame {...p}>
      <polygon points="4.5,2.5 6.2,4.2 4.5,5.9 2.8,4.2" fill="var(--accent)" stroke="none" />
      <polygon points="4.5,10.1 6.2,11.8 4.5,13.5 2.8,11.8" stroke="var(--accent)" />
      <polygon points="11.5,4.8 13.2,6.5 11.5,8.2 9.8,6.5" fill="var(--accent-alt)" stroke="none" />
      <path d="M4.5 6v4M6.2 4.2H9.5l2 1.2" />
    </NeonFrame>
  ),
  search: (p) => (
    <NeonFrame {...p}>
      <polygon
        points="5,2.5 9,2.5 11.5,5 11.5,9 9,11.5 5,11.5 2.5,9 2.5,5"
        fill="var(--accent)"
        fillOpacity={0.09}
      />
      <path d="m10.5 10.5 3.2 3.2" stroke="var(--accent-alt)" />
    </NeonFrame>
  ),
  plus: (p) => (
    <NeonFrame {...p}>
      <path d="M8 2.8v3.5M8 9.7v3.5M2.8 8h3.5M9.7 8h3.5" />
      <polygon points="8,6.5 9.5,8 8,9.5 6.5,8" fill="var(--accent-alt)" stroke="none" />
    </NeonFrame>
  ),
  close: (p) => (
    <NeonFrame {...p}>
      <path d="m3.5 3.5 3 3M9.5 9.5l3 3M12.5 3.5l-3 3M6.5 9.5l-3 3" />
      <polygon points="8,6.7 9.3,8 8,9.3 6.7,8" fill="var(--accent-alt)" stroke="none" />
    </NeonFrame>
  ),
  settings: (p) => (
    <NeonFrame {...p}>
      <polygon
        points="5.2,2.5 10.8,2.5 13.5,8 10.8,13.5 5.2,13.5 2.5,8"
        fill="var(--accent)"
        fillOpacity={0.08}
      />
      <polygon points="8,5.8 10.2,8 8,10.2 5.8,8" stroke="var(--accent-alt)" />
    </NeonFrame>
  ),
  'skin-switcher': (p) => (
    <NeonFrame {...p}>
      <polygon points="5,2.5 11,2.5 13.5,5 13.5,11 11,13.5 5,13.5 2.5,11 2.5,5" />
      <path d="M8 2.5v11" stroke="var(--accent)" />
      <polygon
        points="8,4 12,6 12,10 8,12"
        fill="var(--accent-alt)"
        fillOpacity={0.32}
        stroke="none"
      />
    </NeonFrame>
  ),
  'keyboard-shortcuts': (p) => (
    <NeonFrame {...p}>
      <path d="M2 4.8 3.4 3.5H14v7.7L12.6 12.5H2z" fill="var(--accent)" fillOpacity={0.09} />
      <path d="M4.3 6.5h1.4M7.3 6.5h1.4M10.3 6.5h1.4" stroke="var(--accent)" />
      <path d="M5 9.6h6" stroke="var(--accent-alt)" />
    </NeonFrame>
  ),
  'draft-box': (p) => (
    <NeonFrame {...p}>
      <path d="M2 4.5 3.5 3H14v8.5L12.5 13H2z" fill="var(--accent)" fillOpacity={0.08} />
      <path d="M5 6.5h6" stroke="var(--accent)" />
      <path d="M5 9.5h4" stroke="var(--accent-alt)" />
    </NeonFrame>
  ),
} satisfies Record<string, SvgIconComponent>;
