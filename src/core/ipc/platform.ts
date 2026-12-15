import type {
  CliInstallStatus,
  FinderActionStatus,
  IdeContextSyncRequest,
  LoginStartupStatus,
  PlatformStatus,
  WindowBootContext,
  WindowOpenDbWorkbenchResult,
  WindowOpenScratchResult,
  WindowOpenSshWorkbenchResult,
} from '@/core/contracts/generated';
import { invokeCommand } from './client';

export async function windowGetBootContext(windowLabel: string): Promise<WindowBootContext> {
  return invokeCommand<WindowBootContext>('window_get_boot_context', { windowLabel });
}

export async function windowOpenScratch(cwd?: string | null): Promise<WindowOpenScratchResult> {
  return invokeCommand<WindowOpenScratchResult>('window_open_scratch', { cwd: cwd ?? null });
}

export async function windowMarkScratch(
  windowLabel: string,
  scratchCwd?: string | null,
): Promise<void> {
  return invokeCommand<void>('window_mark_scratch', {
    windowLabel,
    scratchCwd: scratchCwd ?? null,
  });
}

export async function windowOpenDbWorkbench(): Promise<WindowOpenDbWorkbenchResult> {
  return invokeCommand<WindowOpenDbWorkbenchResult>('window_open_db_workbench');
}

export async function windowMarkDbWorkbench(windowLabel: string): Promise<void> {
  return invokeCommand<void>('window_mark_db_workbench', { windowLabel });
}

export async function windowOpenSshWorkbench(
  focusHostId?: string | null,
): Promise<WindowOpenSshWorkbenchResult> {
  return invokeCommand<WindowOpenSshWorkbenchResult>('window_open_ssh_workbench', {
    focusHostId: focusHostId ?? null,
  });
}

export async function windowMarkSshWorkbench(windowLabel: string): Promise<void> {
  return invokeCommand<void>('window_mark_ssh_workbench', { windowLabel });
}

export async function windowSetTitle(windowLabel: string, title: string): Promise<void> {
  return invokeCommand<void>('window_set_title', { windowLabel, title });
}

export async function platformGetStatus(): Promise<PlatformStatus> {
  return invokeCommand<PlatformStatus>('platform_get_status');
}

export async function platformQuickTerminalToggle(): Promise<boolean> {
  return invokeCommand<boolean>('platform_quick_terminal_toggle');
}

export async function platformQuickTerminalHide(): Promise<void> {
  return invokeCommand<void>('platform_quick_terminal_hide');
}

export async function platformQuickTerminalPromote(
  cwd?: string | null,
): Promise<WindowOpenScratchResult> {
  return invokeCommand<WindowOpenScratchResult>('platform_quick_terminal_promote', {
    cwd: cwd ?? null,
  });
}

export async function platformInstallCli(): Promise<CliInstallStatus> {
  return invokeCommand<CliInstallStatus>('platform_install_cli');
}

export async function platformUninstallCli(): Promise<CliInstallStatus> {
  return invokeCommand<CliInstallStatus>('platform_uninstall_cli');
}

export async function platformInstallFinderAction(): Promise<FinderActionStatus> {
  return invokeCommand<FinderActionStatus>('platform_install_finder_action');
}

export async function platformUninstallFinderAction(): Promise<FinderActionStatus> {
  return invokeCommand<FinderActionStatus>('platform_uninstall_finder_action');
}

// Each WebView owns one window. Keep one IPC in flight and one replaceable
// snapshot so a slow network path cannot queue every selection change.
let contextTail = Promise.resolve();
let pendingContext: IdeContextSyncRequest | undefined;

export function ideBridgeSyncContext(req: IdeContextSyncRequest): Promise<void> {
  if (pendingContext) {
    pendingContext = req;
    return contextTail;
  }
  pendingContext = req;
  const send = () => {
    const snapshot = pendingContext;
    pendingContext = undefined;
    return invokeCommand<void>('ide_bridge_sync_context', { req: snapshot });
  };
  contextTail = contextTail.then(send, send);
  return contextTail;
}

export function platformGetLoginStartup(): Promise<LoginStartupStatus> {
  return invokeCommand<LoginStartupStatus>('platform_get_login_startup');
}

export function platformSetLoginStartup(enabled: boolean): Promise<LoginStartupStatus> {
  return invokeCommand<LoginStartupStatus>('platform_set_login_startup', { enabled });
}

export function platformTakeLoginStartupOffer(): Promise<boolean> {
  return invokeCommand<boolean>('platform_take_login_startup_offer');
}

export function platformOpenLoginSettings(): Promise<void> {
  return invokeCommand<void>('platform_open_login_settings');
}
