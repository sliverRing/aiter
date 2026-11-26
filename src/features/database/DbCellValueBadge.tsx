import type { DbCellValue } from '@/core/contracts/generated';

export interface DbCellValueBadgeProps {
  cell: DbCellValue | undefined;
  dataType?: string | undefined;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ISO_TS_RE = /^\d{4}-\d{2}-\d{2}[T\s]\d{2}:\d{2}/;

export function DbCellValueBadge({ cell, dataType }: DbCellValueBadgeProps) {
  if (!cell || cell.isNull) {
    return (
      <span className="rounded-[3px] bg-hover/70 px-1.5 py-px font-mono text-[10px] italic text-muted/85 select-none">
        NULL
      </span>
    );
  }
  const text = cell.text ?? '';
  if (text === '') {
    return (
      <span className="rounded-[3px] border border-subtle px-1 py-px font-mono text-[9.5px] text-muted select-none">
        empty
      </span>
    );
  }
  if (cell.cellType === 'bool') {
    const isTrue = text.toLowerCase() === 'true' || text === '1' || text.toLowerCase() === 't';
    return (
      <span
        className={[
          'inline-flex items-center gap-1 rounded-full px-1.5 py-px font-mono text-[10px] font-medium',
          isTrue ? 'bg-status-added/15 text-status-added' : 'bg-surface/85 text-muted',
        ].join(' ')}
      >
        <span
          className={['h-1.5 w-1.5 rounded-full', isTrue ? 'bg-status-added' : 'bg-muted'].join(
            ' ',
          )}
        />
        {isTrue ? 'true' : 'false'}
      </span>
    );
  }
  if (cell.cellType === 'int' || cell.cellType === 'float') {
    return <span className="db-val-num truncate font-mono">{text}</span>;
  }
  if (
    cell.cellType === 'timestamp' ||
    ISO_TS_RE.test(text) ||
    dataType?.toLowerCase().includes('date')
  ) {
    return <span className="db-val-time truncate font-mono text-[11px]">{text}</span>;
  }
  if (cell.cellType === 'json' || dataType?.toLowerCase().includes('json')) {
    return (
      <span className="db-val-json truncate font-mono text-[11px]">
        {text.replace(/\s+/g, ' ')}
      </span>
    );
  }
  if (cell.cellType === 'bytes') {
    return (
      <span className="rounded-[3px] bg-surface/75 px-1.5 py-px font-mono text-[10px] text-muted">
        {text}
      </span>
    );
  }
  if (UUID_RE.test(text)) {
    return <span className="db-val-uuid truncate font-mono text-[11px]">{text}</span>;
  }
  return <span className="truncate font-ui text-[12px] text-primary">{text}</span>;
}
