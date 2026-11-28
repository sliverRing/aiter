import { CeramicFrame } from '../../frames';
import type { SvgIconComponent } from '../../types';

export const peekIcons = {
  'view-code': (p) => (
    <CeramicFrame {...p}>
      <path d="M5.5 4.3 2.2 8l3.3 3.7M10.5 4.3 13.8 8l-3.3 3.7" />
      <circle cx="8" cy="8" r="1.1" fill="var(--accent-alt)" stroke="none" />
    </CeramicFrame>
  ),
  'view-diff': (p) => (
    <CeramicFrame {...p}>
      <rect
        x="2.2"
        y="3"
        width="11.6"
        height="10"
        rx="1.6"
        fill="currentColor"
        fillOpacity={0.06}
      />
      <path d="M4.9 6.2h2.6M6.2 4.9v2.6" stroke="var(--accent)" />
      <path d="M8.7 9.8h2.6" stroke="var(--accent-alt)" />
    </CeramicFrame>
  ),
  discard: (p) => (
    <CeramicFrame {...p}>
      <path d="M4.2 5.5h5.8a2 2 0 0 1 2 2v2.4a2 2 0 0 1-2 2H5.6" />
      <path d="M6.1 3.5 3.8 5.5l2.3 2" stroke="var(--accent-alt)" />
    </CeramicFrame>
  ),
  'send-to-terminal': (p) => (
    <CeramicFrame {...p}>
      <rect
        x="2.2"
        y="3.4"
        width="11.6"
        height="9.2"
        rx="1.6"
        fill="currentColor"
        fillOpacity={0.06}
      />
      <path d="M4.8 8h5.8M8.4 5.7 10.8 8l-2.4 2.3" stroke="var(--accent)" />
    </CeramicFrame>
  ),
  save: (p) => (
    <CeramicFrame {...p}>
      <path d="M3 2.6h7.4l2.6 2.6v8.2H3V2.6Z" fill="currentColor" fillOpacity={0.07} />
      <path d="M5.4 2.6v3.1h4.4V2.6" stroke="var(--accent)" />
      <path d="M5.2 13.4v-4h5.6v4" />
    </CeramicFrame>
  ),
  'copy-path': (p) => (
    <CeramicFrame {...p}>
      <rect
        x="5.4"
        y="4.8"
        width="7.6"
        height="8.4"
        rx="1.2"
        fill="currentColor"
        fillOpacity={0.07}
      />
      <path d="M3.2 10.6V3.8a1 1 0 0 1 1-1h5.8" stroke="var(--accent)" />
    </CeramicFrame>
  ),
  pin: (p) => (
    <CeramicFrame {...p}>
      <path
        d="m9.5 2.6 3.9 3.9-1.7 1.7-2.4-.5-2.5 2.5.6 2L6 13.5 3.5 11l1.3-1.3 2 .6 2.5-2.5-.5-2.4 1.7-1.8Z"
        fill="var(--accent-alt)"
        fillOpacity={0.16}
      />
      <path d="M4.2 11.8 2.2 13.8" />
    </CeramicFrame>
  ),
  'detach-window': (p) => (
    <CeramicFrame {...p}>
      <rect
        x="2.2"
        y="5.2"
        width="8.6"
        height="8"
        rx="1.2"
        fill="currentColor"
        fillOpacity={0.07}
      />
      <path d="M8.6 2.6h4.8v4.8M13.4 2.6 8 8" stroke="var(--accent)" />
    </CeramicFrame>
  ),
  'dock-left': (p) => (
    <CeramicFrame {...p}>
      <rect x="2.2" y="3" width="11.6" height="10" rx="1.4" />
      <rect x="3.1" y="3.9" width="3.8" height="8.2" rx="0.8" fill="var(--accent)" stroke="none" />
    </CeramicFrame>
  ),
  'dock-right': (p) => (
    <CeramicFrame {...p}>
      <rect x="2.2" y="3" width="11.6" height="10" rx="1.4" />
      <rect x="9.1" y="3.9" width="3.8" height="8.2" rx="0.8" fill="var(--accent)" stroke="none" />
    </CeramicFrame>
  ),
  'dock-bottom': (p) => (
    <CeramicFrame {...p}>
      <rect x="2.2" y="3" width="11.6" height="10" rx="1.4" />
      <rect x="3.1" y="8.5" width="9.8" height="3.6" rx="0.8" fill="var(--accent)" stroke="none" />
    </CeramicFrame>
  ),
  'dock-float': (p) => (
    <CeramicFrame {...p}>
      <rect x="2.2" y="3" width="11.6" height="10" rx="1.4" strokeOpacity={0.55} />
      <rect
        x="4.6"
        y="4.9"
        width="6.8"
        height="6.2"
        rx="1"
        fill="var(--accent-alt)"
        fillOpacity={0.22}
      />
    </CeramicFrame>
  ),
} satisfies Record<string, SvgIconComponent>;
