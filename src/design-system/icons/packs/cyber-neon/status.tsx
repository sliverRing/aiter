import { NeonFrame } from '../../frames';
import type { SvgIconComponent } from '../../types';

export const statusIcons = {
  'status-running': (p) => (
    <NeonFrame {...p}>
      <polygon points="8,2.5 13.5,8 8,13.5 2.5,8" strokeDasharray="4 2.5" stroke="var(--accent)" />
      <polygon points="8,5.8 10.2,8 8,10.2 5.8,8" fill="var(--accent-alt)" stroke="none" />
    </NeonFrame>
  ),
  'status-waiting': (p) => (
    <NeonFrame {...p}>
      <polygon points="8,2.5 13.5,8 8,13.5 2.5,8" fill="var(--accent-alt)" fillOpacity={0.14} />
      <path d="M8 5.2V8l2 1.2" stroke="var(--accent)" />
    </NeonFrame>
  ),
  'status-idle': (p) => (
    <NeonFrame {...p}>
      <polygon points="8,3 13,8 8,13 3,8" strokeOpacity={0.6} />
      <polygon
        points="8,6.7 9.3,8 8,9.3 6.7,8"
        fill="currentColor"
        fillOpacity={0.65}
        stroke="none"
      />
    </NeonFrame>
  ),
  'bell-notice': (p) => (
    <NeonFrame {...p}>
      <path
        d="M4.5 9.5V6L8 2.8 11.5 6v3.5l1.2 1.6H3.3z"
        fill="var(--accent-alt)"
        fillOpacity={0.16}
      />
      <path d="M6.5 12.8h3" stroke="var(--accent)" />
    </NeonFrame>
  ),
  'port-live': (p) => (
    <NeonFrame {...p}>
      <polygon points="8,6.4 9.6,8 8,9.6 6.4,8" fill="var(--accent)" stroke="none" />
      <path
        d="M4.8 11.2 3.4 9.8V6.2L4.8 4.8M11.2 4.8l1.4 1.4v3.6l-1.4 1.4"
        stroke="var(--accent)"
      />
      <path d="M2.4 12.8V3.2M13.6 3.2v9.6" stroke="var(--accent-alt)" />
    </NeonFrame>
  ),
} satisfies Record<string, SvgIconComponent>;
