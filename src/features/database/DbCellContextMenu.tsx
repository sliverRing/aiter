import { useI18n } from '@/core/i18n';
import { FloatingMenu } from '@/design-system/primitives';
import type { CopyRowFormat } from './privacyMask';

export interface DbCellContextTarget {
  x: number;
  y: number;
  rowIdx: number | null;
  colIdx: number | null;
  colName: string | null;
}

export interface DbCellContextMenuProps {
  target: DbCellContextTarget | null;
  onClose: () => void;
  onCopyValue: () => void;
  onCopyRow: (format: CopyRowFormat) => void;
  onCopyColumn: () => void;
  onCopyColumnName: () => void;
}

export function DbCellContextMenu({
  target,
  onClose,
  onCopyValue,
  onCopyRow,
  onCopyColumn,
  onCopyColumnName,
}: DbCellContextMenuProps) {
  const { t } = useI18n();

  const hasCell = target !== null && target.rowIdx !== null && target.colIdx !== null;
  const hasRow = target !== null && target.rowIdx !== null;
  const hasCol = target !== null && target.colIdx !== null;

  return (
    <FloatingMenu
      open={target !== null}
      onClose={onClose}
      position={target ? { left: target.x, top: target.y } : null}
      minWidth={176}
      ariaLabel={t('db.ctxCopyValue')}
    >
      {hasCell ? (
        <button
          type="button"
          role="menuitem"
          data-ctx-action="copy-value"
          onClick={() => {
            onClose();
            onCopyValue();
          }}
          className="flex w-full cursor-pointer items-center justify-between rounded-skin-sm px-2.5 py-1.5 text-left text-[11.5px] text-primary hover:bg-hover"
        >
          <span>{t('db.ctxCopyValue')}</span>
        </button>
      ) : null}

      {hasRow ? (
        <button
          type="button"
          role="menuitem"
          data-ctx-action="copy-row"
          onClick={() => {
            onClose();
            onCopyRow('tsv');
          }}
          className="flex w-full cursor-pointer items-center justify-between rounded-skin-sm px-2.5 py-1.5 text-left text-[11.5px] text-primary hover:bg-hover"
        >
          <span>{t('db.ctxCopyRow')}</span>
          <span className="font-mono text-[10px] text-muted">TSV</span>
        </button>
      ) : null}

      {hasCol ? (
        <button
          type="button"
          role="menuitem"
          data-ctx-action="copy-column"
          onClick={() => {
            onClose();
            onCopyColumn();
          }}
          className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-skin-sm px-2.5 py-1.5 text-left text-[11.5px] text-primary hover:bg-hover"
        >
          <span>{t('db.ctxCopyColumn')}</span>
          {target?.colName ? (
            <span className="max-w-[84px] truncate font-mono text-[10px] text-muted">
              {target.colName}
            </span>
          ) : null}
        </button>
      ) : null}

      {hasCol && !hasRow ? (
        <button
          type="button"
          role="menuitem"
          data-ctx-action="copy-column-name"
          onClick={() => {
            onClose();
            onCopyColumnName();
          }}
          className="flex w-full cursor-pointer items-center justify-between rounded-skin-sm px-2.5 py-1.5 text-left text-[11.5px] text-primary hover:bg-hover"
        >
          <span>{t('db.ctxCopyColumnName')}</span>
        </button>
      ) : null}

      {hasRow ? (
        <>
          <div className="my-1 border-t border-subtle" />
          <div className="px-2.5 py-0.5 text-[10px] text-muted">
            {t('db.ctxCopyRowFormatLabel')}
          </div>
          <div className="grid grid-cols-2 gap-0.5 px-1 pb-0.5">
            {(
              [
                ['json', 'JSON'],
                ['csv', 'CSV'],
                ['sql', 'INSERT'],
                ['markdown', 'Markdown'],
              ] as const
            ).map(([fmt, label]) => (
              <button
                key={fmt}
                type="button"
                role="menuitem"
                onClick={() => {
                  onClose();
                  onCopyRow(fmt);
                }}
                className="cursor-pointer rounded-skin-sm px-2 py-1 text-left font-mono text-[10.5px] text-secondary hover:bg-hover hover:text-primary"
              >
                {label}
              </button>
            ))}
          </div>
        </>
      ) : null}
    </FloatingMenu>
  );
}
