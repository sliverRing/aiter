import type { ComponentType } from 'react';

export const SEMANTIC_ICON_IDS = [
  // Workspace & Navigation (23)
  'project-folder',
  'sidebar-toggle',
  'tree-view',
  'git-changes',
  'search',
  'plus',
  'close',
  'settings',
  'settings-advanced',
  'skin-switcher',
  'keyboard-shortcuts',
  'draft-box',
  'pin-default',
  'chevron-right',
  'chevron-down',
  'scroll-bottom',
  'split-horizontal',
  'split-vertical',
  'broadcast',
  'command-palette',
  'resume-session',
  'snippet',
  'eye',
  'eye-off',
  'pane-zoom',
  'pane-unzoom',
  'remote-server',
  'docker-container',
  'tunnel-link',
  'database',
  'db-table',
  'db-console',
  'db-er',
  'db-key',
  'peer-link',
  'peer-beam',
  'peer-shield',
  'peer-kvm',
  // File System (11)
  'folder-closed',
  'folder-open',
  'file-generic',
  'file-code',
  'file-config',
  'file-markdown',
  'file-image',
  'file-new',
  'folder-new',
  'trash',
  'reveal-os',
  // Glass Peek & Review (8)
  'view-code',
  'view-diff',
  'discard',
  'send-to-terminal',
  'save',
  'copy-path',
  'pin',
  'detach-window',
  'dock-left',
  'dock-right',
  'dock-bottom',
  'dock-float',
  // CLI Presets (7)
  'cli-claude',
  'cli-codex',
  'cli-antigravity',
  'cli-aider',
  'cli-opencode',
  'cli-shell',
  'cli-custom',
  // Status Indicators (5)
  'status-running',
  'status-waiting',
  'status-idle',
  'bell-notice',
  'port-live',
] as const;

export type SemanticIconId = (typeof SEMANTIC_ICON_IDS)[number];

export interface SvgIconProps {
  size?: 14 | 16 | 18 | 20 | 24 | 28 | 32 | undefined;
  className?: string | undefined;
  strokeWidth?: number | undefined;
  shapeRendering?: 'geometricPrecision' | 'crispEdges' | undefined;
}

export type SvgIconComponent = ComponentType<SvgIconProps>;
export type IconPack = Record<SemanticIconId, SvgIconComponent>;
