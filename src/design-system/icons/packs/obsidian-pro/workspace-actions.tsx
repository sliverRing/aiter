import { GlassFrame } from '../../GlassFrame';
import type { SvgIconComponent } from '../../types';

export const workspaceActionIcons = {
  'pin-default': (p) => (
    <GlassFrame {...p}>
      <path
        d="M5.5 2.8h5l-.8 3.6 1.8 1.8H4.5l1.8-1.8-.8-3.6Z"
        fill="currentColor"
        fillOpacity={0.14}
      />
      <path d="M8 8.2v5" />
    </GlassFrame>
  ),
  'chevron-right': (p) => (
    <GlassFrame {...p}>
      <path d="m6 3.8 4.2 4.2L6 12.2" />
    </GlassFrame>
  ),
  'chevron-down': (p) => (
    <GlassFrame {...p}>
      <path d="m3.8 6 4.2 4.2L12.2 6" />
    </GlassFrame>
  ),
  'scroll-bottom': (p) => (
    <GlassFrame {...p}>
      <path d="M8 3v7.4M4.8 7.6 8 10.8l3.2-3.2M4 13h8" />
    </GlassFrame>
  ),
  'split-horizontal': (p) => (
    <GlassFrame {...p}>
      <rect
        x="2.2"
        y="3"
        width="11.6"
        height="10"
        rx="1.6"
        fill="currentColor"
        fillOpacity={0.08}
      />
      <path d="M8 3v10" />
    </GlassFrame>
  ),
  'split-vertical': (p) => (
    <GlassFrame {...p}>
      <rect
        x="2.2"
        y="3"
        width="11.6"
        height="10"
        rx="1.6"
        fill="currentColor"
        fillOpacity={0.08}
      />
      <path d="M2.2 8h11.6" />
    </GlassFrame>
  ),
  broadcast: (p) => (
    <GlassFrame {...p}>
      <circle cx="8" cy="8.5" r="1.4" fill="currentColor" fillOpacity={0.25} />
      <path d="M5.2 11a4 4 0 0 1 0-5M10.8 6a4 4 0 0 1 0 5M3.3 12.7a6.6 6.6 0 0 1 0-8.4M12.7 4.3a6.6 6.6 0 0 1 0 8.4" />
    </GlassFrame>
  ),
  'command-palette': (p) => (
    <GlassFrame {...p}>
      <rect x="2.2" y="3" width="11.6" height="10" rx="1.6" fill="currentColor" fillOpacity={0.1} />
      <path d="m5 6.3 2 1.7-2 1.7M8.2 9.7h2.8" />
    </GlassFrame>
  ),
  'resume-session': (p) => (
    <GlassFrame {...p}>
      <path d="M3.2 7.5A4.8 4.8 0 1 1 5.1 11.8" />
      <path d="M2.8 4.6v3.1h3.1" />
      <path d="M7 5.8v2.6l1.8 1" />
    </GlassFrame>
  ),
  snippet: (p) => (
    <GlassFrame {...p}>
      <path d="M5.4 4.5 2.4 8l3 3.5M10.6 4.5 13.6 8l-3 3.5M8.8 3.6 7.2 12.4" />
    </GlassFrame>
  ),
  eye: (p) => (
    <GlassFrame {...p}>
      <path
        d="M1.8 8c1.5-2.7 3.7-4 6.2-4s4.7 1.3 6.2 4c-1.5 2.7-3.7 4-6.2 4S3.3 10.7 1.8 8Z"
        fill="currentColor"
        fillOpacity={0.08}
      />
      <circle cx="8" cy="8" r="1.9" fill="currentColor" fillOpacity={0.22} />
    </GlassFrame>
  ),
  'eye-off': (p) => (
    <GlassFrame {...p}>
      <path d="M2.2 8c1.4-2.4 3.5-3.6 5.8-3.6 2.3 0 4.4 1.2 5.8 3.6" />
      <path d="M3.2 10.2c1.4 1.2 3 1.8 4.8 1.8 1.8 0 3.4-.6 4.8-1.8" />
      <path d="M2.6 2.6 13.4 13.4" />
    </GlassFrame>
  ),
  'pane-zoom': (p) => (
    <GlassFrame {...p}>
      <path d="M9.6 3h3.4v3.4M6.4 13H3V9.6" />
      <path d="M13 3 9.2 6.8M3 13l3.8-3.8" />
    </GlassFrame>
  ),
  'pane-unzoom': (p) => (
    <GlassFrame {...p}>
      <path d="M6.8 3.4v3.4H3.4M9.2 12.6V9.2h3.4" />
      <path d="M2.6 2.6 6.8 6.8M13.4 13.4 9.2 9.2" />
    </GlassFrame>
  ),
} satisfies Record<string, SvgIconComponent>;
