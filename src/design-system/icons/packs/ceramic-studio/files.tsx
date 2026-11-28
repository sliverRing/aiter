import { CeramicFrame } from '../../frames';
import type { SvgIconComponent } from '../../types';

export const fileSystemIcons = {
  'folder-closed': (p) => (
    <CeramicFrame {...p}>
      <path
        d="M2.2 4.2a1 1 0 0 1 1-1h2.8l1.2 1.4h5.6a1 1 0 0 1 1 1v5.8a1 1 0 0 1-1 1H3.2a1 1 0 0 1-1-1V4.2Z"
        fill="currentColor"
        fillOpacity={0.08}
      />
      <path d="M10.2 6.4h2" stroke="var(--accent)" />
    </CeramicFrame>
  ),
  'folder-open': (p) => (
    <CeramicFrame {...p}>
      <path d="M2.2 4.2a1 1 0 0 1 1-1h2.7l1.1 1.3h5.3a1 1 0 0 1 1 1v1.3H4L2.2 12.4V4.2Z" />
      <path d="M2.4 12.8 4.1 6.8h9.7l-1.5 6H2.4Z" fill="var(--accent)" fillOpacity={0.13} />
    </CeramicFrame>
  ),
  'file-generic': (p) => (
    <CeramicFrame {...p}>
      <path d="M3.4 2.5h5.8l3.2 3.2v7.8H3.4V2.5Z" fill="currentColor" fillOpacity={0.06} />
      <path d="M9.2 2.5v3.2h3.2" stroke="var(--accent)" />
    </CeramicFrame>
  ),
  'file-code': (p) => (
    <CeramicFrame {...p}>
      <path d="M3.4 2.5h5.8l3.2 3.2v7.8H3.4V2.5Z" fill="currentColor" fillOpacity={0.06} />
      <path d="m6.2 7.4-1.5 1.5 1.5 1.5M9.6 7.4l1.5 1.5-1.5 1.5" stroke="var(--accent)" />
    </CeramicFrame>
  ),
  'file-config': (p) => (
    <CeramicFrame {...p}>
      <path d="M3.4 2.5h5.8l3.2 3.2v7.8H3.4V2.5Z" fill="currentColor" fillOpacity={0.06} />
      <path d="M5.2 7.8h5.2M5.2 10.6h3.4" />
      <circle cx="9.6" cy="7.8" r="0.9" fill="var(--accent-alt)" stroke="none" />
    </CeramicFrame>
  ),
  'file-markdown': (p) => (
    <CeramicFrame {...p}>
      <rect
        x="2.2"
        y="3.4"
        width="11.6"
        height="9.2"
        rx="1.4"
        fill="currentColor"
        fillOpacity={0.06}
      />
      <path d="M4.4 10.3V5.7l2 2.2 2-2.2v4.6M11.3 5.8v4.3m0 0-1.2-1.2m1.2 1.2 1.2-1.2" />
    </CeramicFrame>
  ),
  'file-image': (p) => (
    <CeramicFrame {...p}>
      <rect
        x="2.5"
        y="2.8"
        width="11"
        height="10.4"
        rx="1.6"
        fill="currentColor"
        fillOpacity={0.06}
      />
      <circle cx="5.7" cy="6.1" r="1" fill="var(--accent-alt)" stroke="none" />
      <path d="m3.5 11.5 3-3 2 1.9 1.8-1.7 2.2 2.8" />
    </CeramicFrame>
  ),
  'file-new': (p) => (
    <CeramicFrame {...p}>
      <path d="M3.4 2.5h5.6l3.2 3.2v7.8H3.4V2.5Z" fill="currentColor" fillOpacity={0.06} />
      <path d="M7.9 6.6v4.2M5.8 8.7h4.2" stroke="var(--accent)" />
    </CeramicFrame>
  ),
  'folder-new': (p) => (
    <CeramicFrame {...p}>
      <path
        d="M2.2 4.2a1 1 0 0 1 1-1h2.7l1.1 1.4h5.8a1 1 0 0 1 1 1v5.8a1 1 0 0 1-1 1H3.2a1 1 0 0 1-1-1V4.2Z"
        fill="currentColor"
        fillOpacity={0.08}
      />
      <path d="M8 6.8v3.8M6.1 8.7h3.8" stroke="var(--accent)" />
    </CeramicFrame>
  ),
  trash: (p) => (
    <CeramicFrame {...p}>
      <path
        d="M3.2 4.5h9.6M6 4.5V2.9h4v1.6M4.5 4.5l.6 8.4h5.8l.6-8.4"
        fill="currentColor"
        fillOpacity={0.06}
      />
      <path d="M6.8 6.8v4.2M9.2 6.8v4.2" />
    </CeramicFrame>
  ),
  'reveal-os': (p) => (
    <CeramicFrame {...p}>
      <path d="M9.4 2.8h3.8v3.8M13.2 2.8 7.6 8.4" stroke="var(--accent)" />
      <path d="M12.6 9.2v3.2a.8.8 0 0 1-.8.8H3.6a.8.8 0 0 1-.8-.8V4.4a.8.8 0 0 1 .8-.8h3.2" />
    </CeramicFrame>
  ),
} satisfies Record<string, SvgIconComponent>;
