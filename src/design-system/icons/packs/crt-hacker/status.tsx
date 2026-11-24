import { CrtFrame } from '../../frames';
import type { SvgIconComponent } from '../../types';

export const statusIcons = {
  'status-running': (p) => (
    <CrtFrame {...p}>
      <rect x="3" y="3" width="10" height="10" strokeDasharray="4 2.5" stroke="var(--accent)" />
      <rect x="6.5" y="6.5" width="3" height="3" fill="var(--accent-alt)" stroke="none" />
    </CrtFrame>
  ),
  'status-waiting': (p) => (
    <CrtFrame {...p}>
      <rect x="3" y="3" width="10" height="10" fill="var(--accent)" fillOpacity={0.14} />
      <path d="M8 5v3.2l2.2 1.2" stroke="var(--accent-alt)" />
    </CrtFrame>
  ),
  'status-idle': (p) => (
    <CrtFrame {...p}>
      <rect x="3.5" y="3.5" width="9" height="9" strokeOpacity={0.6} />
      <rect x="7" y="7" width="2" height="2" fill="currentColor" fillOpacity={0.65} stroke="none" />
    </CrtFrame>
  ),
  'bell-notice': (p) => (
    <CrtFrame {...p}>
      <path d="M4.5 9.8V6L8 3l3.5 3v3.8l1.2 1.5H3.3z" fill="var(--accent)" fillOpacity={0.15} />
      <path d="M6.5 13h3" stroke="var(--accent-alt)" />
    </CrtFrame>
  ),
  'port-live': (p) => (
    <CrtFrame {...p}>
      <rect x="6.8" y="6.8" width="2.4" height="2.4" fill="var(--accent-alt)" stroke="none" />
      <path d="M4.8 11V5M11.2 5v6" stroke="var(--accent)" />
      <path d="M2.6 13V3M13.4 3v10" stroke="var(--accent-alt)" />
    </CrtFrame>
  ),
} satisfies Record<string, SvgIconComponent>;
