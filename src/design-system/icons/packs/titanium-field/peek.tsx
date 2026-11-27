import { FieldFrame } from '../../frames';
import type { SvgIconComponent } from '../../types';

export const peekIcons = {
  'view-code': (p) => (
    <FieldFrame {...p}>
      <path d="M5.5 4.3 2.2 8l3.3 3.7M10.5 4.3 13.8 8l-3.3 3.7" />
      <circle cx="8" cy="8" r="1.1" fill="var(--accent-alt)" stroke="none" />
    </FieldFrame>
  ),
  'view-diff': (p) => (
    <FieldFrame {...p}>
      <path
        d="M2.2 3.8 3 3h10l.8.8v8.4l-.8.8H3l-.8-.8V3.8Z"
        fill="currentColor"
        fillOpacity={0.08}
      />
      <path d="M4.9 6.2h2.6M6.2 4.9v2.6" stroke="var(--accent-alt)" />
      <path d="M8.7 9.8h2.6" stroke="var(--accent)" />
    </FieldFrame>
  ),
  discard: (p) => (
    <FieldFrame {...p}>
      <path d="M4.2 5.5h5.8l2 2v2.4l-2 2H5.6" />
      <path d="M6.1 3.5 3.8 5.5l2.3 2" stroke="var(--accent)" />
    </FieldFrame>
  ),
  'send-to-terminal': (p) => (
    <FieldFrame {...p}>
      <path
        d="M2.2 4.2 3 3.4h10l.8.8v7.6l-.8.8H3l-.8-.8V4.2Z"
        fill="currentColor"
        fillOpacity={0.08}
      />
      <path d="M4.8 8h5.8M8.4 5.7 10.8 8l-2.4 2.3" stroke="var(--accent)" />
    </FieldFrame>
  ),
  save: (p) => (
    <FieldFrame {...p}>
      <path d="M3 2.6h7.4l2.6 2.6v8.2H3V2.6Z" fill="currentColor" fillOpacity={0.1} />
      <path d="M5.4 2.6v3.1h4.4V2.6" stroke="var(--accent-alt)" />
      <path d="M5.2 13.4v-4h5.6v4" />
    </FieldFrame>
  ),
  'copy-path': (p) => (
    <FieldFrame {...p}>
      <path d="M5.4 4.8h7.6v8.4H5.4V4.8Z" fill="currentColor" fillOpacity={0.1} />
      <path d="M3.2 10.6V2.8h6.8" stroke="var(--accent-alt)" />
    </FieldFrame>
  ),
  pin: (p) => (
    <FieldFrame {...p}>
      <path
        d="m9.5 2.6 3.9 3.9-1.7 1.7-2.4-.5-2.5 2.5.6 2L6 13.5 3.5 11l1.3-1.3 2 .6 2.5-2.5-.5-2.4 1.7-1.8Z"
        fill="var(--accent)"
        fillOpacity={0.18}
      />
      <path d="M4.2 11.8 2.2 13.8" />
    </FieldFrame>
  ),
  'detach-window': (p) => (
    <FieldFrame {...p}>
      <path d="M2.2 5.2h8.6v8H2.2v-8Z" fill="currentColor" fillOpacity={0.09} />
      <path d="M8.6 2.6h4.8v4.8M13.4 2.6 8 8" stroke="var(--accent)" />
    </FieldFrame>
  ),
  'dock-left': (p) => (
    <FieldFrame {...p}>
      <path d="M2.2 3h11.6v10H2.2V3Z" />
      <rect x="3.1" y="3.9" width="3.8" height="8.2" fill="var(--accent)" stroke="none" />
    </FieldFrame>
  ),
  'dock-right': (p) => (
    <FieldFrame {...p}>
      <path d="M2.2 3h11.6v10H2.2V3Z" />
      <rect x="9.1" y="3.9" width="3.8" height="8.2" fill="var(--accent)" stroke="none" />
    </FieldFrame>
  ),
  'dock-bottom': (p) => (
    <FieldFrame {...p}>
      <path d="M2.2 3h11.6v10H2.2V3Z" />
      <rect x="3.1" y="8.5" width="9.8" height="3.6" fill="var(--accent)" stroke="none" />
    </FieldFrame>
  ),
  'dock-float': (p) => (
    <FieldFrame {...p}>
      <path d="M2.2 3h11.6v10H2.2V3Z" strokeOpacity={0.55} />
      <rect x="4.6" y="4.9" width="6.8" height="6.2" fill="var(--accent-alt)" fillOpacity={0.32} />
    </FieldFrame>
  ),
} satisfies Record<string, SvgIconComponent>;
