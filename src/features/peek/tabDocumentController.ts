import type { GitDiffScope, GitHunkAction, PeekViewMode } from '@/core/contracts/generated';
import { formatAppError, translate } from '@/core/i18n';
import {
  fsFormatFile,
  fsReadExternalFileChunk,
  fsReadFileChunk,
  fsWriteFile,
  gitApplyHunk,
  gitDiscardFile,
  normalizeIpcError,
} from '@/core/ipc';
import { showToast } from '@/core/toast';
import { useTreeStore } from '@/features/sidebar';
import { useSkinStore } from '@/skins';
import { lspClient } from './lspClient';
import { LARGE_FILE_CHUNK_BYTES, loadPeekPayload, toLargeFileChunkState } from './peekLoader';
import { isBinaryMediaPath } from './previewHelpers';
import {
  type GlassTabState,
  isExternalFileRoot,
  isGlassTabProdLocked,
  isVirtualMarkdownRelPath,
} from './tabHelpers';

export type TabUpdater = Partial<GlassTabState> | ((tab: GlassTabState) => GlassTabState);

export interface TabControllerAdapter {
  getTab: (tabId: string) => GlassTabState | undefined;
  getRoot: () => string | null;
  isBusyFormatting: () => boolean;
  setFormatting: (formatting: boolean) => void;
  patchTab: (tabId: string, updater: TabUpdater, clearSelection?: boolean) => void;
  nextLoadSeq: (tabId: string) => number;
  isCurrentLoadSeq: (tabId: string, seq: number) => boolean;
  onDraftUpdated: (tabId: string, content: string) => void;
  onFileDiscarded?: (relPath: string, root: string, tabId: string) => Promise<void>;
}

export async function setTabViewMode(
  adapter: TabControllerAdapter,
  tabId: string,
  mode: PeekViewMode,
): Promise<void> {
  const tab = adapter.getTab(tabId);
  const root = tab?.projectRoot ?? adapter.getRoot();
  if (!root || !tab) return;
  if (isExternalFileRoot(root) && mode === 'diff') return;
  if (isVirtualMarkdownRelPath(tab.relPath)) {
    if (mode === 'diff') return;
    adapter.patchTab(
      tab.id,
      {
        viewMode: mode,
        kind: mode === 'preview' ? 'preview' : 'code',
        loading: false,
        error: null,
      },
      true,
    );
    return;
  }
  if (
    mode === tab.viewMode &&
    (mode === 'preview'
      ? isBinaryMediaPath(tab.relPath) || tab.fileData !== null
      : mode === 'code'
        ? tab.fileData !== null
        : tab.diffData !== null)
  ) {
    return;
  }

  const seq = adapter.nextLoadSeq(tab.id);
  adapter.patchTab(
    tab.id,
    {
      viewMode: mode,
      kind: mode === 'diff' ? 'diff' : mode === 'preview' ? 'preview' : 'code',
      loading: true,
      error: null,
    },
    true,
  );
  try {
    const loaded = await loadPeekPayload(
      root,
      tab.relPath,
      mode,
      tab.diffScope,
      tab.commitHash,
      tab.baseRef,
    );
    if (!adapter.isCurrentLoadSeq(tab.id, seq)) return;
    adapter.patchTab(tab.id, (curr) => ({
      ...curr,
      loading: false,
      fileData: loaded.fileData ?? curr.fileData,
      diffData: loaded.diffData ?? curr.diffData,
      draftContent: curr.isDirty ? curr.draftContent : loaded.content,
      savedContent: curr.isDirty ? curr.savedContent : loaded.content,
      chunkState: mode === 'code' ? loaded.chunkState : null,
    }));
  } catch (err: unknown) {
    if (!adapter.isCurrentLoadSeq(tab.id, seq)) return;
    const errMsg = formatAppError(normalizeIpcError(err), translate());
    adapter.patchTab(tab.id, { loading: false, error: errMsg });
  }
}

export async function setTabDiffScope(
  adapter: TabControllerAdapter,
  tabId: string,
  scope: GitDiffScope,
): Promise<void> {
  const tab = adapter.getTab(tabId);
  const root = tab?.projectRoot ?? adapter.getRoot();
  if (
    !root ||
    !tab ||
    tab.baseRef ||
    tab.commitHash !== null ||
    isVirtualMarkdownRelPath(tab.relPath) ||
    isExternalFileRoot(root)
  ) {
    return;
  }

  const seq = adapter.nextLoadSeq(tab.id);
  adapter.patchTab(
    tab.id,
    {
      viewMode: 'diff',
      kind: 'diff',
      diffScope: scope,
      loading: true,
      error: null,
    },
    true,
  );
  try {
    const loaded = await loadPeekPayload(
      root,
      tab.relPath,
      'diff',
      scope,
      tab.commitHash,
      tab.baseRef,
    );
    if (!adapter.isCurrentLoadSeq(tab.id, seq)) return;
    adapter.patchTab(tab.id, (current) => ({
      ...current,
      loading: false,
      diffData: loaded.diffData,
      draftContent: current.isDirty ? current.draftContent : loaded.content,
      savedContent: current.isDirty ? current.savedContent : loaded.content,
    }));
  } catch (err: unknown) {
    if (!adapter.isCurrentLoadSeq(tab.id, seq)) return;
    const errMsg = formatAppError(normalizeIpcError(err), translate());
    adapter.patchTab(tab.id, { loading: false, error: errMsg });
  }
}

export async function saveTabDocument(
  adapter: TabControllerAdapter,
  tabId: string,
): Promise<boolean> {
  const tab = adapter.getTab(tabId);
  const root = tab?.projectRoot ?? adapter.getRoot();
  if (
    !root ||
    !tab ||
    isGlassTabProdLocked(tab) ||
    isExternalFileRoot(root) ||
    isVirtualMarkdownRelPath(tab.relPath) ||
    tab.fileData?.isBinary ||
    tab.fileData?.truncated
  ) {
    return false;
  }

  const isVirtualSftp = root.startsWith('sftp://');
  const initialDraft = tab.draftContent;
  adapter.patchTab(tab.id, { saving: true });

  let contentToSave = initialDraft;
  if (!isVirtualSftp && useSkinStore.getState().formatOnSave && !isBinaryMediaPath(tab.relPath)) {
    try {
      const formatted = await fsFormatFile(root, tab.relPath, contentToSave);
      if (formatted.changed) {
        contentToSave = formatted.formatted;
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      if (!msg.includes('No local formatter found')) {
        showToast(
          translate()('peek.formatOnSaveFailedToast', {
            detail: formatAppError(normalizeIpcError(err), translate()),
          }),
          'error',
        );
      }
    }
  }

  try {
    await fsWriteFile(root, tab.relPath, contentToSave);
    adapter.patchTab(tab.id, (curr) => {
      const noConcurrentEdit = curr.draftContent === initialDraft;
      return {
        ...curr,
        saving: false,
        draftContent: noConcurrentEdit ? contentToSave : curr.draftContent,
        savedContent: contentToSave,
        isDirty: noConcurrentEdit ? false : curr.draftContent !== contentToSave,
        diskChangedWhileDirty: noConcurrentEdit ? false : curr.diskChangedWhileDirty,
        fileData: curr.fileData ? { ...curr.fileData, content: contentToSave } : null,
      };
    });
    if (!isVirtualSftp) {
      lspClient.saveDocument(root, tab.relPath);
      void useTreeStore.getState().refreshGitStatus();
    }
    showToast(translate()('peek.savedToast', { path: tab.relPath }), 'info');
    return true;
  } catch (err: unknown) {
    adapter.patchTab(tab.id, { saving: false });
    showToast(formatAppError(normalizeIpcError(err), translate()), 'error');
    return false;
  }
}

export async function formatTabDocument(
  adapter: TabControllerAdapter,
  tabId: string,
): Promise<void> {
  const tab = adapter.getTab(tabId);
  const root = tab?.projectRoot ?? adapter.getRoot();
  if (
    !root ||
    !tab ||
    isGlassTabProdLocked(tab) ||
    isExternalFileRoot(root) ||
    tab.loading ||
    adapter.isBusyFormatting() ||
    tab.fileData?.isBinary ||
    tab.fileData?.truncated ||
    isBinaryMediaPath(tab.relPath)
  ) {
    return;
  }

  const initialDraft = tab.draftContent;
  adapter.setFormatting(true);
  try {
    const res = await fsFormatFile(root, tab.relPath, initialDraft);
    const latest = adapter.getTab(tab.id);
    if (!latest || latest.draftContent !== initialDraft) return;
    if (res.changed) {
      adapter.onDraftUpdated(tab.id, res.formatted);
      showToast(translate()('peek.formattedToast', { formatter: res.formatter }), 'info');
    } else {
      showToast(translate()('peek.alreadyFormattedToast', { formatter: res.formatter }), 'info');
    }
  } catch (err: unknown) {
    showToast(formatAppError(normalizeIpcError(err), translate()), 'error');
  } finally {
    adapter.setFormatting(false);
  }
}

export async function loadTabFileChunk(
  adapter: TabControllerAdapter,
  tabId: string,
  direction: 'head' | 'prev' | 'next' | 'tail',
): Promise<void> {
  const tab = adapter.getTab(tabId);
  const root = tab?.projectRoot ?? adapter.getRoot();
  if (!root || !tab?.chunkState) return;

  const current = tab.chunkState;
  const fromEnd = direction === 'tail';
  const offset =
    direction === 'head'
      ? 0
      : direction === 'prev'
        ? Math.max(0, current.startOffset - LARGE_FILE_CHUNK_BYTES)
        : direction === 'next'
          ? current.endOffset
          : undefined;
  const seq = adapter.nextLoadSeq(tab.id);
  try {
    const chunkOpts = {
      ...(offset !== undefined ? { offset } : {}),
      maxBytes: LARGE_FILE_CHUNK_BYTES,
      fromEnd,
    };
    const chunk = isExternalFileRoot(root)
      ? await fsReadExternalFileChunk(tab.relPath, chunkOpts)
      : await fsReadFileChunk(root, tab.relPath, chunkOpts);
    if (!adapter.isCurrentLoadSeq(tab.id, seq)) return;
    const tailLineCount = fromEnd ? Math.max(1, chunk.content.split('\n').length) : null;
    adapter.patchTab(tab.id, (curr) => ({
      ...curr,
      draftContent: chunk.content,
      savedContent: chunk.content,
      isDirty: false,
      chunkState: toLargeFileChunkState(chunk, fromEnd && (curr.chunkState?.tailFollow ?? false)),
      targetLine: tailLineCount ?? 1,
      jumpNonce: curr.jumpNonce + 1,
    }));
  } catch (err: unknown) {
    showToast(formatAppError(normalizeIpcError(err), translate()), 'error');
  }
}

export async function toggleTabTailFollow(
  adapter: TabControllerAdapter,
  tabId: string,
): Promise<void> {
  const tab = adapter.getTab(tabId);
  if (!tab?.chunkState) return;
  const nextFollow = !tab.chunkState.tailFollow;
  adapter.patchTab(tabId, (curr) =>
    curr.chunkState
      ? { ...curr, chunkState: { ...curr.chunkState, tailFollow: nextFollow } }
      : curr,
  );
  if (nextFollow) {
    await loadTabFileChunk(adapter, tabId, 'tail');
  }
}

export async function refreshTabTail(adapter: TabControllerAdapter, tabId: string): Promise<void> {
  const tab = adapter.getTab(tabId);
  const root = tab?.projectRoot ?? adapter.getRoot();
  if (!root || !tab?.chunkState?.tailFollow) return;
  try {
    const chunkOpts = {
      maxBytes: LARGE_FILE_CHUNK_BYTES,
      fromEnd: true,
    };
    const chunk = isExternalFileRoot(root)
      ? await fsReadExternalFileChunk(tab.relPath, chunkOpts)
      : await fsReadFileChunk(root, tab.relPath, chunkOpts);
    if (chunk.byteSize === tab.chunkState.byteSize && chunk.content === tab.draftContent) return;
    const lineCount = Math.max(1, chunk.content.split('\n').length);
    adapter.patchTab(tabId, (curr) => ({
      ...curr,
      draftContent: chunk.content,
      savedContent: chunk.content,
      isDirty: false,
      chunkState: toLargeFileChunkState(chunk, curr.chunkState?.tailFollow ?? true),
      targetLine: lineCount,
      jumpNonce: curr.jumpNonce + 1,
    }));
  } catch {
    // Ignore transient log rotation / truncation reads while tailing
  }
}

export async function reloadTabFromDisk(
  adapter: TabControllerAdapter,
  tabId: string,
): Promise<void> {
  const tab = adapter.getTab(tabId);
  const root = tab?.projectRoot ?? adapter.getRoot();
  if (!root || !tab || tab.commitHash !== null || isVirtualMarkdownRelPath(tab.relPath)) return;
  const seq = adapter.nextLoadSeq(tab.id);
  const silent = tab.fileData !== null || tab.diffData !== null;
  adapter.patchTab(tab.id, {
    loading: silent ? tab.loading : true,
    error: null,
  });
  try {
    const loaded = await loadPeekPayload(
      root,
      tab.relPath,
      tab.viewMode,
      tab.diffScope,
      tab.commitHash,
      tab.baseRef,
    );
    if (!adapter.isCurrentLoadSeq(tab.id, seq)) return;
    adapter.patchTab(tab.id, {
      loading: false,
      fileData: loaded.fileData,
      diffData: loaded.diffData,
      draftContent: loaded.content,
      savedContent: loaded.content,
      isDirty: false,
      diskChangedWhileDirty: false,
      chunkState: loaded.chunkState,
    });
  } catch (err: unknown) {
    if (!adapter.isCurrentLoadSeq(tab.id, seq)) return;
    const errMsg = formatAppError(normalizeIpcError(err), translate());
    adapter.patchTab(tab.id, { loading: false, error: errMsg });
  }
}

export async function applyTabDiffHunk(
  adapter: TabControllerAdapter,
  tabId: string,
  patch: string,
  action: GitHunkAction,
): Promise<void> {
  const tab = adapter.getTab(tabId);
  const root = tab?.projectRoot ?? adapter.getRoot();
  if (
    !root ||
    !tab ||
    tab.commitHash !== null ||
    isVirtualMarkdownRelPath(tab.relPath) ||
    isExternalFileRoot(root)
  ) {
    return;
  }
  await gitApplyHunk(root, tab.relPath, patch, action);
  const t = translate();
  const msgKey =
    action === 'stage'
      ? 'peek.hunkStagedToast'
      : action === 'unstage'
        ? 'peek.hunkUnstagedToast'
        : 'peek.hunkDiscardedToast';
  showToast(t(msgKey), 'info');
  void useTreeStore.getState().refreshGitStatus();
  if (action === 'discard') {
    void useTreeStore.getState().refreshAllExpanded();
  }
  await reloadTabFromDisk(adapter, tab.id);
}

export async function discardTabChanges(
  adapter: TabControllerAdapter,
  tabId: string,
): Promise<void> {
  const tab = adapter.getTab(tabId);
  const root = tab?.projectRoot ?? adapter.getRoot();
  if (
    !root ||
    !tab ||
    tab.commitHash !== null ||
    isVirtualMarkdownRelPath(tab.relPath) ||
    isExternalFileRoot(root)
  ) {
    return;
  }
  await gitDiscardFile(root, tab.relPath);
  showToast(translate()('peek.discardSuccess', { path: tab.relPath }), 'info');
  void useTreeStore.getState().refreshGitStatus();
  void useTreeStore.getState().refreshAllExpanded();
  if (adapter.onFileDiscarded) {
    await adapter.onFileDiscarded(tab.relPath, root, tab.id);
  } else {
    await reloadTabFromDisk(adapter, tab.id);
  }
}
