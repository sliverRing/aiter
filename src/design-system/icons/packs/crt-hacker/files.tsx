import { CrtFrame } from '../../frames';
import type { SvgIconComponent } from '../../types';

export const fileSystemIcons = {
  'folder-closed': (p) => (
    <CrtFrame {...p}>
      <path d="M2 3.5h4.5l1.2 1.5H14v8H2z" fill="var(--accent)" fillOpacity={0.1} />
    </CrtFrame>
  ),
  'folder-open': (p) => (
    <CrtFrame {...p}>
      <path d="M2 3.5h4.2l1.2 1.5H13v2H4.2L2 12.5z" />
      <path d="M2.2 12.8 4.4 7h9.8l-1.8 5.8z" fill="var(--accent)" fillOpacity={0.16} />
    </CrtFrame>
  ),
  'file-generic': (p) => (
    <CrtFrame {...p}>
      <path d="M3.5 2.5H9.5l3 3v8H3.5z" fill="var(--accent)" fillOpacity={0.08} />
      <path d="M9.5 2.5v3h3" />
    </CrtFrame>
  ),
  'file-code': (p) => (
    <CrtFrame {...p}>
      <path d="M3.5 2.5H9.5l3 3v8H3.5z" fill="var(--accent)" fillOpacity={0.08} />
      <path d="M6.4 7.8 4.8 9.2l1.6 1.4M9.6 7.8l1.6 1.4-1.6 1.4" stroke="var(--accent-alt)" />
    </CrtFrame>
  ),
  'file-config': (p) => (
    <CrtFrame {...p}>
      <path d="M3.5 2.5H9.5l3 3v8H3.5z" fill="var(--accent)" fillOpacity={0.08} />
      <path d="M5.5 8h5M5.5 10.6h3" stroke="var(--accent-alt)" />
    </CrtFrame>
  ),
  'file-markdown': (p) => (
    <CrtFrame {...p}>
      <rect x="2" y="3" width="12" height="10" fill="var(--accent)" fillOpacity={0.08} />
      <path d="M4.5 10V6l2 2.2L8.5 6v4M11.3 6v4m0 0-1.2-1.2m1.2 1.2 1.2-1.2" />
    </CrtFrame>
  ),
  'file-image': (p) => (
    <CrtFrame {...p}>
      <rect x="2.5" y="3" width="11" height="10" fill="var(--accent)" fillOpacity={0.08} />
      <rect x="5" y="5.2" width="1.8" height="1.8" fill="var(--accent-alt)" stroke="none" />
      <path d="M3.2 11.4 6.5 8 8.8 10 10.8 8.2 12.8 11.4" />
    </CrtFrame>
  ),
  'file-new': (p) => (
    <CrtFrame {...p}>
      <path d="M3.5 2.5H9.5l3 3v8H3.5z" fill="var(--accent)" fillOpacity={0.08} />
      <path d="M8 6.8v4M6 8.8h4" stroke="var(--accent-alt)" />
    </CrtFrame>
  ),
  'folder-new': (p) => (
    <CrtFrame {...p}>
      <path d="M2 3.5h4.5l1.2 1.5H14v8H2z" fill="var(--accent)" fillOpacity={0.1} />
      <path d="M8 7v3.6M6.2 8.8h3.6" stroke="var(--accent-alt)" />
    </CrtFrame>
  ),
  trash: (p) => (
    <CrtFrame {...p}>
      <path
        d="M3 4.5h10M6 4.5V2.8h4v1.7M4.5 4.5l.6 8.8h5.8l.6-8.8"
        fill="var(--accent)"
        fillOpacity={0.08}
      />
      <path d="M6.8 7v4.2M9.2 7v4.2" />
    </CrtFrame>
  ),
  'reveal-os': (p) => (
    <CrtFrame {...p}>
      <path d="M9.5 2.5h4v4M13.5 2.5 7.5 8.5" stroke="var(--accent-alt)" />
      <path d="M12.5 9.2v4H2.8V3.5h4" />
    </CrtFrame>
  ),
} satisfies Record<string, SvgIconComponent>;
