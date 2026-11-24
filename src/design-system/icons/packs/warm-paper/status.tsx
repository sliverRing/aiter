import { PaperFrame } from '../../frames';
import type { SvgIconComponent } from '../../types';

export const statusIcons = {
  'status-running': (p) => (
    <PaperFrame {...p}>
      <circle cx="8" cy="8" r="5.2" strokeDasharray="7 3.5" stroke="var(--accent)" />
      <circle cx="8" cy="8" r="2.1" fill="var(--accent)" stroke="none" />
    </PaperFrame>
  ),
  'status-waiting': (p) => (
    <PaperFrame {...p}>
      <circle cx="8" cy="8" r="5.2" fill="var(--accent)" fillOpacity={0.14} />
      <path d="M8 5.2V8l2 1.2" stroke="var(--accent)" />
    </PaperFrame>
  ),
  'status-idle': (p) => (
    <PaperFrame {...p}>
      <circle cx="8" cy="8" r="4.6" strokeOpacity={0.65} />
      <circle cx="8" cy="8" r="1.4" fill="currentColor" fillOpacity={0.65} stroke="none" />
    </PaperFrame>
  ),
  'bell-notice': (p) => (
    <PaperFrame {...p}>
      <path
        d="M4.5 9.5V6.8a3.5 3.5 0 0 1 7 0v2.7l1.1 1.6H3.4l1.1-1.6Z"
        fill="var(--accent)"
        fillOpacity={0.14}
      />
      <path d="M6.6 12.6a1.5 1.5 0 0 0 2.8 0" stroke="var(--accent)" />
    </PaperFrame>
  ),
  'port-live': (p) => (
    <PaperFrame {...p}>
      <circle cx="8" cy="8" r="1.8" fill="var(--accent)" stroke="none" />
      <path d="M5 11a4.2 4.2 0 0 1 0-6M11 5a4.2 4.2 0 0 1 0 6" stroke="var(--accent-alt)" />
      <path d="M3 12.8a6.8 6.8 0 0 1 0-9.6M13 3.2a6.8 6.8 0 0 1 0 9.6" />
    </PaperFrame>
  ),
} satisfies Record<string, SvgIconComponent>;
