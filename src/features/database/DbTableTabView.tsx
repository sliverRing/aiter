import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import type {
  CellMutation,
  DbCellValue,
  DbConnectionConfig,
  DbFilterCondition,
  DbFilterOp,
  DbSortSpec,
  QueryResultSet,
} from '@/core/contracts/generated';
import { formatAppError, useI18n } from '@/core/i18n';
import { dbApplyMutations, dbPreviewMutations, dbTablePage, normalizeIpcError } from '@/core/ipc';
import { isImeComposing } from '@/core/shortcuts/ime';
import { useToastStore } from '@/core/toast';
import { copyWithToast } from '@/core/utils';
import { SkinIcon } from '@/design-system/icons';
import { FloatingMenu, Select, useVirtualRows } from '@/design-system/primitives';
import { type DbGlassTabMeta, usePeekStore } from '@/features/peek';
import { useSkinStore } from '@/skins';
import { DbCellValueBadge } from './DbCellValueBadge';
import { DbFeedMenu } from './DbFeedMenu';
import { DbProdBanner } from './DbProdBanner';
import {
  type CopyRowFormat,
  buildTableDdlSnippet,
  formatRowsAs,
  formatTimestampDual,
} from './privacyMask';
import { useDatabaseStore } from './store';

interface StagedEdit {
  rowKey: string;
  rowIdx: number;
  kind: 'insert' | 'update' | 'delete';
  primaryKeys: Record<string, DbCellValue>;
  changes: Record<string, DbCellValue>;
}

export interface DbTableTabViewProps {
  tabId: string;
  connection: DbConnectionConfig;
  meta: DbGlassTabMeta;
  onUpdateMeta?: ((patch: Partial<DbGlassTabMeta>) => void) | undefined;
}

const FILTER_OPS: { id: DbFilterOp; label: string }[] = [
  { id: 'eq', label: '=' },
  { id: 'neq', label: '!=' },
  { id: 'contains', label: 'CONTAINS' },
  { id: 'is-null', label: 'IS NULL' },
  { id: 'is-not-null', label: 'NOT NULL' },
  { id: 'in', label: 'IN' },
  { id: 'gt', label: '>' },
  { id: 'gte', label: '>=' },
  { id: 'lt', label: '<' },
  { id: 'lte', label: '<=' },
];

export function DbTableTabView({ tabId, connection, meta, onUpdateMeta }: DbTableTabViewProps) {
  const { t } = useI18n();
  const packId = useSkinStore((s) => s.activeSkin.icons.packId);
  const showToast = useToastStore((s) => s.showToast);
  const session = useDatabaseStore((s) => s.sessions[connection.id]);
  const schemaTree = useDatabaseStore((s) => s.schemas[connection.id]);
  const refreshSchemaSilent = useDatabaseStore((s) => s.refreshSchemaSilent);
  const openDbTab = usePeekStore((s) => s.openDbTab);
  const storeUpdateDbTabMeta = usePeekStore((s) => s.updateDbTabMeta);
  const updateDbTabMeta = onUpdateMeta
    ? (_id: string, patch: Partial<DbGlassTabMeta>) => onUpdateMeta(patch)
    : storeUpdateDbTabMeta;

  const tableName = meta.tableName ?? '';
  const schemaName = meta.schemaName ?? null;
  const [page, setPage] = useState(0);
  const [pageSize] = useState(100);
  const [filters, setFilters] = useState<DbFilterCondition[]>(() => meta.initialFilters ?? []);
  const [sort, setSort] = useState<DbSortSpec | null>(() => meta.initialSort ?? null);

  const [draftCol, setDraftCol] = useState('');
  const [draftOp, setDraftOp] = useState<DbFilterOp>('eq');
  const [draftVal, setDraftVal] = useState('');

  const [data, setData] = useState<QueryResultSet | null>(null);
  const [loading, setLoading] = useState(false);
  const [selectedRows, setSelectedRows] = useState<Record<number, boolean>>({});
  const [inspectorCell, setInspectorCell] = useState<{
    colName: string;
    dataType: string;
    value: DbCellValue;
  } | null>(null);
  const [editingCell, setEditingCell] = useState<{
    rowIdx: number;
    colName: string;
    draft: string;
  } | null>(null);
  const editingCellRef = useRef(editingCell);
  editingCellRef.current = editingCell;
  const loadSeqRef = useRef(0);
  const [staged, setStaged] = useState<Record<string, StagedEdit>>({});
  const [sqlPreview, setSqlPreview] = useState<string[] | null>(null);
  const [copyMenuOpen, setCopyMenuOpen] = useState(false);
  const copyBtnRef = useRef<HTMLButtonElement | null>(null);
  const [scrollEl, setScrollEl] = useState<HTMLDivElement | null>(null);

  const fetchPage = useCallback(async () => {
    if (!tableName) return;
    const seq = ++loadSeqRef.current;
    setLoading(true);
    try {
      const res = await dbTablePage({
        connectionId: connection.id,
        schema: schemaName,
        table: tableName,
        page,
        pageSize,
        filters,
        sort,
      });
      if (loadSeqRef.current !== seq) return;
      setData(res);
      if (!draftCol && res.columns[0]) {
        setDraftCol(res.columns[0].name);
      }
    } catch (err: unknown) {
      if (loadSeqRef.current !== seq) return;
      showToast(formatAppError(normalizeIpcError(err), t), 'error');
    } finally {
      if (loadSeqRef.current === seq) {
        setLoading(false);
      }
    }
  }, [connection.id, schemaName, tableName, page, pageSize, filters, sort, draftCol, showToast, t]);

  useEffect(() => {
    void fetchPage();
  }, [fetchPage]);

  useEffect(() => {
    updateDbTabMeta(tabId, { initialFilters: filters, initialSort: sort });
  }, [tabId, filters, sort, updateDbTabMeta]);

  const rows = data?.rows ?? [];
  const columns = data?.columns ?? [];
  const range = useVirtualRows(scrollEl, rows.length, 28, `${connection.id}:${tableName}:${page}`);
  const visibleSlice = rows.slice(range.startIndex, range.endIndex);

  const tableMeta = useMemo(() => {
    for (const sc of schemaTree?.schemas ?? []) {
      if (schemaName && sc.schemaName !== schemaName) continue;
      const found = [...sc.tables, ...sc.views].find((tbl) => tbl.name === tableName);
      if (found) return found;
    }
    return null;
  }, [schemaTree, schemaName, tableName]);

  const effectiveReadOnly =
    connection.envTag === 'prod' ? (session?.effectiveReadOnly ?? true) : connection.readOnly;

  const extractPkMap = (rowIdx: number): Record<string, DbCellValue> => {
    const row = rows[rowIdx] ?? [];
    const pks: Record<string, DbCellValue> = {};
    columns.forEach((col, ci) => {
      if (col.isPrimaryKey && row[ci]) pks[col.name] = row[ci];
    });
    if (Object.keys(pks).length === 0) {
      columns.forEach((col, ci) => {
        if (row[ci]) pks[col.name] = row[ci];
      });
    }
    return pks;
  };

  const commitCellEdit = (overrideVal?: DbCellValue) => {
    const activeEdit = editingCellRef.current;
    if (!activeEdit) return;
    const { rowIdx, colName, draft } = activeEdit;
    const key = `row:${rowIdx}`;
    const nextVal: DbCellValue = overrideVal ?? { cellType: 'text', text: draft, isNull: false };
    setStaged((prev) => {
      const cur = prev[key];
      if (cur) {
        return {
          ...prev,
          [key]: { ...cur, changes: { ...cur.changes, [colName]: nextVal } },
        };
      }
      return {
        ...prev,
        [key]: {
          rowKey: key,
          rowIdx,
          kind: 'update',
          primaryKeys: extractPkMap(rowIdx),
          changes: { [colName]: nextVal },
        },
      };
    });
    editingCellRef.current = null;
    setEditingCell(null);
  };

  const handleMarkDelete = () => {
    const picked = Object.entries(selectedRows)
      .filter(([, v]) => v)
      .map(([k]) => Number(k));
    if (picked.length === 0) return;
    setStaged((prev) => {
      const next = { ...prev };
      for (const rowIdx of picked) {
        const key = `row:${rowIdx}`;
        next[key] = {
          rowKey: key,
          rowIdx,
          kind: 'delete',
          primaryKeys: extractPkMap(rowIdx),
          changes: {},
        };
      }
      return next;
    });
  };

  const handleAddBlankRow = () => {
    const key = `insert:${Date.now()}`;
    const init: Record<string, DbCellValue> = {};
    for (const col of columns) {
      if (!col.isPrimaryKey) {
        init[col.name] = { cellType: 'null', text: null, isNull: true };
      }
    }
    setStaged((prev) => ({
      ...prev,
      [key]: {
        rowKey: key,
        rowIdx: -1,
        kind: 'insert',
        primaryKeys: {},
        changes: init,
      },
    }));
  };

  const toMutations = (): CellMutation[] =>
    Object.values(staged).map((item) => ({
      kind: item.kind,
      schema: schemaName,
      table: tableName,
      primaryKeys: item.primaryKeys,
      values: item.changes,
    }));

  const handlePreviewSql = async () => {
    try {
      const res = await dbPreviewMutations(connection.id, toMutations());
      setSqlPreview(res.statements);
    } catch (err: unknown) {
      showToast(formatAppError(normalizeIpcError(err), t), 'error');
    }
  };

  const handleCommitStaged = async () => {
    try {
      const receipt = await dbApplyMutations(connection.id, toMutations());
      showToast(t('db.mutationsCommittedToast', { count: Number(receipt.appliedRows) }), 'info');
      setStaged({});
      setSqlPreview(null);
      setSelectedRows({});
      await fetchPage();
      void refreshSchemaSilent(connection.id);
    } catch (err: unknown) {
      showToast(formatAppError(normalizeIpcError(err), t), 'error');
    }
  };

  const handleCopyRows = async (fmt: CopyRowFormat) => {
    setCopyMenuOpen(false);
    const chosen = rows.filter((_, idx) => selectedRows[idx]);
    const targetRows = chosen.length > 0 ? chosen : rows.slice(0, 20);
    const text = formatRowsAs(fmt, columns, targetRows, tableName);
    await copyWithToast(text, t('db.rowCopiedToast', { format: fmt.toUpperCase() }));
  };

  const openCurrentQueryInConsole = () => {
    const q = (ident: string) =>
      connection.engine === 'mysql'
        ? `\`${ident.replace(/`/g, '``')}\``
        : `"${ident.replace(/"/g, '""')}"`;
    const lit = (val: string) => `'${val.replace(/'/g, "''")}'`;
    const qTbl =
      schemaName && schemaName !== 'main' ? `${q(schemaName)}.${q(tableName)}` : q(tableName);
    const whereParts = filters.map((f) => {
      const col = q(f.column);
      switch (f.op) {
        case 'is-null':
          return `${col} IS NULL`;
        case 'is-not-null':
          return `${col} IS NOT NULL`;
        case 'neq':
          return `${col} <> ${lit(f.value)}`;
        case 'gt':
          return `${col} > ${lit(f.value)}`;
        case 'gte':
          return `${col} >= ${lit(f.value)}`;
        case 'lt':
          return `${col} < ${lit(f.value)}`;
        case 'lte':
          return `${col} <= ${lit(f.value)}`;
        case 'contains':
          return connection.engine === 'postgres'
            ? `CAST(${col} AS TEXT) ILIKE ${lit(`%${f.value}%`)}`
            : `CAST(${col} AS CHAR) LIKE ${lit(`%${f.value}%`)}`;
        case 'in': {
          const items = f.value
            .split(',')
            .map((v) => v.trim())
            .filter(Boolean)
            .map(lit);
          return items.length > 0 ? `${col} IN (${items.join(', ')})` : '1 = 0';
        }
        default:
          return `${col} = ${lit(f.value)}`;
      }
    });
    const whereSql = whereParts.length > 0 ? `\nWHERE ${whereParts.join(' AND ')}` : '';
    const orderSql = sort ? `\nORDER BY ${q(sort.column)} ${sort.descending ? 'DESC' : 'ASC'}` : '';
    openDbTab({
      kind: 'db-console',
      title: `SQL · ${tableName}`,
      connectionId: connection.id,
      schemaName,
      draftSql: `SELECT * FROM ${qTbl}${whereSql}${orderSql}\nLIMIT ${pageSize} OFFSET ${page * pageSize};`,
      envTag: connection.envTag,
      forceNew: true,
    });
  };

  const stagedCount = Object.keys(staged).length;
  const totalRows = Number(data?.totalRows ?? rows.length);
  const totalPages = Math.max(1, Math.ceil(totalRows / pageSize));

  return (
    <div className="flex h-full min-h-0 flex-col overflow-hidden">
      <DbProdBanner connection={connection} session={session} />

      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-subtle bg-sidebar/35 px-2.5 py-1.5 text-[11px]">
        <div className="flex flex-wrap items-center gap-1.5">
          <Select
            value={draftCol}
            onChange={setDraftCol}
            size="sm"
            ariaLabel={t('db.openTable')}
            options={columns.map((c) => ({ value: c.name, label: c.name }))}
          />
          <Select
            value={draftOp}
            onChange={(val) => setDraftOp(val as DbFilterOp)}
            size="sm"
            ariaLabel="Filter operator"
            options={FILTER_OPS.map((op) => ({ value: op.id, label: op.label }))}
          />
          {draftOp !== 'is-null' && draftOp !== 'is-not-null' ? (
            <input
              type="text"
              value={draftVal}
              onChange={(e) => setDraftVal(e.target.value)}
              onKeyDown={(e) => {
                if (!isImeComposing(e) && e.key === 'Enter' && draftCol) {
                  setFilters((prev) => [
                    ...prev,
                    { column: draftCol, op: draftOp, value: draftVal },
                  ]);
                  setDraftVal('');
                  setPage(0);
                }
              }}
              placeholder={t('db.filterValuePlaceholder')}
              className="skin-input h-[24px] w-[150px] px-2 text-[11px] text-primary outline-none"
            />
          ) : null}
          <button
            type="button"
            onClick={() => {
              if (!draftCol) return;
              setFilters((prev) => [...prev, { column: draftCol, op: draftOp, value: draftVal }]);
              setDraftVal('');
              setPage(0);
            }}
            className="h-[24px] cursor-pointer rounded-[4px] bg-active px-2 font-medium text-accent-alt hover:bg-hover"
          >
            {t('db.filterAddBtn')}
          </button>

          {filters.map((f, idx) => (
            <span
              key={`${f.column}-${f.op}-${idx}`}
              className="inline-flex items-center gap-1 rounded-[4px] border border-subtle bg-surface/70 px-1.5 py-0.5 font-mono text-[10px] text-primary"
            >
              {f.column} {f.op} {f.value}
              <button
                type="button"
                onClick={() => {
                  setFilters((prev) => prev.filter((_, i) => i !== idx));
                  setPage(0);
                }}
                className="cursor-pointer text-muted hover:text-primary"
              >
                ×
              </button>
            </span>
          ))}
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={openCurrentQueryInConsole}
            className="h-[24px] cursor-pointer rounded-[4px] border border-subtle px-2 text-[11px] text-secondary hover:border-strong hover:text-primary"
          >
            {t('db.openInConsoleBtn')}
          </button>
          <div className="relative">
            <button
              ref={copyBtnRef}
              type="button"
              onClick={() => setCopyMenuOpen((v) => !v)}
              className="h-[24px] cursor-pointer rounded-skin-sm border border-subtle px-2 text-[11px] text-secondary hover:border-strong hover:text-primary"
            >
              {t('db.copyRowAsBtn')}
            </button>
            <FloatingMenu
              open={copyMenuOpen}
              onClose={() => setCopyMenuOpen(false)}
              anchorRef={copyBtnRef}
              align="end"
              minWidth={160}
            >
              {(
                [
                  ['json', 'JSON'],
                  ['csv', 'CSV'],
                  ['markdown', 'Markdown'],
                  ['sql', 'SQL INSERT'],
                  ['tsv', 'TSV'],
                  ['ai-masked', 'AI CLI (Masked)'],
                ] as const
              ).map(([fmt, label]) => (
                <button
                  key={fmt}
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setCopyMenuOpen(false);
                    void handleCopyRows(fmt);
                  }}
                  className="flex w-full cursor-pointer rounded-skin-sm px-2 py-1 text-left text-[11px] text-primary hover:bg-hover"
                >
                  {label}
                </button>
              ))}
            </FloatingMenu>
          </div>
          {!effectiveReadOnly ? (
            <>
              <button
                type="button"
                onClick={handleAddBlankRow}
                className="h-[24px] cursor-pointer rounded-[4px] border border-subtle px-2 text-[11px] text-secondary hover:bg-hover hover:text-primary"
              >
                {t('db.addRowBtn')}
              </button>
              <button
                type="button"
                onClick={handleMarkDelete}
                className="h-[24px] cursor-pointer rounded-[4px] border border-subtle px-2 text-[11px] text-status-deleted hover:bg-status-deleted/15"
              >
                {t('db.deleteRowBtn')}
              </button>
            </>
          ) : null}
          <DbFeedMenu
            label={t('db.feedSampleToAi')}
            compact
            buildPayload={() => {
              const ddl = tableMeta ? `${buildTableDdlSnippet(tableMeta)}\n\n` : '';
              const chosen = rows.filter((_, idx) => selectedRows[idx]);
              const sample = formatRowsAs(
                'ai-masked',
                columns,
                chosen.length > 0 ? chosen : rows.slice(0, 5),
                tableName,
              );
              return `${ddl}${sample}`;
            }}
          />
          <button
            type="button"
            onClick={() => void fetchPage()}
            className="cursor-pointer rounded-[4px] p-1 text-muted hover:bg-hover hover:text-primary"
          >
            <SkinIcon name="resume-session" size={14} packId={packId} />
          </button>
        </div>
      </div>

      <div className="flex min-h-0 flex-1 overflow-hidden">
        {/* biome-ignore lint/a11y/noNoninteractiveTabindex: virtual table grid receives keyboard focus */}
        <div ref={setScrollEl} tabIndex={0} className="min-w-0 flex-1 overflow-auto outline-none">
          {loading && !data ? (
            <div className="flex h-full items-center justify-center text-[12px] text-muted">
              {t('peek.loading')}
            </div>
          ) : (
            <div className="min-w-max">
              <div className="sticky top-0 z-10 flex border-b border-strong bg-sidebar/95 font-mono text-[11px] font-semibold text-primary select-none">
                <div className="w-[38px] shrink-0 border-r border-subtle px-2 py-1.5 text-center text-muted">
                  #
                </div>
                {columns.map((col) => {
                  const sorted = sort?.column === col.name;
                  return (
                    <button
                      key={col.name}
                      type="button"
                      onClick={() => {
                        setSort((prev) =>
                          prev?.column === col.name
                            ? prev.descending
                              ? null
                              : { column: col.name, descending: true }
                            : { column: col.name, descending: false },
                        );
                        setPage(0);
                      }}
                      className="flex w-[160px] shrink-0 cursor-pointer items-center justify-between gap-1 border-r border-subtle px-2 py-1.5 text-left hover:bg-hover"
                    >
                      <span className="flex min-w-0 items-center gap-1 truncate">
                        {col.isPrimaryKey ? (
                          <SkinIcon
                            name="db-key"
                            size={14}
                            packId={packId}
                            className="shrink-0 text-accent-alt"
                          />
                        ) : null}
                        <span className="truncate">{col.name}</span>
                      </span>
                      <span className="shrink-0 text-[9.5px] text-muted">
                        {sorted ? (sort?.descending ? '▼' : '▲') : col.dataType}
                      </span>
                    </button>
                  );
                })}
              </div>

              {Object.values(staged)
                .filter((s) => s.kind === 'insert')
                .map((ins) => (
                  <div
                    key={ins.rowKey}
                    className="flex h-[30px] border-b border-accent-alt/50 bg-status-added/12 font-mono text-[11.5px]"
                  >
                    <button
                      type="button"
                      title={t('db.rollbackMutationsBtn')}
                      onClick={() =>
                        setStaged((prev) => {
                          const next = { ...prev };
                          delete next[ins.rowKey];
                          return next;
                        })
                      }
                      className="w-[38px] shrink-0 cursor-pointer border-r border-subtle px-1 text-center text-[10px] font-bold text-status-added hover:text-status-deleted"
                    >
                      +
                    </button>
                    {columns.map((col) => {
                      const val = ins.changes[col.name];
                      return (
                        <div
                          key={col.name}
                          className="flex w-[160px] shrink-0 items-center border-r border-subtle px-1.5"
                        >
                          <input
                            type="text"
                            placeholder={col.isPrimaryKey ? 'AUTO' : 'NULL'}
                            value={val && !val.isNull ? (val.text ?? '') : ''}
                            onChange={(e) => {
                              const nextText = e.target.value;
                              setStaged((prev) => {
                                const curr = prev[ins.rowKey];
                                if (!curr) return prev;
                                const nextCell: DbCellValue =
                                  nextText === ''
                                    ? { cellType: 'null', text: null, isNull: true }
                                    : { cellType: 'text', text: nextText, isNull: false };
                                return {
                                  ...prev,
                                  [ins.rowKey]: {
                                    ...curr,
                                    changes: { ...curr.changes, [col.name]: nextCell },
                                  },
                                };
                              });
                            }}
                            className="h-[22px] w-full rounded-[3px] bg-terminal/70 px-1.5 text-primary placeholder:text-muted outline-none"
                          />
                        </div>
                      );
                    })}
                  </div>
                ))}

              <div style={{ height: `${range.totalHeight}px` }} className="relative">
                <div style={{ transform: `translateY(${range.offsetTop}px)` }}>
                  {visibleSlice.map((row, localIdx) => {
                    const rowIdx = range.startIndex + localIdx;
                    const stagedRow = staged[`row:${rowIdx}`];
                    const isSelected = Boolean(selectedRows[rowIdx]);
                    return (
                      <div
                        key={rowIdx}
                        className={[
                          'flex h-[28px] border-b border-subtle font-mono text-[11.5px] transition-colors',
                          stagedRow?.kind === 'delete'
                            ? 'bg-status-deleted/15 line-through'
                            : stagedRow
                              ? 'bg-status-modified/12'
                              : isSelected
                                ? 'bg-active/65'
                                : 'hover:bg-hover/45',
                        ].join(' ')}
                      >
                        <button
                          type="button"
                          onClick={() =>
                            setSelectedRows((prev) => ({ ...prev, [rowIdx]: !prev[rowIdx] }))
                          }
                          className="w-[38px] shrink-0 cursor-pointer border-r border-subtle px-1 text-center text-[10px] text-muted hover:text-primary"
                        >
                          {page * pageSize + rowIdx + 1}
                        </button>
                        {columns.map((col, ci) => {
                          const cell = stagedRow?.changes[col.name] ?? row[ci];
                          const isEditing =
                            editingCell?.rowIdx === rowIdx && editingCell.colName === col.name;
                          const dualTime =
                            cell && !cell.isNull && cell.cellType === 'timestamp' && cell.text
                              ? formatTimestampDual(cell.text)
                              : null;
                          const tooltipText = dualTime
                            ? `${dualTime.local} | ${dualTime.utc}`
                            : (cell?.text ?? undefined);

                          return (
                            <div
                              key={col.name}
                              data-tooltip={tooltipText}
                              onClick={() =>
                                cell &&
                                setInspectorCell({
                                  colName: col.name,
                                  dataType: col.dataType,
                                  value: cell,
                                })
                              }
                              onKeyDown={(e) => {
                                if ((e.key === 'Enter' || e.key === ' ') && cell) {
                                  e.preventDefault();
                                  setInspectorCell({
                                    colName: col.name,
                                    dataType: col.dataType,
                                    value: cell,
                                  });
                                }
                              }}
                              onDoubleClick={() => {
                                if (effectiveReadOnly) return;
                                const initialEdit = {
                                  rowIdx,
                                  colName: col.name,
                                  draft: cell?.isNull ? '' : (cell?.text ?? ''),
                                };
                                editingCellRef.current = initialEdit;
                                setEditingCell(initialEdit);
                              }}
                              className="flex w-[160px] shrink-0 items-center justify-between gap-1 border-r border-subtle px-2"
                            >
                              {isEditing ? (
                                <div className="flex w-full items-center gap-1">
                                  <input
                                    type="text"
                                    // biome-ignore lint/a11y/noAutofocus: inline cell edit focuses immediately
                                    autoFocus
                                    value={editingCell.draft}
                                    onChange={(e) => {
                                      const nextEdit = { ...editingCell, draft: e.target.value };
                                      editingCellRef.current = nextEdit;
                                      setEditingCell(nextEdit);
                                    }}
                                    onBlur={() => commitCellEdit()}
                                    onKeyDown={(e) => {
                                      if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                                      if (e.key === 'Enter') {
                                        e.stopPropagation();
                                        commitCellEdit();
                                      } else if (e.key === 'Escape') {
                                        e.stopPropagation();
                                        editingCellRef.current = null;
                                        setEditingCell(null);
                                      }
                                    }}
                                    className="h-[22px] min-w-0 flex-1 bg-terminal px-1 text-primary outline-none"
                                  />
                                  <button
                                    type="button"
                                    onMouseDown={(e) => {
                                      e.preventDefault();
                                      e.stopPropagation();
                                      commitCellEdit({
                                        cellType: 'null',
                                        text: null,
                                        isNull: true,
                                      });
                                    }}
                                    className="shrink-0 cursor-pointer rounded-[3px] border border-subtle px-1 text-[9px] text-muted hover:bg-hover hover:text-primary"
                                  >
                                    NULL
                                  </button>
                                </div>
                              ) : (
                                <DbCellValueBadge cell={cell} />
                              )}

                              {!isEditing &&
                              col.fkTargetTable &&
                              cell &&
                              !cell.isNull &&
                              cell.text ? (
                                <button
                                  type="button"
                                  data-tooltip={t('db.fkJumpBtn', { table: col.fkTargetTable })}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    openDbTab({
                                      kind: 'db-table',
                                      title: col.fkTargetTable ?? '',
                                      connectionId: connection.id,
                                      schemaName: col.fkTargetSchema ?? schemaName,
                                      tableName: col.fkTargetTable ?? '',
                                      initialFilters: [
                                        {
                                          column: col.fkTargetColumn ?? 'id',
                                          op: 'eq',
                                          value: cell.text ?? '',
                                        },
                                      ],
                                      envTag: connection.envTag,
                                    });
                                  }}
                                  className="shrink-0 cursor-pointer rounded-[3px] px-1 font-mono text-[9.5px] font-semibold text-accent-alt hover:bg-hover"
                                >
                                  FK
                                </button>
                              ) : null}
                            </div>
                          );
                        })}
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>
          )}
        </div>

        {inspectorCell ? (
          <div className="flex w-[260px] shrink-0 flex-col border-l border-subtle bg-sidebar/55">
            <div className="flex items-center justify-between border-b border-subtle px-2.5 py-1.5 text-[11px]">
              <span className="truncate font-semibold text-primary">
                {t('db.inspectorTitle')} · {inspectorCell.colName}
              </span>
              <button
                type="button"
                onClick={() => setInspectorCell(null)}
                className="cursor-pointer text-muted hover:text-primary"
              >
                ×
              </button>
            </div>
            <div className="flex-1 space-y-2 overflow-y-auto p-2.5 font-mono text-[11px] text-primary">
              <div className="text-[10px] text-muted">
                {inspectorCell.dataType} · {inspectorCell.value.cellType}
              </div>
              {inspectorCell.value.isNull ? (
                <div className="italic text-muted">NULL</div>
              ) : (
                <>
                  {formatTimestampDual(inspectorCell.value.text ?? '') ? (
                    <div className="rounded-[4px] border border-subtle bg-terminal/55 p-2 text-[10.5px] text-accent-alt">
                      <div>Local: {formatTimestampDual(inspectorCell.value.text ?? '')?.local}</div>
                      <div>UTC: {formatTimestampDual(inspectorCell.value.text ?? '')?.utc}</div>
                    </div>
                  ) : null}
                  <pre className="whitespace-pre-wrap break-all rounded-[4px] border border-subtle bg-terminal/65 p-2">
                    {inspectorCell.value.cellType === 'json'
                      ? (() => {
                          try {
                            return JSON.stringify(
                              JSON.parse(inspectorCell.value.text ?? ''),
                              null,
                              2,
                            );
                          } catch {
                            return inspectorCell.value.text;
                          }
                        })()
                      : inspectorCell.value.text}
                  </pre>
                </>
              )}
            </div>
          </div>
        ) : null}
      </div>

      {sqlPreview ? (
        <div className="max-h-[140px] shrink-0 overflow-y-auto border-t border-strong bg-terminal/80 p-2.5 font-mono text-[11px] text-primary">
          {sqlPreview.map((s) => (
            <div key={s}>{s}</div>
          ))}
        </div>
      ) : null}

      <div className="flex shrink-0 items-center justify-between border-t border-subtle bg-sidebar/55 px-3 py-1 text-[11px] text-muted">
        <div className="flex items-center gap-2">
          {stagedCount > 0 ? (
            <>
              <span className="font-medium text-status-modified">
                {t('db.stagedCount', { count: stagedCount })}
              </span>
              <button
                type="button"
                onClick={() => void handlePreviewSql()}
                className="cursor-pointer rounded-[4px] border border-subtle px-2 py-0.5 text-primary hover:bg-hover"
              >
                {t('db.previewSqlBtn')}
              </button>
              <button
                type="button"
                onClick={() => void handleCommitStaged()}
                className="skin-btn-primary cursor-pointer px-2.5 py-0.5 font-medium"
              >
                {t('db.commitMutationsBtn')}
              </button>
              <button
                type="button"
                onClick={() => {
                  setStaged({});
                  setSqlPreview(null);
                }}
                className="cursor-pointer rounded-[4px] px-2 py-0.5 text-status-deleted hover:bg-hover"
              >
                {t('db.rollbackMutationsBtn')}
              </button>
            </>
          ) : (
            <span className="font-mono">
              {data ? t('db.affectedRows', { count: rows.length, ms: Number(data.elapsedMs) }) : ''}
            </span>
          )}
        </div>

        <div className="flex items-center gap-2 font-mono">
          <span>{t('db.pageInfo', { page: page + 1, totalPages, total: totalRows })}</span>
          <button
            type="button"
            aria-label="Previous page"
            disabled={page === 0}
            onClick={() => setPage((p) => Math.max(0, p - 1))}
            className="cursor-pointer rounded-[4px] border border-subtle px-1.5 py-0.5 text-secondary hover:bg-hover disabled:opacity-40"
          >
            &lt;
          </button>
          <button
            type="button"
            aria-label="Next page"
            disabled={page + 1 >= totalPages}
            onClick={() => setPage((p) => p + 1)}
            className="cursor-pointer rounded-[4px] border border-subtle px-1.5 py-0.5 text-secondary hover:bg-hover disabled:opacity-40"
          >
            &gt;
          </button>
        </div>
      </div>
    </div>
  );
}
