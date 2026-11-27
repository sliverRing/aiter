import { FieldFrame } from '../../frames';
import type { SvgIconComponent } from '../../types';

export const fileSystemIcons = {
  'folder-closed': (p) => (
    <FieldFrame {...p}>
      <path
        d="M2.2 4.2 3.2 3.2h3.1l1.2 1.4h5.3l1 1v6.2l-1 1H3.2l-1-1V4.2Z"
        fill="currentColor"
        fillOpacity={0.11}
      />
      <path d="M10.4 6.2h2" stroke="var(--accent-alt)" />
    </FieldFrame>
  ),
  'folder-open': (p) => (
    <FieldFrame {...p}>
      <path d="M2.2 4.2 3.2 3.2h2.9l1.1 1.3h5.1l1 1v1.3H4.1L2.2 12.4V4.2Z" />
      <path d="M2.4 12.8 4.2 6.8h9.8l-1.6 6H2.4Z" fill="var(--accent-alt)" fillOpacity={0.16} />
    </FieldFrame>
  ),
  'file-generic': (p) => (
    <FieldFrame {...p}>
      <path d="M3.4 2.5h5.8l3.2 3.2v7.8H3.4V2.5Z" fill="currentColor" fillOpacity={0.09} />
      <path d="M9.2 2.5v3.2h3.2" stroke="var(--accent-alt)" />
    </FieldFrame>
  ),
  'file-code': (p) => (
    <FieldFrame {...p}>
      <path d="M3.4 2.5h5.8l3.2 3.2v7.8H3.4V2.5Z" fill="currentColor" fillOpacity={0.09} />
      <path d="m6.2 7.4-1.5 1.5 1.5 1.5M9.6 7.4l1.5 1.5-1.5 1.5" stroke="var(--accent-alt)" />
    </FieldFrame>
  ),
  'file-config': (p) => (
    <FieldFrame {...p}>
      <path d="M3.4 2.5h5.8l3.2 3.2v7.8H3.4V2.5Z" fill="currentColor" fillOpacity={0.09} />
      <path d="M5.2 7.8h5.2M5.2 10.6h3.4" />
      <rect x="8.8" y="7" width="1.6" height="1.6" fill="var(--accent)" stroke="none" />
    </FieldFrame>
  ),
  'file-markdown': (p) => (
    <FieldFrame {...p}>
      <path
        d="M2.2 4.2 3 3.4h10l.8.8v7.6l-.8.8H3l-.8-.8V4.2Z"
        fill="currentColor"
        fillOpacity={0.09}
      />
      <path d="M4.4 10.3V5.7l2 2.2 2-2.2v4.6M11.3 5.8v4.3m0 0-1.2-1.2m1.2 1.2 1.2-1.2" />
    </FieldFrame>
  ),
  'file-image': (p) => (
    <FieldFrame {...p}>
      <path
        d="M2.5 3.6 3.3 2.8h9.4l.8.8v8.8l-.8.8H3.3l-.8-.8V3.6Z"
        fill="currentColor"
        fillOpacity={0.09}
      />
      <circle cx="5.7" cy="6.1" r="1" fill="var(--accent-alt)" stroke="none" />
      <path d="m3.5 11.5 3-3 2 1.9 1.8-1.7 2.2 2.8" />
    </FieldFrame>
  ),
  'file-new': (p) => (
    <FieldFrame {...p}>
      <path d="M3.4 2.5h5.6l3.2 3.2v7.8H3.4V2.5Z" fill="currentColor" fillOpacity={0.09} />
      <path d="M7.9 6.6v4.2M5.8 8.7h4.2" stroke="var(--accent)" />
    </FieldFrame>
  ),
  'folder-new': (p) => (
    <FieldFrame {...p}>
      <path
        d="M2.2 4.2 3.2 3.2h2.9l1.1 1.4h5.6l1 1v6.2l-1 1H3.2l-1-1V4.2Z"
        fill="currentColor"
        fillOpacity={0.11}
      />
      <path d="M8 6.8v3.8M6.1 8.7h3.8" stroke="var(--accent)" />
    </FieldFrame>
  ),
  trash: (p) => (
    <FieldFrame {...p}>
      <path
        d="M3.2 4.5h9.6M6 4.5V2.9h4v1.6M4.5 4.5l.6 8.4h5.8l.6-8.4"
        fill="currentColor"
        fillOpacity={0.09}
      />
      <path d="M6.8 6.8v4.2M9.2 6.8v4.2" />
    </FieldFrame>
  ),
  'reveal-os': (p) => (
    <FieldFrame {...p}>
      <path d="M9.4 2.8h3.8v3.8M13.2 2.8 7.6 8.4" stroke="var(--accent)" />
      <path d="M12.6 9.2v3.2l-.8.8H3.6l-.8-.8V4.4l.8-.8h3.2" />
    </FieldFrame>
  ),
} satisfies Record<string, SvgIconComponent>;
