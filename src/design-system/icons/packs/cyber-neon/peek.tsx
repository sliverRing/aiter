import { NeonFrame } from '../../frames';
import type { SvgIconComponent } from '../../types';

export const peekIcons = {
  'view-code': (p) => (
    <NeonFrame {...p}>
      <path d="M5.5 4.2 2 8l3.5 3.8" stroke="var(--accent)" />
      <path d="M10.5 4.2 14 8l-3.5 3.8" stroke="var(--accent-alt)" />
    </NeonFrame>
  ),
  'view-diff': (p) => (
    <NeonFrame {...p}>
      <path d="M2 4.5 3.5 3H14v8.5L12.5 13H2z" fill="var(--accent)" fillOpacity={0.08} />
      <path d="M5 6h2.4M6.2 4.8v2.4" stroke="var(--accent)" />
      <path d="M8.8 10h2.4" stroke="var(--accent-alt)" />
    </NeonFrame>
  ),
  discard: (p) => (
    <NeonFrame {...p}>
      <path d="M4.2 5.5h5.2l2 2v2.2l-2 2H5.8" />
      <path d="M6 3.5 3.8 5.5 6 7.5" stroke="var(--accent-alt)" />
    </NeonFrame>
  ),
  'send-to-terminal': (p) => (
    <NeonFrame {...p}>
      <path d="M2 4.5 3.5 3H14v8.5L12.5 13H2z" fill="var(--accent)" fillOpacity={0.08} />
      <path d="M5 8h5.5M8.3 5.8 10.6 8l-2.3 2.2" stroke="var(--accent)" />
    </NeonFrame>
  ),
  save: (p) => (
    <NeonFrame {...p}>
      <path d="M3 3.5 4 2.5h6.4l2.6 2.6v8.4H3z" fill="var(--accent)" fillOpacity={0.11} />
      <path d="M5.5 2.5v3.2h4.2V2.5" stroke="var(--accent)" />
      <path d="M5.2 13.5v-4h5.6v4" stroke="var(--accent-alt)" />
    </NeonFrame>
  ),
  'copy-path': (p) => (
    <NeonFrame {...p}>
      <path d="M5.5 5 6.8 4.8h6.4v8.4H5.5z" fill="var(--accent)" fillOpacity={0.1} />
      <path d="M3.2 10.4V3h6.8" stroke="var(--accent)" />
    </NeonFrame>
  ),
  pin: (p) => (
    <NeonFrame {...p}>
      <path
        d="m9.5 2.5 4 4-1.8 1.8-2.4-.5-2.6 2.6.6 2L6 13.5 3.5 11l1.3-1.4 2 .6 2.6-2.6-.5-2.4z"
        fill="var(--accent-alt)"
        fillOpacity={0.18}
      />
      <path d="M4.2 11.8 2 14" stroke="var(--accent)" />
    </NeonFrame>
  ),
  'detach-window': (p) => (
    <NeonFrame {...p}>
      <path d="M2 6 3 5h7.6v8H2z" fill="var(--accent)" fillOpacity={0.08} />
      <path d="M8.8 2.5h4.7v4.7M13.5 2.5 8 8" stroke="var(--accent-alt)" />
    </NeonFrame>
  ),
  'dock-left': (p) => (
    <NeonFrame {...p}>
      <path d="M2 4 3 3h11v9l-1 1H2z" />
      <rect
        x="3"
        y="4"
        width="3.8"
        height="8"
        fill="var(--accent)"
        fillOpacity={0.45}
        stroke="none"
      />
    </NeonFrame>
  ),
  'dock-right': (p) => (
    <NeonFrame {...p}>
      <path d="M2 4 3 3h11v9l-1 1H2z" />
      <rect
        x="9.2"
        y="4"
        width="3.8"
        height="8"
        fill="var(--accent)"
        fillOpacity={0.45}
        stroke="none"
      />
    </NeonFrame>
  ),
  'dock-bottom': (p) => (
    <NeonFrame {...p}>
      <path d="M2 4 3 3h11v9l-1 1H2z" />
      <rect
        x="3"
        y="8.4"
        width="10"
        height="3.6"
        fill="var(--accent)"
        fillOpacity={0.45}
        stroke="none"
      />
    </NeonFrame>
  ),
  'dock-float': (p) => (
    <NeonFrame {...p}>
      <path d="M2 4 3 3h11v9l-1 1H2z" strokeOpacity={0.55} />
      <rect x="4.5" y="5" width="7" height="6" fill="var(--accent-alt)" fillOpacity={0.35} />
    </NeonFrame>
  ),
} satisfies Record<string, SvgIconComponent>;
