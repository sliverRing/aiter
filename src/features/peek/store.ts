import { create } from 'zustand';

import type {
  FileReadResult,
  GitDiffResult,
  PeekDetachedClosedEvent,
  PeekViewMode,
} from '@/core/contracts/generated';
import { formatAppError, translate } from '@/core/i18n';
import { fsWriteFile, gitDiscardFile, normalizeIpcError, windowDetachPeek } from '@/core/ipc';
import { useTreeStore } from '@/features/sidebar';
import { useTerminalStore } from '@/features/terminal';
import { useWorkspaceStore } from '@/features/workspace';
import {
  type DetachedPeekSnapshot,
  type PeekPresentation,
  resolveReattachPlan,
} from './detachHelpers';
import { loadPeekPayload } from './peekLoader';

export type { PeekPresentation };
export type PeekDiffLayout = 'unified' | 'split';

export interface PeekSelection {
  startLine: number;
  endLine: number;
  text: string;
  top: number;
  left: number;
}

export interface OpenPeekOptions {
  mode?: PeekViewMode | undefined;
  line?: number | null | undefined;
  force?: boolean | undefined;
  projectRoot?: string | undefined;
}

let loadSeq = 0;

interface PeekState {
  projectRoot: string | null;
  isOpen: boolean;
  detachedWindowLabel: string | null;
  detachedSnapshot: DetachedPeekSnapshot | null;
  presentation: PeekPresentation;
  pinnedWidth: number;
  relPath: string | null;
  viewMode: PeekViewMode;
  diffLayout: PeekDiffLayout;
  targetLine: number | null;
  jumpNonce: number;
  loading: boolean;
  saving: boolean;
  error: string | null;
  fileData: FileReadResult | null;
  diffData: GitDiffResult | null;
  draftContent: string;
  savedContent: string;
  isDirty: boolean;
  diskChangedWhileDirty: boolean;
  activeSelection: PeekSelection | null;
  openFile: (relPath: string, opts?: OpenPeekOptions) => Promise<void>;
  setViewMode: (mode: PeekViewMode) => Promise<void>;
  setDiffLayout: (layout: PeekDiffLayout) => void;
  togglePinned: () => void;
  setPinnedWidth: (width: number) => void;
  updateDraft: (content: string) => void;
  saveFile: () => Promise<boolean>;
  discardCurrentFile: () => Promise<void>;
  reloadFromDisk: () => Promise<void>;
  dismissDiskConflict: () => void;
  handleFsChanged: (modified: readonly string[], removed: readonly string[]) => Promise<void>;
  handleFileDiscarded: (relPath: string) => Promise<void>;
  setActiveSelection: (selection: PeekSelection | null) => void;
  detachToWindow: (force?: boolean) => Promise<void>;
  handleDetachedClosed: (event: PeekDetachedClosedEvent) => Promise<void>;
  close: (force?: boolean) => void;
  reset: () => void;
}

export const usePeekStore = create<PeekState>((set, get) => ({
  projectRoot: null,
  isOpen: false,
  detachedWindowLabel: null,
  detachedSnapshot: null,
  presentation: 'overlay',
  pinnedWidth: 520,
  relPath: null,
  viewMode: 'code',
  diffLayout: 'unified',
  targetLine: null,
  jumpNonce: 0,
  loading: false,
  saving: false,
  error: null,
  fileData: null,
  diffData: null,
  draftContent: '',
  savedContent: '',
  isDirty: false,
  diskChangedWhileDirty: false,
  activeSelection: null,

  openFile: async (relPath, opts) => {
    const state = get();
    const root = opts?.projectRoot ?? state.projectRoot ?? useWorkspaceStore.getState().projectRoot;
    if (!root) return;

    const requestedMode =
      opts?.mode ??
      (state.isOpen && state.relPath === relPath
        ? state.viewMode
        : state.detachedWindowLabel && state.detachedSnapshot?.relPath === relPath
          ? state.detachedSnapshot.viewMode
          : 'code');
    const requestedLine = opts?.line ?? null;

    if (state.detachedWindowLabel && !opts?.force) {
      const sourceWindowLabel = useWorkspaceStore.getState().windowLabel;
      const nextLabel = await windowDetachPeek(
        root,
        relPath,
        requestedMode,
        requestedLine,
        sourceWindowLabel,
      );
      set((s) => ({
        isOpen: false,
        detachedWindowLabel: nextLabel,
        detachedSnapshot: {
          projectRoot: root,
          relPath,
          viewMode: requestedMode,
          targetLine: requestedLine,
          presentation: s.detachedSnapshot?.presentation ?? s.presentation,
        },
      }));
      return;
    }

    if (state.isOpen && state.relPath === relPath && state.projectRoot === root) {
      if (requestedLine !== null) {
        set((s) => ({ targetLine: requestedLine, jumpNonce: s.jumpNonce + 1 }));
      }
      if (requestedMode !== state.viewMode) {
        await get().setViewMode(requestedMode);
      }
      return;
    }

    if (state.isOpen && state.isDirty && !opts?.force) {
      const t = translate();
      useWorkspaceStore.getState().requestConfirm({
        title: t('peek.unsavedTitle'),
        body: t('peek.unsavedSwitchBody', { path: state.relPath ?? '' }),
        confirmLabel: t('confirm.dontSaveAction'),
        onConfirm: () => {
          void get().openFile(relPath, { ...opts, force: true });
        },
      });
      return;
    }

    const seq = ++loadSeq;
    set((s) => ({
      projectRoot: root,
      isOpen: true,
      relPath,
      viewMode: requestedMode,
      targetLine: requestedLine,
      jumpNonce: requestedLine !== null ? s.jumpNonce + 1 : s.jumpNonce,
      loading: true,
      error: null,
      activeSelection: null,
      diskChangedWhileDirty: false,
    }));

    try {
      const loaded = await loadPeekPayload(root, relPath, requestedMode);
      if (seq !== loadSeq) return;
      set({
        loading: false,
        fileData: loaded.fileData,
        diffData: loaded.diffData,
        draftContent: loaded.content,
        savedContent: loaded.content,
        isDirty: false,
      });
    } catch (err: unknown) {
      if (seq !== loadSeq) return;
      set({
        loading: false,
        error: formatAppError(normalizeIpcError(err), translate()),
      });
    }
  },

  setViewMode: async (mode) => {
    const state = get();
    const root = state.projectRoot ?? useWorkspaceStore.getState().projectRoot;
    if (!root || !state.relPath) return;
    if (mode === state.viewMode && (mode === 'code' ? state.fileData : state.diffData)) return;

    const seq = ++loadSeq;
    set({ viewMode: mode, loading: true, error: null, activeSelection: null });
    try {
      const loaded = await loadPeekPayload(root, state.relPath, mode);
      if (seq !== loadSeq) return;
      set((s) => ({
        loading: false,
        fileData: loaded.fileData ?? s.fileData,
        diffData: loaded.diffData ?? s.diffData,
        draftContent: s.isDirty ? s.draftContent : loaded.content,
        savedContent: s.isDirty ? s.savedContent : loaded.content,
      }));
    } catch (err: unknown) {
      if (seq !== loadSeq) return;
      set({
        loading: false,
        error: formatAppError(normalizeIpcError(err), translate()),
      });
    }
  },

  setDiffLayout: (diffLayout) => set({ diffLayout }),
  togglePinned: () =>
    set((s) => ({ presentation: s.presentation === 'overlay' ? 'pinned' : 'overlay' })),
  setPinnedWidth: (width) => set({ pinnedWidth: Math.min(900, Math.max(320, Math.round(width))) }),

  updateDraft: (content) =>
    set((s) => ({
      draftContent: content,
      isDirty: content !== s.savedContent,
    })),

  saveFile: async () => {
    const state = get();
    const root = state.projectRoot ?? useWorkspaceStore.getState().projectRoot;
    if (!root || !state.relPath || state.fileData?.isBinary || state.fileData?.truncated) {
      return false;
    }
    set({ saving: true });
    try {
      await fsWriteFile(root, state.relPath, state.draftContent);
      set((s) => ({
        saving: false,
        savedContent: s.draftContent,
        isDirty: false,
        diskChangedWhileDirty: false,
        fileData: s.fileData ? { ...s.fileData, content: s.draftContent } : null,
      }));
      useTerminalStore
        .getState()
        .showToast(translate()('peek.savedToast', { path: state.relPath }), 'info');
      void useTreeStore.getState().refreshGitStatus();
      return true;
    } catch (err: unknown) {
      set({ saving: false });
      useTerminalStore
        .getState()
        .showToast(formatAppError(normalizeIpcError(err), translate()), 'error');
      return false;
    }
  },

  discardCurrentFile: async () => {
    const state = get();
    const root = state.projectRoot ?? useWorkspaceStore.getState().projectRoot;
    if (!root || !state.relPath) return;
    const targetPath = state.relPath;
    await gitDiscardFile(root, targetPath);
    useTerminalStore
      .getState()
      .showToast(translate()('peek.discardSuccess', { path: targetPath }), 'info');
    void useTreeStore.getState().refreshGitStatus();
    void useTreeStore.getState().refreshAllExpanded();
    await get().handleFileDiscarded(targetPath);
  },

  reloadFromDisk: async () => {
    const state = get();
    const root = state.projectRoot ?? useWorkspaceStore.getState().projectRoot;
    if (!root || !state.relPath) return;
    const seq = ++loadSeq;
    const silent = state.fileData !== null || state.diffData !== null;
    set(silent ? { error: null } : { loading: true, error: null });
    try {
      const loaded = await loadPeekPayload(root, state.relPath, state.viewMode);
      if (seq !== loadSeq) return;
      set({
        loading: false,
        fileData: loaded.fileData,
        diffData: loaded.diffData,
        draftContent: loaded.content,
        savedContent: loaded.content,
        isDirty: false,
        diskChangedWhileDirty: false,
      });
    } catch (err: unknown) {
      if (seq !== loadSeq) return;
      set({
        loading: false,
        error: formatAppError(normalizeIpcError(err), translate()),
      });
    }
  },

  dismissDiskConflict: () => set({ diskChangedWhileDirty: false }),

  handleFsChanged: async (modified, removed) => {
    const state = get();
    if (!state.isOpen || !state.relPath) return;
    if (removed.includes(state.relPath)) {
      if (state.isDirty) {
        set({ diskChangedWhileDirty: true });
      } else if (state.viewMode === 'diff') {
        await get().reloadFromDisk();
      } else {
        get().close(true);
      }
      return;
    }
    if (modified.includes(state.relPath)) {
      if (state.isDirty) {
        set({ diskChangedWhileDirty: true });
      } else {
        await get().reloadFromDisk();
      }
    }
  },

  handleFileDiscarded: async (relPath) => {
    const state = get();
    if (!state.isOpen || state.relPath !== relPath) return;
    const root = state.projectRoot ?? useWorkspaceStore.getState().projectRoot;
    if (!root) return;
    try {
      const loaded = await loadPeekPayload(root, relPath, state.viewMode);
      set({
        fileData: loaded.fileData,
        diffData: loaded.diffData,
        draftContent: loaded.content,
        savedContent: loaded.content,
        isDirty: false,
        diskChangedWhileDirty: false,
      });
    } catch {
      get().close(true);
    }
  },

  setActiveSelection: (activeSelection) => set({ activeSelection }),

  detachToWindow: async (force = false) => {
    const state = get();
    const root = state.projectRoot ?? useWorkspaceStore.getState().projectRoot;
    if (!root || !state.relPath) return;
    if (state.isDirty && !force) {
      const t = translate();
      useWorkspaceStore.getState().requestConfirm({
        title: t('peek.unsavedTitle'),
        body: t('peek.unsavedCloseBody', { path: state.relPath }),
        confirmLabel: t('confirm.dontSaveAction'),
        onConfirm: () => {
          void get().detachToWindow(true);
        },
      });
      return;
    }
    const sourceWindowLabel = useWorkspaceStore.getState().windowLabel;
    const snapshot: DetachedPeekSnapshot = {
      projectRoot: root,
      relPath: state.relPath,
      viewMode: state.viewMode,
      targetLine: state.targetLine,
      presentation: state.presentation,
    };
    const label = await windowDetachPeek(
      root,
      state.relPath,
      state.viewMode,
      state.targetLine,
      sourceWindowLabel,
    );
    set({
      detachedWindowLabel: label,
      detachedSnapshot: snapshot,
      isOpen: false,
      loading: false,
      error: null,
      isDirty: false,
      diskChangedWhileDirty: false,
      activeSelection: null,
    });
  },

  handleDetachedClosed: async (event) => {
    const state = get();
    if (state.detachedWindowLabel !== event.windowLabel) return;
    const plan = resolveReattachPlan(
      state.detachedWindowLabel,
      state.detachedSnapshot,
      event,
      useWorkspaceStore.getState().projectRoot,
    );
    set({ detachedWindowLabel: null, detachedSnapshot: null });
    if (!plan) return;
    set({ presentation: plan.presentation });
    await get().openFile(plan.relPath, {
      projectRoot: plan.projectRoot,
      mode: plan.viewMode,
      line: plan.targetLine,
      force: true,
    });
  },

  close: (force = false) => {
    const state = get();
    if (state.isDirty && !force) {
      const t = translate();
      useWorkspaceStore.getState().requestConfirm({
        title: t('peek.unsavedTitle'),
        body: t('peek.unsavedCloseBody', { path: state.relPath ?? '' }),
        confirmLabel: t('confirm.dontSaveAction'),
        onConfirm: () => get().close(true),
      });
      return;
    }
    set({
      isOpen: false,
      loading: false,
      error: null,
      isDirty: false,
      diskChangedWhileDirty: false,
      activeSelection: null,
    });
  },

  reset: () => {
    loadSeq += 1;
    set({
      projectRoot: null,
      isOpen: false,
      detachedWindowLabel: null,
      detachedSnapshot: null,
      presentation: 'overlay',
      relPath: null,
      viewMode: 'code',
      diffLayout: 'unified',
      targetLine: null,
      loading: false,
      saving: false,
      error: null,
      fileData: null,
      diffData: null,
      draftContent: '',
      savedContent: '',
      isDirty: false,
      diskChangedWhileDirty: false,
      activeSelection: null,
    });
  },
}));
