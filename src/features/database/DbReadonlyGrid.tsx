import {
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  useMemo,
  useState,
} from 'react';

import type { QueryColumnMeta, QueryResultSet } from '@/core/contracts/generated';
import { useI18n } from '@/core/i18n';
import { copyWithToast } from '@/core/utils';
import { SkinIcon } from '@/design-system/icons';
import { useResizeDrag, useVirtualRows } from '@/design-system/primitives';
import { useSkinStore } from '@/skins';
import { DbCellContextMenu, type DbCellContextTarget } from './DbCellContextMenu';
import { DbCellValueBadge } from './DbCellValueBadge';
import {
  type CopyRowFormat,
  buildColumnHeaderTooltip,
  computeAutoFitColumnWidth,
  computeDefaultColumnWidth,
  formatCellCopyText,
  formatColumnValues,
  formatRowsAs,
  formatTimestampDual,
  isNumericColumnType,
  resolveColumnTypeBadge,
} from './privacyMask';

export interface DbReadonlyGridProps {
  resultSet: QueryResultSet;
  exportName?: string | undefined;
}

export function DbReadonlyGrid({ resultSet, exportName = 'query_result' }: DbReadonlyGridProps) {
  const { t } = useI18n();
  const packId = useSkinStore((s) => s.activeSkin.icons.packId);
  const trackResize = useResizeDrag();

  const [scrollEl, setScrollEl] = useState<HTMLDivElement | null>(null);
  const [colWidths, setColWidths] = useState<Record<string, number>>({});
  const [sortSpec, setSortSpec] = useState<{ colIdx: number; desc: boolean } | null>(null);
  const [activeCell, setActiveCell] = useState<{ row: number; col: number } | null>(null);
  const [ctxTarget, setCtxTarget] = useState<DbCellContextTarget | null>(null);

  const columns = resultSet.columns;
  const sortedRows = useMemo(() => {
    if (!sortSpec) return resultSet.rows;
    const { colIdx, desc } = sortSpec;
    const dir = desc ? -1 : 1;
    return [...resultSet.rows].sort((a, b) => {
      const ca = a[colIdx];
      const cb = b[colIdx];
      if (!ca || ca.isNull) return !cb || cb.isNull ? 0 : 1;
      if (!cb || cb.isNull) return -1;
      const na = Number(ca.text);
      const nb = Number(cb.text);
      if (Number.isFinite(na) && Number.isFinite(nb)) return (na - nb) * dir;
      return (ca.text ?? '').localeCompare(cb.text ?? '') * dir;
    });
  }, [resultSet.rows, sortSpec]);

  const range = useVirtualRows(scrollEl, sortedRows.length, 30, `${exportName}:${columns.length}`);
  const visibleRows = sortedRows.slice(range.startIndex, range.endIndex);

  const resolveColWidth = (col: QueryColumnMeta): number =>
    colWidths[col.name] ?? computeDefaultColumnWidth(col.name, col.dataType, col.isPrimaryKey);

  const startResize = (
    col: QueryColumnMeta,
    startW: number,
    e: ReactMouseEvent<HTMLDivElement>,
  ) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const startX = e.clientX;
    trackResize('col-resize', (ev) => {
      const w = Math.min(560, Math.max(76, startW + (ev.clientX - startX)));
      setColWidths((prev) => ({ ...prev, [col.name]: w }));
    });
  };

  const handleGridKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (!activeCell || sortedRows.length === 0 || columns.length === 0) return;
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'c') {
      e.preventDefault();
      const cell = sortedRows[activeCell.row]?.[activeCell.col];
      void copyWithToast(formatCellCopyText(cell), t('db.valueCopiedToast'));
      return;
    }
    const { row, col } = activeCell;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActiveCell({ row: Math.min(sortedRows.length - 1, row + 1), col });
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActiveCell({ row: Math.max(0, row - 1), col });
    } else if (e.key === 'ArrowRight') {
      e.preventDefault();
      setActiveCell({ row, col: Math.min(columns.length - 1, col + 1) });
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault();
      setActiveCell({ row, col: Math.max(0, col - 1) });
    }
  };

  return (
    <>
      <div
        ref={setScrollEl}
        // biome-ignore lint/a11y/noNoninteractiveTabindex: virtual grid keyboard navigation
        tabIndex={0}
        onKeyDown={handleGridKeyDown}
        className="db-grid-shell min-h-0 flex-1 overflow-auto outline-none"
      >
        <div className="min-w-max">
          <div className="db-grid-header sticky top-0 z-20 flex h-[30px] text-[11.5px] font-semibold text-primary select-none">
            <div className="db-grid-gutter sticky left-0 z-30 flex w-[44px] shrink-0 items-center justify-center font-mono text-[10.5px] text-muted">
              #
            </div>
            {columns.map((col, ci) => {
              const colW = resolveColWidth(col);
              const sorted = sortSpec?.colIdx === ci;
              const badge = resolveColumnTypeBadge(col.dataType);
              return (
                <div
                  key={`${col.name}-${ci}`}
                  style={{ width: `${colW}px` }}
                  className="db-grid-cell flex shrink-0 items-center"
                >
                  <button
                    type="button"
                    data-tooltip={buildColumnHeaderTooltip(col, undefined, {
                      formatType: (tp) => t('db.colTooltipType', { type: tp }),
                      formatComment: (cm) => t('db.colTooltipComment', { comment: cm }),
                      formatFk: (tg) => t('db.colTooltipFk', { target: tg }),
                      nullable: t('db.colNullable'),
                      notNull: t('db.colNotNull'),
                      primaryKey: t('db.colPrimaryKey'),
                    })}
                    onClick={() =>
                      setSortSpec((prev) =>
                        prev?.colIdx === ci
                          ? prev.desc
                            ? null
                            : { colIdx: ci, desc: true }
                          : { colIdx: ci, desc: false },
                      )
                    }
                    onContextMenu={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      setCtxTarget({
                        x: e.clientX,
                        y: e.clientY,
                        rowIdx: null,
                        colIdx: ci,
                        colName: col.name,
                      });
                    }}
                    className="flex h-full min-w-0 flex-1 cursor-pointer items-center justify-between gap-1.5 px-2.5 text-left hover:bg-hover"
                  >
                    <span className="flex min-w-0 items-center gap-1.5">
                      {col.isPrimaryKey ? (
                        <SkinIcon
                          name="db-key"
                          size={14}
                          packId={packId}
                          className="shrink-0 text-accent-alt"
                        />
                      ) : (
                        <span className="db-type-pill shrink-0">{badge}</span>
                      )}
                      <span className="truncate font-mono">{col.name}</span>
                    </span>
                    {sorted ? (
                      <span className="shrink-0 text-[9.5px] text-accent-alt">
                        {sortSpec?.desc ? '↓' : '↑'}
                      </span>
                    ) : null}
                  </button>
                  <div
                    role="presentation"
                    onMouseDown={(e) => startResize(col, colW, e)}
                    onDoubleClick={(e) => {
                      e.stopPropagation();
                      const samples = sortedRows.slice(0, 60).map((r) => r[ci]?.text);
                      const fitted = computeAutoFitColumnWidth(
                        col.name,
                        col.dataType,
                        col.isPrimaryKey,
                        samples,
                      );
                      setColWidths((prev) => ({ ...prev, [col.name]: fitted }));
                    }}
                    className="-right-[3px] absolute top-0 bottom-0 z-20 w-[6px] cursor-col-resize after:absolute after:top-1.5 after:bottom-1.5 after:left-[2px] after:w-[2px] after:rounded-full after:bg-accent-alt after:opacity-0 hover:after:opacity-90"
                  />
                </div>
              );
            })}
          </div>

          <div style={{ height: `${range.totalHeight}px` }} className="relative">
            <div style={{ transform: `translateY(${range.offsetTop}px)` }}>
              {visibleRows.map((row, localIdx) => {
                const rowIdx = range.startIndex + localIdx;
                return (
                  <div
                    key={rowIdx}
                    data-even={rowIdx % 2 === 1 ? 'true' : 'false'}
                    className="db-grid-row flex h-[30px] items-stretch text-[12px]"
                  >
                    <div className="db-grid-gutter sticky left-0 z-10 flex w-[44px] shrink-0 items-center justify-center font-mono text-[10px] text-muted tabular-nums-strict select-none">
                      {rowIdx + 1}
                    </div>
                    {columns.map((col, ci) => {
                      const cell = row[ci];
                      const isCellActive = activeCell?.row === rowIdx && activeCell.col === ci;
                      const isNumeric = isNumericColumnType(col.dataType);
                      const dual =
                        cell && !cell.isNull && cell.text ? formatTimestampDual(cell.text) : null;
                      return (
                        <div
                          key={`${col.name}-${ci}`}
                          data-active={isCellActive ? 'true' : 'false'}
                          data-tooltip={
                            dual ? `${dual.local} | ${dual.utc}` : (cell?.text ?? undefined)
                          }
                          onClick={() => setActiveCell({ row: rowIdx, col: ci })}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' || e.key === ' ') {
                              setActiveCell({ row: rowIdx, col: ci });
                            }
                          }}
                          onContextMenu={(e) => {
                            e.preventDefault();
                            e.stopPropagation();
                            setActiveCell({ row: rowIdx, col: ci });
                            setCtxTarget({
                              x: e.clientX,
                              y: e.clientY,
                              rowIdx,
                              colIdx: ci,
                              colName: col.name,
                            });
                          }}
                          style={{ width: `${resolveColWidth(col)}px` }}
                          className={[
                            'db-grid-cell flex shrink-0 items-center px-2.5',
                            isNumeric && cell && !cell.isNull ? 'justify-end' : 'justify-start',
                          ].join(' ')}
                        >
                          <DbCellValueBadge cell={cell} dataType={col.dataType} />
                        </div>
                      );
                    })}
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      </div>

      <DbCellContextMenu
        target={ctxTarget}
        onClose={() => setCtxTarget(null)}
        onCopyValue={() => {
          if (!ctxTarget || ctxTarget.rowIdx === null || ctxTarget.colIdx === null) return;
          const cell = sortedRows[ctxTarget.rowIdx]?.[ctxTarget.colIdx];
          void copyWithToast(formatCellCopyText(cell), t('db.valueCopiedToast'));
        }}
        onCopyRow={(fmt: CopyRowFormat) => {
          if (!ctxTarget || ctxTarget.rowIdx === null) return;
          const row = sortedRows[ctxTarget.rowIdx];
          if (!row) return;
          void copyWithToast(
            formatRowsAs(fmt, columns, [row], exportName),
            t('db.rowCopiedToast', { format: fmt.toUpperCase() }),
          );
        }}
        onCopyColumn={() => {
          if (!ctxTarget || ctxTarget.colIdx === null) return;
          const colLabel = ctxTarget.colName ?? columns[ctxTarget.colIdx]?.name ?? '';
          const text = formatColumnValues(ctxTarget.colIdx, sortedRows);
          void copyWithToast(
            text,
            t('db.columnCopiedToast', { column: colLabel, count: sortedRows.length }),
          );
        }}
        onCopyColumnName={() => {
          if (ctxTarget?.colName) void copyWithToast(ctxTarget.colName, t('db.valueCopiedToast'));
        }}
      />
    </>
  );
}
