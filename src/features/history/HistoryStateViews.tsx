import type { SkinDefinition } from '@/core/contracts/generated';
import { useI18n } from '@/core/i18n';
import { type SemanticIconId, SkinIcon } from '@/design-system/icons';

type PackId = SkinDefinition['icons']['packId'];

export function HistoryListSkeleton({ rows = 5 }: { rows?: number | undefined }) {
  return (
    <div className="space-y-1.5" aria-busy="true" aria-live="polite">
      {Array.from({ length: rows }).map((_, idx) => (
        <div
          // biome-ignore lint/suspicious/noArrayIndexKey: static skeleton rows
          key={idx}
          className="animate-pulse rounded-skin-sm border border-subtle bg-sidebar/45 px-3 py-2.5"
        >
          <div className="flex items-center gap-2">
            <div className="h-3.5 w-3.5 shrink-0 rounded-full bg-hover" />
            <div className="h-3 w-3/5 rounded bg-hover" />
          </div>
          <div className="mt-2 h-2.5 w-2/5 rounded bg-hover/70" />
          <div className="mt-1.5 h-2 w-4/5 rounded bg-hover/50" />
        </div>
      ))}
    </div>
  );
}

export function SessionDetailSkeleton() {
  return (
    <div className="space-y-2.5 p-3" aria-busy="true" aria-live="polite">
      {[0, 1, 2].map((idx) => (
        <div
          key={idx}
          className="animate-pulse rounded-skin-sm border border-subtle bg-sidebar/45 px-3 py-2.5"
        >
          <div className="h-2.5 w-16 rounded bg-hover" />
          <div className="mt-2 h-3 w-11/12 rounded bg-hover/80" />
          <div className="mt-1.5 h-3 w-3/4 rounded bg-hover/60" />
        </div>
      ))}
    </div>
  );
}

export interface HistoryErrorStateProps {
  packId: PackId;
  message: string;
  onRetry: () => void;
}

export function HistoryErrorState({ packId, message, onRetry }: HistoryErrorStateProps) {
  const { t } = useI18n();
  return (
    <div className="my-auto flex flex-col items-center justify-center gap-2.5 px-6 py-10 text-center">
      <div className="flex h-9 w-9 items-center justify-center rounded-skin-md bg-active text-status-deleted">
        <SkinIcon name="bell-notice" size={18} packId={packId} />
      </div>
      <p className="max-w-[320px] text-[12px] text-secondary">{message}</p>
      <button
        type="button"
        onClick={onRetry}
        className="skin-btn-secondary inline-flex cursor-pointer items-center gap-1.5 px-3 py-1.5 text-[11px] font-medium"
      >
        <SkinIcon name="resume-session" size={14} packId={packId} />
        <span>{t('history.retryBtn')}</span>
      </button>
    </div>
  );
}

export interface HistoryEmptyStateProps {
  packId: PackId;
  icon: SemanticIconId;
  title: string;
  subtitle?: string | undefined;
}

export function HistoryEmptyState({ packId, icon, title, subtitle }: HistoryEmptyStateProps) {
  return (
    <div className="my-auto flex flex-col items-center justify-center gap-2 px-6 py-10 text-center">
      <div className="flex h-9 w-9 items-center justify-center rounded-skin-md bg-hover/75 text-muted">
        <SkinIcon name={icon} size={18} packId={packId} />
      </div>
      <p className="text-[12px] font-medium text-secondary">{title}</p>
      {subtitle ? <p className="max-w-[300px] text-[11px] text-muted">{subtitle}</p> : null}
    </div>
  );
}
