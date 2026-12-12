import { formatAppError, translate, useI18nStore } from '@/core/i18n';
import { normalizeIpcError, ptyWrite, ptyWriteBatch } from '@/core/ipc';
import { showToast } from '@/core/toast';
import {
  formatCodeSnippet,
  formatFailedCommandDiagnostic,
  formatFileRef,
  formatLineRef,
  wrapBracketedPaste,
} from '@/core/utils';
import { useDraftStore } from './draftStore';
import { collectLeafPaneIds } from './splitTree';
import { isRemoteSshPane, type PaneModel, type TerminalTab } from './storeHelpers';
import { focusPaneDomSync, formatShellCdCommand } from './xtermHelpers';

const encoder = new TextEncoder();

function handleInjectWriteError(err: unknown): void {
  const appErr = normalizeIpcError(err);
  if (appErr.code !== 'PTY_NOT_FOUND') {
    showToast(formatAppError(appErr, translate()), 'error');
  }
}

function writePtyChecked(ptyId: string, bytes: Uint8Array): void {
  void ptyWrite(ptyId, bytes).catch(handleInjectWriteError);
}

function writePtyBatchChecked(ptyIds: string[], bytes: Uint8Array): void {
  void ptyWriteBatch(ptyIds, bytes).catch(handleInjectWriteError);
}

export interface TerminalInjectHostState {
  tabs: TerminalTab[];
  activeTabId: string | null;
  panes: Record<string, PaneModel>;
  markPaneUserInput: (paneId: string) => void;
  selectTab: (tabId: string) => void;
  focusPane: (paneId: string) => void;
  injectPathToPane: (paneId: string, relPath: string, absPath: string) => boolean;
  sendBracketedTextToActivePane: (text: string) => boolean;
  broadcastBracketedTextToActiveTab: (text: string, includeRemoteSsh?: boolean) => number;
}

export interface TerminalInjectActions {
  injectPathToPane: (paneId: string, relPath: string, absPath: string) => boolean;
  injectPathToActivePane: (relPath: string, absPath: string) => boolean;
  injectLineRefToTarget: (
    target: 'active' | 'all' | string,
    relPath: string,
    absPath: string,
    startLine: number,
    endLine: number,
    includeRemoteSsh?: boolean,
  ) => number;
  injectSnippetToTarget: (
    target: 'active' | 'all' | string,
    relPath: string,
    startLine: number,
    endLine: number,
    code: string,
    includeRemoteSsh?: boolean,
  ) => number;
  countActiveTabBroadcastTargets: () => { localRunning: number; remoteSshRunning: number };
  sendBracketedTextToActivePane: (text: string) => boolean;
  writeRawToActivePane: (text: string) => boolean;
  cdActivePaneToDir: (dirPath: string) => boolean;
  broadcastBracketedTextToActiveTab: (text: string, includeRemoteSsh?: boolean) => number;
  injectDraftToTarget: (
    target: 'active' | 'all' | string,
    text: string,
    includeRemoteSsh?: boolean,
  ) => number;
  diagnoseFailedCommand: (
    sourcePaneId: string,
    command: string,
    exitCode: number,
    output: string,
    cwd: string,
  ) => 'sent' | 'draft';
}

type SetTerminalInjectState = (
  updater: (
    state: TerminalInjectHostState,
  ) => Partial<TerminalInjectHostState> | TerminalInjectHostState,
) => void;

export function createTerminalInjectActions<T extends TerminalInjectHostState>(
  set: (updater: (state: T) => Partial<T> | T) => void,
  get: () => T,
): TerminalInjectActions {
  const setHost = set as unknown as SetTerminalInjectState;

  return {
    injectPathToPane: (paneId, relPath, absPath) => {
      const pane = get().panes[paneId];
      if (!pane?.ptyId || pane.mode !== 'terminal') return false;
      const template = pane.launchSpec?.fileRefTemplate ?? '{{relPath}} ';
      const formatted = formatFileRef(template, relPath, absPath);
      get().markPaneUserInput(pane.id);
      writePtyChecked(pane.ptyId, encoder.encode(formatted));
      return true;
    },

    injectPathToActivePane: (relPath, absPath) => {
      const activeTab = get().tabs.find((t) => t.id === get().activeTabId);
      const activePane = activeTab ? get().panes[activeTab.focusedPaneId] : undefined;
      if (useDraftStore.getState().open) {
        const template = activePane?.launchSpec?.fileRefTemplate ?? '@{{relPath}} ';
        const formatted = formatFileRef(template, relPath, absPath);
        useDraftStore.getState().insertIntoDraft(formatted);
        return true;
      }
      if (!activeTab) return false;
      return get().injectPathToPane(activeTab.focusedPaneId, relPath, absPath);
    },

    injectLineRefToTarget: (
      target,
      relPath,
      absPath,
      startLine,
      endLine,
      includeRemoteSsh = false,
    ) => {
      const activeTab = get().tabs.find((t) => t.id === get().activeTabId);
      const panesMap = get().panes;
      if (target === 'active' && useDraftStore.getState().open) {
        const activePane = activeTab ? panesMap[activeTab.focusedPaneId] : undefined;
        const tpl =
          activePane?.launchSpec?.lineRefTemplate ?? '@{{relPath}}:{{startLine}}-{{endLine}} ';
        useDraftStore
          .getState()
          .insertIntoDraft(formatLineRef(tpl, relPath, absPath, startLine, endLine));
        return 1;
      }
      if (!activeTab) return 0;
      const candidateIds =
        target === 'all'
          ? collectLeafPaneIds(activeTab.root)
          : target === 'active'
            ? [activeTab.focusedPaneId]
            : [target];
      const targetPanes = candidateIds
        .map((id) => panesMap[id])
        .filter(
          (p): p is PaneModel =>
            Boolean(p && p.mode === 'terminal' && p.ptyId) &&
            (target !== 'all' || includeRemoteSsh || !isRemoteSshPane(p)),
        );
      if (targetPanes.length === 0) return 0;

      const byPayload = new Map<string, string[]>();
      for (const p of targetPanes) {
        const tpl = p.launchSpec?.lineRefTemplate ?? '{{relPath}}:{{startLine}}-{{endLine}} ';
        const text = formatLineRef(tpl, relPath, absPath, startLine, endLine);
        const bucket = byPayload.get(text) ?? [];
        if (p.ptyId) bucket.push(p.ptyId);
        byPayload.set(text, bucket);
        get().markPaneUserInput(p.id);
      }
      for (const [text, ptyIds] of byPayload.entries()) {
        const bytes = encoder.encode(text);
        if (ptyIds.length === 1 && ptyIds[0]) {
          writePtyChecked(ptyIds[0], bytes);
        } else if (ptyIds.length > 1) {
          writePtyBatchChecked(ptyIds, bytes);
        }
      }
      if (target !== 'all' && target !== 'active' && targetPanes[0]) {
        get().focusPane(targetPanes[0].id);
      }
      return targetPanes.length;
    },

    injectSnippetToTarget: (
      target,
      relPath,
      startLine,
      endLine,
      code,
      includeRemoteSsh = false,
    ) => {
      const formatted = formatCodeSnippet(relPath, startLine, endLine, code);
      if (target === 'active' && useDraftStore.getState().open) {
        useDraftStore.getState().insertIntoDraft(formatted);
        return 1;
      }
      const activeTab = get().tabs.find((t) => t.id === get().activeTabId);
      if (!activeTab) return 0;
      const panesMap = get().panes;
      const candidateIds =
        target === 'all'
          ? collectLeafPaneIds(activeTab.root)
          : target === 'active'
            ? [activeTab.focusedPaneId]
            : [target];
      const targetPanes = candidateIds
        .map((id) => panesMap[id])
        .filter(
          (p): p is PaneModel =>
            Boolean(p && p.mode === 'terminal' && p.ptyId) &&
            (target !== 'all' || includeRemoteSsh || !isRemoteSshPane(p)),
        );
      if (targetPanes.length === 0) return 0;

      const bytes = encoder.encode(wrapBracketedPaste(formatted));
      const ptyIds = targetPanes.map((p) => p.ptyId).filter((id): id is string => Boolean(id));
      for (const p of targetPanes) get().markPaneUserInput(p.id);
      if (ptyIds.length === 1 && ptyIds[0]) {
        writePtyChecked(ptyIds[0], bytes);
      } else if (ptyIds.length > 1) {
        writePtyBatchChecked(ptyIds, bytes);
      }
      if (target !== 'all' && target !== 'active' && targetPanes[0]) {
        get().focusPane(targetPanes[0].id);
      }
      return targetPanes.length;
    },

    countActiveTabBroadcastTargets: () => {
      const activeTab = get().tabs.find((t) => t.id === get().activeTabId);
      if (!activeTab) return { localRunning: 0, remoteSshRunning: 0 };
      const panes = get().panes;
      let localRunning = 0;
      let remoteSshRunning = 0;
      for (const id of collectLeafPaneIds(activeTab.root)) {
        const p = panes[id];
        if (p?.mode === 'terminal' && p.ptyId) {
          if (isRemoteSshPane(p)) remoteSshRunning += 1;
          else localRunning += 1;
        }
      }
      return { localRunning, remoteSshRunning };
    },

    sendBracketedTextToActivePane: (text) => {
      const activeTab = get().tabs.find((t) => t.id === get().activeTabId);
      const pane = activeTab ? get().panes[activeTab.focusedPaneId] : undefined;
      if (!pane?.ptyId || pane.mode !== 'terminal') return false;
      writePtyChecked(pane.ptyId, encoder.encode(wrapBracketedPaste(text)));
      const cleanHint = text.replace(/\s+/g, ' ').trim().slice(0, 80);
      if (cleanHint) {
        setHost((s) => {
          const cur = s.panes[pane.id];
          return cur
            ? { panes: { ...s.panes, [pane.id]: { ...cur, pendingPromptHint: cleanHint } } }
            : s;
        });
      }
      get().markPaneUserInput(pane.id);
      return true;
    },

    writeRawToActivePane: (text) => {
      const activeTab = get().tabs.find((t) => t.id === get().activeTabId);
      const pane = activeTab ? get().panes[activeTab.focusedPaneId] : undefined;
      if (!pane?.ptyId || pane.mode !== 'terminal') return false;
      get().markPaneUserInput(pane.id);
      writePtyChecked(pane.ptyId, encoder.encode(text));
      return true;
    },

    cdActivePaneToDir: (dirPath) => {
      const clean = dirPath.trim();
      if (!clean || /[\r\n\0]/.test(clean)) return false;
      const activeTab = get().tabs.find((t) => t.id === get().activeTabId);
      const pane = activeTab ? get().panes[activeTab.focusedPaneId] : undefined;
      if (!pane?.ptyId || pane.mode !== 'terminal') return false;
      const cmd = formatShellCdCommand(clean, pane.launchSpec?.command || pane.title);
      get().markPaneUserInput(pane.id);
      writePtyChecked(pane.ptyId, encoder.encode(cmd));
      focusPaneDomSync(pane.id);
      return true;
    },

    broadcastBracketedTextToActiveTab: (text, includeRemoteSsh = false) => {
      const activeTab = get().tabs.find((t) => t.id === get().activeTabId);
      if (!activeTab) return 0;
      const panes = get().panes;
      const ptyIds: string[] = [];
      const hitPaneIds: string[] = [];
      for (const id of collectLeafPaneIds(activeTab.root)) {
        const p = panes[id];
        if (p?.mode === 'terminal' && p.ptyId && (includeRemoteSsh || !isRemoteSshPane(p))) {
          ptyIds.push(p.ptyId);
          hitPaneIds.push(p.id);
          get().markPaneUserInput(p.id);
        }
      }
      if (ptyIds.length === 0) return 0;
      const cleanHint = text.replace(/\s+/g, ' ').trim().slice(0, 80);
      if (cleanHint) {
        setHost((s) => {
          const nextPanes = { ...s.panes };
          for (const pid of hitPaneIds) {
            const cur = nextPanes[pid];
            if (cur) nextPanes[pid] = { ...cur, pendingPromptHint: cleanHint };
          }
          return { panes: nextPanes };
        });
      }
      writePtyBatchChecked(ptyIds, encoder.encode(wrapBracketedPaste(text)));
      return ptyIds.length;
    },

    injectDraftToTarget: (target, text, includeRemoteSsh = false) => {
      if (target === 'all') {
        return get().broadcastBracketedTextToActiveTab(text, includeRemoteSsh);
      }
      if (target === 'active') {
        return get().sendBracketedTextToActivePane(text) ? 1 : 0;
      }
      const pane = get().panes[target];
      if (pane?.mode === 'terminal' && pane.ptyId) {
        writePtyChecked(pane.ptyId, encoder.encode(wrapBracketedPaste(text)));
        const cleanHint = text.replace(/\s+/g, ' ').trim().slice(0, 80);
        if (cleanHint) {
          setHost((s) => {
            const cur = s.panes[target];
            return cur
              ? { panes: { ...s.panes, [target]: { ...cur, pendingPromptHint: cleanHint } } }
              : s;
          });
        }
        get().markPaneUserInput(pane.id);
        return 1;
      }
      return 0;
    },

    diagnoseFailedCommand: (sourcePaneId, command, exitCode, output, cwd) => {
      const { tabs, activeTabId, panes } = get();
      const prompt = formatFailedCommandDiagnostic({
        command,
        exitCode,
        cwd,
        output,
        locale: useI18nStore.getState().resolvedLocale,
      });
      const isLiveAiAgent = (pane: PaneModel | undefined): pane is PaneModel =>
        Boolean(
          pane &&
            pane.id !== sourcePaneId &&
            pane.mode === 'terminal' &&
            pane.ptyId &&
            pane.status !== 'exited' &&
            pane.launchSpec?.command,
        );

      const activeTab = tabs.find((t) => t.id === activeTabId);
      const orderedTabs = activeTab
        ? [activeTab, ...tabs.filter((t) => t.id !== activeTab.id)]
        : tabs;

      for (const tab of orderedTabs) {
        for (const id of collectLeafPaneIds(tab.root)) {
          const candidate = panes[id];
          if (isLiveAiAgent(candidate) && candidate.ptyId) {
            writePtyChecked(candidate.ptyId, encoder.encode(wrapBracketedPaste(prompt)));
            get().markPaneUserInput(candidate.id);
            if (tab.id !== activeTabId) get().selectTab(tab.id);
            get().focusPane(candidate.id);
            showToast(translate()('toast.diagnosticFed', { target: candidate.title }), 'info');
            return 'sent';
          }
        }
      }

      useDraftStore.getState().openDraft(prompt);
      showToast(translate()('toast.diagnosticToDraft'), 'info');
      return 'draft';
    },
  };
}
