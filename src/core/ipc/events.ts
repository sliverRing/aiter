import { type UnlistenFn, listen } from '@tauri-apps/api/event';
import { getCurrentWindow } from '@tauri-apps/api/window';

import type {
  FsChangedEvent,
  GitStatusChangedEvent,
  LayoutCommandEvent,
  PeekDetachedClosedEvent,
  PeekInjectEvent,
  PeekOpenFileEvent,
  PtyExitEvent,
  PtyStatusEvent,
} from '@/core/contracts/generated';

export type { UnlistenFn };
export type MenuOpenProjectMode = 'auto' | 'new-window';

export async function onPtyStatus(handler: (event: PtyStatusEvent) => void): Promise<UnlistenFn> {
  return listen<PtyStatusEvent>('pty-status', (e) => handler(e.payload));
}

export async function onPtyExit(handler: (event: PtyExitEvent) => void): Promise<UnlistenFn> {
  return listen<PtyExitEvent>('pty-exit', (e) => handler(e.payload));
}

export async function onLayoutCommand(
  handler: (event: LayoutCommandEvent) => void,
): Promise<UnlistenFn> {
  return listen<LayoutCommandEvent>('layout-command', (e) => handler(e.payload));
}

export async function onMenuOpenProject(
  handler: (mode: MenuOpenProjectMode) => void,
): Promise<UnlistenFn> {
  return getCurrentWindow().listen<MenuOpenProjectMode>('menu-open-project', (e) =>
    handler(e.payload),
  );
}

export async function onFsChanged(handler: (event: FsChangedEvent) => void): Promise<UnlistenFn> {
  return getCurrentWindow().listen<FsChangedEvent>('fs-changed', (e) => handler(e.payload));
}

export async function onGitStatusChanged(
  handler: (event: GitStatusChangedEvent) => void,
): Promise<UnlistenFn> {
  return getCurrentWindow().listen<GitStatusChangedEvent>('git-status-changed', (e) =>
    handler(e.payload),
  );
}

export async function onPeekOpenFile(
  handler: (event: PeekOpenFileEvent) => void,
): Promise<UnlistenFn> {
  return getCurrentWindow().listen<PeekOpenFileEvent>('peek-open-file', (e) => handler(e.payload));
}

export async function onPeekInject(handler: (event: PeekInjectEvent) => void): Promise<UnlistenFn> {
  return getCurrentWindow().listen<PeekInjectEvent>('peek-inject', (e) => handler(e.payload));
}

export async function onPeekDetachedClosed(
  handler: (event: PeekDetachedClosedEvent) => void,
): Promise<UnlistenFn> {
  return getCurrentWindow().listen<PeekDetachedClosedEvent>('peek-detached-closed', (e) =>
    handler(e.payload),
  );
}
