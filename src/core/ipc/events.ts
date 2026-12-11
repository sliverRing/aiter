import type { UnlistenFn } from '@tauri-apps/api/event';
import { getCurrentWindow } from '@tauri-apps/api/window';

import type {
  AppSettings,
  CtlCommandEvent,
  DbTransferProgressEvent,
  FsChangedEvent,
  GitStatusChangedEvent,
  IdeBridgeActionEvent,
  LayoutCommandEvent,
  LoginStartupStatus,
  LspRpcRecvEvent,
  OmniActionEvent,
  OmniDialogueDismissEvent,
  OmniDialoguePromptEvent,
  OmniLspQueryEvent,
  OmniNotifyEvent,
  OmniReviewPromptEvent,
  PeekDetachedClosedEvent,
  PeekInjectEvent,
  PeekOpenFileEvent,
  PeerBeamItem,
  PeerBeamProgress,
  PeerCapabilityScope,
  PeerLatencyUpdate,
  PeerLinkStatusSnapshot,
  PtyExitEvent,
  PtyOscCwdEvent,
  PtyStatusEvent,
  RemoteSendToAiEvent,
} from '@/core/contracts/generated';

export type { UnlistenFn };
export type MenuOpenProjectMode = 'auto' | 'new-window';
export type MenuCloseActionMode = 'active' | 'window';

export async function onPtyStatus(handler: (event: PtyStatusEvent) => void): Promise<UnlistenFn> {
  return getCurrentWindow().listen<PtyStatusEvent>('pty-status', (e) => handler(e.payload));
}

export async function onPtyOscCwd(handler: (event: PtyOscCwdEvent) => void): Promise<UnlistenFn> {
  return getCurrentWindow().listen<PtyOscCwdEvent>('pty-osc-cwd', (e) => handler(e.payload));
}

export async function onPtyExit(handler: (event: PtyExitEvent) => void): Promise<UnlistenFn> {
  return getCurrentWindow().listen<PtyExitEvent>('pty-exit', (e) => handler(e.payload));
}

export async function onLayoutCommand(
  handler: (event: LayoutCommandEvent) => void,
): Promise<UnlistenFn> {
  return getCurrentWindow().listen<LayoutCommandEvent>('layout-command', (e) => handler(e.payload));
}

export async function onOpenProjectPath(
  handler: (projectPath: string) => void,
): Promise<UnlistenFn> {
  return getCurrentWindow().listen<string>('open-project-path', (e) => handler(e.payload));
}

export async function onMenuOpenProject(
  handler: (mode: MenuOpenProjectMode) => void,
): Promise<UnlistenFn> {
  return getCurrentWindow().listen<MenuOpenProjectMode>('menu-open-project', (e) =>
    handler(e.payload),
  );
}

export async function onMenuCloseAction(
  handler: (mode: MenuCloseActionMode) => void,
): Promise<UnlistenFn> {
  return getCurrentWindow().listen<MenuCloseActionMode>('menu-close-action', (e) =>
    handler(e.payload),
  );
}

export async function onMenuCommandPalette(handler: () => void): Promise<UnlistenFn> {
  return getCurrentWindow().listen('menu-command-palette', () => handler());
}

export async function onMenuShortcutsModal(handler: () => void): Promise<UnlistenFn> {
  return getCurrentWindow().listen('menu-shortcuts-modal', () => handler());
}

export async function onMenuSettings(handler: () => void): Promise<UnlistenFn> {
  return getCurrentWindow().listen('menu-settings', () => handler());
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

export async function onSettingsChanged(
  handler: (settings: AppSettings) => void,
): Promise<UnlistenFn> {
  return getCurrentWindow().listen<AppSettings>('settings-changed', (e) => handler(e.payload));
}

export async function onQuickTerminalShown(handler: () => void): Promise<UnlistenFn> {
  return getCurrentWindow().listen('quick-terminal-shown', () => handler());
}

export async function onLspRpcRecv(handler: (event: LspRpcRecvEvent) => void): Promise<UnlistenFn> {
  return getCurrentWindow().listen<LspRpcRecvEvent>('lsp-rpc-recv', (e) => handler(e.payload));
}

export async function onOpenSshHost(handler: (host: string) => void): Promise<UnlistenFn> {
  return getCurrentWindow().listen<string>('open-ssh-host', (e) => handler(e.payload));
}

export async function onRemoteSendToLocalAi(
  handler: (event: RemoteSendToAiEvent) => void,
): Promise<UnlistenFn> {
  return getCurrentWindow().listen<RemoteSendToAiEvent>('remote-send-to-local-ai', (e) =>
    handler(e.payload),
  );
}

export async function onDbTransferProgress(
  handler: (event: DbTransferProgressEvent) => void,
): Promise<UnlistenFn> {
  return getCurrentWindow().listen<DbTransferProgressEvent>('db-transfer-progress', (e) =>
    handler(e.payload),
  );
}

export async function onCtlCommand(handler: (event: CtlCommandEvent) => void): Promise<UnlistenFn> {
  return getCurrentWindow().listen<CtlCommandEvent>('ctl-command', (e) => handler(e.payload));
}

export async function onOmniAction(handler: (event: OmniActionEvent) => void): Promise<UnlistenFn> {
  return getCurrentWindow().listen<OmniActionEvent>('omni-action', (e) => handler(e.payload));
}

export async function onOmniDialoguePrompt(
  handler: (event: OmniDialoguePromptEvent) => void,
): Promise<UnlistenFn> {
  return getCurrentWindow().listen<OmniDialoguePromptEvent>('omni-dialogue-prompt', (e) =>
    handler(e.payload),
  );
}

export async function onOmniDialogueDismissed(
  handler: (event: OmniDialogueDismissEvent) => void,
): Promise<UnlistenFn> {
  return getCurrentWindow().listen<OmniDialogueDismissEvent>('omni-dialogue-dismissed', (e) =>
    handler(e.payload),
  );
}

export async function onOmniReviewPrompt(
  handler: (event: OmniReviewPromptEvent) => void,
): Promise<UnlistenFn> {
  return getCurrentWindow().listen<OmniReviewPromptEvent>('omni-review-prompt', (e) =>
    handler(e.payload),
  );
}

export async function onOmniLspQuery(
  handler: (event: OmniLspQueryEvent) => void,
): Promise<UnlistenFn> {
  return getCurrentWindow().listen<OmniLspQueryEvent>('omni-lsp-query', (e) => handler(e.payload));
}

export async function onOmniNotify(handler: (event: OmniNotifyEvent) => void): Promise<UnlistenFn> {
  return getCurrentWindow().listen<OmniNotifyEvent>('omni-notify', (e) => handler(e.payload));
}

export async function onIdeBridgeAction(
  handler: (event: IdeBridgeActionEvent) => void,
): Promise<UnlistenFn> {
  return getCurrentWindow().listen<IdeBridgeActionEvent>('ide-bridge-action', (e) =>
    handler(e.payload),
  );
}

export async function onSftpRootChanged(handler: (newRoot: string) => void): Promise<UnlistenFn> {
  return getCurrentWindow().listen<string>('sftp-root-changed', (e) => handler(e.payload));
}

export async function onPeerLinkUpdated(
  handler: (snapshot: PeerLinkStatusSnapshot) => void,
): Promise<UnlistenFn> {
  return getCurrentWindow().listen<PeerLinkStatusSnapshot>('peer-link-updated', (e) =>
    handler(e.payload),
  );
}

export async function onLoginStartupChanged(
  handler: (status: LoginStartupStatus) => void,
): Promise<UnlistenFn> {
  return getCurrentWindow().listen<LoginStartupStatus>('login-startup-changed', (e) =>
    handler(e.payload),
  );
}

export async function onPeerLatency(
  handler: (update: PeerLatencyUpdate) => void,
): Promise<UnlistenFn> {
  return getCurrentWindow().listen<PeerLatencyUpdate>('peer-link-latency', (e) =>
    handler(e.payload),
  );
}

export async function onPeerPaired(
  handler: (scope: PeerCapabilityScope) => void,
): Promise<UnlistenFn> {
  return getCurrentWindow().listen<PeerCapabilityScope>('peer-link-paired', (e) =>
    handler(e.payload),
  );
}

export async function onPeerBeamReceived(
  handler: (item: PeerBeamItem) => void,
): Promise<UnlistenFn> {
  return getCurrentWindow().listen<PeerBeamItem>('peer-beam-received', (e) => handler(e.payload));
}

export async function onPeerBeamProgress(
  handler: (progress: PeerBeamProgress) => void,
): Promise<UnlistenFn> {
  return getCurrentWindow().listen<PeerBeamProgress>('peer-beam-progress', (e) =>
    handler(e.payload),
  );
}

export type PeerFileDragEvent =
  | { type: 'over'; x: number; y: number }
  | { type: 'drop'; x: number; y: number; paths: string[] }
  | { type: 'leave' };

/** OS file drag-and-drop over this window, with positions in CSS (logical) pixels. */
export async function onPeerFileDrag(
  handler: (event: PeerFileDragEvent) => void,
): Promise<UnlistenFn> {
  const win = getCurrentWindow();
  let scale = typeof window === 'undefined' ? 1 : window.devicePixelRatio || 1;
  return win.onDragDropEvent((event) => {
    const payload = event.payload;
    if (payload.type === 'leave') {
      handler({ type: 'leave' });
      return;
    }
    if (payload.type === 'enter') {
      void win.scaleFactor().then(
        (next) => {
          scale = next || scale;
        },
        () => {},
      );
    }
    const { x, y } = payload.position.toLogical(scale);
    if (payload.type === 'drop') {
      handler({ type: 'drop', x, y, paths: payload.paths });
    } else {
      handler({ type: 'over', x, y });
    }
  });
}

export function subscribeTauriEvent<T>(
  subscribe: (handler: (event: T) => void) => Promise<UnlistenFn>,
  handler: (event: T) => void,
): () => void {
  let cancelled = false;
  let unlisten: UnlistenFn | undefined;
  void subscribe((evt) => {
    if (!cancelled) handler(evt);
  }).then(
    (fn) => {
      if (cancelled) fn();
      else unlisten = fn;
    },
    () => {},
  );
  return () => {
    cancelled = true;
    if (unlisten) {
      unlisten();
      unlisten = undefined;
    }
  };
}
