import { ArcadeFrame } from '../../frames';
import type { SvgIconComponent } from '../../types';

export const fileSystemIcons = {
  'folder-closed': (p) => (
    <ArcadeFrame {...p}>
      <path d="M2 3.5h4.8l1.2 1.5H14v8H2v-9.5z" fill="currentColor" fillOpacity={0.12} />
      <path d="M2.5 6.8h11" stroke="var(--accent-alt)" />
    </ArcadeFrame>
  ),
  'folder-open': (p) => (
    <ArcadeFrame {...p}>
      <path d="M2 3.5h4.5l1.2 1.5H13v2H4.2L2 12.5V3.5z" />
      <path d="M2.2 12.8 4.4 7h10l-2 5.8H2.2z" fill="var(--accent-alt)" fillOpacity={0.22} />
    </ArcadeFrame>
  ),
  'file-generic': (p) => (
    <ArcadeFrame {...p}>
      <path d="M3.5 2.5h6l3 3v8h-9v-11z" fill="currentColor" fillOpacity={0.09} />
      <path d="M9.5 2.5v3h3" stroke="var(--accent-alt)" />
    </ArcadeFrame>
  ),
  'file-code': (p) => (
    <ArcadeFrame {...p}>
      <path d="M3.5 2.5h6l3 3v8h-9v-11z" fill="currentColor" fillOpacity={0.09} />
      <path d="M6.4 7.8 4.8 9.2l1.6 1.4M9.6 7.8l1.6 1.4-1.6 1.4" stroke="var(--accent)" />
    </ArcadeFrame>
  ),
  'file-config': (p) => (
    <ArcadeFrame {...p}>
      <path d="M3.5 2.5h6l3 3v8h-9v-11z" fill="currentColor" fillOpacity={0.09} />
      <path d="M5.5 8h5M5.5 10.6h3" stroke="var(--accent-alt)" />
    </ArcadeFrame>
  ),
  'file-markdown': (p) => (
    <ArcadeFrame {...p}>
      <path d="M2 3.5h12v9H2z" fill="currentColor" fillOpacity={0.09} />
      <path d="M4.5 10V6l2 2.2L8.5 6v4" />
      <path d="M11.3 6v4m0 0-1.2-1.2m1.2 1.2 1.2-1.2" stroke="var(--accent)" />
    </ArcadeFrame>
  ),
  'file-image': (p) => (
    <ArcadeFrame {...p}>
      <path d="M2.5 3h11v10h-11z" fill="currentColor" fillOpacity={0.09} />
      <rect x="4.8" y="5" width="2" height="2" fill="var(--accent-alt)" stroke="none" />
      <path d="M3 11.5 6.5 8 8.8 10 10.8 8.2 13 11.5" />
    </ArcadeFrame>
  ),
  'file-new': (p) => (
    <ArcadeFrame {...p}>
      <path d="M3.5 2.5h5.8l3.2 3.2V13.5h-9v-11z" fill="currentColor" fillOpacity={0.09} />
      <path d="M8 6.8v4.2M5.9 8.9h4.2" stroke="var(--accent)" />
    </ArcadeFrame>
  ),
  'folder-new': (p) => (
    <ArcadeFrame {...p}>
      <path d="M2 3.5h4.5l1.3 1.5H14v8H2v-9.5z" fill="currentColor" fillOpacity={0.12} />
      <path d="M8 7v3.8M6.1 8.9h3.8" stroke="var(--accent)" />
    </ArcadeFrame>
  ),
  trash: (p) => (
    <ArcadeFrame {...p}>
      <path
        d="M3 4.5h10M6 4.5V2.8h4v1.7M4.5 4.5l.6 8.8h5.8l.6-8.8"
        fill="currentColor"
        fillOpacity={0.09}
      />
      <path d="M6.8 7v4.2M9.2 7v4.2" stroke="var(--accent)" />
    </ArcadeFrame>
  ),
  'reveal-os': (p) => (
    <ArcadeFrame {...p}>
      <path d="M9.5 2.5h4v4M13.5 2.5 7.5 8.5" stroke="var(--accent-alt)" />
      <path d="M12.5 9.2v4H2.8V3.5h4" />
    </ArcadeFrame>
  ),
} satisfies Record<string, SvgIconComponent>;
