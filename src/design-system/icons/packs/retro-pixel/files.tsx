import { PixelFrame } from '../../frames';
import type { SvgIconComponent } from '../../types';

export const fileSystemIcons = {
  'folder-closed': (p) => (
    <PixelFrame {...p}>
      <rect x="2" y="3" width="5" height="2" />
      <rect x="2" y="5" width="12" height="8" fillOpacity={0.28} />
      <rect x="2" y="5" width="12" height="1" />
      <rect x="2" y="12" width="12" height="1" />
      <rect x="2" y="5" width="1" height="8" />
      <rect x="13" y="5" width="1" height="8" />
    </PixelFrame>
  ),
  'folder-open': (p) => (
    <PixelFrame {...p}>
      <rect x="2" y="3" width="5" height="2" />
      <rect x="2" y="5" width="11" height="2" fillOpacity={0.5} />
      <rect x="3" y="7" width="11" height="6" fill="var(--accent-alt)" fillOpacity={0.38} />
      <rect x="2" y="7" width="1" height="6" />
      <rect x="3" y="12" width="11" height="1" />
    </PixelFrame>
  ),
  'file-generic': (p) => (
    <PixelFrame {...p}>
      <rect x="3" y="2" width="7" height="1" />
      <rect x="10" y="3" width="2" height="2" fill="var(--accent-alt)" />
      <rect x="3" y="3" width="1" height="10" />
      <rect x="12" y="5" width="1" height="8" />
      <rect x="3" y="13" width="10" height="1" />
      <rect x="4" y="3" width="6" height="10" fillOpacity={0.14} />
    </PixelFrame>
  ),
  'file-code': (p) => (
    <PixelFrame {...p}>
      <rect x="3" y="2" width="7" height="1" />
      <rect x="3" y="3" width="1" height="10" />
      <rect x="12" y="4" width="1" height="9" />
      <rect x="3" y="13" width="10" height="1" />
      <rect x="5" y="7" width="2" height="1" fill="var(--accent-alt)" />
      <rect x="5" y="9" width="2" height="1" fill="var(--accent-alt)" />
      <rect x="9" y="7" width="2" height="1" fill="var(--accent)" />
      <rect x="9" y="9" width="2" height="1" fill="var(--accent)" />
    </PixelFrame>
  ),
  'file-config': (p) => (
    <PixelFrame {...p}>
      <rect x="3" y="2" width="9" height="1" />
      <rect x="3" y="3" width="1" height="10" />
      <rect x="12" y="3" width="1" height="10" />
      <rect x="3" y="13" width="10" height="1" />
      <rect x="5" y="6" width="6" height="1" fill="var(--accent)" />
      <rect x="5" y="9" width="4" height="1" fill="var(--accent-alt)" />
    </PixelFrame>
  ),
  'file-markdown': (p) => (
    <PixelFrame {...p}>
      <rect x="2" y="3" width="12" height="1" />
      <rect x="2" y="12" width="12" height="1" />
      <rect x="2" y="4" width="1" height="8" />
      <rect x="13" y="4" width="1" height="8" />
      <rect x="4" y="6" width="1" height="4" />
      <rect x="5" y="7" width="1" height="1" />
      <rect x="6" y="8" width="1" height="1" />
      <rect x="7" y="7" width="1" height="1" />
      <rect x="8" y="6" width="1" height="4" />
      <rect x="11" y="6" width="1" height="4" fill="var(--accent-alt)" />
    </PixelFrame>
  ),
  'file-image': (p) => (
    <PixelFrame {...p}>
      <rect x="2" y="3" width="12" height="1" />
      <rect x="2" y="12" width="12" height="1" />
      <rect x="2" y="4" width="1" height="8" />
      <rect x="13" y="4" width="1" height="8" />
      <rect x="5" y="5" width="2" height="2" fill="var(--accent)" />
      <rect x="4" y="10" width="2" height="2" />
      <rect x="6" y="8" width="2" height="4" />
      <rect x="8" y="9" width="4" height="3" fillOpacity={0.65} />
    </PixelFrame>
  ),
  'file-new': (p) => (
    <PixelFrame {...p}>
      <rect x="3" y="2" width="7" height="1" />
      <rect x="3" y="3" width="1" height="10" />
      <rect x="12" y="4" width="1" height="9" />
      <rect x="3" y="13" width="10" height="1" />
      <rect x="7" y="6" width="2" height="5" fill="var(--accent)" />
      <rect x="5" y="8" width="6" height="1" fill="var(--accent)" />
    </PixelFrame>
  ),
  'folder-new': (p) => (
    <PixelFrame {...p}>
      <rect x="2" y="3" width="5" height="2" />
      <rect x="2" y="5" width="12" height="8" fillOpacity={0.22} />
      <rect x="2" y="5" width="12" height="1" />
      <rect x="2" y="12" width="12" height="1" />
      <rect x="2" y="5" width="1" height="8" />
      <rect x="13" y="5" width="1" height="8" />
      <rect x="7" y="7" width="2" height="4" fill="var(--accent)" />
      <rect x="6" y="8" width="4" height="2" fill="var(--accent)" />
    </PixelFrame>
  ),
  trash: (p) => (
    <PixelFrame {...p}>
      <rect x="6" y="2" width="4" height="1" />
      <rect x="3" y="4" width="10" height="1" />
      <rect x="4" y="5" width="1" height="8" />
      <rect x="11" y="5" width="1" height="8" />
      <rect x="5" y="12" width="6" height="1" />
      <rect x="6" y="7" width="1" height="4" fill="var(--accent)" />
      <rect x="9" y="7" width="1" height="4" fill="var(--accent)" />
    </PixelFrame>
  ),
  'reveal-os': (p) => (
    <PixelFrame {...p}>
      <rect x="9" y="2" width="5" height="1" fill="var(--accent-alt)" />
      <rect x="13" y="3" width="1" height="4" fill="var(--accent-alt)" />
      <rect x="10" y="4" width="2" height="2" fill="var(--accent-alt)" />
      <rect x="8" y="6" width="2" height="2" fill="var(--accent-alt)" />
      <rect x="3" y="4" width="4" height="1" />
      <rect x="3" y="5" width="1" height="8" />
      <rect x="4" y="12" width="8" height="1" />
      <rect x="11" y="9" width="1" height="3" />
    </PixelFrame>
  ),
} satisfies Record<string, SvgIconComponent>;
