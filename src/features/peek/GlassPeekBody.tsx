import { Suspense, lazy } from 'react';

import type { FileReadResult, GitDiffResult, PeekViewMode } from '@/core/contracts/generated';
import { useI18n } from '@/core/i18n';
import { type FeedTargetPane, SelectionFeedCapsule } from './SelectionFeedCapsule';
import type { PeekDiffLayout, PeekSelection } from './store';

const LazyCodeMirrorEditor = lazy(() => import('./CodeMirrorEditor'));
const LazyCodeMirrorDiffView = lazy(() => import('./CodeMirrorDiffView'));

export interface GlassPeekBodyProps {
  relPath: string;
  viewMode: PeekViewMode;
  diffLayout: PeekDiffLayout;
  loading: boolean;
  error: string | null;
  fileData: FileReadResult | null;
  diffData: GitDiffResult | null;
  draftContent: string;
  targetLine: number | null;
  jumpNonce: number;
  diskChangedWhileDirty: boolean;
  activeSelection: PeekSelection | null;
  panes: FeedTargetPane[];
  onDraftChange: (next: string) => void;
  onSave: () => void;
  onReloadFromDisk: () => void;
  onDismissConflict: () => void;
  onSelectionChange: (selection: PeekSelection | null) => void;
  onSendLineRef: (target: 'active' | 'all' | string) => void;
  onSendSnippet: (target: 'active' | 'all' | string) => void;
}

export function GlassPeekBody({
  relPath,
  viewMode,
  diffLayout,
  loading,
  error,
  fileData,
  diffData,
  draftContent,
  targetLine,
  jumpNonce,
  diskChangedWhileDirty,
  activeSelection,
  panes,
  onDraftChange,
  onSave,
  onReloadFromDisk,
  onDismissConflict,
  onSelectionChange,
  onSendLineRef,
  onSendSnippet,
}: GlassPeekBodyProps) {
  const { t } = useI18n();
  const isBinary = viewMode === 'diff' ? Boolean(diffData?.isBinary) : Boolean(fileData?.isBinary);
  const readOnly = Boolean(fileData?.truncated) || isBinary;

  return (
    <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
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

      {viewMode === 'code' && fileData?.truncated ? (
        <div className="shrink-0 border-b border-subtle bg-surface/65 px-3 py-1 text-[11px] text-status-waiting">
          {t('peek.truncatedNotice')}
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
          <div className="flex h-full items-center justify-center px-6 text-center text-[12px] text-muted">
            {t('peek.binaryUnsupported')}
          </div>
        ) : (
          <Suspense
            fallback={
              <div className="flex h-full items-center justify-center text-[12px] text-muted">
                {t('peek.loading')}
              </div>
            }
          >
            {viewMode === 'diff' && diffData ? (
              <LazyCodeMirrorDiffView
                relPath={relPath}
                originalContent={diffData.originalContent}
                modifiedContent={diffData.modifiedContent}
                diffLayout={diffLayout}
                onSelectionChange={onSelectionChange}
              />
            ) : (
              <LazyCodeMirrorEditor
                relPath={relPath}
                content={draftContent}
                readOnly={readOnly}
                targetLine={targetLine}
                jumpNonce={jumpNonce}
                onChange={onDraftChange}
                onSave={onSave}
                onSelectionChange={onSelectionChange}
              />
            )}
          </Suspense>
        )}

        {activeSelection && !loading && !error && !isBinary ? (
          <SelectionFeedCapsule
            selection={activeSelection}
            panes={panes}
            onSendLineRef={onSendLineRef}
            onSendSnippet={onSendSnippet}
          />
        ) : null}
      </div>
    </div>
  );
}
