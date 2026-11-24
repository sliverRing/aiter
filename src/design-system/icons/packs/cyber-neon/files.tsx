import { NeonFrame } from '../../frames';
import type { SvgIconComponent } from '../../types';

export const fileSystemIcons = {
  'folder-closed': (p) => (
    <NeonFrame {...p}>
      <path d="M2 4.5 3.3 3h3l1.3 1.8H14v6.7L12.5 13H2z" fill="var(--accent)" fillOpacity={0.11} />
    </NeonFrame>
  ),
  'folder-open': (p) => (
    <NeonFrame {...p}>
      <path d="M2 4.5 3.3 3h2.8l1.2 1.6H13v2.2H4.2L2 12.5z" />
      <path d="M2.2 12.8 4.4 7h9.8l-2 5.8z" fill="var(--accent)" fillOpacity={0.18} />
    </NeonFrame>
  ),
  'file-generic': (p) => (
    <NeonFrame {...p}>
      <path d="M3.5 2.5H9.5l3 3v8H3.5z" fill="var(--accent)" fillOpacity={0.08} />
      <path d="M9.5 2.5v3h3" stroke="var(--accent)" />
    </NeonFrame>
  ),
  'file-code': (p) => (
    <NeonFrame {...p}>
      <path d="M3.5 2.5H9.5l3 3v8H3.5z" fill="var(--accent)" fillOpacity={0.08} />
      <path d="m6.4 7.8-1.6 1.5 1.6 1.5M9.6 7.8l1.6 1.5-1.6 1.5" stroke="var(--accent-alt)" />
    </NeonFrame>
  ),
  'file-config': (p) => (
    <NeonFrame {...p}>
      <path d="M3.5 2.5H9.5l3 3v8H3.5z" fill="var(--accent)" fillOpacity={0.08} />
      <path d="M5.5 8h5" stroke="var(--accent)" />
      <path d="M5.5 10.6h3" stroke="var(--accent-alt)" />
    </NeonFrame>
  ),
  'file-markdown': (p) => (
    <NeonFrame {...p}>
      <path d="M2 4.5 3.5 3H14v8.5L12.5 13H2z" fill="var(--accent)" fillOpacity={0.08} />
      <path d="M4.5 10.2V5.8l2 2.3 2-2.3v4.4" />
      <path d="M11.3 6v4.2m0 0-1.2-1.2m1.2 1.2 1.2-1.2" stroke="var(--accent-alt)" />
    </NeonFrame>
  ),
  'file-image': (p) => (
    <NeonFrame {...p}>
      <path d="M2.5 4.2 3.8 3H13.5v8.8L12.2 13H2.5z" fill="var(--accent)" fillOpacity={0.08} />
      <polygon points="5.8,5 7,6.2 5.8,7.4 4.6,6.2" fill="var(--accent-alt)" stroke="none" />
      <path d="m3.5 11.4 3-3 2.1 2 1.7-1.6 2.2 2.6" />
    </NeonFrame>
  ),
  'file-new': (p) => (
    <NeonFrame {...p}>
      <path d="M3.5 2.5H9.5l3 3v8H3.5z" fill="var(--accent)" fillOpacity={0.08} />
      <path d="M8 6.8v4M6 8.8h4" stroke="var(--accent)" />
    </NeonFrame>
  ),
  'folder-new': (p) => (
    <NeonFrame {...p}>
      <path d="M2 4.5 3.3 3h3l1.3 1.8H14v6.7L12.5 13H2z" fill="var(--accent)" fillOpacity={0.1} />
      <path d="M8 7v3.6M6.2 8.8h3.6" stroke="var(--accent)" />
    </NeonFrame>
  ),
  trash: (p) => (
    <NeonFrame {...p}>
      <path
        d="M3 4.5h10M6 4.5V2.8h4v1.7M4.5 4.5l.6 8.8h5.8l.6-8.8"
        fill="var(--accent-alt)"
        fillOpacity={0.08}
      />
      <path d="M6.8 7v4.2M9.2 7v4.2" stroke="var(--accent-alt)" />
    </NeonFrame>
  ),
  'reveal-os': (p) => (
    <NeonFrame {...p}>
      <path d="M9.5 2.5h4v4M13.5 2.5 7.5 8.5" stroke="var(--accent)" />
      <path d="M12.5 9.2v2.6L11.2 13H2.8V3.5h4" />
    </NeonFrame>
  ),
} satisfies Record<string, SvgIconComponent>;
