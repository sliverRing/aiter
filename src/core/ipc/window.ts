import type { UnlistenFn } from '@tauri-apps/api/event';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { readText, writeText } from '@tauri-apps/plugin-clipboard-manager';
import { openUrl } from '@tauri-apps/plugin-opener';

import type {
  HotExitState,
  PeekDetachedClosedEvent,
  PeekInjectEvent,
  PeekOpenFileEvent,
  PeekViewMode,
  SkinMode,
  VibrancyMaterial,
} from '@/core/contracts/generated';
import { invokeCommand } from './client';

export async function windowSetVibrancy(
  windowLabel: string,
  material: VibrancyMaterial,
  enabled: boolean,
  mode: SkinMode,
): Promise<void> {
  await invokeCommand<void>('window_set_vibrancy', {
    windowLabel,
    material,
    enabled,
    mode,
  });
}

export function getCurrentWindowLabel(): string {
  try {
    return getCurrentWindow().label;
  } catch {
    return 'main';
  }
}

export async function isCurrentWindowFullscreen(): Promise<boolean> {
  try {
    return await getCurrentWindow().isFullscreen();
  } catch {
    return false;
  }
}

export async function isCurrentWindowMaximized(): Promise<boolean> {
  try {
    return await getCurrentWindow().isMaximized();
  } catch {
    return false;
  }
}

export async function minimizeCurrentWindow(): Promise<void> {
  try {
    await getCurrentWindow().minimize();
  } catch {}
}

export async function toggleMaximizeCurrentWindow(): Promise<void> {
  try {
    await getCurrentWindow().toggleMaximize();
  } catch {}
}

export async function closeCurrentWindow(): Promise<void> {
  try {
    await getCurrentWindow().close();
  } catch {}
}

export async function onWindowResized(onResize: () => void): Promise<UnlistenFn> {
  try {
    return await getCurrentWindow().onResized(() => {
      onResize();
    });
  } catch {
    return () => {};
  }
}

export async function destroyCurrentWindow(): Promise<void> {
  await getCurrentWindow().destroy();
}

export async function onWindowCloseRequested(
  onCloseRequest: () => Promise<boolean>,
): Promise<UnlistenFn> {
  return getCurrentWindow().onCloseRequested(async (event) => {
    event.preventDefault();
    const shouldClose = await onCloseRequest();
    if (shouldClose) {
      await getCurrentWindow().destroy();
    }
  });
}

export async function onWindowFileDrop(
  onPathsDropped: (paths: string[], position?: { x: number; y: number }) => void,
): Promise<UnlistenFn> {
  return getCurrentWindow().onDragDropEvent((event) => {
    if (event.payload.type === 'drop' && event.payload.paths.length > 0) {
      onPathsDropped(event.payload.paths, event.payload.position);
    }
  });
}

export async function clipboardWriteText(text: string): Promise<void> {
  await writeText(text);
}

export async function clipboardReadText(): Promise<string> {
  return readText();
}

export async function openExternalUrl(url: string): Promise<void> {
  await openUrl(url);
}

export async function windowNotify(title: string, body: string): Promise<void> {
  await invokeCommand<void>('window_notify', { title, body });
}

export async function windowDetachPeek(
  projectRoot: string,
  relPath: string,
  mode: PeekViewMode,
  line: number | null,
  sourceWindowLabel: string,
  initialState: HotExitState | null = null,
): Promise<string> {
  return invokeCommand<string>('window_detach_peek', {
    projectRoot,
    relPath,
    mode,
    line,
    sourceWindowLabel,
    initialState,
  });
}

export async function windowTakePeekPayload(): Promise<PeekOpenFileEvent | null> {
  return invokeCommand('window_take_peek_payload');
}

export async function windowConfirmPeekTransfer(
  transferId: string,
  accepted: boolean,
): Promise<void> {
  await invokeCommand('window_confirm_peek_transfer', { transferId, accepted });
}

export async function windowEmitPeekInject(
  targetWindowLabel: string,
  payload: PeekInjectEvent,
): Promise<void> {
  await invokeCommand<void>('window_emit_peek_inject', {
    targetWindowLabel,
    payload,
  });
}

export async function windowEmitPeekClosed(
  targetWindowLabel: string,
  payload: PeekDetachedClosedEvent,
): Promise<void> {
  await invokeCommand<void>('window_emit_peek_closed', {
    targetWindowLabel,
    payload,
  });
}
