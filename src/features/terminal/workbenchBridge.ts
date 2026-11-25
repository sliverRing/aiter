import type { HotExitState } from '@/core/contracts/generated';

export interface WorkbenchBridge {
  serializePane: (paneId: string) => HotExitState | null;
  hydratePane: (paneId: string, projectRoot: string, saved: HotExitState) => void;
  removePanes: (paneIds: readonly string[]) => void;
  hasDirtyTabs: (paneId: string) => boolean;
  resetAll: () => void;
}

let activeBridge: WorkbenchBridge | null = null;

export function registerWorkbenchBridge(bridge: WorkbenchBridge): void {
  activeBridge = bridge;
}

export function getWorkbenchBridge(): WorkbenchBridge | null {
  return activeBridge;
}
