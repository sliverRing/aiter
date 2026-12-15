import { useState } from 'react';
import { useShallow } from 'zustand/react/shallow';

import type { OmniReviewLineComment } from '@/core/contracts/generated';
import { useI18n } from '@/core/i18n';
import { SkinIcon } from '@/design-system/icons';
import { useSkinStore } from '@/skins';
import { type TimedReviewPrompt, useOmniStore } from './store';
import { countdownToneClass, useCountdownSeconds } from './useCountdownSeconds';

export interface GlassReviewBarProps {
  activeDocument?:
    | {
        baseRef?: string | null;
        viewMode: string;
        projectRoot?: string | null | undefined;
        loading: boolean;
        error: string | null;
        diffData: { isBinary: boolean } | null;
        commitHash: string | null;
        isDirty: boolean;
      }
    | null
    | undefined;
  activeRelPath: string | null;
  onSelectFile?:
    | ((
        path: string,
        diffMode: boolean,
        worktreeRoot?: string | null,
        baseRef?: string | null,
      ) => void)
    | undefined;
}

function matchesReviewPath(activeRelPath: string | null, candidate: string): boolean {
  if (!activeRelPath) return false;
  return candidate === activeRelPath || candidate.endsWith(`/${activeRelPath}`);
}

export function GlassReviewBar({
  activeRelPath,
  activeDocument,
  onSelectFile,
}: GlassReviewBarProps) {
  const { t } = useI18n();
  const packId = useSkinStore((s) => s.activeSkin.icons.packId);
  const { pendingReviews, removeReview, submitReview } = useOmniStore(
    useShallow((s) => ({
      pendingReviews: s.pendingReviews,
      removeReview: s.removeReview,
      submitReview: s.submitReview,
    })),
  );

  const matched =
    pendingReviews.find(
      (r) =>
        matchesReviewPath(activeRelPath, r.path) ||
        r.paths.some((p) => matchesReviewPath(activeRelPath, p)),
    ) ??
    pendingReviews[0] ??
    null;

  if (!matched) {
    return null;
  }

  return (
    <ActiveReviewCard
      key={matched.requestId}
      prompt={matched}
      documentReady={Boolean(
        activeDocument &&
          !activeDocument.loading &&
          !activeDocument.error &&
          (!matched.worktreeRoot || matched.worktreeRoot === activeDocument.projectRoot) &&
          (matched.diffMode
            ? activeDocument.viewMode === 'diff' &&
              !activeDocument.commitHash &&
              activeDocument.diffData &&
              !activeDocument.diffData.isBinary &&
              (activeDocument.baseRef ?? null) === (matched.baseRef ?? null)
            : activeDocument.viewMode === 'code' && !activeDocument.isDirty),
      )}
      activeRelPath={activeRelPath}
      queuedCount={pendingReviews.length - 1}
      packId={packId}
      t={t}
      onSelectFile={onSelectFile}
      onExpire={() => removeReview(matched.requestId)}
      onSubmit={(approved, summaryComment, lineComments) =>
        void submitReview({
          requestId: matched.requestId,
          approved,
          summaryComment: summaryComment.trim() || null,
          lineComments,
        })
      }
    />
  );
}

interface ActiveReviewCardProps {
  documentReady: boolean;
  prompt: TimedReviewPrompt;
  activeRelPath: string | null;
  queuedCount: number;
  packId: ReturnType<typeof useSkinStore.getState>['activeSkin']['icons']['packId'];
  t: ReturnType<typeof useI18n>['t'];
  onSelectFile?:
    | ((
        path: string,
        diffMode: boolean,
        worktreeRoot?: string | null,
        baseRef?: string | null,
      ) => void)
    | undefined;
  onExpire: () => void;
  onSubmit: (
    approved: boolean,
    summaryComment: string,
    lineComments: OmniReviewLineComment[],
  ) => void;
}

function fileBasename(relPath: string): string {
  const idx = relPath.lastIndexOf('/');
  return idx >= 0 ? relPath.slice(idx + 1) : relPath;
}

function ActiveReviewCard({
  documentReady,
  prompt,
  activeRelPath,
  queuedCount,
  packId,
  t,
  onSelectFile,
  onExpire,
  onSubmit,
}: ActiveReviewCardProps) {
  const {
    summaryComment = '',
    lineComments = [],
    selectedFile = prompt.paths[0] ?? prompt.path,
    lineInput = '',
    sideInput = 'new',
    lineCommentInput = '',
    showLineForm = false,
  } = prompt.draft ?? {};
  const edit = (patch: NonNullable<TimedReviewPrompt['draft']>) =>
    useOmniStore.getState().editReview(prompt.requestId, patch);
  const [minimized, setMinimized] = useState(false);
  const remainingSec = useCountdownSeconds(prompt.receivedAtMs, prompt.timeoutMs, onExpire);

  const reviewFiles = prompt.paths.length > 0 ? prompt.paths : [prompt.path];
  const matchedActiveFile = reviewFiles.find((file) => matchesReviewPath(activeRelPath, file));
  const currentFile = matchedActiveFile ?? selectedFile ?? reviewFiles[0] ?? prompt.path;
  const isMultiFile = reviewFiles.length > 1;

  const canReview = documentReady && Boolean(matchedActiveFile);
  const addLineComment = () => {
    if (!canReview) return;
    const parsedLine = Number.parseInt(lineInput.trim(), 10);
    const trimmed = lineCommentInput.trim();
    if (!Number.isFinite(parsedLine) || parsedLine <= 0 || !trimmed) return;
    edit({
      lineComments: [
        ...lineComments,
        { filePath: currentFile, line: parsedLine, side: sideInput, comment: trimmed },
      ],
      lineInput: '',
      lineCommentInput: '',
    });
  };

  if (minimized) {
    return (
      <div className="pointer-events-none absolute inset-3 z-20 flex items-end justify-center">
        <div
          data-omni-review={prompt.requestId}
          data-minimized="true"
          onMouseDown={(e) => e.stopPropagation()}
          onClick={(e) => e.stopPropagation()}
          onKeyDown={(e) => e.stopPropagation()}
          className="pointer-events-auto glass-surface omni-floating-card flex max-w-[560px] items-center gap-2 rounded-skin-lg px-3 py-2 text-[11.5px]"
        >
          <span className="inline-flex shrink-0 items-center gap-1 rounded-skin-sm border border-accent/25 bg-accent/12 px-1.5 py-0.5 text-[10.5px] font-medium text-accent-alt">
            <SkinIcon name="view-diff" size={14} packId={packId} />
            <span>{t('omni.reviewBadge')}</span>
          </span>
          <span
            data-tooltip={currentFile}
            className="min-w-0 max-w-[200px] truncate font-mono text-[11px] font-medium text-primary"
          >
            {fileBasename(currentFile)}
          </span>
          {lineComments.length > 0 ? (
            <span className="shrink-0 rounded-full bg-accent/15 px-1.5 py-0.5 font-mono text-[10px] text-accent-alt tabular-nums-strict">
              {lineComments.length}
            </span>
          ) : null}
          <span
            className={[
              'inline-flex shrink-0 items-center rounded-skin-sm border px-1.5 py-0.5 font-mono text-[10.5px] leading-none tabular-nums-strict transition-colors',
              countdownToneClass(remainingSec),
            ].join(' ')}
          >
            {remainingSec}s
          </span>
          <button
            type="button"
            onClick={() => setMinimized(false)}
            className="skin-btn-secondary inline-flex h-[24px] shrink-0 cursor-pointer items-center gap-1 px-2 text-[11px]"
          >
            <SkinIcon name="chevron-right" size={14} packId={packId} />
            <span>{t('omni.reviewExpand')}</span>
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="pointer-events-none absolute inset-3 z-20 flex items-end justify-center">
      <div
        data-omni-review={prompt.requestId}
        onMouseDown={(e) => e.stopPropagation()}
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (!e.nativeEvent.isComposing && e.keyCode !== 229 && e.key === 'Escape') {
            e.preventDefault();
            setMinimized(true);
          }
        }}
        className="pointer-events-auto glass-surface omni-floating-card max-h-full w-full max-w-[560px] overflow-y-auto rounded-skin-lg p-4 text-[12px]"
      >
        <div className="flex items-start justify-between gap-3">
          <div className="flex min-w-0 flex-wrap items-center gap-1.5">
            <span className="inline-flex shrink-0 items-center gap-1 rounded-skin-sm border border-accent/25 bg-accent/12 px-1.5 py-0.5 text-[10.5px] font-medium text-accent-alt">
              <SkinIcon name="view-diff" size={14} packId={packId} />
              <span>{t('omni.reviewBadge')}</span>
            </span>
            <span
              data-tooltip={currentFile}
              className="max-w-full truncate font-mono text-[11.5px] font-medium text-primary"
            >
              {currentFile}
            </span>
            {isMultiFile ? (
              <span className="shrink-0 rounded-skin-sm border border-accent/30 bg-accent/10 px-1.5 py-0.5 text-[10px] font-medium text-accent-alt tabular-nums-strict">
                {t('omni.reviewFilesCount', { count: reviewFiles.length })}
              </span>
            ) : null}
            {prompt.scopeLabel ? (
              <span className="shrink-0 rounded-skin-sm border border-subtle px-1.5 py-0.5 font-mono text-[10px] leading-none text-muted">
                {prompt.scopeLabel}
              </span>
            ) : null}
            {prompt.baseRef ? (
              <span className="shrink-0 rounded-skin-sm border border-subtle px-1.5 py-0.5 font-mono text-[10px] leading-none text-muted">
                {prompt.baseRef}
              </span>
            ) : null}
            {queuedCount > 0 ? (
              <span className="shrink-0 rounded-skin-sm border border-subtle px-1.5 py-0.5 font-mono text-[10px] leading-none text-muted tabular-nums-strict">
                {`+${queuedCount}`}
              </span>
            ) : null}
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            <span
              className={[
                'inline-flex shrink-0 items-center rounded-skin-sm border px-1.5 py-0.5 font-mono text-[10.5px] leading-none tabular-nums-strict transition-colors',
                countdownToneClass(remainingSec),
              ].join(' ')}
            >
              {remainingSec}s
            </span>
            <button
              type="button"
              aria-label={t('omni.reviewMinimize')}
              data-tooltip={t('omni.reviewMinimize')}
              onClick={() => setMinimized(true)}
              className="cursor-pointer rounded-skin-sm p-1 text-muted transition-colors hover:bg-hover hover:text-primary"
            >
              <SkinIcon name="chevron-down" size={14} packId={packId} />
            </button>
          </div>
        </div>

        {isMultiFile || !canReview ? (
          <div className="mt-2.5 flex items-center gap-1 overflow-x-auto pb-1">
            {reviewFiles.map((file) => {
              const active = file === currentFile;
              const commentCount = lineComments.filter((c) => c.filePath === file).length;
              return (
                <button
                  key={file}
                  type="button"
                  data-tooltip={file}
                  data-review-file={file}
                  onClick={() => {
                    edit({ selectedFile: file });
                    onSelectFile?.(file, prompt.diffMode, prompt.worktreeRoot, prompt.baseRef);
                  }}
                  className={[
                    'inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-skin-sm border px-2 py-1 font-mono text-[10.5px] transition-colors',
                    active
                      ? 'border-accent/45 bg-active text-primary'
                      : 'border-subtle/75 bg-surface/45 text-secondary hover:border-strong hover:text-primary',
                  ].join(' ')}
                >
                  <span className="max-w-[160px] truncate">{fileBasename(file)}</span>
                  {commentCount > 0 ? (
                    <span className="rounded-full bg-accent/20 px-1 font-mono text-[9.5px] text-accent-alt tabular-nums-strict">
                      {commentCount}
                    </span>
                  ) : null}
                </button>
              );
            })}
          </div>
        ) : null}

        {prompt.summary ? (
          <p className="mt-2 whitespace-pre-wrap text-[12px] leading-[1.55] text-secondary">
            {prompt.summary}
          </p>
        ) : null}

        {lineComments.length > 0 ? (
          <div className="mt-2.5 flex flex-col gap-1.5">
            {lineComments.map((item, idx) => (
              <div
                key={`${item.filePath ?? ''}-${item.side}-${item.line}-${idx}`}
                className="flex items-start justify-between gap-2 rounded-skin-sm border border-subtle/75 bg-surface/65 px-2.5 py-1.5 text-[11px] text-secondary"
              >
                <span className="mt-0.5 shrink-0 font-mono text-[10.5px] text-accent-alt tabular-nums-strict">
                  {isMultiFile && item.filePath ? `${fileBasename(item.filePath)}:` : ''}L
                  {item.line} (
                  {t(item.side === 'new' ? 'omni.reviewSideNew' : 'omni.reviewSideOld')})
                </span>
                <span className="min-w-0 flex-1 break-words leading-snug text-primary">
                  {item.comment}
                </span>
                <button
                  type="button"
                  aria-label={t('omni.cancel')}
                  onClick={() => edit({ lineComments: lineComments.filter((_, i) => i !== idx) })}
                  className="shrink-0 cursor-pointer rounded-skin-sm p-0.5 text-muted transition-colors hover:bg-hover hover:text-status-deleted"
                >
                  <SkinIcon name="close" size={14} packId={packId} />
                </button>
              </div>
            ))}
          </div>
        ) : null}

        {showLineForm ? (
          <div className="mt-2.5 rounded-skin-md border border-subtle/75 bg-surface/55 p-2.5">
            <div className="flex flex-wrap items-center gap-1.5">
              <input
                type="number"
                min={1}
                value={lineInput}
                onChange={(e) => edit({ lineInput: e.target.value })}
                placeholder={t('omni.reviewLinePlaceholder')}
                className="skin-input h-[28px] w-[68px] px-2 font-mono text-[11px] text-primary placeholder:text-muted focus:outline-none"
              />
              <button
                type="button"
                onClick={() => edit({ sideInput: sideInput === 'new' ? 'old' : 'new' })}
                className="skin-btn-secondary inline-flex h-[28px] cursor-pointer items-center px-2 font-mono text-[10.5px]"
              >
                {t(sideInput === 'new' ? 'omni.reviewSideNew' : 'omni.reviewSideOld')}
              </button>
              <input
                type="text"
                value={lineCommentInput}
                onChange={(e) => edit({ lineCommentInput: e.target.value })}
                onKeyDown={(e) => {
                  if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                  if (e.key === 'Enter') addLineComment();
                }}
                placeholder={t('omni.reviewLineCommentPlaceholder')}
                className="skin-input h-[28px] min-w-[140px] flex-1 px-2.5 text-[11px] text-primary placeholder:text-muted focus:outline-none"
              />
              <button
                type="button"
                onClick={addLineComment}
                className="skin-btn-secondary inline-flex h-[28px] cursor-pointer items-center gap-1 px-2.5 text-[11px]"
              >
                <SkinIcon name="plus" size={14} packId={packId} />
                <span>{t('omni.reviewAddBtn')}</span>
              </button>
            </div>
          </div>
        ) : null}

        <div className="mt-3 flex flex-col gap-2.5 border-t border-subtle/60 pt-3">
          <input
            type="text"
            value={summaryComment}
            onChange={(e) => edit({ summaryComment: e.target.value })}
            placeholder={t('omni.reviewCommentPlaceholder')}
            className="skin-input h-[30px] w-full px-2.5 text-[11.5px] text-primary placeholder:text-muted focus:outline-none"
          />
          <div className="flex flex-wrap items-center justify-between gap-2">
            <button
              type="button"
              onClick={() => edit({ showLineForm: !showLineForm })}
              className={[
                'inline-flex h-[28px] cursor-pointer items-center gap-1 rounded-skin-sm border px-2.5 text-[11px] transition-colors',
                showLineForm
                  ? 'border-accent/45 bg-accent/12 text-accent-alt'
                  : 'skin-btn-secondary border-transparent',
              ].join(' ')}
            >
              <SkinIcon name="plus" size={14} packId={packId} />
              <span>
                {lineComments.length > 0
                  ? `${t('omni.reviewAddLineComment')} (${lineComments.length})`
                  : t('omni.reviewAddLineComment')}
              </span>
            </button>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                disabled={prompt.submitting}
                onClick={() => onSubmit(false, summaryComment, lineComments)}
                className="skin-btn-danger inline-flex h-[28px] cursor-pointer items-center px-3 text-[11.5px] font-medium"
              >
                {t('omni.reviewRequestChanges')}
              </button>
              <button
                type="button"
                disabled={prompt.submitting || !canReview}
                onClick={() => onSubmit(true, summaryComment, lineComments)}
                className="skin-btn-primary inline-flex h-[28px] cursor-pointer items-center px-3.5 text-[11.5px] font-medium"
              >
                {t('omni.reviewApprove')}
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
