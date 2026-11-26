import { PaperFrame } from '../../frames';
import type { SvgIconComponent } from '../../types';

export const peekIcons = {
  'view-code': (p) => (
    <PaperFrame {...p}>
      <path d="M5.5 4.5 2.2 8l3.3 3.5M10.5 4.5 13.8 8l-3.3 3.5" />
    </PaperFrame>
  ),
  'view-diff': (p) => (
    <PaperFrame {...p}>
      <rect
        x="2.2"
        y="3"
        width="11.6"
        height="10"
        rx="1.8"
        fill="var(--accent)"
        fillOpacity={0.09}
      />
      <path d="M5 6.2h2.4M6.2 5v2.4" stroke="var(--accent-alt)" />
      <path d="M8.8 9.8h2.4" stroke="var(--accent)" />
    </PaperFrame>
  ),
  discard: (p) => (
    <PaperFrame {...p}>
      <path d="M4.2 5.5h5.2a3.2 3.2 0 1 1 0 6.4H5.8" />
      <path d="M6 3.5 3.8 5.5 6 7.5" stroke="var(--accent)" />
    </PaperFrame>
  ),
  'send-to-terminal': (p) => (
    <PaperFrame {...p}>
      <rect
        x="2.2"
        y="3.5"
        width="11.6"
        height="9"
        rx="1.8"
        fill="var(--accent)"
        fillOpacity={0.09}
      />
      <path d="M5 8h5.5M8.3 5.8 10.6 8l-2.3 2.2" stroke="var(--accent)" />
    </PaperFrame>
  ),
  save: (p) => (
    <PaperFrame {...p}>
      <path
        d="M3 3.2a1 1 0 0 1 1-1h6.4l2.6 2.6V13a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V3.2Z"
        fill="var(--accent)"
        fillOpacity={0.12}
      />
      <path d="M5.5 2.2v3.2h4.2V2.2M5.2 13.8v-4h5.6v4" />
    </PaperFrame>
  ),
  'copy-path': (p) => (
    <PaperFrame {...p}>
      <rect
        x="5.2"
        y="4.8"
        width="7.6"
        height="8.4"
        rx="1.6"
        fill="var(--accent)"
        fillOpacity={0.12}
      />
      <path d="M3.2 10.4V4a1.2 1.2 0 0 1 1.2-1.2h5.8" />
    </PaperFrame>
  ),
  pin: (p) => (
    <PaperFrame {...p}>
      <path
        d="m9.5 2.8 3.7 3.7-1.6 1.6-2.4-.5-2.6 2.6.6 2-1.2 1.2-2.2-2.2 1.2-1.2 2 .6 2.6-2.6-.5-2.4 1.6-1.6Z"
        fill="var(--accent)"
        fillOpacity={0.16}
      />
      <path d="M4.2 11.8 2.2 13.8" />
    </PaperFrame>
  ),
  'detach-window': (p) => (
    <PaperFrame {...p}>
      <rect
        x="2.2"
        y="5"
        width="8.5"
        height="8.2"
        rx="1.6"
        fill="var(--accent)"
        fillOpacity={0.09}
      />
      <path d="M8.5 2.8h4.7v4.7M13.2 2.8 8 8" stroke="var(--accent)" />
    </PaperFrame>
  ),
  'dock-left': (p) => (
    <PaperFrame {...p}>
      <rect x="2.2" y="2.8" width="11.6" height="10.4" rx="1.6" />
      <rect
        x="3"
        y="3.6"
        width="4"
        height="8.8"
        rx="0.9"
        fill="var(--accent)"
        fillOpacity={0.4}
        stroke="none"
      />
    </PaperFrame>
  ),
  'dock-right': (p) => (
    <PaperFrame {...p}>
      <rect x="2.2" y="2.8" width="11.6" height="10.4" rx="1.6" />
      <rect
        x="9"
        y="3.6"
        width="4"
        height="8.8"
        rx="0.9"
        fill="var(--accent)"
        fillOpacity={0.4}
        stroke="none"
      />
    </PaperFrame>
  ),
  'dock-bottom': (p) => (
    <PaperFrame {...p}>
      <rect x="2.2" y="2.8" width="11.6" height="10.4" rx="1.6" />
      <rect
        x="3"
        y="8.4"
        width="10"
        height="4"
        rx="0.9"
        fill="var(--accent)"
        fillOpacity={0.4}
        stroke="none"
      />
    </PaperFrame>
  ),
  'dock-float': (p) => (
    <PaperFrame {...p}>
      <rect x="2.2" y="2.8" width="11.6" height="10.4" rx="1.6" strokeOpacity={0.55} />
      <rect x="4.5" y="4.8" width="7" height="6.4" rx="1" fill="var(--accent)" fillOpacity={0.28} />
    </PaperFrame>
  ),
} satisfies Record<string, SvgIconComponent>;
