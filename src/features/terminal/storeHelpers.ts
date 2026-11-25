import type {
  CliPreset,
  DetectResult,
  ImagePasteMode,
  PaneStatus,
  ProjectLastLayout,
} from '@/core/contracts/generated';
import { type SplitNode, collectLeafPaneIds, serializeLayout } from './splitTree';

export type PaneMode = 'resume-skeleton' | 'launcher' | 'terminal';

export interface InstallLaunchTarget {
  presetId: string;
  presetName: string;
  autoRegisterPath: boolean;
}

export interface PaneLaunchSpec {
  presetId: string | null;
  command: string | null;
  args: string[];
  env: Record<string, string> | null;
  title: string;
  fileRefTemplate: string;
  lineRefTemplate: string;
  newlineSequence: string;
  imagePasteMode: ImagePasteMode;
  triggers: string[];
  installTarget?: InstallLaunchTarget | undefined;
}

export interface PaneModel {
  id: string;
  mode: PaneMode;
  ptyId: string | null;
  title: string;
  presetId: string | null;
  resumePresetId: string | null;
  launchSpec: PaneLaunchSpec | null;
  status: PaneStatus;
  initialCwd: string | null;
  liveCwd: string | null;
  activePorts: number[];
  exitInfo: { exitCode: number | null; signal: string | null } | null;
  unreadAttention: boolean;
  lastNotice: string | null;
  clearNonce: number;
  searchOpen: boolean;
  searchFocusNonce: number;
}

export interface TerminalTab {
  id: string;
  title: string;
  root: SplitNode;
  focusedPaneId: string;
  zoomedPaneId: string | null;
  customTitle: boolean;
}

let uidSeq = 0;
const SESSION_SALT = Math.random().toString(36).slice(2, 8);
export function nextUid(prefix = 'id'): string {
  uidSeq += 1;
  return `${prefix}-${SESSION_SALT}-${uidSeq}`;
}

export function createLaunchSpec(
  preset: CliPreset,
  resume: boolean,
  detectResult?: DetectResult,
): PaneLaunchSpec {
  const args =
    resume && preset.resumeArgs && preset.resumeArgs.length > 0
      ? [...preset.args, ...preset.resumeArgs]
      : [...preset.args];
  const baseCommand = preset.command.trim() ? preset.command.trim() : null;
  const resolvedCommand =
    baseCommand && detectResult?.status === 'foundOutsidePath' && detectResult.binPath
      ? detectResult.binPath
      : baseCommand;
  const extraPathDir =
    baseCommand && detectResult?.status === 'foundOutsidePath' && detectResult.missingPathDir
      ? detectResult.missingPathDir
      : null;
  const env = extraPathDir
    ? { ...(preset.env ?? {}), AITER_EXTRA_PATH_DIR: extraPathDir }
    : preset.env;
  return {
    presetId: preset.id,
    command: resolvedCommand,
    args,
    env,
    title: preset.shortLabel || preset.name,
    fileRefTemplate: preset.fileRefTemplate,
    lineRefTemplate: preset.lineRefTemplate,
    newlineSequence: preset.newlineSequence,
    imagePasteMode: preset.imagePasteMode,
    triggers: [...(preset.triggers ?? [])],
  };
}

export function isPaneBusy(pane: PaneModel | undefined): boolean {
  if (!pane || pane.mode !== 'terminal' || !pane.ptyId || pane.status === 'exited') {
    return false;
  }
  return Boolean(pane.launchSpec?.command) || pane.activePorts.length > 0;
}

const STATUS_PRIORITY: Record<PaneStatus, number> = {
  attention: 4,
  waiting: 3,
  running: 2,
  idle: 1,
  exited: 0,
};

export function aggregateTabStatus(tab: TerminalTab, panes: Record<string, PaneModel>): PaneStatus {
  const ids = collectLeafPaneIds(tab.root);
  let best: PaneStatus = 'idle';
  for (const id of ids) {
    const st = panes[id]?.status ?? 'idle';
    if (STATUS_PRIORITY[st] > STATUS_PRIORITY[best]) {
      best = st;
    }
  }
  return best;
}

/**
 * Whether closing a tab is allowed in the workspace.
 * Returns `false` when it is the sole remaining tab and has only a single `'launcher'` pane.
 */
export function canCloseTabInWorkspace(
  tabs: readonly TerminalTab[],
  panes: Readonly<Record<string, PaneModel | undefined>>,
  tabId: string,
): boolean {
  if (tabs.length !== 1) return true;
  const soleTab = tabs[0];
  if (!soleTab || soleTab.id !== tabId) return true;
  const leafIds = collectLeafPaneIds(soleTab.root);
  if (leafIds.length !== 1) return true;
  const solePaneId = leafIds[0];
  if (!solePaneId) return true;
  return panes[solePaneId]?.mode !== 'launcher';
}

/**
 * Whether closing a pane is allowed in the workspace.
 * Returns `false` when it is the sole remaining `'launcher'` pane in the sole remaining tab.
 */
export function canClosePaneInWorkspace(
  tabs: readonly TerminalTab[],
  panes: Readonly<Record<string, PaneModel | undefined>>,
  paneId: string,
): boolean {
  if (tabs.length !== 1) return true;
  const soleTab = tabs[0];
  if (!soleTab) return true;
  const leafIds = collectLeafPaneIds(soleTab.root);
  if (leafIds.length !== 1 || leafIds[0] !== paneId) return true;
  return panes[paneId]?.mode !== 'launcher';
}

export function buildLastLayout(
  tabs: TerminalTab[],
  activeTabId: string | null,
  panes: Record<string, PaneModel>,
): ProjectLastLayout {
  return {
    activeTabId,
    tabs: tabs.map((tab) => ({
      id: tab.id,
      title: tab.title,
      root: serializeLayout(tab.root, panes),
    })),
  };
}
