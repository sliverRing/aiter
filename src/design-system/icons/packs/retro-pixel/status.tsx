import { PixelFrame } from '../../frames';
import type { SvgIconComponent } from '../../types';

export const statusIcons = {
  'status-running': (p) => (
    <PixelFrame {...p}>
      <rect x="4" y="2" width="3" height="1" />
      <rect x="9" y="2" width="3" height="1" />
      <rect x="2" y="4" width="1" height="3" />
      <rect x="13" y="4" width="1" height="3" />
      <rect x="2" y="9" width="1" height="3" />
      <rect x="13" y="9" width="1" height="3" />
      <rect x="4" y="13" width="3" height="1" />
      <rect x="9" y="13" width="3" height="1" />
      <rect x="6" y="6" width="4" height="4" fill="var(--accent-alt)" />
    </PixelFrame>
  ),
  'status-waiting': (p) => (
    <PixelFrame {...p}>
      <rect x="5" y="2" width="6" height="1" />
      <rect x="3" y="3" width="2" height="2" />
      <rect x="11" y="3" width="2" height="2" />
      <rect x="2" y="5" width="1" height="6" />
      <rect x="13" y="5" width="1" height="6" />
      <rect x="3" y="11" width="2" height="2" />
      <rect x="11" y="11" width="2" height="2" />
      <rect x="5" y="13" width="6" height="1" />
      <rect x="7" y="5" width="2" height="4" fill="var(--accent)" />
      <rect x="9" y="8" width="2" height="2" fill="var(--accent)" />
    </PixelFrame>
  ),
  'status-idle': (p) => (
    <PixelFrame {...p}>
      <rect x="5" y="3" width="6" height="1" fillOpacity={0.65} />
      <rect x="3" y="5" width="1" height="6" fillOpacity={0.65} />
      <rect x="12" y="5" width="1" height="6" fillOpacity={0.65} />
      <rect x="5" y="12" width="6" height="1" fillOpacity={0.65} />
      <rect x="7" y="7" width="2" height="2" fillOpacity={0.65} />
    </PixelFrame>
  ),
  'bell-notice': (p) => (
    <PixelFrame {...p}>
      <rect x="6" y="2" width="4" height="1" />
      <rect x="5" y="3" width="6" height="2" fill="var(--accent)" fillOpacity={0.35} />
      <rect x="4" y="5" width="8" height="4" fill="var(--accent)" fillOpacity={0.28} />
      <rect x="4" y="4" width="1" height="5" />
      <rect x="11" y="4" width="1" height="5" />
      <rect x="3" y="9" width="10" height="2" />
      <rect x="6" y="12" width="4" height="2" fill="var(--accent)" />
    </PixelFrame>
  ),
  'port-live': (p) => (
    <PixelFrame {...p}>
      <rect x="7" y="7" width="2" height="2" fill="var(--accent)" />
      <rect x="4" y="5" width="1" height="6" fill="var(--accent-alt)" />
      <rect x="11" y="5" width="1" height="6" fill="var(--accent-alt)" />
      <rect x="2" y="3" width="1" height="10" />
      <rect x="13" y="3" width="1" height="10" />
    </PixelFrame>
  ),
} satisfies Record<string, SvgIconComponent>;
