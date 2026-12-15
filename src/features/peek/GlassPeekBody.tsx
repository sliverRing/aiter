import { lazy, type ReactNode, Suspense, useEffect, useMemo, useState } from 'react';

import type {
  FileReadResult,
  GitDiffResult,
  GitDiffScope,
  GitHunkAction,
  PeekViewMode,
} from '@/core/contracts/generated';
import { formatAppError, useI18n } from '@/core/i18n';
import { fsOpenInOs, fsRevealInOs, normalizeIpcError } from '@/core/ipc';
import { getShortcutKeycaps } from '@/core/shortcuts/registry';
import { showToast } from '@/core/toast';
import { FileTypeIcon, SkinIcon } from '@/design-system/icons';
import { encodeTooltipKeys } from '@/design-system/primitives';
import { useSkinStore } from '@/skins';
import type { EditorCursorInfo } from './CodeMirrorEditor';
import { detectIndentationLabel, detectLanguageLabel } from './cmLanguages';
import { parseUnifiedPatchHunks } from './diffHunks';
import { ImagePreview } from './ImagePreview';
import type { LspUiStatus } from './lspClient';
import { MarkdownPreview } from './MarkdownPreview';
import { MediaPreview } from './MediaPreview';
import { resolvePreviewKind } from './previewHelpers';
import { type FeedTargetPane, SelectionFeedCapsule } from './SelectionFeedCapsule';
import { StructuredPreview } from './StructuredPreview';
import type { PeekDiffLayout, PeekSelection } from './store';
import { basenameOfPath, type LargeFileChunkState } from './tabHelpers';

const LazyCodeMirrorEditor = lazy(() => import('./CodeMirrorEditor'));
const LazyCodeMirrorDiffView = lazy(() => import('./CodeMirrorDiffView'));

function formatByteLabel(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${bytes} B`;
}

export interface GlassPeekBodyProps {
  projectRoot: string;
  relPath: string;
  viewMode: PeekViewMode;
  diffLayout: PeekDiffLayout;
  diffScope?: GitDiffScope | undefined;
  commitShortHash?: string | null | undefined;
  markdownSplit?: boolean | undefined;
  chunkState?: LargeFileChunkState | null | undefined;
  isRemoteSftp?: boolean | undefined;
  disableLsp?: boolean | undefined;
  forceReadOnly?: boolean | undefined;
  prodLockBanner?: ReactNode | undefined;
  externalFileBanner?: ReactNode | undefined;
  wordWrap: boolean;
  formatting: boolean;
  loading: boolean;
  error: string | null;
  fileData: FileReadResult | null;
  diffData: GitDiffResult | null;
  draftContent: string;
  targetLine: number | null;
  targetEndLine?: number | null | undefined;
  jumpNonce: number;
  diskChangedWhileDirty: boolean;
  activeSelection: PeekSelection | null;
  panes: FeedTargetPane[];
  onDraftChange: (next: string) => void;
  onSave: () => void;
  onToggleWordWrap: () => void;
  onFormatFile: () => void;
  onChunkNavigate?: ((direction: 'head' | 'prev' | 'next' | 'tail') => void) | undefined;
  onToggleTailFollow?: (() => void) | undefined;
  onRefreshTail?: (() => void) | undefined;
  onApplyHunk?: ((patch: string, action: GitHunkAction) => void) | undefined;
  onSwitchDiffScope?: ((scope: GitDiffScope) => void) | undefined;
  onReloadFromDisk: () => void;
  onDismissConflict: () => void;
  restoreActiveSelection?: boolean | undefined;
  onSelectionChange: (selection: PeekSelection | null) => void;
  onSendLineRef: (target: 'active' | 'all' | string) => void;
  onSendSnippet: (target: 'active' | 'all' | string) => void;
  onOpenRelPath?:
    | ((targetPath: string, opts?: { mode?: PeekViewMode; line?: number | null }) => void)
    | undefined;
}

export function GlassPeekBody({
  projectRoot,
  relPath,
  viewMode,
  diffLayout,
  diffScope = 'head',
  commitShortHash = null,
  markdownSplit = false,
  chunkState = null,
  isRemoteSftp = false,
  disableLsp = false,
  forceReadOnly = false,
  prodLockBanner,
  externalFileBanner,
  wordWrap,
  formatting,
  loading,
  error,
  fileData,
  diffData,
  draftContent,
  targetLine,
  targetEndLine,
  jumpNonce,
  diskChangedWhileDirty,
  activeSelection,
  panes,
  onDraftChange,
  onSave,
  onToggleWordWrap,
  onFormatFile,
  onChunkNavigate,
  onToggleTailFollow,
  onRefreshTail,
  onApplyHunk,
  onSwitchDiffScope,
  onReloadFromDisk,
  onDismissConflict,
  restoreActiveSelection = true,
  onSelectionChange,
  onSendLineRef,
  onSendSnippet,
  onOpenRelPath,
}: GlassPeekBodyProps) {
  const { t } = useI18n();
  const packId = useSkinStore((s) => s.activeSkin.icons.packId);
  const vimMode = useSkinStore((s) => s.editorVimMode);
  const lspEnabled = useSkinStore((s) => s.lspEnabled) && !disableLsp;
  const [lspStatus, setLspStatus] = useState<LspUiStatus>({ state: 'off' });
  const [debouncedMd, setDebouncedMd] = useState(draftContent);
  const [cursorState, setCursorState] = useState<{ relPath: string; info: EditorCursorInfo }>({
    relPath,
    info: { line: 1, col: 1, selectionChars: 0, totalLines: 1 },
  });

  useEffect(() => {
    const timer = setTimeout(() => setDebouncedMd(draftContent), 120);
    return () => clearTimeout(timer);
  }, [draftContent]);

  useEffect(() => {
    if (!chunkState?.tailFollow || !onRefreshTail) return;
    const timer = setInterval(() => onRefreshTail(), 1500);
    return () => clearInterval(timer);
  }, [chunkState?.tailFollow, onRefreshTail]);
  const [hunkState, setHunkState] = useState<{
    relPath: string;
    scope: GitDiffScope;
    index: number;
    focusLine: number | null;
    focusNonce: number;
    jumpNonce: number;
  }>({ relPath, scope: diffScope, index: 0, focusLine: null, focusNonce: 0, jumpNonce });
  const cursorInfo =
    cursorState.relPath === relPath
      ? cursorState.info
      : { line: 1, col: 1, selectionChars: 0, totalLines: 1 };

  const hunks = useMemo(
    () => (viewMode === 'diff' && diffData ? parseUnifiedPatchHunks(diffData.unifiedPatch) : []),
    [viewMode, diffData],
  );
  const selectedHunkIdx =
    hunkState.relPath === relPath && hunkState.scope === diffScope
      ? Math.min(hunkState.index, Math.max(0, hunks.length - 1))
      : 0;
  const activeHunk = hunks[selectedHunkIdx] ?? null;
  const useHunkLine =
    hunkState.relPath === relPath &&
    hunkState.scope === diffScope &&
    hunkState.jumpNonce === jumpNonce &&
    hunkState.focusLine !== null;

  const previewKind = resolvePreviewKind(relPath);
  const isRichPreview = viewMode === 'preview' && previewKind !== null;
  const isBinary =
    viewMode === 'diff'
      ? Boolean(diffData?.isBinary)
      : isRichPreview
        ? false
        : Boolean(fileData?.isBinary);
  const readOnly = Boolean(forceReadOnly) || Boolean(fileData?.truncated) || isBinary;
  const langLabel = useMemo(() => detectLanguageLabel(relPath), [relPath]);
  const indent = useMemo(() => detectIndentationLabel(draftContent), [draftContent]);

  return (
    <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
      {prodLockBanner}
      {externalFileBanner}
      {diskChangedWhileDirty ? (
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-subtle bg-active/45 px-3 py-1.5 text-[11px] text-primary">
          <span>{t('peek.diskConflictBanner')}</span>
          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              onClick={onReloadFromDisk}
              className="cursor-pointer rounded-[4px] bg-surface px-2 py-0.5 font-medium text-accent-alt hover:bg-hover"
            >
              {t('peek.reloadDisk')}
            </button>
            <button
              type="button"
              onClick={onDismissConflict}
              className="cursor-pointer rounded-[4px] px-2 py-0.5 text-muted hover:text-primary"
            >
              {t('peek.keepDraft')}
            </button>
          </div>
        </div>
      ) : null}

      {viewMode === 'code' && chunkState ? (
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-subtle bg-surface/65 px-3 py-1 text-[11px] text-status-waiting select-none">
          <span className="font-mono">
            {t('peek.largeFileRange', {
              start: formatByteLabel(chunkState.startOffset),
              end: formatByteLabel(chunkState.endOffset),
              total: formatByteLabel(chunkState.byteSize),
            })}
          </span>
          {onChunkNavigate ? (
            <div className="flex items-center gap-1">
              <button
                type="button"
                disabled={!chunkState.hasPrev}
                onClick={() => onChunkNavigate('head')}
                className="h-[20px] cursor-pointer rounded-[4px] bg-terminal/55 px-1.5 text-[10.5px] text-secondary hover:bg-hover hover:text-primary disabled:cursor-default disabled:opacity-40"
              >
                {t('peek.chunkHead')}
              </button>
              <button
                type="button"
                disabled={!chunkState.hasPrev}
                onClick={() => onChunkNavigate('prev')}
                className="h-[20px] cursor-pointer rounded-[4px] bg-terminal/55 px-1.5 text-[10.5px] text-secondary hover:bg-hover hover:text-primary disabled:cursor-default disabled:opacity-40"
              >
                {t('peek.chunkPrev')}
              </button>
              <button
                type="button"
                disabled={!chunkState.hasNext}
                onClick={() => onChunkNavigate('next')}
                className="h-[20px] cursor-pointer rounded-[4px] bg-terminal/55 px-1.5 text-[10.5px] text-secondary hover:bg-hover hover:text-primary disabled:cursor-default disabled:opacity-40"
              >
                {t('peek.chunkNext')}
              </button>
              <button
                type="button"
                disabled={!chunkState.hasNext}
                onClick={() => onChunkNavigate('tail')}
                className="h-[20px] cursor-pointer rounded-[4px] bg-terminal/55 px-1.5 text-[10.5px] text-secondary hover:bg-hover hover:text-primary disabled:cursor-default disabled:opacity-40"
              >
                {t('peek.chunkTail')}
              </button>
              {onToggleTailFollow ? (
                <button
                  type="button"
                  onClick={onToggleTailFollow}
                  className={[
                    'h-[20px] cursor-pointer rounded-[4px] px-2 text-[10.5px] font-medium transition-colors',
                    chunkState.tailFollow
                      ? 'bg-active text-accent-alt'
                      : 'bg-terminal/55 text-secondary hover:bg-hover hover:text-primary',
                  ].join(' ')}
                >
                  {chunkState.tailFollow ? t('peek.tailFollowing') : t('peek.tailFollow')}
                </button>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : viewMode === 'code' && fileData?.truncated ? (
        <div className="shrink-0 border-b border-subtle bg-surface/65 px-3 py-1 text-[11px] text-status-waiting">
          {t('peek.truncatedNotice')}
        </div>
      ) : null}

      {viewMode === 'diff' &&
      !commitShortHash &&
      !loading &&
      !error &&
      !isBinary &&
      diffData &&
      hunks.length > 0 ? (
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-subtle bg-sidebar/45 px-2.5 py-1 text-[11px] select-none">
          <div className="flex min-w-0 flex-wrap items-center gap-1">
            {hunks.map((hunk) => (
              <button
                key={`${hunk.index}-${hunk.header}`}
                type="button"
                onClick={() =>
                  setHunkState((prev) => ({
                    relPath,
                    scope: diffScope,
                    index: hunk.index,
                    focusLine: hunk.newStart,
                    focusNonce: prev.focusNonce + 1,
                    jumpNonce,
                  }))
                }
                className={[
                  'inline-flex h-[20px] cursor-pointer items-center gap-1 rounded-[4px] px-1.5 font-mono text-[10px] transition-colors',
                  selectedHunkIdx === hunk.index
                    ? 'bg-active font-semibold text-primary'
                    : 'bg-terminal/45 text-muted hover:bg-hover hover:text-primary',
                ].join(' ')}
              >
                <span>#{hunk.index + 1}</span>
                {hunk.addedLines > 0 ? (
                  <span className="text-status-added">+{hunk.addedLines}</span>
                ) : null}
                {hunk.removedLines > 0 ? (
                  <span className="text-status-deleted">-{hunk.removedLines}</span>
                ) : null}
              </button>
            ))}
          </div>

          <div className="flex shrink-0 items-center gap-1">
            {diffScope === 'worktree' && activeHunk && onApplyHunk ? (
              <>
                <button
                  type="button"
                  onClick={() => onApplyHunk(activeHunk.patch, 'stage')}
                  className="h-[20px] cursor-pointer rounded-[4px] bg-active px-2 text-[10.5px] font-medium text-status-added hover:bg-hover"
                >
                  {t('peek.hunkStage')}
                </button>
                <button
                  type="button"
                  onClick={() => onApplyHunk(activeHunk.patch, 'discard')}
                  className="h-[20px] cursor-pointer rounded-[4px] px-2 text-[10.5px] font-medium text-status-deleted hover:bg-hover"
                >
                  {t('peek.hunkDiscard')}
                </button>
              </>
            ) : null}
            {diffScope === 'staged' && activeHunk && onApplyHunk ? (
              <button
                type="button"
                onClick={() => onApplyHunk(activeHunk.patch, 'unstage')}
                className="h-[20px] cursor-pointer rounded-[4px] bg-active px-2 text-[10.5px] font-medium text-status-modified hover:bg-hover"
              >
                {t('peek.hunkUnstage')}
              </button>
            ) : null}
            {diffScope === 'head' && onSwitchDiffScope ? (
              <>
                <button
                  type="button"
                  onClick={() => onSwitchDiffScope('worktree')}
                  className="h-[20px] cursor-pointer rounded-[4px] px-1.5 text-[10.5px] text-secondary hover:bg-hover hover:text-primary"
                >
                  {t('peek.hunkSwitchWorktree')}
                </button>
                <button
                  type="button"
                  onClick={() => onSwitchDiffScope('staged')}
                  className="h-[20px] cursor-pointer rounded-[4px] px-1.5 text-[10.5px] text-secondary hover:bg-hover hover:text-primary"
                >
                  {t('peek.hunkSwitchStaged')}
                </button>
              </>
            ) : null}
          </div>
        </div>
      ) : null}

      <div className="relative min-h-0 flex-1 overflow-hidden">
        {loading ? (
          <div className="flex h-full items-center justify-center text-[12px] text-muted">
            {t('peek.loading')}
          </div>
        ) : error ? (
          <div className="flex h-full items-center justify-center px-6 text-center text-[12px] text-status-deleted">
            {error}
          </div>
        ) : isBinary ? (
          <div className="flex h-full items-center justify-center p-6">
            <div className="flex max-w-md flex-col items-center gap-3 rounded-skin-md border border-subtle bg-sidebar/40 px-6 py-5 text-center">
              <div className="flex h-10 w-10 items-center justify-center rounded-skin-md bg-active/50">
                <FileTypeIcon fileName={basenameOfPath(relPath)} size={16} />
              </div>
              <div className="max-w-full truncate font-mono text-[12px] font-medium text-primary">
                {basenameOfPath(relPath)}
              </div>
              <div className="flex items-center gap-2 font-mono text-[10.5px] text-muted">
                <span>{langLabel}</span>
                {fileData?.byteSize ? <span>{formatByteLabel(fileData.byteSize)}</span> : null}
              </div>
              <div className="text-[11.5px] text-secondary">{t('peek.binaryFallbackHint')}</div>
              {!isRemoteSftp ? (
                <div className="flex items-center gap-1.5 pt-1">
                  <button
                    type="button"
                    onClick={() =>
                      void fsOpenInOs(projectRoot, relPath).catch((err: unknown) =>
                        showToast(formatAppError(normalizeIpcError(err), t), 'error'),
                      )
                    }
                    className="glass-pill inline-flex h-[24px] cursor-pointer items-center gap-1 rounded-skin-sm px-2.5 text-[11px] font-medium text-secondary hover:border-strong hover:text-primary"
                  >
                    <span>{t('peek.openInOsBtn')}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      void fsRevealInOs(projectRoot, relPath).catch((err: unknown) =>
                        showToast(formatAppError(normalizeIpcError(err), t), 'error'),
                      )
                    }
                    className="glass-pill inline-flex h-[24px] cursor-pointer items-center gap-1 rounded-skin-sm px-2.5 text-[11px] font-medium text-secondary hover:border-strong hover:text-primary"
                  >
                    <SkinIcon name="reveal-os" size={14} packId={packId} />
                    <span>{t('peek.revealInOsBtn')}</span>
                  </button>
                </div>
              ) : null}
            </div>
          </div>
        ) : (
          <Suspense
            fallback={
              <div className="flex h-full items-center justify-center text-[12px] text-muted">
                {t('peek.loading')}
              </div>
            }
          >
            <div
              key={`${viewMode}:${markdownSplit ? 'split' : 'single'}`}
              className="panel-content-enter h-full w-full overflow-hidden"
            >
              {viewMode === 'diff' && diffData ? (
                <LazyCodeMirrorDiffView
                  relPath={relPath}
                  originalContent={diffData.originalContent}
                  modifiedContent={diffData.modifiedContent}
                  diffLayout={diffLayout}
                  focusEndLine={useHunkLine ? null : targetEndLine}
                  focusLine={useHunkLine ? hunkState.focusLine : targetLine}
                  focusNonce={hunkState.focusNonce + jumpNonce}
                  onSelectionChange={onSelectionChange}
                />
              ) : isRichPreview && previewKind === 'markdown' ? (
                markdownSplit ? (
                  <div className="grid h-full min-h-0 grid-cols-2 divide-x divide-subtle overflow-hidden">
                    <LazyCodeMirrorEditor
                      restoreActiveSelection={restoreActiveSelection}
                      projectRoot={projectRoot}
                      relPath={relPath}
                      content={draftContent}
                      readOnly={readOnly}
                      wordWrap={wordWrap}
                      vimMode={vimMode}
                      lspEnabled={lspEnabled}
                      targetLine={targetLine}
                      targetEndLine={targetEndLine}
                      jumpNonce={jumpNonce}
                      onChange={onDraftChange}
                      onSave={onSave}
                      onToggleWordWrap={onToggleWordWrap}
                      onSelectionChange={onSelectionChange}
                      onCursorChange={(info) => setCursorState({ relPath, info })}
                      onGoToDefinition={(targetPath, line) =>
                        onOpenRelPath?.(targetPath, { mode: 'code', line })
                      }
                      onLspStatusChange={setLspStatus}
                    />
                    <MarkdownPreview
                      relPath={relPath}
                      content={debouncedMd}
                      onOpenRelPath={(targetPath) =>
                        onOpenRelPath?.(targetPath, { mode: 'preview' })
                      }
                    />
                  </div>
                ) : (
                  <MarkdownPreview
                    relPath={relPath}
                    content={draftContent}
                    onOpenRelPath={(targetPath) => onOpenRelPath?.(targetPath, { mode: 'preview' })}
                  />
                )
              ) : isRichPreview && (previewKind === 'image' || previewKind === 'svg') ? (
                <ImagePreview
                  projectRoot={projectRoot}
                  relPath={relPath}
                  kind={previewKind}
                  isRemoteSftp={isRemoteSftp}
                  svgContent={draftContent}
                  svgByteSize={fileData?.byteSize}
                />
              ) : isRichPreview && (previewKind === 'video' || previewKind === 'audio') ? (
                <MediaPreview
                  projectRoot={projectRoot}
                  relPath={relPath}
                  kind={previewKind}
                  isRemoteSftp={isRemoteSftp}
                />
              ) : isRichPreview && (previewKind === 'csv' || previewKind === 'json') ? (
                <StructuredPreview kind={previewKind} relPath={relPath} content={draftContent} />
              ) : (
                <LazyCodeMirrorEditor
                  restoreActiveSelection={restoreActiveSelection}
                  projectRoot={projectRoot}
                  relPath={relPath}
                  content={draftContent}
                  readOnly={readOnly}
                  wordWrap={wordWrap}
                  vimMode={vimMode}
                  lspEnabled={lspEnabled}
                  targetLine={targetLine}
                  targetEndLine={targetEndLine}
                  jumpNonce={jumpNonce}
                  onChange={onDraftChange}
                  onSave={onSave}
                  onToggleWordWrap={onToggleWordWrap}
                  onSelectionChange={onSelectionChange}
                  onCursorChange={(info) => setCursorState({ relPath, info })}
                  onGoToDefinition={(targetPath, line) =>
                    onOpenRelPath?.(targetPath, { mode: 'code', line })
                  }
                  onLspStatusChange={setLspStatus}
                />
              )}
            </div>
          </Suspense>
        )}

        {activeSelection && !loading && !error && !isBinary && !isRichPreview ? (
          <SelectionFeedCapsule
            selection={activeSelection}
            panes={panes}
            onSendLineRef={onSendLineRef}
            onSendSnippet={onSendSnippet}
          />
        ) : null}
      </div>

      {viewMode === 'code' && !loading && !error && !isBinary ? (
        <div className="flex h-[24px] shrink-0 items-center justify-between gap-2 border-t border-subtle bg-sidebar/55 px-3 text-[10.5px] text-muted select-none">
          <div className="flex items-center gap-3 font-mono tabular-nums-strict">
            <span>
              {t('peek.statusCursor', { line: cursorInfo.line, col: cursorInfo.col })}
              {cursorInfo.selectionChars > 0
                ? ` (${t('peek.statusSelection', { count: cursorInfo.selectionChars })})`
                : ''}
            </span>
            <span>{langLabel}</span>
            {vimMode ? (
              <span className="rounded-[3px] bg-active/70 px-1 font-semibold text-accent-alt">
                {t('peek.statusVim')}
              </span>
            ) : null}
            {lspStatus.state === 'ready' ? (
              <span className="text-accent-alt">
                {t('peek.statusLspReady', { lang: lspStatus.languageLabel })}
              </span>
            ) : lspStatus.state === 'starting' ? (
              <span>{t('peek.statusLspStarting')}</span>
            ) : lspEnabled && !readOnly ? (
              <span>{t('peek.statusLspOff')}</span>
            ) : null}
          </div>
          <div className="flex items-center gap-2.5">
            <span className="font-mono">
              {indent.kind === 'tab'
                ? t('peek.statusIndentTabs', { size: indent.size })
                : t('peek.statusIndentSpaces', { size: indent.size })}
            </span>
            <span className="font-mono">{fileData?.encoding?.toUpperCase() || 'UTF-8'}</span>
            <button
              type="button"
              onClick={onToggleWordWrap}
              data-tooltip={t('shortcuts.peekToggleWordWrap')}
              data-tooltip-keys={encodeTooltipKeys(getShortcutKeycaps('peek.toggleWordWrap'))}
              className={[
                'cursor-pointer rounded-[4px] px-1.5 py-0.5 transition-colors',
                wordWrap ? 'bg-active text-accent-alt' : 'hover:bg-hover hover:text-primary',
              ].join(' ')}
            >
              {t('peek.statusWrap')}
            </button>
            {!readOnly ? (
              <button
                type="button"
                disabled={formatting}
                onClick={onFormatFile}
                className="cursor-pointer rounded-[4px] px-1.5 py-0.5 text-secondary transition-colors hover:bg-hover hover:text-primary disabled:opacity-50"
              >
                {formatting ? t('peek.formatting') : t('peek.formatButton')}
              </button>
            ) : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}
