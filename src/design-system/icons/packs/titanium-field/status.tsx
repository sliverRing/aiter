import { FieldFrame } from '../../frames';
import type { SvgIconComponent } from '../../types';

export const statusIcons = {
  'status-running': (p) => (
    <FieldFrame {...p}>
      <circle cx="8" cy="8" r="5.2" strokeDasharray="3.2 2" />
      <path d="M8 2.8v2.1" stroke="var(--accent-alt)" />
      <circle cx="8" cy="8" r="1.9" fill="var(--accent)" stroke="none" />
    </FieldFrame>
  ),
  'status-waiting': (p) => (
    <FieldFrame {...p}>
      <polygon
        points="5,2.6 11,2.6 13.4,5 13.4,11 11,13.4 5,13.4 2.6,11 2.6,5"
        fill="var(--accent)"
        fillOpacity={0.14}
      />
      <path d="M8 5v3.2l2.3 1.3" stroke="var(--accent-alt)" />
    </FieldFrame>
  ),
  'status-idle': (p) => (
    <FieldFrame {...p}>
      <circle cx="8" cy="8" r="4.8" strokeOpacity={0.62} />
      <path d="M8 3.2v1.6" strokeOpacity={0.75} />
      <circle cx="8" cy="8" r="1.3" fill="currentColor" fillOpacity={0.6} stroke="none" />
    </FieldFrame>
  ),
  'bell-notice': (p) => (
    <FieldFrame {...p}>
      <path
        d="M4.6 9.8V6.2L6.2 4.4h3.6l1.6 1.8v3.6l1.2 1.4H3.4l1.2-1.4Z"
        fill="var(--accent-alt)"
        fillOpacity={0.16}
      />
      <path d="M8 2.6v1.8M6.4 12.8h3.2" stroke="var(--accent)" />
    </FieldFrame>
  ),
  'port-live': (p) => (
    <FieldFrame {...p}>
      <circle cx="8" cy="8" r="1.8" fill="var(--accent)" stroke="none" />
      <path d="M4.8 10.8V5.2M11.2 5.2v5.6" stroke="var(--accent-alt)" />
      <path d="M2.6 12.6V3.4M13.4 3.4v9.2" strokeOpacity={0.75} />
    </FieldFrame>
  ),
} satisfies Record<string, SvgIconComponent>;
