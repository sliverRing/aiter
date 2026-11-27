import { PixelFrame } from '../../frames';
import type { SvgIconComponent } from '../../types';

export const workspaceNavIcons = {
  'project-folder': (p) => (
    <PixelFrame {...p}>
      <rect x="2" y="3" width="5" height="2" />
      <rect x="2" y="5" width="12" height="8" fillOpacity={0.22} />
      <rect x="2" y="5" width="12" height="1" />
      <rect x="2" y="12" width="12" height="1" />
      <rect x="2" y="5" width="1" height="8" />
      <rect x="13" y="5" width="1" height="8" />
      <rect x="4" y="7" width="8" height="1" fill="var(--accent)" />
    </PixelFrame>
  ),
  'sidebar-toggle': (p) => (
    <PixelFrame {...p}>
      <rect x="2" y="3" width="12" height="1" />
      <rect x="2" y="12" width="12" height="1" />
      <rect x="2" y="4" width="1" height="8" />
      <rect x="13" y="4" width="1" height="8" />
      <rect x="6" y="4" width="1" height="8" />
      <rect x="3" y="4" width="3" height="8" fill="var(--accent-alt)" fillOpacity={0.45} />
    </PixelFrame>
  ),
  'tree-view': (p) => (
    <PixelFrame {...p}>
      <rect x="3" y="3" width="1" height="10" />
      <rect x="4" y="5" width="8" height="1" />
      <rect x="4" y="8" width="6" height="1" />
      <rect x="4" y="11" width="7" height="1" />
      <rect x="11" y="4" width="2" height="2" fill="var(--accent)" />
    </PixelFrame>
  ),
  'git-changes': (p) => (
    <PixelFrame {...p}>
      <rect x="3" y="3" width="3" height="3" fill="var(--accent-alt)" />
      <rect x="4" y="6" width="1" height="4" />
      <rect x="3" y="10" width="3" height="3" />
      <rect x="6" y="4" width="4" height="1" />
      <rect x="10" y="5" width="3" height="3" fill="var(--accent)" />
    </PixelFrame>
  ),
  search: (p) => (
    <PixelFrame {...p}>
      <rect x="4" y="2" width="5" height="1" />
      <rect x="3" y="3" width="1" height="5" />
      <rect x="9" y="3" width="1" height="5" />
      <rect x="4" y="8" width="5" height="1" />
      <rect x="9" y="9" width="2" height="2" />
      <rect x="11" y="11" width="2" height="2" fill="var(--accent)" />
    </PixelFrame>
  ),
  plus: (p) => (
    <PixelFrame {...p}>
      <rect x="7" y="3" width="2" height="10" />
      <rect x="3" y="7" width="10" height="2" />
      <rect x="7" y="7" width="2" height="2" fill="var(--accent)" />
    </PixelFrame>
  ),
  close: (p) => (
    <PixelFrame {...p}>
      <rect x="4" y="4" width="2" height="2" />
      <rect x="10" y="4" width="2" height="2" />
      <rect x="6" y="6" width="1" height="1" />
      <rect x="9" y="6" width="1" height="1" />
      <rect x="7" y="7" width="2" height="2" fill="var(--accent)" />
      <rect x="6" y="9" width="1" height="1" />
      <rect x="9" y="9" width="1" height="1" />
      <rect x="4" y="10" width="2" height="2" />
      <rect x="10" y="10" width="2" height="2" />
    </PixelFrame>
  ),
  settings: (p) => (
    <PixelFrame {...p}>
      <rect x="7" y="2" width="2" height="2" />
      <rect x="7" y="12" width="2" height="2" />
      <rect x="2" y="7" width="2" height="2" />
      <rect x="12" y="7" width="2" height="2" />
      <rect x="4" y="4" width="8" height="8" fillOpacity={0.25} />
      <rect x="5" y="4" width="6" height="1" />
      <rect x="5" y="11" width="6" height="1" />
      <rect x="4" y="5" width="1" height="6" />
      <rect x="11" y="5" width="1" height="6" />
      <rect x="7" y="7" width="2" height="2" fill="var(--accent)" />
    </PixelFrame>
  ),
  'skin-switcher': (p) => (
    <PixelFrame {...p}>
      <rect x="4" y="2" width="8" height="1" />
      <rect x="3" y="3" width="1" height="10" />
      <rect x="12" y="3" width="1" height="10" />
      <rect x="4" y="13" width="8" height="1" />
      <rect x="4" y="3" width="4" height="10" fill="var(--accent)" fillOpacity={0.65} />
      <rect x="8" y="3" width="4" height="10" fill="var(--accent-alt)" fillOpacity={0.3} />
    </PixelFrame>
  ),
  'keyboard-shortcuts': (p) => (
    <PixelFrame {...p}>
      <rect x="2" y="4" width="12" height="1" />
      <rect x="2" y="11" width="12" height="1" />
      <rect x="2" y="5" width="1" height="6" />
      <rect x="13" y="5" width="1" height="6" />
      <rect x="4" y="6" width="2" height="1" />
      <rect x="7" y="6" width="2" height="1" />
      <rect x="10" y="6" width="2" height="1" />
      <rect x="5" y="9" width="6" height="1" fill="var(--accent)" />
    </PixelFrame>
  ),
  'draft-box': (p) => (
    <PixelFrame {...p}>
      <rect x="2" y="3" width="12" height="1" />
      <rect x="2" y="12" width="12" height="1" />
      <rect x="2" y="4" width="1" height="8" />
      <rect x="13" y="4" width="1" height="8" />
      <rect x="5" y="6" width="6" height="1" fill="var(--accent-alt)" />
      <rect x="5" y="9" width="4" height="1" />
    </PixelFrame>
  ),
} satisfies Record<string, SvgIconComponent>;
