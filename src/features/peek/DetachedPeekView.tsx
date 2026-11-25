import { useEffect, useRef } from 'react';

import type { PeekViewMode } from '@/core/contracts/generated';
import { formatAppError, translate, useI18n, useI18nStore } from '@/core/i18n';
import {
  destroyCurrentWindow,
  getCurrentWindowLabel,
  normalizeIpcError,
  onFsChanged,
  onPeekOpenFile,
  onSettingsChanged,
  onWindowCloseRequested,
  settingsGet,
  windowEmitPeekClosed,
  windowEmitPeekInject,
} from '@/core/ipc';
import { useToastStore } from '@/core/toast';
import { SkinAmbientStage } from '@/design-system/primitives';
import { ToastOverlay } from '@/features/shell';
import { ConfirmModal, useWorkspaceStore } from '@/features/workspace';
import { applySkin, useSkinStore } from '@/skins';
import { GlassPeekBody } from './GlassPeekBody';
import { GlassPeekHeader } from './GlassPeekHeader';
import { usePeekStore } from './store';

export function DetachedPeekView() {
  const { t } = useI18n();
  const chromeStyle = useSkinStore((s) => s.activeSkin.meta.chromeStyle);
  const fxEnabled = useSkinStore((s) => s.fxEnabled);
  const requestConfirm = useWorkspaceStore((s) => s.requestConfirm);
  const showToast = useToastStore((s) => s.showToast);

  const relPath = usePeekStore((s) => s.relPath);
  const projectRoot = usePeekStore((s) => s.projectRoot);
  const viewMode = usePeekStore((s) => s.viewMode);
  const diffLayout = usePeekStore((s) => s.diffLayout);
  const markdownSplit = usePeekStore((s) => s.markdownSplit);
  const chunkState = usePeekStore((s) => s.chunkState);
  const activeTabId = usePeekStore((s) => s.activeTabId);
  const targetLine = usePeekStore((s) => s.targetLine);
  const jumpNonce = usePeekStore((s) => s.jumpNonce);
  const loading = usePeekStore((s) => s.loading);
  const saving = usePeekStore((s) => s.saving);
  const error = usePeekStore((s) => s.error);
  const fileData = usePeekStore((s) => s.fileData);
  const diffData = usePeekStore((s) => s.diffData);
  const draftContent = usePeekStore((s) => s.draftContent);
  const isDirty = usePeekStore((s) => s.isDirty);
  const wordWrap = usePeekStore((s) => s.wordWrap);
  const formatting = usePeekStore((s) => s.formatting);
  const diskChangedWhileDirty = usePeekStore((s) => s.diskChangedWhileDirty);
  const activeSelection = usePeekStore((s) => s.activeSelection);

  const setViewMode = usePeekStore((s) => s.setViewMode);
  const setDiffLayout = usePeekStore((s) => s.setDiffLayout);
  const toggleMarkdownSplit = usePeekStore((s) => s.toggleMarkdownSplit);
  const loadFileChunk = usePeekStore((s) => s.loadFileChunk);
  const toggleTailFollow = usePeekStore((s) => s.toggleTailFollow);
  const refreshTailTab = usePeekStore((s) => s.refreshTailTab);
  const toggleWordWrap = usePeekStore((s) => s.toggleWordWrap);
  const formatActiveFile = usePeekStore((s) => s.formatActiveFile);
  const updateDraft = usePeekStore((s) => s.updateDraft);
  const saveFile = usePeekStore((s) => s.saveFile);
  const discardCurrentFile = usePeekStore((s) => s.discardCurrentFile);
  const reloadFromDisk = usePeekStore((s) => s.reloadFromDisk);
  const dismissDiskConflict = usePeekStore((s) => s.dismissDiskConflict);
  const setActiveSelection = usePeekStore((s) => s.setActiveSelection);

  const params = new URLSearchParams(window.location.search);
  const sourceWindowRef = useRef(params.get('sourceWindow') || 'main');

  useEffect(() => {
    const windowLabel = getCurrentWindowLabel();
    const { activeSkin, glassEnabled, fxEnabled: initFx, monoFont } = useSkinStore.getState();
    void applySkin(activeSkin, glassEnabled, initFx, windowLabel, monoFont);

    void settingsGet().then(
      async (saved) => {
        useI18nStore.getState().setPreference(saved.locale);
        await useSkinStore.getState().hydrateFromSettings(saved);
      },
      () => {},
    );

    const search = new URLSearchParams(window.location.search);
    const initProject = search.get('project');
    const initFile = search.get('file');
    const initMode: PeekViewMode =
      search.get('mode') === 'preview'
        ? 'preview'
        : search.get('mode') === 'diff'
          ? 'diff'
          : 'code';
    const rawLine = search.get('line');
    const initLine = rawLine ? Number.parseInt(rawLine, 10) : null;
    if (initProject && initFile) {
      void usePeekStore.getState().openFile(initFile, {
        projectRoot: initProject,
        mode: initMode,
        line: Number.isNaN(initLine) ? null : initLine,
        force: true,
      });
    }

    let cancelled = false;
    const unlisteners: Array<() => void> = [];
    void Promise.all([
      onSettingsChanged((next) => {
        useI18nStore.getState().setPreference(next.locale);
        void useSkinStore.getState().hydrateFromSettings(next);
      }),
      onPeekOpenFile((evt) => {
        if (evt.sourceWindowLabel) {
          sourceWindowRef.current = evt.sourceWindowLabel;
        }
        void usePeekStore.getState().openFile(evt.relPath, {
          projectRoot: evt.projectRoot,
          mode: evt.mode,
          line: evt.line,
        });
      }),
      onFsChanged((evt) => {
        void usePeekStore.getState().handleFsChanged(evt.modified, evt.removed);
      }),
      onWindowCloseRequested(async () => {
        const notifyClosed = () => {
          const cur = usePeekStore.getState();
          return windowEmitPeekClosed(sourceWindowRef.current, {
            windowLabel: getCurrentWindowLabel(),
            relPath: cur.relPath,
            mode: cur.viewMode,
          }).catch(() => {});
        };
        const peek = usePeekStore.getState();
        if (!peek.isDirty) {
          await notifyClosed();
          return true;
        }
        useWorkspaceStore.getState().requestConfirm({
          title: translate()('peek.unsavedTitle'),
          body: translate()('peek.unsavedCloseBody', { path: peek.relPath ?? '' }),
          confirmLabel: translate()('confirm.dontSaveAction'),
          onConfirm: () => {
            void notifyClosed().then(() => destroyCurrentWindow());
          },
        });
        return false;
      }),
    ]).then((fns) => {
      if (cancelled) {
        for (const fn of fns) fn();
        return;
      }
      unlisteners.push(...fns);
    });

    return () => {
      cancelled = true;
      for (const fn of unlisteners) fn();
    };
  }, []);

  if (!relPath || !projectRoot) return null;

  const isBinary = viewMode === 'diff' ? Boolean(diffData?.isBinary) : Boolean(fileData?.isBinary);
  const canSave = !isBinary && !fileData?.truncated;

  const emitInject = (kind: 'lineRef' | 'snippet', target: 'active' | 'all' | string) => {
    if (!activeSelection) return;
    void windowEmitPeekInject(sourceWindowRef.current, {
      kind,
      target: target === 'all' ? 'all' : 'active',
      relPath,
      absPath: `${projectRoot}/${relPath}`,
      startLine: activeSelection.startLine,
      endLine: activeSelection.endLine,
      code: kind === 'snippet' ? activeSelection.text : null,
    }).then(
      () => showToast(t('peek.sentToMainWindowToast'), 'info'),
      (err: unknown) => showToast(formatAppError(normalizeIpcError(err), t), 'error'),
    );
  };

  return (
    <div className="app-shell relative flex h-screen w-screen flex-col overflow-hidden">
      <SkinAmbientStage variant="workspace" chromeStyle={chromeStyle} fxEnabled={fxEnabled} />
      <header className="glass-chrome flex h-titlebar shrink-0 items-center px-2 select-none">
        <div data-tauri-drag-region className="h-full w-[80px] shrink-0" />
        <div
          data-tauri-drag-region
          className="min-w-0 flex-1 truncate font-display text-[11.5px] font-medium text-secondary"
        >
          {relPath}
        </div>
      </header>
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden px-2 pb-2">
        <div className="glass-peek-panel flex min-h-0 flex-1 flex-col overflow-hidden rounded-skin-md">
          <GlassPeekHeader
            relPath={relPath}
            isDirty={isDirty}
            canSave={canSave}
            saving={saving}
            hasGitChange={viewMode === 'diff' || Boolean(diffData)}
            viewMode={viewMode}
            diffLayout={diffLayout}
            markdownSplit={markdownSplit}
            onToggleMarkdownSplit={toggleMarkdownSplit}
            onSetViewMode={(mode) => void setViewMode(mode)}
            onSetDiffLayout={setDiffLayout}
            onSave={() => void saveFile()}
            onDiscard={() =>
              requestConfirm({
                title: t('peek.discardConfirmTitle'),
                body: t('peek.discardTrackedBody', { path: relPath }),
                confirmLabel: t('confirm.discardAction'),
                onConfirm: () => void discardCurrentFile(),
              })
            }
          />
          <GlassPeekBody
            projectRoot={projectRoot}
            relPath={relPath}
            viewMode={viewMode}
            diffLayout={diffLayout}
            markdownSplit={markdownSplit}
            chunkState={chunkState}
            wordWrap={wordWrap}
            formatting={formatting}
            loading={loading}
            error={error}
            fileData={fileData}
            diffData={diffData}
            draftContent={draftContent}
            targetLine={targetLine}
            jumpNonce={jumpNonce}
            diskChangedWhileDirty={diskChangedWhileDirty}
            activeSelection={activeSelection}
            panes={[]}
            onDraftChange={updateDraft}
            onSave={() => void saveFile()}
            onToggleWordWrap={toggleWordWrap}
            onFormatFile={() => void formatActiveFile()}
            onChunkNavigate={
              activeTabId ? (dir) => void loadFileChunk(activeTabId, dir) : undefined
            }
            onToggleTailFollow={activeTabId ? () => void toggleTailFollow(activeTabId) : undefined}
            onRefreshTail={activeTabId ? () => void refreshTailTab(activeTabId) : undefined}
            onReloadFromDisk={() => void reloadFromDisk()}
            onDismissConflict={dismissDiskConflict}
            onSelectionChange={setActiveSelection}
            onSendLineRef={(target) => emitInject('lineRef', target)}
            onSendSnippet={(target) => emitInject('snippet', target)}
          />
        </div>
      </div>
      <ConfirmModal />
      <ToastOverlay />
    </div>
  );
}
