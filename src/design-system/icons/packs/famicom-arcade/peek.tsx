import { ArcadeFrame } from '../../frames';
import type { SvgIconComponent } from '../../types';

export const peekIcons = {
  'view-code': (p) => (
    <ArcadeFrame {...p}>
      <path d="M5.5 4.2 2 8l3.5 3.8M10.5 4.2 14 8l-3.5 3.8" />
      <rect x="7" y="7" width="2" height="2" fill="var(--accent-alt)" stroke="none" />
    </ArcadeFrame>
  ),
  'view-diff': (p) => (
    <ArcadeFrame {...p}>
      <path d="M2 3h12v10H2z" fill="currentColor" fillOpacity={0.09} />
      <path d="M5 6h2.6M6.3 4.7v2.6" stroke="var(--accent-alt)" />
      <path d="M8.8 10h2.6" stroke="var(--accent)" />
    </ArcadeFrame>
  ),
  discard: (p) => (
    <ArcadeFrame {...p}>
      <path d="M4.2 5.5H11v6.2H5.5" />
      <path d="M6 3.5 3.8 5.5 6 7.5" stroke="var(--accent)" />
    </ArcadeFrame>
  ),
  'send-to-terminal': (p) => (
    <ArcadeFrame {...p}>
      <path d="M2 3.5h12v9H2z" fill="currentColor" fillOpacity={0.09} />
      <path d="M4.8 8h5.8M8.4 5.8 10.8 8l-2.4 2.2" stroke="var(--accent)" />
    </ArcadeFrame>
  ),
  save: (p) => (
    <ArcadeFrame {...p}>
      <path d="M3 2.5h7.4l2.6 2.6v8.4H3z" fill="currentColor" fillOpacity={0.12} />
      <rect
        x="5"
        y="3"
        width="4.4"
        height="3"
        fill="var(--accent-alt)"
        fillOpacity={0.45}
        stroke="none"
      />
      <path d="M5.5 2.5v3.2h4.2V2.5M5.2 13.5v-4h5.6v4" />
    </ArcadeFrame>
  ),
  'copy-path': (p) => (
    <ArcadeFrame {...p}>
      <path d="M5.5 4.8h7.8v8.5H5.5z" fill="currentColor" fillOpacity={0.1} />
      <path d="M3.2 10.5V2.8h6.8" stroke="var(--accent-alt)" />
    </ArcadeFrame>
  ),
  pin: (p) => (
    <ArcadeFrame {...p}>
      <path
        d="m9.5 2.5 4 4-1.8 1.8-2.4-.6-2.5 2.5.6 2L6 13.5 3.5 11l1.3-1.4 2 .6 2.5-2.5-.6-2.4z"
        fill="var(--accent)"
        fillOpacity={0.2}
      />
      <path d="M4.2 11.8 2 14" />
    </ArcadeFrame>
  ),
  'detach-window': (p) => (
    <ArcadeFrame {...p}>
      <path d="M2 5h8.8v8.2H2z" fill="currentColor" fillOpacity={0.09} />
      <path d="M8.8 2.5h4.7v4.7M13.5 2.5 8 8" stroke="var(--accent)" />
    </ArcadeFrame>
  ),
  'dock-left': (p) => (
    <ArcadeFrame {...p}>
      <path d="M2 3h12v10H2z" />
      <rect x="3" y="4" width="3.8" height="8" fill="var(--accent)" stroke="none" />
    </ArcadeFrame>
  ),
  'dock-right': (p) => (
    <ArcadeFrame {...p}>
      <path d="M2 3h12v10H2z" />
      <rect x="9.2" y="4" width="3.8" height="8" fill="var(--accent)" stroke="none" />
    </ArcadeFrame>
  ),
  'dock-bottom': (p) => (
    <ArcadeFrame {...p}>
      <path d="M2 3h12v10H2z" />
      <rect x="3" y="8.4" width="10" height="3.6" fill="var(--accent)" stroke="none" />
    </ArcadeFrame>
  ),
  'dock-float': (p) => (
    <ArcadeFrame {...p}>
      <path d="M2 3h12v10H2z" strokeOpacity={0.55} />
      <rect x="4.5" y="5" width="7" height="6" fill="var(--accent-alt)" fillOpacity={0.35} />
    </ArcadeFrame>
  ),
} satisfies Record<string, SvgIconComponent>;
