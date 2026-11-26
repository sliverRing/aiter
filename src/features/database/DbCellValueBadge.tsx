import type { DbCellValue } from '@/core/contracts/generated';

export interface DbCellValueBadgeProps {
  cell: DbCellValue | undefined;
}

export function DbCellValueBadge({ cell }: DbCellValueBadgeProps) {
  if (!cell || cell.isNull) {
    return (
      <span className="rounded-[3px] bg-surface/80 px-1 text-[9.5px] italic text-muted">NULL</span>
    );
  }
  if (cell.text === '') {
    return (
      <span className="rounded-[3px] border border-subtle px-1 text-[9.5px] text-muted">empty</span>
    );
  }
  if (cell.cellType === 'bool') {
    const isTrue = cell.text?.toLowerCase() === 'true' || cell.text === '1';
    return (
      <span
        className={[
          'rounded-[3px] px-1 text-[9.5px] font-medium',
          isTrue ? 'bg-status-added/15 text-status-added' : 'bg-surface/80 text-secondary',
        ].join(' ')}
      >
        {cell.text}
      </span>
    );
  }
  if (cell.cellType === 'bytes') {
    return <span className="truncate font-mono text-[10.5px] text-muted">{cell.text}</span>;
  }
  if (cell.cellType === 'json') {
    return <span className="truncate font-mono text-accent-alt">{cell.text}</span>;
  }
  return <span className="truncate text-primary">{cell.text}</span>;
}
