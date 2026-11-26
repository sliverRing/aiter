import { CrtFrame } from '../../frames';
import type { SvgIconComponent } from '../../types';

export const peekIcons = {
  'view-code': (p) => (
    <CrtFrame {...p}>
      <path d="M5.5 4.2 2 8l3.5 3.8M10.5 4.2 14 8l-3.5 3.8" />
    </CrtFrame>
  ),
  'view-diff': (p) => (
    <CrtFrame {...p}>
      <rect x="2" y="3" width="12" height="10" fill="var(--accent)" fillOpacity={0.08} />
      <path d="M5 6h2.4M6.2 4.8v2.4M8.8 10h2.4" stroke="var(--accent-alt)" />
    </CrtFrame>
  ),
  discard: (p) => (
    <CrtFrame {...p}>
      <path d="M4.2 5.5H11v6.2H5.5" />
      <path d="M6 3.5 3.8 5.5 6 7.5" stroke="var(--accent-alt)" />
    </CrtFrame>
  ),
  'send-to-terminal': (p) => (
    <CrtFrame {...p}>
      <rect x="2" y="3.5" width="12" height="9" fill="var(--accent)" fillOpacity={0.08} />
      <path d="M4.8 8h5.8M8.4 5.8 10.8 8l-2.4 2.2" stroke="var(--accent-alt)" />
    </CrtFrame>
  ),
  save: (p) => (
    <CrtFrame {...p}>
      <path d="M3 2.5h7.4l2.6 2.6v8.4H3z" fill="var(--accent)" fillOpacity={0.1} />
      <path d="M5.5 2.5v3.2h4.2V2.5M5.2 13.5v-4h5.6v4" stroke="var(--accent-alt)" />
    </CrtFrame>
  ),
  'copy-path': (p) => (
    <CrtFrame {...p}>
      <rect x="5.5" y="4.8" width="7.8" height="8.5" fill="var(--accent)" fillOpacity={0.1} />
      <path d="M3.2 10.5V2.8h6.8" />
    </CrtFrame>
  ),
  pin: (p) => (
    <CrtFrame {...p}>
      <path
        d="m9.5 2.5 4 4-1.8 1.8-2.4-.5-2.6 2.6.6 2L6 13.5 3.5 11l1.3-1.4 2 .6 2.6-2.6-.5-2.4z"
        fill="var(--accent)"
        fillOpacity={0.16}
      />
      <path d="M4.2 11.8 2 14" stroke="var(--accent-alt)" />
    </CrtFrame>
  ),
  'detach-window': (p) => (
    <CrtFrame {...p}>
      <rect x="2" y="5" width="8.6" height="8" fill="var(--accent)" fillOpacity={0.08} />
      <path d="M8.8 2.5h4.7v4.7M13.5 2.5 8 8" stroke="var(--accent-alt)" />
    </CrtFrame>
  ),
  'dock-left': (p) => (
    <CrtFrame {...p}>
      <rect x="2" y="3" width="12" height="10" />
      <rect
        x="2.8"
        y="3.8"
        width="4"
        height="8.4"
        fill="var(--accent)"
        fillOpacity={0.42}
        stroke="none"
      />
    </CrtFrame>
  ),
  'dock-right': (p) => (
    <CrtFrame {...p}>
      <rect x="2" y="3" width="12" height="10" />
      <rect
        x="9.2"
        y="3.8"
        width="4"
        height="8.4"
        fill="var(--accent)"
        fillOpacity={0.42}
        stroke="none"
      />
    </CrtFrame>
  ),
  'dock-bottom': (p) => (
    <CrtFrame {...p}>
      <rect x="2" y="3" width="12" height="10" />
      <rect
        x="2.8"
        y="8.4"
        width="10.4"
        height="3.8"
        fill="var(--accent)"
        fillOpacity={0.42}
        stroke="none"
      />
    </CrtFrame>
  ),
  'dock-float': (p) => (
    <CrtFrame {...p}>
      <rect x="2" y="3" width="12" height="10" strokeOpacity={0.55} />
      <rect x="4.5" y="5" width="7" height="6" fill="var(--accent-alt)" fillOpacity={0.32} />
    </CrtFrame>
  ),
} satisfies Record<string, SvgIconComponent>;
