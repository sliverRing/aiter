import type { OmniActionEvent } from '@/core/contracts/generated';
import { formatAppError, translate } from '@/core/i18n';
import { ptyWrite, windowOpenProject, windowOpenScratch } from '@/core/ipc';
import { showToast } from '@/core/toast';
import { toRelativeFsPath } from '@/core/utils';
import { openWorkspaceFile, usePeekStore } from '@/features/peek';
import { usePresetStore } from '@/features/presets';
import { type SidebarViewMode, useTreeStore } from '@/features/sidebar';
import { useTerminalStore } from '@/features/terminal';
import { useWorkspaceStore } from '@/features/workspace';

const encoder = new TextEncoder();
const PROMPT_WAIT_TIMEOUT_MS = 5_000;

function deliverPromptToPty(ptyId: string, prompt: string): void {
  const payload = `\x1b[200~${prompt}\x1b[201~`;
  void ptyWrite(ptyId, encoder.encode(payload)).then(() => {
    setTimeout(() => {
      void ptyWrite(ptyId, encoder.encode('\r')).catch(() => {});
    }, 25);
  });
}

function scheduleInitialPromptDelivery(paneId: string, prompt: string): void {
  const immediate = useTerminalStore.getState().panes[paneId]?.ptyId;
  if (immediate) {
    deliverPromptToPty(immediate, prompt);
    return;
  }

  let settled = false;
  let unsubscribe = () => {};
  const timer = setTimeout(() => {
    settled = true;
    unsubscribe();
  }, PROMPT_WAIT_TIMEOUT_MS);

  unsubscribe = useTerminalStore.subscribe((state) => {
    if (settled) return;
    const ptyId = state.panes[paneId]?.ptyId;
    if (!ptyId) return;
    settled = true;
    clearTimeout(timer);
    unsubscribe();
    deliverPromptToPty(ptyId, prompt);
  });
}

function resolveRelativePath(raw: string | null, wsRoot: string | null): string | null {
  const clean = (raw ?? '').trim();
  if (!clean) return null;
  if (!wsRoot) return clean.replace(/\\/g, '/').replace(/^\.\//, '');
  return toRelativeFsPath(clean, wsRoot);
}

export function openOmniReviewTarget(path: string, diffMode: boolean): void {
  const wsRoot = useWorkspaceStore.getState().projectRoot;
  const rel = resolveRelativePath(path, wsRoot);
  if (!rel || !wsRoot) {
    return;
  }
  void openWorkspaceFile(rel, {
    projectRoot: wsRoot,
    mode: diffMode ? 'diff' : 'code',
    line: null,
  });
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
        useTreeStore.getState().setActiveView(evt.sidebarTab);
        if (ws.sidebarCollapsed) {
          ws.toggleSidebar();
        }
      }
      return;
    }
    case 'window_open': {
      const targetPath = evt.path?.trim();
      if (targetPath) {
        void windowOpenProject(targetPath, null);
      } else {
        void windowOpenScratch();
      }
      return;
    }
    case 'tab_create': {
      const presetState = usePresetStore.getState();
      const preset = evt.presetId
        ? presetState.presets.find((p) => p.id === evt.presetId)
        : undefined;
      term.createTab(preset ?? null, preset ? presetState.detectMap[preset.id] : undefined, {
        tabId: evt.tabId,
        paneId: evt.paneId,
      });
      const nextTitle = evt.title?.trim();
      if (nextTitle) {
        const createdTabId = evt.tabId ?? useTerminalStore.getState().activeTabId;
        if (createdTabId) {
          useTerminalStore.getState().renameTab(createdTabId, nextTitle);
        }
      }
      return;
    }
    case 'tab_switch': {
      if (evt.tabId) term.selectTab(evt.tabId);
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
        term.closeTabForce(targetTabId);
      }
      return;
    }
    case 'pane_spawn': {
      const activeTab = term.tabs.find((t) => t.id === term.activeTabId);
      const sourcePaneId = evt.targetPaneId ?? activeTab?.focusedPaneId;
      if (!sourcePaneId) return;
      const dir = evt.direction === 'vertical' ? 'vertical' : 'horizontal';
      const wtInfo =
        evt.worktreeRoot && evt.worktreeBranch
          ? { root: evt.worktreeRoot, branch: evt.worktreeBranch }
          : null;
      const initialCwd = wtInfo?.root ?? evt.cwd ?? null;
      if (!term.splitPane(sourcePaneId, dir, evt.paneId ?? undefined, initialCwd)) {
        return;
      }
      const after = useTerminalStore.getState();
      const afterTab = after.tabs.find((t) => t.id === after.activeTabId);
      const newPaneId = evt.paneId ?? afterTab?.focusedPaneId;
      if (!newPaneId) return;
      const presetState = usePresetStore.getState();
      const targetPresetId = evt.presetId || 'shell';
      const preset =
        presetState.presets.find((p) => p.id === targetPresetId) ??
        presetState.presets.find((p) => p.id === 'shell');
      if (preset) {
        after.launchPanePreset(
          newPaneId,
          preset,
          false,
          presetState.detectMap[preset.id],
          undefined,
          false,
          wtInfo,
        );
      }
      const initialPrompt = evt.initialPrompt?.trim();
      if (initialPrompt) {
        scheduleInitialPromptDelivery(newPaneId, initialPrompt);
      }
      return;
    }
    case 'pane_close': {
      if (evt.paneId) {
        term.closePaneForce(evt.paneId);
      }
      return;
    }
    case 'glass_open':
    case 'glass_diff': {
      const wsRoot = ws.projectRoot;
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
