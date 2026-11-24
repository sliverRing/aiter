import { ArcadeFrame } from '../../frames';
import type { SvgIconComponent } from '../../types';

export const statusIcons = {
  'status-running': (p) => (
    <ArcadeFrame {...p}>
      <path d="M3 3h10v10H3z" strokeDasharray="5 3" />
      <rect x="6" y="6" width="4" height="4" fill="var(--accent)" stroke="none" />
    </ArcadeFrame>
  ),
  'status-waiting': (p) => (
    <ArcadeFrame {...p}>
      <path d="M3 3h10v10H3z" fill="var(--accent-alt)" fillOpacity={0.18} />
      <path d="M8 5v3.2l2.2 1.3" />
    </ArcadeFrame>
  ),
  'status-idle': (p) => (
    <ArcadeFrame {...p}>
      <path d="M3.5 3.5h9v9h-9z" strokeOpacity={0.65} />
      <rect
        x="6.5"
        y="6.5"
        width="3"
        height="3"
        fill="currentColor"
        fillOpacity={0.6}
        stroke="none"
      />
    </ArcadeFrame>
  ),
  'bell-notice': (p) => (
    <ArcadeFrame {...p}>
      <path d="M4.5 9.8V6L8 3l3.5 3v3.8l1.2 1.5H3.3z" fill="var(--accent-alt)" fillOpacity={0.2} />
      <path d="M6.5 13h3" stroke="var(--accent)" />
    </ArcadeFrame>
  ),
  'port-live': (p) => (
    <ArcadeFrame {...p}>
      <rect x="6.5" y="6.5" width="3" height="3" fill="var(--accent)" stroke="none" />
      <path d="M4.5 11V5M11.5 5v6M2.5 13V3M13.5 3v10" stroke="var(--accent-alt)" />
    </ArcadeFrame>
  ),
} satisfies Record<string, SvgIconComponent>;
