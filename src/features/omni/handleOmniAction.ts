import type { CliPreset, OmniActionEvent } from '@/core/contracts/generated';
import { formatAppError, translate } from '@/core/i18n';
import {
  normalizeIpcError,
  omniRejectSpawn,
  ptyWrite,
  windowOpenProject,
  windowOpenScratch,
} from '@/core/ipc';
import { showToast } from '@/core/toast';
import { isAbsoluteFsPath, toRelativeFsPath, wrapBracketedPaste } from '@/core/utils';
import { clearHumanPaneInput } from '@/core/workbench/humanActivity';
import { useOmniStore } from '@/features/omni-ui';
import { EXTERNAL_FILE_ROOT, openWorkspaceFile, usePeekStore } from '@/features/peek';
import { usePresetStore } from '@/features/presets';
import { type SidebarViewMode, useTreeStore } from '@/features/sidebar';
import {
  collectLeafPaneIds,
  containsPane,
  getPaneReadiness,
  type PaneReadinessSnapshot,
  recordAgentSubmission,
  resolveSessionCliKind,
  subscribePaneReadiness,
  summarizePromptForBinding,
  useTerminalStore,
} from '@/features/terminal';
import { useWorkspaceStore } from '@/features/workspace';

const encoder = new TextEncoder();
const PROMPT_MAX_WAIT_MS = 12_000;
const PROMPT_NO_OUTPUT_FALLBACK_MS = 5_000;
const PROMPT_BRACKETED_SETTLE_MS = 450;
const PROMPT_PLAIN_SETTLE_MS = 900;
const PLAIN_SUBMIT_DELAY_MS = 40;

function computePasteSubmitDelayMs(prompt: string): number {
  return Math.min(400, 200 + Math.floor(prompt.length / 80) * 15);
}

const NATIVE_INITIAL_PROMPT_MAX_LEN = 4_000;

function attachNativeInitialPrompt(
  preset: CliPreset,
  initialPrompt: string | undefined,
): { launchPreset: CliPreset; deliveredViaArgs: boolean } {
  if (
    !initialPrompt ||
    initialPrompt.length > NATIVE_INITIAL_PROMPT_MAX_LEN ||
    initialPrompt.includes('\0') ||
    initialPrompt.startsWith('-')
  ) {
    return { launchPreset: preset, deliveredViaArgs: false };
  }
  if (preset.id === 'codex' || preset.id === 'claude') {
    return {
      launchPreset: { ...preset, args: [...preset.args, initialPrompt] },
      deliveredViaArgs: true,
    };
  }
  if (preset.id === 'antigravity') {
    return {
      launchPreset: { ...preset, args: [...preset.args, '-i', initialPrompt] },
      deliveredViaArgs: true,
    };
  }
  return { launchPreset: preset, deliveredViaArgs: false };
}

function handlePtyWriteError(err: unknown): void {
  const appErr = normalizeIpcError(err);
  if (appErr.code !== 'PTY_NOT_FOUND') {
    showToast(formatAppError(appErr, translate()), 'error');
  }
}

function deliverPromptToPty(
  paneId: string,
  ptyId: string,
  prompt: string,
  bracketedPaste: boolean,
): void {
  const payload = bracketedPaste ? wrapBracketedPaste(prompt) : prompt.replace(/\r\n|\n/g, '\r');
  const submitDelayMs = bracketedPaste ? computePasteSubmitDelayMs(prompt) : PLAIN_SUBMIT_DELAY_MS;
  void ptyWrite(ptyId, encoder.encode(payload))
    .then(() => {
      setTimeout(() => {
        if (useTerminalStore.getState().panes[paneId]?.ptyId !== ptyId) return;
        void ptyWrite(ptyId, encoder.encode('\r')).then(
          () => recordAgentSubmission(paneId, ptyId, prompt),
          handlePtyWriteError,
        );
      }, submitDelayMs);
    })
    .catch(handlePtyWriteError);
}

function scheduleInitialPromptDelivery(paneId: string, prompt: string, presetId: string): void {
  let settled = false;
  let deliveryPtyId: string | null = null;
  let settleTimer: ReturnType<typeof setTimeout> | null = null;
  let noOutputTimer: ReturnType<typeof setTimeout> | null = null;
  let maxWaitTimer: ReturnType<typeof setTimeout> | null = null;
  let unsubStore: () => void = () => {};
  let unsubReadiness: () => void = () => {};

  const cleanup = () => {
    settled = true;
    if (settleTimer !== null) {
      clearTimeout(settleTimer);
      settleTimer = null;
    }
    if (noOutputTimer !== null) {
      clearTimeout(noOutputTimer);
      noOutputTimer = null;
    }
    if (maxWaitTimer !== null) {
      clearTimeout(maxWaitTimer);
      maxWaitTimer = null;
    }
    unsubStore();
    unsubReadiness();
  };

  const commitDelivery = (ptyId: string, bracketedPaste: boolean) => {
    if (settled) return;
    const pane = useTerminalStore.getState().panes[paneId];
    if (!pane || pane.presetId !== presetId || pane.ptyId !== ptyId || pane.status === 'exited') {
      cleanup();
      return;
    }
    cleanup();
    deliverPromptToPty(paneId, ptyId, prompt, bracketedPaste);
  };

  const armSettleForSnapshot = (snap: PaneReadinessSnapshot) => {
    if (settled) return;
    if (noOutputTimer !== null) {
      clearTimeout(noOutputTimer);
      noOutputTimer = null;
    }
    if (settleTimer !== null) {
      clearTimeout(settleTimer);
    }
    const settleMs = snap.bracketedPasteMode ? PROMPT_BRACKETED_SETTLE_MS : PROMPT_PLAIN_SETTLE_MS;
    settleTimer = setTimeout(() => {
      commitDelivery(snap.ptyId, snap.bracketedPasteMode);
    }, settleMs);
  };

  const evaluatePaneState = () => {
    if (settled) return;
    const pane = useTerminalStore.getState().panes[paneId];
    if (!pane || pane.presetId !== presetId || pane.status === 'exited') {
      cleanup();
      return;
    }
    const ptyId = pane.ptyId;
    if (deliveryPtyId && deliveryPtyId !== ptyId) {
      cleanup();
      return;
    }
    if (!ptyId) return;
    deliveryPtyId = ptyId;

    const existingSnap = getPaneReadiness(paneId);
    if (pane.status === 'waiting') {
      commitDelivery(ptyId, existingSnap?.bracketedPasteMode ?? true);
      return;
    }
    if (existingSnap && existingSnap.ptyId === ptyId && existingSnap.outputCount > 0) {
      if (settleTimer === null) {
        armSettleForSnapshot(existingSnap);
      }
      return;
    }
    if (noOutputTimer === null) {
      noOutputTimer = setTimeout(() => {
        const current = useTerminalStore.getState().panes[paneId];
        if (!current?.ptyId || current.status === 'exited') {
          cleanup();
          return;
        }
        const snap = getPaneReadiness(paneId);
        commitDelivery(
          current.ptyId,
          snap?.ptyId === current.ptyId ? snap.bracketedPasteMode : true,
        );
      }, PROMPT_NO_OUTPUT_FALLBACK_MS);
    }
  };

  maxWaitTimer = setTimeout(() => {
    const current = useTerminalStore.getState().panes[paneId];
    if (current?.ptyId && current.status !== 'exited') {
      const snap = getPaneReadiness(paneId);
      commitDelivery(current.ptyId, snap?.ptyId === current.ptyId ? snap.bracketedPasteMode : true);
      return;
    }
    cleanup();
  }, PROMPT_MAX_WAIT_MS);

  unsubReadiness = subscribePaneReadiness(paneId, (snap) => {
    if (settled) return;
    const current = useTerminalStore.getState().panes[paneId];
    if (!current || current.status === 'exited') {
      cleanup();
      return;
    }
    if (!current.ptyId || snap.ptyId !== current.ptyId) return;
    if (current.status === 'waiting') {
      commitDelivery(current.ptyId, snap.bracketedPasteMode);
      return;
    }
    armSettleForSnapshot(snap);
  });

  unsubStore = useTerminalStore.subscribe(evaluatePaneState);
  evaluatePaneState();
}

function resolveRelativePath(raw: string | null, wsRoot: string | null): string | null {
  const clean = (raw ?? '').trim();
  if (!clean) return null;
  if (!wsRoot) return clean.replace(/\\/g, '/').replace(/^\.\//, '');
  return toRelativeFsPath(clean, wsRoot);
}

export function openOmniReviewTarget(
  path: string,
  diffMode: boolean,
  worktreeRoot?: string | null,
  baseRef?: string | null,
): void {
  const wsRoot = worktreeRoot?.trim() || useWorkspaceStore.getState().projectRoot;
  if (!wsRoot) {
    const clean = path.trim();
    if (!isAbsoluteFsPath(clean)) return;
    void openWorkspaceFile(clean, {
      projectRoot: EXTERNAL_FILE_ROOT,
      mode: 'code',
      line: null,
    });
    return;
  }
  const rel = resolveRelativePath(path, wsRoot);
  if (!rel) return;
  void openWorkspaceFile(rel, {
    projectRoot: wsRoot,
    mode: diffMode ? 'diff' : 'code',
    baseRef,
    diffScope: 'head',
    line: null,
  });
}

function launchPreset(targetPresetId: string) {
  const presetState = usePresetStore.getState();
  const ws = useWorkspaceStore.getState();
  const preset =
    presetState.presets.find((p) => p.id === targetPresetId) ??
    ws.projectConfig?.customPresets.find((p) => p.id === targetPresetId);
  if (
    !preset?.enabled ||
    presetState.detectMap[preset.id]?.installed === false ||
    (resolveSessionCliKind(targetPresetId) === targetPresetId &&
      (!preset.builtin || !preset.command.trim()))
  ) {
    return null;
  }
  return preset;
}

function isSidebarView(val: string | null): val is SidebarViewMode {
  return val === 'tree' || val === 'changes' || val === 'search' || val === 'database';
}

export function handleOmniAction(evt: OmniActionEvent): void {
  const ws = useWorkspaceStore.getState();
  const term = useTerminalStore.getState();

  switch (evt.kind) {
    case 'window_sidebar': {
      if (isSidebarView(evt.sidebarTab)) {
        ws.setActiveRailDomain(evt.sidebarTab === 'database' ? 'database' : 'project');
        useTreeStore.getState().setActiveView(evt.sidebarTab);
        if (useWorkspaceStore.getState().sidebarCollapsed) {
          ws.toggleSidebar();
        }
      }
      return;
    }
    case 'window_open': {
      const targetPath = evt.path?.trim();
      const pending = targetPath ? windowOpenProject(targetPath, null) : windowOpenScratch();
      void pending.catch((err) =>
        showToast(formatAppError(normalizeIpcError(err), translate()), 'error'),
      );
      return;
    }
    case 'tab_create': {
      const presetState = usePresetStore.getState();
      const preset = evt.presetId ? launchPreset(evt.presetId) : null;
      if (evt.presetId && !preset) {
        if (evt.paneId) void omniRejectSpawn(evt.paneId).catch(handlePtyWriteError);
        return;
      }
      const prevTabIds = new Set(term.tabs.map((t) => t.id));
      term.createTab(preset ?? null, preset ? presetState.detectMap[preset.id] : undefined, {
        tabId: evt.tabId,
        paneId: evt.paneId,
      });
      const nextTitle = evt.title?.trim();
      if (nextTitle) {
        const afterState = useTerminalStore.getState();
        const createdTabId =
          afterState.tabs.find((t) => !prevTabIds.has(t.id))?.id ?? afterState.activeTabId;
        if (createdTabId) {
          afterState.renameTab(createdTabId, nextTitle);
        }
      }
      return;
    }
    case 'tab_switch': {
      if (ws.workspaceKind === 'database-workbench' && !ws.dbTerminalOpen) {
        ws.setDbTerminalOpen(true);
      }
      if (evt.tabId && evt.paneId) {
        term.focusTabPane(evt.tabId, evt.paneId);
      } else if (evt.tabId) {
        term.selectTab(evt.tabId);
      }
      return;
    }
    case 'tab_rename': {
      const targetTabId = evt.tabId ?? term.activeTabId;
      const nextTitle = evt.title?.trim();
      if (targetTabId && nextTitle) {
        term.renameTab(targetTabId, nextTitle);
      }
      return;
    }
    case 'tab_close': {
      const targetTabId = evt.tabId ?? term.activeTabId;
      if (targetTabId) {
        const closingTab = term.tabs.find((t) => t.id === targetTabId);
        const closingPaneIds = closingTab ? collectLeafPaneIds(closingTab.root) : [];
        term.closeTabForce(targetTabId);
        const afterPanes = useTerminalStore.getState().panes;
        const omni = useOmniStore.getState();
        for (const pid of closingPaneIds) {
          if (!afterPanes[pid]) {
            omni.clearPaneState(pid);
            clearHumanPaneInput(pid);
          }
        }
      }
      return;
    }
    case 'tab_zoom': {
      const targetTabId = evt.tabId ?? term.activeTabId;
      const targetTab = term.tabs.find((t) => t.id === targetTabId);
      const explicitInTab =
        evt.paneId && targetTab && containsPane(targetTab.root, evt.paneId)
          ? evt.paneId
          : undefined;
      const targetPaneId =
        explicitInTab ?? targetTab?.focusedPaneId ?? (!evt.tabId ? evt.paneId : null);
      if (targetPaneId) {
        term.toggleZoomPane(targetPaneId);
      }
      return;
    }
    case 'pane_spawn': {
      const rejectSpawn = () => {
        if (evt.paneId) void omniRejectSpawn(evt.paneId).catch(handlePtyWriteError);
      };
      const presetState = usePresetStore.getState();
      const targetPresetId = evt.presetId || 'shell';
      const preset = launchPreset(targetPresetId);
      if (!preset) {
        rejectSpawn();
        return;
      }
      const activeTab = term.tabs.find((t) => t.id === term.activeTabId);
      const sourcePaneId = evt.targetPaneId ?? activeTab?.focusedPaneId;
      if (!sourcePaneId) {
        rejectSpawn();
        return;
      }
      const dir = evt.direction === 'vertical' ? 'vertical' : 'horizontal';
      const wtInfo =
        evt.worktreeRoot && evt.worktreeBranch
          ? { root: evt.worktreeRoot, branch: evt.worktreeBranch }
          : null;
      const initialCwd = wtInfo?.root ?? evt.cwd ?? null;
      if (!term.splitPane(sourcePaneId, dir, evt.paneId ?? undefined, initialCwd)) {
        rejectSpawn();
        return;
      }
      const after = useTerminalStore.getState();
      const targetTab = after.tabs.find((t) => containsPane(t.root, sourcePaneId));
      const newPaneId =
        evt.paneId && after.panes[evt.paneId]
          ? evt.paneId
          : targetTab?.focusedPaneId && targetTab.focusedPaneId !== sourcePaneId
            ? targetTab.focusedPaneId
            : undefined;
      if (!newPaneId) {
        rejectSpawn();
        return;
      }
      const initialPrompt = evt.initialPrompt?.trim();
      const launchPlan = attachNativeInitialPrompt(preset, initialPrompt);
      after.launchPanePreset(
        newPaneId,
        launchPlan.launchPreset,
        false,
        presetState.detectMap[preset.id],
        undefined,
        wtInfo,
        launchPlan.deliveredViaArgs && initialPrompt
          ? summarizePromptForBinding(initialPrompt)
          : undefined,
      );
      const spawnedRole = evt.role?.trim();
      if (spawnedRole) {
        useOmniStore.getState().setPaneRole(newPaneId, spawnedRole);
      }
      if (initialPrompt && !launchPlan.deliveredViaArgs) {
        scheduleInitialPromptDelivery(newPaneId, initialPrompt, preset.id);
      }
      return;
    }
    case 'pane_submitted': {
      if (evt.paneId && evt.ptyId && evt.initialPrompt) {
        recordAgentSubmission(evt.paneId, evt.ptyId, evt.initialPrompt);
      }
      return;
    }
    case 'pane_role': {
      if (evt.paneId) {
        useOmniStore.getState().setPaneRole(evt.paneId, evt.role ?? null);
      }
      return;
    }
    case 'pane_hydrate': {
      if (evt.paneId) {
        term.hydratePane(evt.paneId);
      }
      return;
    }
    case 'pane_close': {
      if (evt.paneId) {
        term.closePaneForce(evt.paneId);
        if (!useTerminalStore.getState().panes[evt.paneId]) {
          useOmniStore.getState().clearPaneState(evt.paneId);
          clearHumanPaneInput(evt.paneId);
        }
      }
      return;
    }
    case 'glass_open':
    case 'glass_diff': {
      const wsRoot = ws.projectRoot;
      if (!wsRoot) {
        const rawPath = (evt.path ?? '').trim();
        if (rawPath && isAbsoluteFsPath(rawPath)) {
          void openWorkspaceFile(rawPath, {
            projectRoot: EXTERNAL_FILE_ROOT,
            mode: 'code',
            line: evt.startLine ?? null,
            endLine: evt.endLine,
            baseRef: evt.baseRef,
            diffScope: 'head',
          });
          return;
        }
      }
      const rel = resolveRelativePath(evt.path, wsRoot);
      if (!rel || !wsRoot) {
        if (evt.path) {
          showToast(
            formatAppError(
              { code: 'PATH_OUT_OF_BOUNDS', message: evt.path, params: null },
              translate(),
            ),
            'error',
          );
        }
        return;
      }
      void openWorkspaceFile(rel, {
        projectRoot: wsRoot,
        mode: evt.kind === 'glass_diff' ? 'diff' : 'code',
        line: evt.startLine ?? null,
        endLine: evt.endLine,
        baseRef: evt.baseRef,
        diffScope: 'head',
      });
      return;
    }
    case 'glass_preview': {
      usePeekStore.getState().openVirtualMarkdown(evt.title ?? 'Preview', evt.markdown ?? '');
      return;
    }
    case 'glass_mode': {
      const mode = evt.presentation;
      if (mode === 'overlay' || mode === 'pinned' || mode === 'expanded' || mode === 'close') {
        usePeekStore.getState().setPresentationMode(mode);
      }
      return;
    }
  }
}
