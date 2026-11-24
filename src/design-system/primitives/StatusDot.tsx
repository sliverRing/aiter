import type { PaneStatus } from '@/core/contracts/generated';

const STATUS_CLASS: Record<PaneStatus, string> = {
  running: 'bg-status-running animate-pulse',
  waiting: 'bg-status-waiting animate-pulse',
  attention: 'bg-status-waiting status-attention-ring',
  idle: 'bg-muted',
  exited: 'bg-status-deleted',
};

export interface StatusDotProps {
  status: PaneStatus;
  label?: string | undefined;
}

export function StatusDot({ status, label }: StatusDotProps) {
  return (
    <span
      role="status"
      aria-label={label ?? status}
      title={label ?? status}
      className={['skin-status-dot inline-block h-1.5 w-1.5 shrink-0', STATUS_CLASS[status]].join(
        ' ',
      )}
    />
  );
}
