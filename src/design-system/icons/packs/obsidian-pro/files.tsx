import { GlassFrame } from '../../GlassFrame';
import type { SvgIconComponent } from '../../types';

export const fileSystemIcons = {
  'folder-closed': (p) => (
    <GlassFrame {...p}>
      <path
        d="M2.2 4.5a1 1 0 0 1 1-1h3l1.1 1.4h5.5a1 1 0 0 1 1 1v5.8a1 1 0 0 1-1 1H3.2a1 1 0 0 1-1-1V4.5Z"
        fill="currentColor"
        fillOpacity={0.12}
      />
    </GlassFrame>
  ),
  'folder-open': (p) => (
    <GlassFrame {...p}>
      <path d="M2.2 4.5a1 1 0 0 1 1-1h2.8l1 1.3h5.3a1 1 0 0 1 1 1v1.2H4.2l-2 5.7V4.5Z" />
      <path d="M2.5 12.7 4.4 7h9.8l-1.7 5.7H2.5Z" fill="currentColor" fillOpacity={0.15} />
    </GlassFrame>
  ),
  'file-generic': (p) => (
    <GlassFrame {...p}>
      <path
        d="M4 2.5h5.2l3 3V13a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V3.5a1 1 0 0 1 1-1Z"
        fill="currentColor"
        fillOpacity={0.1}
      />
      <path d="M9.2 2.5v3h3" />
    </GlassFrame>
  ),
  'file-code': (p) => (
    <GlassFrame {...p}>
      <path
        d="M4 2.5h5.2l3 3V13a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V3.5a1 1 0 0 1 1-1Z"
        fill="currentColor"
        fillOpacity={0.1}
      />
      <path d="m6.2 7.5-1.4 1.4 1.4 1.4M9.8 7.5l1.4 1.4-1.4 1.4" />
    </GlassFrame>
  ),
  'file-config': (p) => (
    <GlassFrame {...p}>
      <path
        d="M4 2.5h5.2l3 3V13a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V3.5a1 1 0 0 1 1-1Z"
        fill="currentColor"
        fillOpacity={0.1}
      />
      <path d="M5.6 8h4.8M5.6 10.6h3" />
    </GlassFrame>
  ),
  'file-markdown': (p) => (
    <GlassFrame {...p}>
      <rect
        x="2.2"
        y="3.5"
        width="11.6"
        height="9"
        rx="1.4"
        fill="currentColor"
        fillOpacity={0.1}
      />
      <path d="M4.5 10.2V5.8l2 2.3 2-2.3v4.4M11.3 6v4.2m0 0-1.2-1.2m1.2 1.2 1.2-1.2" />
    </GlassFrame>
  ),
  'file-image': (p) => (
    <GlassFrame {...p}>
      <rect x="2.5" y="3" width="11" height="10" rx="1.4" fill="currentColor" fillOpacity={0.1} />
      <circle cx="5.8" cy="6.2" r="1" fill="currentColor" stroke="none" />
      <path d="m3.5 11.4 3-3 2.1 2 1.7-1.6 2.2 2.6" />
    </GlassFrame>
  ),
  'file-new': (p) => (
    <GlassFrame {...p}>
      <path
        d="M4 2.5h5l3 3V13a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V3.5a1 1 0 0 1 1-1Z"
        fill="currentColor"
        fillOpacity={0.1}
      />
      <path d="M8 6.8v4M6 8.8h4" />
    </GlassFrame>
  ),
  'folder-new': (p) => (
    <GlassFrame {...p}>
      <path
        d="M2.2 4.5a1 1 0 0 1 1-1h2.8l1.1 1.4h5.7a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1H3.2a1 1 0 0 1-1-1V4.5Z"
        fill="currentColor"
        fillOpacity={0.12}
      />
      <path d="M8 7v3.6M6.2 8.8h3.6" />
    </GlassFrame>
  ),
  trash: (p) => (
    <GlassFrame {...p}>
      <path
        d="M3.2 4.5h9.6M6 4.5V3h4v1.5M4.5 4.5l.6 8.3a1 1 0 0 0 1 .9h3.8a1 1 0 0 0 1-.9l.6-8.3"
        fill="currentColor"
        fillOpacity={0.1}
      />
      <path d="M6.8 7v4M9.2 7v4" />
    </GlassFrame>
  ),
  'reveal-os': (p) => (
    <GlassFrame {...p}>
      <path d="M9.5 2.8h3.7v3.7M13.2 2.8 7.5 8.5M12.5 9.2V12a1.2 1.2 0 0 1-1.2 1.2H4A1.2 1.2 0 0 1 2.8 12V4.7A1.2 1.2 0 0 1 4 3.5h2.8" />
    </GlassFrame>
  ),
} satisfies Record<string, SvgIconComponent>;
