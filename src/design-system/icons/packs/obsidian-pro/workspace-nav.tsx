import { GlassFrame } from '../../GlassFrame';
import type { SvgIconComponent } from '../../types';

export const workspaceNavIcons = {
  'project-folder': (p) => (
    <GlassFrame {...p}>
      <path
        d="M2 4.5a1 1 0 0 1 1-1h3.1l1.2 1.4H13a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1v-7.4Z"
        fill="currentColor"
        fillOpacity={0.12}
      />
      <path d="M2 7h12" />
    </GlassFrame>
  ),
  'sidebar-toggle': (p) => (
    <GlassFrame {...p}>
      <rect x="2" y="3" width="12" height="10" rx="1.6" />
      <rect x="2" y="3" width="4.2" height="10" rx="1.2" fill="currentColor" fillOpacity={0.14} />
      <path d="M6.2 3v10" />
    </GlassFrame>
  ),
  'tree-view': (p) => (
    <GlassFrame {...p}>
      <path d="M4 3v9.5" />
      <path d="M4 5.5h8" />
      <path d="M4 9h6.5" />
      <path d="M4 12.5h5" />
    </GlassFrame>
  ),
  'git-changes': (p) => (
    <GlassFrame {...p}>
      <circle cx="4.5" cy="4" r="1.4" fill="currentColor" fillOpacity={0.16} />
      <circle cx="4.5" cy="12" r="1.4" />
      <circle cx="11.5" cy="6.5" r="1.4" fill="currentColor" fillOpacity={0.16} />
      <path d="M4.5 5.4v5.2M5.9 4.5h3.2a2.4 2.4 0 0 1 2.4 2.4" />
    </GlassFrame>
  ),
  search: (p) => (
    <GlassFrame {...p}>
      <circle cx="7" cy="7" r="4.2" fill="currentColor" fillOpacity={0.1} />
      <path d="m10.2 10.2 3.3 3.3" />
    </GlassFrame>
  ),
  plus: (p) => (
    <GlassFrame {...p}>
      <path d="M8 3.2v9.6M3.2 8h9.6" />
    </GlassFrame>
  ),
  close: (p) => (
    <GlassFrame {...p}>
      <path d="m4.2 4.2 7.6 7.6M11.8 4.2l-7.6 7.6" />
    </GlassFrame>
  ),
  settings: (p) => (
    <GlassFrame {...p}>
      <circle cx="8" cy="8" r="2.2" fill="currentColor" fillOpacity={0.14} />
      <path d="M8 2.2v1.3M8 12.5v1.3M2.2 8h1.3M12.5 8h1.3M3.9 3.9l.9.9M11.2 11.2l.9.9M12.1 3.9l-.9.9M4.8 11.2l-.9.9" />
    </GlassFrame>
  ),
  'skin-switcher': (p) => (
    <GlassFrame {...p}>
      <circle cx="8" cy="8" r="5.2" fill="currentColor" fillOpacity={0.1} />
      <path d="M8 2.8A5.2 5.2 0 0 0 8 13.2Z" fill="currentColor" fillOpacity={0.28} stroke="none" />
      <path d="M8 2.8v10.4" />
    </GlassFrame>
  ),
  'keyboard-shortcuts': (p) => (
    <GlassFrame {...p}>
      <rect
        x="1.8"
        y="3.5"
        width="12.4"
        height="9"
        rx="1.8"
        fill="currentColor"
        fillOpacity={0.1}
      />
      <path d="M4.3 6.5h1.3M7.3 6.5h1.4M10.4 6.5h1.3M5.1 9.6h5.8" />
    </GlassFrame>
  ),
  'draft-box': (p) => (
    <GlassFrame {...p}>
      <rect x="2.2" y="3" width="11.6" height="10" rx="1.8" fill="currentColor" fillOpacity={0.1} />
      <path d="M5 6.3h6M5 9.3h3.8" />
    </GlassFrame>
  ),
} satisfies Record<string, SvgIconComponent>;
