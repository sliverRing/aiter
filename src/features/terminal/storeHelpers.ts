import type {
  AgentAttentionKind,
  CliPreset,
  DetectResult,
  DockerContainerInfo,
  ImagePasteMode,
  PaneStatus,
  ProjectLastLayout,
  PtyProgress,
  SessionCliKind,
  SshEnvTag,
  SshHostConfig,
} from '@/core/contracts/generated';
import { translate } from '@/core/i18n';
import { ptyReadTail } from '@/core/ipc';
import { collectLeafPaneIds, type SplitNode, serializeLayout } from './splitTree';
import { getWorkbenchBridge } from './workbenchBridge';
import { readPaneTailSync } from './xtermHelpers';

export interface ClosedPane {
  tabId: string;
  title: string;
  presetId: string | null;
  liveCwd: string | null;
  worktreeRoot: string | null;
  worktreeBranch: string | null;
  aiSessionId: string | null;
  ghostTailLines: string[];
}

export type PaneMode = 'resume-skeleton' | 'launcher' | 'terminal' | 'workbench';

export type ResumeFallbackReason =
  | 'pending-tab'
  | 'missing-session-id'
  | 'resume-failed'
  | 'cli-missing';

export interface InstallLaunchTarget {
  recipeId: string;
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
  autoResumed?: boolean | undefined;
  installTarget?: InstallLaunchTarget | undefined;
  remoteKind?: 'ssh' | 'docker' | undefined;
  sshHostId?: string | undefined;
  sshHostName?: string | undefined;
  sshEnvTag?: SshEnvTag | null | undefined;
  sshRemoteDir?: string | null | undefined;
  dockerContainerId?: string | undefined;
  cwdOverride?: string | null | undefined;
  worktreeBranch?: string | null | undefined;
}

export interface PaneModel {
  id: string;
  mode: PaneMode;
  ptyId: string | null;
  title: string;
  customTitle?: boolean | undefined;
  promptTitled?: boolean | undefined;
  pendingPromptHint?: string | null | undefined;
  assignedSessionId?: string | null | undefined;
  presetId: string | null;
  resumePresetId: string | null;
  resumeFallbackReason: ResumeFallbackReason | null;
  launchSpec: PaneLaunchSpec | null;
  installFinished?: boolean | undefined;
  status: PaneStatus;
  initialCwd: string | null;
  liveCwd: string | null;
  worktreeRoot: string | null;
  worktreeBranch: string | null;
  aiSessionId: string | null;
  ghostTailLines: string[];
  activePorts: number[];
  exitInfo: { exitCode: number | null; signal: string | null } | null;
  ptySpawnedAtMs: number | null;
  unreadAttention: boolean;
  lastNotice: string | null;
  progress: PtyProgress | null;
  attentionKind: AgentAttentionKind | null;
  attentionSinceMs: number | null;
  oscTitle: string | null;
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

export function resolveSessionCliKind(
  presetId: string | null | undefined,
  command?: string | null,
): SessionCliKind | null {
  const id = (presetId ?? '').trim().toLowerCase();
  const baseCmd =
    (command ?? '')
      .trim()
      .split(/[\\/]/)
      .pop()
      ?.replace(/\.(?:exe|cmd|bat)$/i, '')
      .toLowerCase() ?? '';
  if (id === 'claude' || baseCmd === 'claude') return 'claude';
  if (id === 'codex' || baseCmd === 'codex') return 'codex';
  if (id === 'antigravity' || id === 'agy' || baseCmd === 'agy') return 'antigravity';
  if (id === 'opencode' || baseCmd === 'opencode') return 'opencode';
  return null;
}

export function findPresetForSessionCli(
  presets: CliPreset[],
  kind: SessionCliKind,
): CliPreset | null {
  const byId = presets.find((p) => p.id.toLowerCase() === kind);
  if (byId) return byId;
  const expectedIcon = `cli-${kind}`;
  const byIcon = presets.find((p) => p.icon === expectedIcon);
  if (byIcon) return byIcon;
  return presets.find((p) => resolveSessionCliKind(p.id, p.command) === kind) ?? null;
}

export interface OpenAiSessionPaneMatch {
  tabId: string;
  paneId: string;
  running: boolean;
}

export function findOpenPaneByAiSession(
  tabs: ReadonlyArray<TerminalTab>,
  panes: Record<string, PaneModel>,
  sessionId: string,
  cliKind?: SessionCliKind | null,
): OpenAiSessionPaneMatch | null {
  const needle = sessionId.trim();
  if (!needle) return null;
  for (const tab of tabs) {
    for (const paneId of collectLeafPaneIds(tab.root)) {
      const pane = panes[paneId];
      if (!pane || pane.aiSessionId?.trim() !== needle) continue;
      const paneCli = resolveSessionCliKind(
        pane.launchSpec?.presetId ?? pane.presetId,
        pane.launchSpec?.command,
      );
      if (cliKind && paneCli && paneCli !== cliKind) continue;
      const isLiveTerminal =
        pane.mode === 'terminal' && Boolean(pane.ptyId) && pane.status !== 'exited';
      if (!isLiveTerminal && pane.mode !== 'resume-skeleton') continue;
      return { tabId: tab.id, paneId: pane.id, running: isLiveTerminal };
    }
  }
  return null;
}

export interface CrossWindowExactLaunch {
  cliType: SessionCliKind;
  sessionId: string;
  cwd: string;
  title?: string | null | undefined;
  fork?: boolean | undefined;
}

interface StoredCrossWindowExactLaunch {
  payload: CrossWindowExactLaunch;
  expiresAt: number;
}

const CROSS_WINDOW_LAUNCH_PREFIX = 'aiter:pending-exact-launch:';
const CROSS_WINDOW_LAUNCH_TTL_MS = 30_000;

function crossWindowLaunchKey(windowLabel: string): string {
  return `${CROSS_WINDOW_LAUNCH_PREFIX}${windowLabel}`;
}

export function writeCrossWindowExactLaunch(
  windowLabel: string,
  payload: CrossWindowExactLaunch,
): void {
  if (typeof window === 'undefined' || !windowLabel.trim()) return;
  try {
    const entry: StoredCrossWindowExactLaunch = {
      payload,
      expiresAt: Date.now() + CROSS_WINDOW_LAUNCH_TTL_MS,
    };
    window.localStorage.setItem(crossWindowLaunchKey(windowLabel), JSON.stringify(entry));
  } catch {
    // Ignore storage quota/availability failures.
  }
}

export function consumeCrossWindowExactLaunch(windowLabel: string): CrossWindowExactLaunch | null {
  if (typeof window === 'undefined' || !windowLabel.trim()) return null;
  const key = crossWindowLaunchKey(windowLabel);
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return null;
    window.localStorage.removeItem(key);
    const parsed = JSON.parse(raw) as Partial<StoredCrossWindowExactLaunch>;
    if (
      !parsed?.payload?.sessionId ||
      !parsed.payload.cliType ||
      typeof parsed.expiresAt !== 'number' ||
      parsed.expiresAt <= Date.now()
    ) {
      return null;
    }
    return parsed.payload;
  } catch {
    return null;
  }
}

export function attachCrossWindowExactLaunchListener(
  windowLabel: string,
  onLaunch: (payload: CrossWindowExactLaunch) => void,
): () => void {
  if (typeof window === 'undefined' || !windowLabel.trim()) {
    return () => {};
  }
  const key = crossWindowLaunchKey(windowLabel);
  const handler = (event: StorageEvent) => {
    if (event.key !== key || !event.newValue) return;
    const pending = consumeCrossWindowExactLaunch(windowLabel);
    if (pending) {
      onLaunch(pending);
    }
  };
  window.addEventListener('storage', handler);
  return () => window.removeEventListener('storage', handler);
}

export function createLaunchSpec(
  preset: CliPreset,
  resume: boolean,
  detectResult?: DetectResult,
  aiSessionId?: string | null,
  forkSession = false,
): PaneLaunchSpec {
  const cliKind = resolveSessionCliKind(preset.id, preset.command);
  let extraResumeArgs: string[] = [];
  if (resume) {
    if (aiSessionId && cliKind === 'claude') {
      extraResumeArgs = forkSession
        ? ['--resume', aiSessionId, '--fork-session']
        : ['--resume', aiSessionId];
    } else if (aiSessionId && cliKind === 'codex') {
      extraResumeArgs = [forkSession ? 'fork' : 'resume', aiSessionId];
    } else if (aiSessionId && cliKind === 'antigravity') {
      extraResumeArgs = ['--resume', aiSessionId];
    } else if (aiSessionId && cliKind === 'opencode') {
      extraResumeArgs = forkSession
        ? ['--session', aiSessionId, '--fork']
        : ['--session', aiSessionId];
    } else if (preset.resumeArgs && preset.resumeArgs.length > 0) {
      extraResumeArgs = [...preset.resumeArgs];
    }
  }
  const args = [...preset.args, ...extraResumeArgs];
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

export function buildRestoredShellLaunchSpec(
  presets: readonly CliPreset[],
  fallbackTitle: string,
  detectMap?: Record<string, DetectResult>,
): PaneLaunchSpec {
  const shellPreset = presets.find((p) => p.id === 'shell') ?? null;
  if (shellPreset) {
    return createLaunchSpec(shellPreset, false, detectMap?.[shellPreset.id]);
  }
  return {
    presetId: 'shell',
    command: null,
    args: [],
    env: null,
    title: fallbackTitle || 'Shell',
    fileRefTemplate: '{{relPath}} ',
    lineRefTemplate: '{{relPath}}:{{startLine}}-{{endLine}} ',
    newlineSequence: '\n',
    imagePasteMode: 'path',
    triggers: [],
  };
}

export type AutoResumeBuildResult =
  | { ok: true; presetId: string; launchSpec: PaneLaunchSpec }
  | { ok: false; reason: Exclude<ResumeFallbackReason, 'pending-tab' | 'resume-failed'> };

/**
 * Resolves a safe auto-resume launch spec for a restored pane.
 * AI CLI presets require an exact `aiSessionId` so multi-pane sessions never collide on `--last`.
 */
export function tryBuildAutoResumeLaunchSpec(
  pane: Pick<
    PaneModel,
    'title' | 'presetId' | 'resumePresetId' | 'aiSessionId' | 'worktreeRoot' | 'worktreeBranch'
  >,
  presets: readonly CliPreset[],
  detectMap?: Record<string, DetectResult>,
): AutoResumeBuildResult {
  const targetPresetId = pane.presetId ?? pane.resumePresetId;
  if (!targetPresetId) {
    return { ok: false, reason: 'cli-missing' };
  }
  if (targetPresetId === 'shell') {
    const shellSpec = buildRestoredShellLaunchSpec(presets, pane.title, detectMap);
    if (pane.worktreeRoot) {
      shellSpec.cwdOverride = pane.worktreeRoot;
      shellSpec.worktreeBranch = pane.worktreeBranch ?? null;
    }
    shellSpec.autoResumed = true;
    return { ok: true, presetId: 'shell', launchSpec: shellSpec };
  }
  const preset = presets.find((p) => p.id === targetPresetId);
  if (!preset) {
    return { ok: false, reason: 'cli-missing' };
  }
  const detect = detectMap?.[preset.id];
  if (preset.detectBin && detect && !detect.installed) {
    return { ok: false, reason: 'cli-missing' };
  }
  const sessionId = pane.aiSessionId?.trim();
  if (!sessionId) {
    return { ok: false, reason: 'missing-session-id' };
  }
  const spec = createLaunchSpec(preset, true, detect, sessionId, false);
  if (pane.worktreeRoot) {
    spec.cwdOverride = pane.worktreeRoot;
    spec.worktreeBranch = pane.worktreeBranch ?? null;
  }
  const trimmedTitle = pane.title.trim();
  if (trimmedTitle && trimmedTitle !== preset.name && trimmedTitle !== preset.shortLabel) {
    spec.title = trimmedTitle;
  }
  spec.autoResumed = true;
  return { ok: true, presetId: preset.id, launchSpec: spec };
}

export function createSshLaunchSpec(
  host: SshHostConfig,
  remoteDirOverride?: string | null,
): PaneLaunchSpec {
  const resolvedDir = remoteDirOverride?.trim()
    ? remoteDirOverride.trim()
    : host.defaultRemoteDir?.trim() || null;
  return {
    presetId: null,
    command: 'ssh',
    args: [],
    env: host.env ? { ...host.env } : null,
    title: host.name || host.host,
    fileRefTemplate: '{{relPath}} ',
    lineRefTemplate: '{{relPath}}:{{startLine}}-{{endLine}} ',
    newlineSequence: '\n',
    imagePasteMode: 'path',
    triggers: [],
    remoteKind: 'ssh',
    sshHostId: host.id,
    sshHostName: host.name || host.host,
    sshEnvTag: host.envTag,
    sshRemoteDir: resolvedDir,
  };
}

export function createDockerLaunchSpec(container: DockerContainerInfo): PaneLaunchSpec {
  return {
    presetId: null,
    command: 'docker',
    args: [
      'exec',
      '-it',
      container.id,
      '/bin/sh',
      '-c',
      'command -v bash >/dev/null 2>&1 && exec bash -l || exec sh -l',
    ],
    env: null,
    title: container.name || container.shortId,
    fileRefTemplate: '{{relPath}} ',
    lineRefTemplate: '{{relPath}}:{{startLine}}-{{endLine}} ',
    newlineSequence: '\n',
    imagePasteMode: 'path',
    triggers: [],
    remoteKind: 'docker',
    dockerContainerId: container.id,
  };
}

export function isRemoteSshPane(pane: Pick<PaneModel, 'launchSpec'> | undefined): boolean {
  return pane?.launchSpec?.remoteKind === 'ssh';
}

export function isPaneBusy(pane: PaneModel | undefined): boolean {
  if (!pane) return false;
  if (pane.mode === 'workbench') {
    return Boolean(getWorkbenchBridge()?.hasDirtyTabs(pane.id));
  }
  if (pane.mode !== 'terminal' || !pane.ptyId || pane.status === 'exited') {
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

export interface AttentionPaneEntry {
  paneId: string;
  tabId: string;
  title: string;
  attentionSinceMs: number;
  kind: AgentAttentionKind | null;
}

/**
 * Lists panes waiting for human intervention (`attention` or unread alert)
 * in FIFO order by when attention was raised. Plain `running` panes are excluded.
 */
export function listAttentionPanes(
  tabs: readonly TerminalTab[],
  panes: Readonly<Record<string, PaneModel | undefined>>,
): AttentionPaneEntry[] {
  const result: AttentionPaneEntry[] = [];
  for (const tab of tabs) {
    for (const paneId of collectLeafPaneIds(tab.root)) {
      const pane = panes[paneId];
      if (!pane || pane.mode !== 'terminal') continue;
      if (pane.status !== 'attention' && !pane.unreadAttention) continue;
      result.push({
        paneId,
        tabId: tab.id,
        title: pane.title,
        attentionSinceMs: pane.attentionSinceMs ?? 0,
        kind: pane.attentionKind,
      });
    }
  }
  result.sort((a, b) => a.attentionSinceMs - b.attentionSinceMs);
  return result;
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

export function nextDefaultViewTitle(existingTabs: readonly Pick<TerminalTab, 'title'>[]): string {
  const usedTitles = new Set<string>();
  const usedIndices = new Set<number>();
  for (const tab of existingTabs) {
    const trimmed = tab.title.trim();
    if (!trimmed) continue;
    usedTitles.add(trimmed.toLowerCase());
    const match = trimmed.match(/^(?:视图|view)\s+(\d+)$/i);
    if (match?.[1]) {
      const parsed = Number.parseInt(match[1], 10);
      if (parsed > 0) usedIndices.add(parsed);
    }
  }
  const t = translate();
  let index = 1;
  while (index < 1000) {
    const candidate = t('titlebar.defaultViewTitle', { index });
    if (!usedIndices.has(index) && !usedTitles.has(candidate.trim().toLowerCase())) {
      return candidate;
    }
    index += 1;
  }
  return t('titlebar.defaultViewTitle', { index });
}

export function buildLastLayout(
  tabs: TerminalTab[],
  activeTabId: string | null,
  panes: Record<string, PaneModel>,
): ProjectLastLayout {
  const bridge = getWorkbenchBridge();
  const serializedPanes = Object.fromEntries(
    Object.entries(panes).map(([id, pane]) => [
      id,
      {
        ...pane,
        workbenchState: pane.mode === 'workbench' ? (bridge?.serializePane(id) ?? null) : null,
      },
    ]),
  );
  return {
    activeTabId,
    tabs: tabs.map((tab) => {
      const leafIds = collectLeafPaneIds(tab.root);
      const focusIdx = leafIds.indexOf(tab.focusedPaneId);
      const zoomIdx = tab.zoomedPaneId ? leafIds.indexOf(tab.zoomedPaneId) : -1;
      return {
        id: tab.id,
        title: tab.title,
        root: serializeLayout(tab.root, serializedPanes),
        customTitle: tab.customTitle,
        focusedLeafIndex: focusIdx >= 0 ? focusIdx : null,
        zoomedLeafIndex: zoomIdx >= 0 ? zoomIdx : null,
      };
    }),
  };
}

export function captureLayoutSyncWithGhostTails(
  tabs: TerminalTab[],
  activeTabId: string | null,
  panes: Record<string, PaneModel>,
): ProjectLastLayout {
  const enriched: Record<string, PaneModel> = {};
  for (const [id, pane] of Object.entries(panes)) {
    const syncTail = pane.mode === 'terminal' ? readPaneTailSync(id, 200) : null;
    enriched[id] = {
      ...pane,
      ghostTailLines: syncTail ?? pane.ghostTailLines,
    };
  }
  return buildLastLayout(tabs, activeTabId, enriched);
}

export async function captureLayoutWithGhostTails(
  tabs: TerminalTab[],
  activeTabId: string | null,
  panes: Record<string, PaneModel>,
): Promise<ProjectLastLayout> {
  const enriched: Record<string, PaneModel> = {};
  await Promise.all(
    Object.entries(panes).map(async ([id, pane]) => {
      if (pane.mode !== 'terminal') {
        enriched[id] = pane;
        return;
      }
      const syncTail = readPaneTailSync(id, 200);
      if (syncTail !== null) {
        enriched[id] = { ...pane, ghostTailLines: syncTail };
        return;
      }
      if (pane.ptyId) {
        const res = await ptyReadTail(pane.ptyId, 200).catch(() => null);
        if (res) {
          enriched[id] = { ...pane, ghostTailLines: res.lines };
          return;
        }
      }
      enriched[id] = pane;
    }),
  );
  return buildLastLayout(tabs, activeTabId, enriched);
}
