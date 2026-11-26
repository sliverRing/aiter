import { PixelFrame } from '../../frames';
import type { SvgIconComponent } from '../../types';

export const peekIcons = {
  'view-code': (p) => (
    <PixelFrame {...p}>
      <rect x="4" y="4" width="2" height="2" />
      <rect x="2" y="6" width="2" height="4" />
      <rect x="4" y="10" width="2" height="2" />
      <rect x="10" y="4" width="2" height="2" fill="var(--accent-alt)" />
      <rect x="12" y="6" width="2" height="4" fill="var(--accent-alt)" />
      <rect x="10" y="10" width="2" height="2" fill="var(--accent-alt)" />
    </PixelFrame>
  ),
  'view-diff': (p) => (
    <PixelFrame {...p}>
      <rect x="2" y="3" width="12" height="1" />
      <rect x="2" y="12" width="12" height="1" />
      <rect x="2" y="4" width="1" height="8" />
      <rect x="13" y="4" width="1" height="8" />
      <rect x="5" y="5" width="1" height="3" fill="var(--accent-alt)" />
      <rect x="4" y="6" width="3" height="1" fill="var(--accent-alt)" />
      <rect x="9" y="9" width="3" height="1" fill="var(--accent)" />
    </PixelFrame>
  ),
  discard: (p) => (
    <PixelFrame {...p}>
      <rect x="5" y="4" width="6" height="1" />
      <rect x="11" y="5" width="1" height="6" />
      <rect x="5" y="11" width="6" height="1" />
      <rect x="3" y="4" width="2" height="2" fill="var(--accent)" />
      <rect x="5" y="2" width="2" height="2" fill="var(--accent)" />
      <rect x="5" y="6" width="2" height="2" fill="var(--accent)" />
    </PixelFrame>
  ),
  'send-to-terminal': (p) => (
    <PixelFrame {...p}>
      <rect x="2" y="3" width="12" height="1" />
      <rect x="2" y="12" width="12" height="1" />
      <rect x="2" y="4" width="1" height="8" />
      <rect x="13" y="4" width="1" height="8" />
      <rect x="4" y="7" width="6" height="2" fill="var(--accent)" />
      <rect x="9" y="5" width="2" height="2" fill="var(--accent)" />
      <rect x="9" y="9" width="2" height="2" fill="var(--accent)" />
    </PixelFrame>
  ),
  save: (p) => (
    <PixelFrame {...p}>
      <rect x="3" y="2" width="9" height="1" />
      <rect x="3" y="3" width="1" height="10" />
      <rect x="12" y="4" width="1" height="9" />
      <rect x="3" y="13" width="10" height="1" />
      <rect x="5" y="3" width="5" height="3" fill="var(--accent-alt)" />
      <rect x="5" y="9" width="6" height="4" fillOpacity={0.35} />
    </PixelFrame>
  ),
  'copy-path': (p) => (
    <PixelFrame {...p}>
      <rect x="5" y="5" width="8" height="1" />
      <rect x="5" y="12" width="8" height="1" />
      <rect x="5" y="6" width="1" height="6" />
      <rect x="12" y="6" width="1" height="6" />
      <rect x="3" y="3" width="7" height="1" fill="var(--accent-alt)" />
      <rect x="3" y="4" width="1" height="6" fill="var(--accent-alt)" />
    </PixelFrame>
  ),
  pin: (p) => (
    <PixelFrame {...p}>
      <rect x="8" y="2" width="4" height="2" fill="var(--accent)" />
      <rect x="7" y="4" width="6" height="2" fillOpacity={0.7} />
      <rect x="5" y="6" width="5" height="3" />
      <rect x="4" y="9" width="2" height="2" />
      <rect x="2" y="11" width="2" height="3" fill="var(--accent-alt)" />
    </PixelFrame>
  ),
  'detach-window': (p) => (
    <PixelFrame {...p}>
      <rect x="2" y="5" width="9" height="1" />
      <rect x="2" y="12" width="9" height="1" />
      <rect x="2" y="6" width="1" height="6" />
      <rect x="10" y="6" width="1" height="6" />
      <rect x="9" y="2" width="5" height="1" fill="var(--accent)" />
      <rect x="13" y="3" width="1" height="4" fill="var(--accent)" />
      <rect x="9" y="5" width="2" height="2" fill="var(--accent)" />
    </PixelFrame>
  ),
  'dock-left': (p) => (
    <PixelFrame {...p}>
      <rect x="2" y="3" width="12" height="1" />
      <rect x="2" y="12" width="12" height="1" />
      <rect x="2" y="4" width="1" height="8" />
      <rect x="13" y="4" width="1" height="8" />
      <rect x="3" y="4" width="4" height="8" fill="var(--accent)" />
    </PixelFrame>
  ),
  'dock-right': (p) => (
    <PixelFrame {...p}>
      <rect x="2" y="3" width="12" height="1" />
      <rect x="2" y="12" width="12" height="1" />
      <rect x="2" y="4" width="1" height="8" />
      <rect x="13" y="4" width="1" height="8" />
      <rect x="9" y="4" width="4" height="8" fill="var(--accent)" />
    </PixelFrame>
  ),
  'dock-bottom': (p) => (
    <PixelFrame {...p}>
      <rect x="2" y="3" width="12" height="1" />
      <rect x="2" y="12" width="12" height="1" />
      <rect x="2" y="4" width="1" height="8" />
      <rect x="13" y="4" width="1" height="8" />
      <rect x="3" y="9" width="10" height="3" fill="var(--accent)" />
    </PixelFrame>
  ),
  'dock-float': (p) => (
    <PixelFrame {...p}>
      <rect x="2" y="3" width="12" height="1" fillOpacity={0.55} />
      <rect x="2" y="12" width="12" height="1" fillOpacity={0.55} />
      <rect x="2" y="4" width="1" height="8" fillOpacity={0.55} />
      <rect x="13" y="4" width="1" height="8" fillOpacity={0.55} />
      <rect x="5" y="5" width="6" height="6" fill="var(--accent-alt)" />
    </PixelFrame>
  ),
} satisfies Record<string, SvgIconComponent>;
