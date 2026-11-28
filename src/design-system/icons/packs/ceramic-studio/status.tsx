import { CeramicFrame } from '../../frames';
import type { SvgIconComponent } from '../../types';

export const statusIcons = {
  'status-running': (p) => (
    <CeramicFrame {...p}>
      <circle cx="8" cy="8" r="5.2" strokeDasharray="3.2 2" />
      <path d="M8 2.8v2.1" stroke="var(--accent-alt)" />
      <circle cx="8" cy="8" r="1.9" fill="var(--accent)" stroke="none" />
    </CeramicFrame>
  ),
  'status-waiting': (p) => (
    <CeramicFrame {...p}>
      <rect
        x="2.8"
        y="2.8"
        width="10.4"
        height="10.4"
        rx="2.6"
        fill="var(--accent-alt)"
        fillOpacity={0.14}
      />
      <path d="M8 5v3.2l2.3 1.3" stroke="var(--accent)" />
    </CeramicFrame>
  ),
  'status-idle': (p) => (
    <CeramicFrame {...p}>
      <circle cx="8" cy="8" r="4.8" strokeOpacity={0.6} />
      <path d="M8 3.2v1.6" strokeOpacity={0.75} />
      <circle cx="8" cy="8" r="1.3" fill="currentColor" fillOpacity={0.6} stroke="none" />
    </CeramicFrame>
  ),
  'bell-notice': (p) => (
    <CeramicFrame {...p}>
      <path
        d="M4.6 9.8V6.4a3.4 3.4 0 0 1 6.8 0v3.4l1.2 1.4H3.4l1.2-1.4Z"
        fill="var(--accent)"
        fillOpacity={0.12}
      />
      <path d="M8 2.4v1.4M6.5 12.8h3" stroke="var(--accent-alt)" />
    </CeramicFrame>
  ),
  'port-live': (p) => (
    <CeramicFrame {...p}>
      <circle cx="8" cy="8" r="1.8" fill="var(--accent-alt)" stroke="none" />
      <path d="M4.8 10.8V5.2M11.2 5.2v5.6" stroke="var(--accent)" />
      <path d="M2.6 12.6V3.4M13.4 3.4v9.2" strokeOpacity={0.72} />
    </CeramicFrame>
  ),
} satisfies Record<string, SvgIconComponent>;
