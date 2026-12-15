import { translate, useI18nStore } from '@/core/i18n';
import { ptyWrite } from '@/core/ipc';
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
import { focusPaneDomSync, formatShellCdCommand, writePtyChecked } from './xtermHelpers';

const encoder = new TextEncoder();

interface Delivery {
  sent: number;
  failed: string[];
}

export interface TerminalInjectHostState {
  tabs: TerminalTab[];
  activeTabId: string | null;
  panes: Record<string, PaneModel>;
  markPaneUserInput: (paneId: string) => void;
  selectTab: (tabId: string) => void;
  focusPane: (paneId: string) => void;
  injectPathToPane: (paneId: string, relPath: string, absPath: string) => boolean;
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
  ) => Promise<number>;
  injectSnippetToTarget: (
    target: 'active' | 'all' | string,
    relPath: string,
    startLine: number,
    endLine: number,
    code: string,
    includeRemoteSsh?: boolean,
  ) => Promise<number>;
  countActiveTabBroadcastTargets: () => { localRunning: number; remoteSshRunning: number };
  writeRawToActivePane: (text: string) => boolean;
  cdActivePaneToDir: (dirPath: string) => boolean;
  injectDraftToTarget: (
    target: 'active' | 'all' | string,
    text: string,
    includeRemoteSsh?: boolean,
    retryPaneIds?: string[],
  ) => Promise<Delivery>;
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

  const deliver = async (
    target: string,
    includeRemoteSsh: boolean,
    payload: Uint8Array | ((pane: PaneModel) => Uint8Array),
    hint?: string,
    retryPaneIds?: string[],
  ): Promise<Delivery> => {
    const { tabs, activeTabId, panes, markPaneUserInput } = get();
    const tab = tabs.find((item) => item.id === activeTabId);
    const leafIds = tab ? collectLeafPaneIds(tab.root) : [];
    const ids =
      target === 'all'
        ? (retryPaneIds ?? leafIds)
        : target === 'active'
          ? [tab?.focusedPaneId]
          : [target];
    const targets = ids.flatMap((id) => {
      const pane = id ? panes[id] : null;
      if (!pane?.ptyId || pane.mode !== 'terminal') return [];
      if (
        target === 'all' &&
        (!leafIds.includes(pane.id) || (!includeRemoteSsh && isRemoteSshPane(pane)))
      )
        return [];
      return [{ pane, ptyId: pane.ptyId }];
    });
    const unavailable =
      retryPaneIds?.filter((id) => !targets.some(({ pane }) => pane.id === id)) ?? [];
    const results = await Promise.allSettled(
      targets.map(async ({ pane, ptyId }) => {
        markPaneUserInput(pane.id);
        await ptyWrite(ptyId, typeof payload === 'function' ? payload(pane) : payload);
      }),
    );
    const failed = targets.filter((_, i) => results[i]?.status === 'rejected');
    const sent = targets.length - failed.length;
    if (failed.length || unavailable.length) {
      const names = failed.map(({ pane }) => {
        const index = leafIds.indexOf(pane.id);
        return index < 0 ? pane.title : `#${index + 1} ${pane.title}`;
      });
      if (unavailable.length)
        names.push(translate()('draft.unavailable', { count: unavailable.length }));
      showToast(
        translate()('draft.deliveryFailed', { count: sent, names: names.join(', ') }),
        'error',
      );
    }
    if (sent && hint) {
      setHost((s) => {
        const next = { ...s.panes };
        for (const item of targets) {
          const current = next[item.pane.id];
          if (current?.ptyId === item.ptyId && !failed.includes(item)) {
            next[current.id] = { ...current, pendingPromptHint: hint };
          }
        }
        return { panes: next };
      });
    }
    if (
      !hint &&
      sent &&
      target !== 'all' &&
      target !== 'active' &&
      get().activeTabId === activeTabId
    ) {
      get().focusPane(target);
    }
    return { sent, failed: [...failed.map(({ pane }) => pane.id), ...unavailable] };
  };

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

    injectLineRefToTarget: async (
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
      const result = await deliver(target, includeRemoteSsh, (pane) => {
        const tpl = pane.launchSpec?.lineRefTemplate ?? '{{relPath}}:{{startLine}}-{{endLine}} ';
        return encoder.encode(formatLineRef(tpl, relPath, absPath, startLine, endLine));
      });
      return result.sent;
    },

    injectSnippetToTarget: async (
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
      const result = await deliver(
        target,
        includeRemoteSsh,
        encoder.encode(wrapBracketedPaste(formatted)),
      );
      return result.sent;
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

    injectDraftToTarget: (target, text, includeRemoteSsh = false, retryPaneIds) =>
      deliver(
        target,
        includeRemoteSsh,
        encoder.encode(wrapBracketedPaste(text)),
        text.replace(/\s+/g, ' ').trim().slice(0, 80),
        retryPaneIds,
      ),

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
