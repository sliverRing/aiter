import { GlassFrame } from '../../GlassFrame';
import type { SvgIconComponent } from '../../types';

export const statusIcons = {
  'status-running': (p) => (
    <GlassFrame {...p}>
      <circle cx="8" cy="8" r="5.2" strokeDasharray="7 3.5" />
      <circle cx="8" cy="8" r="2" fill="currentColor" stroke="none" />
    </GlassFrame>
  ),
  'status-waiting': (p) => (
    <GlassFrame {...p}>
      <circle cx="8" cy="8" r="5.2" fill="currentColor" fillOpacity={0.12} />
      <path d="M8 5.2V8l2 1.2" />
    </GlassFrame>
  ),
  'status-idle': (p) => (
    <GlassFrame {...p}>
      <circle cx="8" cy="8" r="4.6" strokeOpacity={0.65} />
      <circle cx="8" cy="8" r="1.4" fill="currentColor" fillOpacity={0.65} stroke="none" />
    </GlassFrame>
  ),
  'bell-notice': (p) => (
    <GlassFrame {...p}>
      <path
        d="M4.5 9.5V6.8a3.5 3.5 0 0 1 7 0v2.7l1.1 1.6H3.4l1.1-1.6Z"
        fill="currentColor"
        fillOpacity={0.14}
      />
      <path d="M6.6 12.6a1.5 1.5 0 0 0 2.8 0" />
    </GlassFrame>
  ),
  'port-live': (p) => (
    <GlassFrame {...p}>
      <circle cx="8" cy="8" r="1.8" fill="currentColor" stroke="none" />
      <path d="M5 11a4.2 4.2 0 0 1 0-6M11 5a4.2 4.2 0 0 1 0 6M3 12.8a6.8 6.8 0 0 1 0-9.6M13 3.2a6.8 6.8 0 0 1 0 9.6" />
    </GlassFrame>
  ),
} satisfies Record<string, SvgIconComponent>;
