import { useEffect, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';

import type { OmniReviewLineComment } from '@/core/contracts/generated';
import { useI18n } from '@/core/i18n';
import { SkinIcon } from '@/design-system/icons';
import { useSkinStore } from '@/skins';
import { type TimedReviewPrompt, useOmniStore } from './store';

export interface GlassReviewBarProps {
  activeRelPath: string | null;
}

export function GlassReviewBar({ activeRelPath }: GlassReviewBarProps) {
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
      (r) => activeRelPath && (r.path === activeRelPath || r.path.endsWith(`/${activeRelPath}`)),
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
      packId={packId}
      t={t}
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
  prompt: TimedReviewPrompt;
  packId: ReturnType<typeof useSkinStore.getState>['activeSkin']['icons']['packId'];
  t: ReturnType<typeof useI18n>['t'];
  onExpire: () => void;
  onSubmit: (
    approved: boolean,
    summaryComment: string,
    lineComments: OmniReviewLineComment[],
  ) => void;
}

function ActiveReviewCard({ prompt, packId, t, onExpire, onSubmit }: ActiveReviewCardProps) {
  const [summaryComment, setSummaryComment] = useState('');
  const [showLineForm, setShowLineForm] = useState(false);
  const [lineInput, setLineInput] = useState('');
  const [sideInput, setSideInput] = useState<'new' | 'old'>('new');
  const [lineCommentInput, setLineCommentInput] = useState('');
  const [lineComments, setLineComments] = useState<OmniReviewLineComment[]>([]);
  const [remainingSec, setRemainingSec] = useState(() =>
    Math.max(0, Math.ceil((prompt.receivedAtMs + prompt.timeoutMs - Date.now()) / 1000)),
  );

  useEffect(() => {
    const compute = () =>
      Math.max(0, Math.ceil((prompt.receivedAtMs + prompt.timeoutMs - Date.now()) / 1000));
    const initial = compute();
    setRemainingSec(initial);
    if (initial <= 0) {
      onExpire();
      return undefined;
    }
    const timer = setInterval(() => {
      const next = compute();
      setRemainingSec(next);
      if (next <= 0) {
        clearInterval(timer);
        onExpire();
      }
    }, 1000);
    return () => clearInterval(timer);
  }, [prompt.receivedAtMs, prompt.timeoutMs, onExpire]);

  const addLineComment = () => {
    const parsedLine = Number.parseInt(lineInput.trim(), 10);
    const trimmed = lineCommentInput.trim();
    if (!Number.isFinite(parsedLine) || parsedLine <= 0 || !trimmed) return;
    setLineComments((prev) => [...prev, { line: parsedLine, side: sideInput, comment: trimmed }]);
    setLineInput('');
    setLineCommentInput('');
  };

  return (
    <div className="pointer-events-none absolute inset-x-3 bottom-3 z-20 flex justify-center">
      <div
        data-omni-review={prompt.requestId}
        onMouseDown={(e) => e.stopPropagation()}
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => e.stopPropagation()}
        className="pointer-events-auto glass-surface w-full max-w-[560px] rounded-skin-lg p-3 text-[11.5px]"
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-1.5">
            <span className="inline-flex shrink-0 items-center gap-1 rounded-skin-sm bg-accent/12 px-1.5 py-0.5 text-[10.5px] font-medium text-accent-alt">
              <SkinIcon name="view-diff" size={14} packId={packId} />
              <span>{t('omni.reviewBadge')}</span>
            </span>
            <span className="truncate font-mono text-[11px] font-medium text-primary">
              {prompt.path}
            </span>
            {prompt.baseRef ? (
              <span className="shrink-0 rounded-skin-sm border border-subtle px-1.5 py-0.25 font-mono text-[10px] text-muted">
                {prompt.baseRef}
              </span>
            ) : null}
          </div>
          <span className="shrink-0 font-mono text-[10.5px] text-muted tabular-nums-strict">
            {remainingSec}s
          </span>
        </div>

        {prompt.summary ? (
          <p className="mt-1.5 whitespace-pre-wrap text-[11.5px] leading-relaxed text-secondary">
            {prompt.summary}
          </p>
        ) : null}

        {lineComments.length > 0 ? (
          <div className="mt-2 flex flex-wrap gap-1">
            {lineComments.map((item, idx) => (
              <span
                key={`${item.side}-${item.line}-${idx}`}
                className="inline-flex items-center gap-1 rounded-skin-sm border border-subtle bg-elevated/70 px-1.5 py-0.5 text-[10.5px] text-secondary"
              >
                <span className="font-mono text-accent-alt">
                  L{item.line} ({item.side})
                </span>
                <span className="max-w-[180px] truncate">{item.comment}</span>
                <button
                  type="button"
                  aria-label={t('omni.cancel')}
                  onClick={() => setLineComments((prev) => prev.filter((_, i) => i !== idx))}
                  className="cursor-pointer text-muted hover:text-status-deleted"
                >
                  <SkinIcon name="close" size={14} packId={packId} />
                </button>
              </span>
            ))}
          </div>
        ) : null}

        {showLineForm ? (
          <div className="mt-2 flex flex-wrap items-center gap-1.5">
            <input
              type="number"
              min={1}
              value={lineInput}
              onChange={(e) => setLineInput(e.target.value)}
              placeholder={t('omni.reviewLinePlaceholder')}
              className="skin-input w-[64px] px-2 py-1 font-mono text-[11px] text-primary placeholder:text-muted focus:outline-none"
            />
            <button
              type="button"
              onClick={() => setSideInput((prev) => (prev === 'new' ? 'old' : 'new'))}
              className="skin-btn-secondary cursor-pointer px-2 py-1 font-mono text-[10.5px]"
            >
              {t(sideInput === 'new' ? 'omni.reviewSideNew' : 'omni.reviewSideOld')}
            </button>
            <input
              type="text"
              value={lineCommentInput}
              onChange={(e) => setLineCommentInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') addLineComment();
              }}
              placeholder={t('omni.reviewLineCommentPlaceholder')}
              className="skin-input min-w-[120px] flex-1 px-2.5 py-1 text-[11px] text-primary placeholder:text-muted focus:outline-none"
            />
            <button
              type="button"
              onClick={addLineComment}
              className="skin-btn-secondary inline-flex cursor-pointer items-center gap-0.5 px-2 py-1 text-[11px]"
            >
              <SkinIcon name="plus" size={14} packId={packId} />
              <span>{t('omni.reviewAddBtn')}</span>
            </button>
          </div>
        ) : null}

        <div className="mt-2 flex flex-wrap items-center gap-1.5">
          <input
            type="text"
            value={summaryComment}
            onChange={(e) => setSummaryComment(e.target.value)}
            placeholder={t('omni.reviewCommentPlaceholder')}
            className="skin-input min-w-[140px] flex-1 px-2.5 py-1.5 text-[11.5px] text-primary placeholder:text-muted focus:outline-none"
          />
          <button
            type="button"
            onClick={() => setShowLineForm((v) => !v)}
            className="skin-btn-secondary inline-flex cursor-pointer items-center gap-1 px-2 py-1.5 text-[11px]"
          >
            <SkinIcon name="plus" size={14} packId={packId} />
            <span>{t('omni.reviewAddLineComment')}</span>
          </button>
          <button
            type="button"
            onClick={() => onSubmit(false, summaryComment, lineComments)}
            className="inline-flex cursor-pointer items-center rounded-skin-sm border border-status-deleted/40 bg-status-deleted/10 px-2.5 py-1.5 text-[11.5px] font-medium text-status-deleted transition-colors hover:bg-status-deleted/20"
          >
            {t('omni.reviewRequestChanges')}
          </button>
          <button
            type="button"
            onClick={() => onSubmit(true, summaryComment, lineComments)}
            className="skin-btn-primary inline-flex cursor-pointer items-center px-3 py-1.5 text-[11.5px] font-medium"
          >
            {t('omni.reviewApprove')}
          </button>
        </div>
      </div>
    </div>
  );
}
