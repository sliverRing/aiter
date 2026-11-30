import {
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  useCallback,
  useMemo,
  useRef,
  useState,
} from 'react';
import { type StagedEdit, useTableState } from './tableTabState';
import { useTablePage } from './useTablePage';

import type {
  CellMutation,
  DbCellValue,
  DbColumnMeta,
  DbConnectionConfig,
  DbFilterOp,
  DbQueryExecResult,
  QueryColumnMeta,
} from '@/core/contracts/generated';
import { formatAppError, useI18n } from '@/core/i18n';
import { dbApplyMutations, dbPreviewMutations, normalizeIpcError } from '@/core/ipc';
import { isImeComposing } from '@/core/shortcuts/ime';
import { getShortcutKeycaps } from '@/core/shortcuts/registry';
import { useToastStore } from '@/core/toast';
import { copyWithToast } from '@/core/utils';
import { SkinIcon } from '@/design-system/icons';
import {
  FloatingMenu,
  IconButton,
  Keycap,
  SegmentedControl,
  Select,
  usePresence,
  useResizeDrag,
  useVirtualRows,
} from '@/design-system/primitives';
import { type DbGlassTabMeta, usePeekStore } from '@/features/peek';
import { useWorkspaceStore } from '@/features/workspace';
import { useSkinStore } from '@/skins';
import { DbCellContextMenu, type DbCellContextTarget } from './DbCellContextMenu';
import { DbCellValueBadge } from './DbCellValueBadge';
import { DbFeedMenu } from './DbFeedMenu';
import { DbProdBanner } from './DbProdBanner';
import { DbSqlCodeBlock } from './DbSqlCodeBlock';
import { DbTableSqlDrawer } from './DbTableSqlDrawer';
import { DbTableStructurePane } from './DbTableStructurePane';
import {
  type CopyRowFormat,
  buildColumnHeaderTooltip,
  buildTableDdlSnippet,
  computeAutoFitColumnWidth,
  computeDefaultColumnWidth,
  formatCellCopyText,
  formatColumnValues,
  formatRowsAs,
  formatTimestampDual,
  isNumericColumnType,
  resolveColumnTypeBadge,
} from './privacyMask';
import { useDatabaseStore } from './store';

export interface DbTableTabViewProps {
  tabId: string;
  connection: DbConnectionConfig;
  meta: DbGlassTabMeta;
  onUpdateMeta?: ((patch: Partial<DbGlassTabMeta>) => void) | undefined;
  onOpenDbTab?: ((req: import('@/features/peek').OpenDbTabRequest) => void) | undefined;
}

const noStagedEdits: Record<string, StagedEdit> = {};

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

export function DbTableTabView({
  tabId,
  connection,
  meta,
  onUpdateMeta,
  onOpenDbTab,
}: DbTableTabViewProps) {
  const { t } = useI18n();
  const model = useTableState(meta);
  const {
    state: {
      viewMode,
      page,
      pageSize,
      filters,
      filterBarOpen,
      quickSearch,
      sort,
      draftCol,
      draftOp,
      draftVal,
      data,
      customSqlDraft,
      customExec,
      activeResultSetIdx,
      loading,
      committing,
      selectedRows,
      activeCell,
      inspectorOpen,
      editingCell: tableEdit,
      staged: tableStaged,
      sqlPreview: tablePreview,
      colWidths,
    },
    set,
    read,
  } = model;
  const isCustomResult = customExec !== null;
  const staged = isCustomResult ? noStagedEdits : tableStaged;
  const editingCell = isCustomResult ? null : tableEdit;
  const sqlPreview = isCustomResult ? null : tablePreview;
  const trackResize = useResizeDrag();
  const packId = useSkinStore((s) => s.activeSkin.icons.packId);
  const showToast = useToastStore((s) => s.showToast);
  const requestConfirm = useWorkspaceStore((s) => s.requestConfirm);
  const session = useDatabaseStore((s) => s.sessions[connection.id]);
  const schemaTree = useDatabaseStore((s) => s.schemas[connection.id]);
  const refreshSchemaSilent = useDatabaseStore((s) => s.refreshSchemaSilent);
  const peekOpenDbTab = usePeekStore((s) => s.openDbTab);
  const openDbTab = onOpenDbTab ?? peekOpenDbTab;
  const storeUpdateDbTabMeta = usePeekStore((s) => s.updateDbTabMeta);
  const updateMetaRef =
    useRef<(id: string, patch: Partial<DbGlassTabMeta>) => void>(storeUpdateDbTabMeta);
  updateMetaRef.current = onUpdateMeta
    ? (_id: string, patch: Partial<DbGlassTabMeta>) => onUpdateMeta(patch)
    : storeUpdateDbTabMeta;
  const tableName = meta.tableName ?? '';
  const schemaName = meta.schemaName ?? null;
  const lastClickedRowRef = useRef<number | null>(null);
  const { mounted: inspectorMounted, phase: inspectorPhase } = usePresence(inspectorOpen, 160);
  const exportBtnRef = useRef<HTMLButtonElement | null>(null);
  const [exportMenuOpen, setExportMenuOpen] = useState(false);
  const editingCellRef = useRef(editingCell);
  editingCellRef.current = editingCell;

  const [ctxTarget, setCtxTarget] = useState<DbCellContextTarget | null>(null);
  const [scrollEl, setScrollEl] = useState<HTMLDivElement | null>(null);

  const fetchPage = useTablePage(model, tabId, meta, updateMetaRef);

  const activeResultSet = isCustomResult
    ? (customExec.resultSets[activeResultSetIdx] ?? null)
    : data;
  const rows = activeResultSet?.rows ?? [];
  const columns = activeResultSet?.columns ?? [];
  const filteredRowEntries = useMemo(() => {
    const q = quickSearch.trim().toLowerCase();
    if (!q) return rows.map((row, origIdx) => ({ origIdx, row }));
    return rows.reduce<Array<{ origIdx: number; row: DbCellValue[] }>>((acc, row, origIdx) => {
      if (row.some((cell) => !cell.isNull && (cell.text ?? '').toLowerCase().includes(q))) {
        acc.push({ origIdx, row });
      }
      return acc;
    }, []);
  }, [quickSearch, rows]);

  const range = useVirtualRows(
    scrollEl,
    filteredRowEntries.length,
    30,
    `${connection.id}:${tableName}:${page}:${pageSize}:${quickSearch}:${isCustomResult ? activeResultSetIdx : 'tbl'}`,
  );
  const visibleSlice = filteredRowEntries.slice(range.startIndex, range.endIndex);

  const lastInspectorRef = useRef<{ colName: string; dataType: string; value: DbCellValue } | null>(
    null,
  );
  const currentInspector = useMemo(() => {
    if (!activeCell) return null;
    const col = columns[activeCell.colIdx];
    const row = rows[activeCell.rowIdx];
    if (!col || !row) return null;
    const stagedVal = staged[`row:${activeCell.rowIdx}`]?.changes[col.name];
    const val = stagedVal ?? row[activeCell.colIdx];
    if (!val) return null;
    return { colName: col.name, dataType: col.dataType, value: val };
  }, [activeCell, columns, rows, staged]);
  if (currentInspector) {
    lastInspectorRef.current = currentInspector;
  }
  const activeInspector = currentInspector ?? lastInspectorRef.current;

  const tableMeta = useMemo(() => {
    for (const sc of schemaTree?.schemas ?? []) {
      if (schemaName && sc.schemaName !== schemaName) continue;
      const found = [...sc.tables, ...sc.views].find((tbl) => tbl.name === tableName);
      if (found) return found;
    }
    return null;
  }, [schemaTree, schemaName, tableName]);

  const tableColMap = useMemo(() => {
    const map: Record<string, DbColumnMeta> = {};
    if (!isCustomResult && tableMeta) {
      for (const c of tableMeta.columns) {
        map[c.name] = c;
      }
    }
    return map;
  }, [isCustomResult, tableMeta]);

  const resolveColWidth = (col: QueryColumnMeta): number =>
    colWidths[col.name] ??
    computeDefaultColumnWidth(
      col.name,
      tableColMap[col.name]?.dataType ?? col.dataType,
      col.isPrimaryKey,
    );

  const startColumnResize = (
    col: QueryColumnMeta,
    initialWidth: number,
    e: ReactMouseEvent<HTMLDivElement>,
  ) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const startX = e.clientX;
    trackResize('col-resize', (moveEvt) => {
      const nextW = Math.min(560, Math.max(72, initialWidth + (moveEvt.clientX - startX)));
      set('colWidths', (prev) => ({ ...prev, [col.name]: nextW }));
    });
  };

  const effectiveReadOnly =
    committing ||
    isCustomResult ||
    (connection.envTag === 'prod' ? (session?.effectiveReadOnly ?? true) : connection.readOnly);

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
    set('staged', (prev) => {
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
    set('editingCell', null);
  };

  const handleMarkDelete = () => {
    const picked = Object.entries(selectedRows)
      .filter(([, v]) => v)
      .map(([k]) => Number(k));
    if (picked.length === 0) return;
    set('staged', (prev) => {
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
    set('staged', (prev) => ({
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

  const toMutationsFromMap = (map: Record<string, StagedEdit>): CellMutation[] =>
    Object.values(map).map((item) => ({
      kind: item.kind,
      schema: schemaName,
      table: tableName,
      primaryKeys: item.primaryKeys,
      values: item.changes,
    }));

  const toMutations = (): CellMutation[] => toMutationsFromMap(staged);

  const resetRowSelectionAndScroll = () => {
    set('selectedRows', {});
    lastClickedRowRef.current = null;
    scrollEl?.scrollTo({ top: 0 });
  };

  const runWithStagedGuard = (action: () => void) => {
    if (read().committing) return;
    const count = Object.keys(tableStaged).length + (tableEdit ? 1 : 0);
    if (count === 0) {
      resetRowSelectionAndScroll();
      action();
      return;
    }
    requestConfirm({
      title: t('confirm.closeTitle'),
      body: `${t('db.stagedCount', { count })} — ${t('db.rollbackMutationsBtn')}?`,
      onConfirm: () => {
        editingCellRef.current = null;
        set('editingCell', null);
        set('staged', {});
        set('sqlPreview', null);
        resetRowSelectionAndScroll();
        action();
      },
    });
  };

  const handlePreviewSql = async () => {
    try {
      const res = await dbPreviewMutations(connection.id, toMutations());
      set('sqlPreview', res.statements);
    } catch (err: unknown) {
      showToast(formatAppError(normalizeIpcError(err), t), 'error');
    }
  };

  const commitMutationsMap = async (map: Record<string, StagedEdit>) => {
    if (read().committing || !Object.keys(map).length) return;
    set('committing', true);
    try {
      const receipt = await dbApplyMutations(connection.id, toMutationsFromMap(map));
      showToast(t('db.mutationsCommittedToast', { count: Number(receipt.appliedRows) }), 'info');
      const remaining = Object.fromEntries(
        Object.entries(read().staged).filter(([id, edit]) => map[id] !== edit),
      );
      set('staged', remaining);
      set('sqlPreview', null);
      set('selectedRows', {});
      lastClickedRowRef.current = null;
      if (!Object.keys(remaining).length) await fetchPage();
      void refreshSchemaSilent(connection.id);
    } catch (err: unknown) {
      showToast(formatAppError(normalizeIpcError(err), t), 'error');
    } finally {
      set('committing', false);
    }
  };

  const handleCommitStaged = async () => commitMutationsMap(staged);

  const resolveEffectiveRow = (rIdx: number): DbCellValue[] => {
    const baseRow = rows[rIdx] ?? [];
    const stagedRow = staged[`row:${rIdx}`];
    if (!stagedRow) return baseRow;
    return columns.map(
      (col, ci) =>
        stagedRow.changes[col.name] ??
        baseRow[ci] ?? { cellType: 'null', text: null, isNull: true },
    );
  };

  const handleCopyCellValue = async () => {
    if (!ctxTarget || ctxTarget.rowIdx === null || ctxTarget.colIdx === null) return;
    const effectiveRow = resolveEffectiveRow(ctxTarget.rowIdx);
    const cell = effectiveRow[ctxTarget.colIdx];
    await copyWithToast(formatCellCopyText(cell), t('db.valueCopiedToast'));
  };

  const handleCopyContextRow = async (fmt: CopyRowFormat) => {
    if (!ctxTarget || ctxTarget.rowIdx === null) return;
    const selectedIndices = Object.entries(selectedRows)
      .filter(([, v]) => v)
      .map(([k]) => Number(k))
      .sort((a, b) => a - b);
    const targetIndices =
      selectedRows[ctxTarget.rowIdx] && selectedIndices.length > 1
        ? selectedIndices
        : [ctxTarget.rowIdx];
    const targetRows = targetIndices.map((idx) => resolveEffectiveRow(idx));
    const exportName = tableName || 'result';
    const text = formatRowsAs(fmt, columns, targetRows, exportName);
    await copyWithToast(text, t('db.rowCopiedToast', { format: fmt.toUpperCase() }));
  };

  const handleCopyColumn = async () => {
    if (!ctxTarget || ctxTarget.colIdx === null) return;
    const selectedIndices = Object.entries(selectedRows)
      .filter(([, v]) => v)
      .map(([k]) => Number(k))
      .sort((a, b) => a - b);
    const targetRows =
      selectedIndices.length > 1
        ? selectedIndices.map((idx) => resolveEffectiveRow(idx))
        : rows.map((_, idx) => resolveEffectiveRow(idx));
    const colLabel = ctxTarget.colName ?? columns[ctxTarget.colIdx]?.name ?? '';
    const text = formatColumnValues(ctxTarget.colIdx, targetRows);
    await copyWithToast(
      text,
      t('db.columnCopiedToast', { column: colLabel, count: targetRows.length }),
    );
  };

  const handleCopyColumnName = async () => {
    if (!ctxTarget?.colName) return;
    await copyWithToast(ctxTarget.colName, t('db.valueCopiedToast'));
  };

  const generatedTableSql = useMemo(() => {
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
    return `SELECT * FROM ${qTbl}${whereSql}${orderSql}\nLIMIT ${pageSize} OFFSET ${page * pageSize};`;
  }, [connection.engine, schemaName, tableName, filters, sort, page, pageSize]);

  const effectiveSqlText = customSqlDraft ?? generatedTableSql;

  const handleSqlExecResult = useCallback(
    (res: DbQueryExecResult, ranSql: string) => {
      if (/\b(?:create|alter|drop|truncate)\b/i.test(ranSql)) {
        void refreshSchemaSilent(connection.id);
      }
      const hasResultColumns = res.resultSets.some((rs) => rs.columns.length > 0);
      if (hasResultColumns) {
        set('customExec', res);
        set('activeResultSetIdx', 0);
        set('selectedRows', {});
      } else {
        const affected = res.resultSets.reduce((sum, rs) => sum + Number(rs.affectedRows), 0);
        set('customExec', null);
        showToast(t('db.affectedRows', { count: affected, ms: Number(res.elapsedMs) }), 'info');
        const table = read();
        if (!table.editingCell && Object.keys(table.staged).length === 0) void fetchPage();
      }
    },
    [connection.id, fetchPage, refreshSchemaSilent, showToast, t, set, read],
  );

  const handleResetToTable = useCallback(() => {
    set('customExec', null);
    set('activeResultSetIdx', 0);
    set('customSqlDraft', null);
    updateMetaRef.current(tabId, { draftSql: '' });
  }, [tabId, set]);

  const stagedCount = Object.keys(staged).length;
  const selectedRowIndices = Object.entries(selectedRows)
    .filter(([, v]) => v)
    .map(([k]) => Number(k));
  const totalRows = Number(data?.totalRows ?? rows.length);
  const totalPages = Math.max(1, Math.ceil(totalRows / pageSize));
  const showFilterDrawer = viewMode === 'data' && (filterBarOpen || filters.length > 0);

  const ensureVisIdxVisible = (targetVisIdx: number) => {
    if (!scrollEl) return;
    const headerH = 30;
    const rowTop = targetVisIdx * 30;
    const rowBottom = rowTop + 30;
    const viewTop = scrollEl.scrollTop;
    const viewBottom = viewTop + Math.max(30, scrollEl.clientHeight - headerH);
    if (rowTop < viewTop) {
      scrollEl.scrollTo({ top: rowTop });
    } else if (rowBottom > viewBottom) {
      scrollEl.scrollTo({ top: rowBottom - Math.max(30, scrollEl.clientHeight - headerH) });
    }
  };

  const handleGridKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (read().committing) return;
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
      if (editingCellRef.current) {
        e.preventDefault();
        const { rowIdx, colName, draft } = editingCellRef.current;
        const key = `row:${rowIdx}`;
        const nextVal: DbCellValue = { cellType: 'text', text: draft, isNull: false };
        const cur = staged[key];
        const merged: Record<string, StagedEdit> = {
          ...staged,
          [key]: cur
            ? { ...cur, changes: { ...cur.changes, [colName]: nextVal } }
            : {
                rowKey: key,
                rowIdx,
                kind: 'update',
                primaryKeys: extractPkMap(rowIdx),
                changes: { [colName]: nextVal },
              },
        };
        editingCellRef.current = null;
        set('editingCell', null);
        set('staged', merged);
        void commitMutationsMap(merged);
        return;
      }
      if (stagedCount > 0) {
        e.preventDefault();
        void handleCommitStaged();
        return;
      }
    }
    if (editingCellRef.current) return;
    if (!activeCell || filteredRowEntries.length === 0 || columns.length === 0) return;
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'c') {
      e.preventDefault();
      const effectiveRow = resolveEffectiveRow(activeCell.rowIdx);
      void copyWithToast(
        formatCellCopyText(effectiveRow[activeCell.colIdx]),
        t('db.valueCopiedToast'),
      );
      return;
    }
    if (e.key === ' ') {
      e.preventDefault();
      set('inspectorOpen', (v) => !v);
      return;
    }
    if (e.key === 'Enter' && !effectiveReadOnly) {
      e.preventDefault();
      const col = columns[activeCell.colIdx];
      if (!col) return;
      const cell = resolveEffectiveRow(activeCell.rowIdx)[activeCell.colIdx];
      const initialEdit = {
        rowIdx: activeCell.rowIdx,
        colName: col.name,
        draft: cell?.isNull ? '' : (cell?.text ?? ''),
      };
      editingCellRef.current = initialEdit;
      set('editingCell', initialEdit);
      return;
    }
    const visIdx = filteredRowEntries.findIndex((item) => item.origIdx === activeCell.rowIdx);
    const curVis = visIdx >= 0 ? visIdx : 0;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      const nextVis = Math.min(filteredRowEntries.length - 1, curVis + 1);
      const nextEntry = filteredRowEntries[nextVis];
      if (nextEntry) {
        set('activeCell', { rowIdx: nextEntry.origIdx, colIdx: activeCell.colIdx });
        ensureVisIdxVisible(nextVis);
      }
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      const prevVis = Math.max(0, curVis - 1);
      const prevEntry = filteredRowEntries[prevVis];
      if (prevEntry) {
        set('activeCell', { rowIdx: prevEntry.origIdx, colIdx: activeCell.colIdx });
        ensureVisIdxVisible(prevVis);
      }
    } else if (e.key === 'ArrowRight') {
      e.preventDefault();
      set('activeCell', {
        rowIdx: activeCell.rowIdx,
        colIdx: Math.min(columns.length - 1, activeCell.colIdx + 1),
      });
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault();
      set('activeCell', { rowIdx: activeCell.rowIdx, colIdx: Math.max(0, activeCell.colIdx - 1) });
    }
  };

  return (
    <div className="flex h-full min-h-0 flex-col overflow-hidden">
      <DbProdBanner connection={connection} session={session} />

      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-subtle bg-sidebar/55 px-3 py-1.5 text-[11px]">
        <div className="flex flex-wrap items-center gap-2">
          <SegmentedControl
            value={viewMode}
            onChange={(value) => set('viewMode', value)}
            ariaLabel={tableName}
            options={[
              { id: 'data', label: t('db.viewModeData') },
              { id: 'structure', label: t('db.viewModeStructure') },
              { id: 'ddl', label: t('db.viewModeDdl') },
            ]}
          />

          {viewMode === 'data' ? (
            <>
              <button
                type="button"
                onClick={() => set('filterBarOpen', (v) => !v)}
                className={[
                  'inline-flex h-[26px] cursor-pointer items-center gap-1.5 rounded-skin-sm border px-2.5 text-[11px] font-medium transition-colors',
                  showFilterDrawer
                    ? 'border-accent/45 bg-active text-accent-alt'
                    : 'border-subtle text-secondary hover:bg-hover hover:text-primary',
                ].join(' ')}
              >
                <SkinIcon name="command-palette" size={14} packId={packId} />
                <span>{t('db.filterToggleBtn')}</span>
                {filters.length > 0 ? (
                  <span className="rounded-full bg-accent/25 px-1.5 text-[9.5px] font-semibold text-accent-alt tabular-nums-strict">
                    {filters.length}
                  </span>
                ) : null}
              </button>

              <div className="skin-input flex h-[26px] w-[176px] items-center gap-1.5 px-2">
                <SkinIcon name="search" size={14} packId={packId} className="shrink-0 text-muted" />
                <input
                  type="text"
                  value={quickSearch}
                  onChange={(e) => set('quickSearch', e.target.value)}
                  placeholder={t('db.quickSearchPlaceholder')}
                  className="min-w-0 flex-1 bg-transparent text-[11px] text-primary placeholder:text-muted outline-none"
                />
                {quickSearch ? (
                  <button
                    type="button"
                    aria-label={t('pane.closeAria')}
                    onClick={() => set('quickSearch', '')}
                    className="inline-flex cursor-pointer items-center text-muted hover:text-primary"
                  >
                    <SkinIcon name="close" size={14} packId={packId} />
                  </button>
                ) : null}
              </div>
            </>
          ) : null}
        </div>

        <div className="flex items-center gap-1.5">
          {viewMode === 'data' && isCustomResult ? (
            <div className="flex items-center gap-1">
              <span className="rounded-skin-sm bg-active px-2 py-0.5 font-medium text-accent-alt">
                {t('db.customSqlActiveBadge')}
              </span>
              {customExec.resultSets.length > 1
                ? customExec.resultSets.map((_rs, idx) => (
                    <button
                      // biome-ignore lint/suspicious/noArrayIndexKey: positional result set index
                      key={idx}
                      type="button"
                      onClick={() => set('activeResultSetIdx', idx)}
                      className={[
                        'h-[24px] cursor-pointer rounded-skin-sm px-2 text-[10.5px]',
                        activeResultSetIdx === idx
                          ? 'bg-active font-medium text-primary'
                          : 'border border-subtle text-muted hover:text-primary',
                      ].join(' ')}
                    >
                      {t('db.resultSetTab', { idx: idx + 1 })}
                    </button>
                  ))
                : null}
              <button
                type="button"
                onClick={handleResetToTable}
                className="skin-btn-secondary h-[26px] cursor-pointer px-2 text-[11px]"
              >
                {t('db.sqlResetToTableBtn')}
              </button>
            </div>
          ) : null}

          {viewMode === 'data' ? (
            <>
              {!effectiveReadOnly ? (
                <>
                  <button
                    type="button"
                    onClick={handleAddBlankRow}
                    className="skin-btn-secondary inline-flex h-[26px] cursor-pointer items-center gap-1 px-2.5 text-[11px] font-medium"
                  >
                    <SkinIcon name="plus" size={14} packId={packId} />
                    <span>{t('db.addRowBtn')}</span>
                  </button>
                  {selectedRowIndices.length > 0 ? (
                    <button
                      type="button"
                      onClick={handleMarkDelete}
                      className="skin-btn-danger h-[26px] cursor-pointer px-2.5 text-[11px] font-medium"
                    >
                      {t('db.deleteRowBtn')} ({selectedRowIndices.length})
                    </button>
                  ) : null}
                </>
              ) : null}

              <button
                ref={exportBtnRef}
                type="button"
                onClick={() => setExportMenuOpen((v) => !v)}
                className="skin-btn-secondary inline-flex h-[26px] cursor-pointer items-center gap-1 px-2.5 text-[11px]"
              >
                <span>{t('db.exportMenuBtn')}</span>
                <SkinIcon name="chevron-down" size={14} packId={packId} className="text-muted" />
              </button>
              <FloatingMenu
                open={exportMenuOpen}
                onClose={() => setExportMenuOpen(false)}
                anchorRef={exportBtnRef}
                minWidth={136}
              >
                {(['csv', 'json', 'sql'] as const).map((fmt) => (
                  <button
                    key={fmt}
                    type="button"
                    onClick={() => {
                      setExportMenuOpen(false);
                      const exportRows = filteredRowEntries.map((x) =>
                        resolveEffectiveRow(x.origIdx),
                      );
                      const out = formatRowsAs(fmt, columns, exportRows, tableName || 'result');
                      void copyWithToast(
                        out,
                        t('db.rowCopiedToast', { format: fmt.toUpperCase() }),
                      );
                    }}
                    className="flex w-full cursor-pointer items-center justify-between rounded-skin-sm px-2.5 py-1.5 text-left text-[11px] text-secondary hover:bg-hover hover:text-primary"
                  >
                    {fmt === 'csv'
                      ? t('db.exportCsvBtn')
                      : fmt === 'json'
                        ? t('db.exportJsonBtn')
                        : t('db.exportSqlBtn')}
                  </button>
                ))}
              </FloatingMenu>

              <button
                type="button"
                onClick={() => set('inspectorOpen', (v) => !v)}
                className={[
                  'h-[26px] cursor-pointer rounded-skin-sm border px-2 text-[11px] transition-colors',
                  inspectorOpen
                    ? 'border-accent/45 bg-active text-accent-alt'
                    : 'border-subtle text-secondary hover:bg-hover hover:text-primary',
                ].join(' ')}
              >
                {t('db.inspectorToggleBtn')}
              </button>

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
            </>
          ) : tableMeta ? (
            <>
              <DbFeedMenu
                label={t('db.feedDdlToAi')}
                compact
                buildPayload={() =>
                  `-- Table DDL (${connection.name})\n${buildTableDdlSnippet(tableMeta)}`
                }
              />
              {viewMode === 'structure' ? (
                !effectiveReadOnly ? (
                  <button
                    type="button"
                    onClick={() =>
                      openDbTab({
                        kind: 'db-designer',
                        title: t('db.designerTabTitle', { table: tableName }),
                        connectionId: connection.id,
                        schemaName,
                        tableName,
                        envTag: connection.envTag,
                      })
                    }
                    className="skin-btn-secondary h-[26px] cursor-pointer px-2.5 text-[11px] font-medium"
                  >
                    {t('db.editTableStructureBtn')}
                  </button>
                ) : null
              ) : (
                <button
                  type="button"
                  onClick={() =>
                    void copyWithToast(buildTableDdlSnippet(tableMeta), t('db.valueCopiedToast'))
                  }
                  className="skin-btn-primary h-[26px] cursor-pointer px-3 text-[11px] font-medium"
                >
                  {t('db.copyDdlBtn')}
                </button>
              )}
            </>
          ) : null}

          <button
            type="button"
            onClick={() => {
              if (viewMode !== 'data') void refreshSchemaSilent(connection.id);
              runWithStagedGuard(() => void fetchPage());
            }}
            data-tooltip={t('db.refreshSchema')}
            className="cursor-pointer rounded-skin-sm p-1.5 text-muted hover:bg-hover hover:text-primary"
          >
            <SkinIcon
              name="resume-session"
              size={14}
              packId={packId}
              className={loading ? 'animate-spin' : undefined}
            />
          </button>
        </div>
      </div>

      <div
        className={['accordion-grid', !showFilterDrawer ? 'pointer-events-none' : ''].join(' ')}
        data-open={showFilterDrawer ? 'true' : 'false'}
        aria-hidden={!showFilterDrawer}
      >
        <div>
          <div className="flex flex-wrap items-center gap-1.5 border-b border-subtle bg-sidebar/35 px-3 py-1.5 text-[11px]">
            <Select
              value={draftCol}
              onChange={(value) => set('draftCol', value)}
              size="sm"
              ariaLabel={t('db.openTable')}
              options={columns.map((c) => ({ value: c.name, label: c.name }))}
            />
            <Select
              value={draftOp}
              onChange={(val) => set('draftOp', val as DbFilterOp)}
              size="sm"
              ariaLabel={t('db.filterToggleBtn')}
              options={FILTER_OPS.map((op) => ({ value: op.id, label: op.label }))}
            />
            {draftOp !== 'is-null' && draftOp !== 'is-not-null' ? (
              <input
                type="text"
                value={draftVal}
                onChange={(e) => set('draftVal', e.target.value)}
                onKeyDown={(e) => {
                  if (!isImeComposing(e) && e.key === 'Enter' && draftCol) {
                    set('filters', (prev) => [
                      ...prev,
                      { column: draftCol, op: draftOp, value: draftVal },
                    ]);
                    set('draftVal', '');
                    set('page', 0);
                  }
                }}
                placeholder={t('db.filterValuePlaceholder')}
                className="skin-input h-[24px] w-[160px] px-2 font-mono text-[11px] text-primary placeholder:text-muted outline-none"
              />
            ) : null}
            <button
              type="button"
              onClick={() => {
                if (!draftCol) return;
                runWithStagedGuard(() => {
                  set('filters', (prev) => [
                    ...prev,
                    { column: draftCol, op: draftOp, value: draftVal },
                  ]);
                  set('draftVal', '');
                  set('page', 0);
                });
              }}
              className="skin-btn-primary h-[24px] cursor-pointer px-2.5 text-[11px] font-medium"
            >
              {t('db.filterAddBtn')}
            </button>

            {filters.map((f, idx) => (
              <span
                key={`${f.column}-${f.op}-${idx}`}
                className="inline-flex items-center gap-1 rounded-skin-sm border border-accent/35 bg-active/65 px-2 py-0.5 font-mono text-[10.5px] text-primary"
              >
                <span className="text-accent-alt">{f.column}</span>
                <span className="text-muted">{f.op}</span>
                <span>{f.value}</span>
                <button
                  type="button"
                  aria-label={t('pane.closeAria')}
                  onClick={() =>
                    runWithStagedGuard(() => {
                      set('filters', (prev) => prev.filter((_, i) => i !== idx));
                      set('page', 0);
                    })
                  }
                  className="ml-0.5 inline-flex cursor-pointer items-center text-muted hover:text-primary"
                >
                  <SkinIcon name="close" size={14} packId={packId} />
                </button>
              </span>
            ))}

            {filters.length > 0 ? (
              <button
                type="button"
                onClick={() =>
                  runWithStagedGuard(() => {
                    set('filters', []);
                    set('page', 0);
                  })
                }
                className="cursor-pointer rounded-skin-sm px-2 py-0.5 text-[10.5px] text-muted hover:bg-hover hover:text-primary"
              >
                {t('db.filterClearAllBtn')}
              </button>
            ) : null}
          </div>
        </div>
      </div>

      {viewMode !== 'data' ? (
        <DbTableStructurePane
          mode={viewMode}
          connection={connection}
          schemaName={schemaName}
          tableMeta={tableMeta}
          onOpenDbTab={openDbTab}
        />
      ) : (
        <div className="flex min-h-0 flex-1 overflow-hidden">
          <div
            inert={committing}
            aria-busy={committing}
            ref={setScrollEl}
            // biome-ignore lint/a11y/noNoninteractiveTabindex: virtual table grid receives keyboard focus
            tabIndex={0}
            onKeyDown={handleGridKeyDown}
            className="db-grid-shell min-w-0 flex-1 overflow-auto outline-none"
          >
            {loading && !data ? (
              <div className="flex h-full items-center justify-center text-[12px] text-muted">
                {t('peek.loading')}
              </div>
            ) : (
              <div className="min-w-max">
                <div className="db-grid-header sticky top-0 z-20 flex h-[30px] text-[11.5px] font-semibold text-primary select-none">
                  <button
                    type="button"
                    onClick={() => {
                      const allSelected =
                        filteredRowEntries.length > 0 &&
                        filteredRowEntries.every((item) => selectedRows[item.origIdx]);
                      if (allSelected) {
                        set('selectedRows', {});
                      } else {
                        const next: Record<number, boolean> = {};
                        for (const item of filteredRowEntries) next[item.origIdx] = true;
                        set('selectedRows', next);
                      }
                    }}
                    className="db-grid-gutter sticky left-0 z-30 flex w-[46px] shrink-0 cursor-pointer items-center justify-center font-mono text-[10.5px] text-muted hover:text-primary"
                  >
                    #
                  </button>
                  {columns.map((col, ci) => {
                    const sorted = sort?.column === col.name;
                    const colW = resolveColWidth(col);
                    const effType = tableColMap[col.name]?.dataType ?? col.dataType;
                    const typeBadge = resolveColumnTypeBadge(effType);
                    const headerTooltip = buildColumnHeaderTooltip(col, tableColMap[col.name], {
                      formatType: (tp) => t('db.colTooltipType', { type: tp }),
                      formatComment: (cm) => t('db.colTooltipComment', { comment: cm }),
                      formatFk: (tg) => t('db.colTooltipFk', { target: tg }),
                      nullable: t('db.colNullable'),
                      notNull: t('db.colNotNull'),
                      primaryKey: t('db.colPrimaryKey'),
                    });
                    return (
                      <div
                        key={col.name}
                        style={{ width: `${colW}px` }}
                        className="db-grid-cell flex shrink-0 items-center"
                      >
                        <button
                          type="button"
                          data-db-col-header={col.name}
                          data-tooltip={headerTooltip}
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
                          onClick={() =>
                            runWithStagedGuard(() => {
                              set('sort', (prev) =>
                                prev?.column === col.name
                                  ? prev.descending
                                    ? null
                                    : { column: col.name, descending: true }
                                  : { column: col.name, descending: false },
                              );
                              set('page', 0);
                            })
                          }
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
                              <span className="db-type-pill shrink-0">{typeBadge}</span>
                            )}
                            <span className="truncate font-mono">{col.name}</span>
                          </span>
                          {sorted ? (
                            <span className="shrink-0 text-[9.5px] text-accent-alt">
                              {sort?.descending ? '↓' : '↑'}
                            </span>
                          ) : null}
                        </button>
                        <div
                          role="presentation"
                          onMouseDown={(e) => startColumnResize(col, colW, e)}
                          onDoubleClick={(e) => {
                            e.stopPropagation();
                            const samples = rows.slice(0, 60).map((r) => r[ci]?.text);
                            const fitted = computeAutoFitColumnWidth(
                              col.name,
                              effType,
                              col.isPrimaryKey,
                              samples,
                            );
                            set('colWidths', (prev) => ({ ...prev, [col.name]: fitted }));
                          }}
                          className="-right-[3px] absolute top-0 bottom-0 z-20 w-[6px] cursor-col-resize after:absolute after:top-1.5 after:bottom-1.5 after:left-[2px] after:w-[2px] after:rounded-full after:bg-accent-alt after:opacity-0 after:transition-opacity hover:after:opacity-90"
                        />
                      </div>
                    );
                  })}
                </div>

                {Object.values(staged)
                  .filter((s) => s.kind === 'insert')
                  .map((ins) => (
                    <div
                      key={ins.rowKey}
                      className="flex h-[30px] border-b border-status-added/40 bg-status-added/12 font-mono text-[11.5px]"
                    >
                      <button
                        type="button"
                        data-tooltip={t('db.rollbackMutationsBtn')}
                        onClick={() =>
                          set('staged', (prev) => {
                            const next = { ...prev };
                            delete next[ins.rowKey];
                            return next;
                          })
                        }
                        className="db-grid-gutter sticky left-0 z-10 w-[46px] shrink-0 cursor-pointer px-1 text-center text-[11px] font-bold text-status-added hover:text-status-deleted"
                      >
                        +
                      </button>
                      {columns.map((col) => {
                        const val = ins.changes[col.name];
                        return (
                          <div
                            key={col.name}
                            style={{ width: `${resolveColWidth(col)}px` }}
                            className="flex shrink-0 items-center border-r border-subtle px-1.5"
                          >
                            <input
                              type="text"
                              placeholder={col.isPrimaryKey ? 'AUTO' : 'NULL'}
                              value={val && !val.isNull ? (val.text ?? '') : ''}
                              onChange={(e) => {
                                const nextText = e.target.value;
                                set('staged', (prev) => {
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

                {filteredRowEntries.length === 0 && !loading ? (
                  <div className="px-6 py-16 text-center text-[12px] text-muted">
                    {filters.length > 0 || quickSearch.trim()
                      ? t('db.emptyFilteredRows')
                      : t('db.emptyTableRows')}
                  </div>
                ) : (
                  <div style={{ height: `${range.totalHeight}px` }} className="relative">
                    <div style={{ transform: `translateY(${range.offsetTop}px)` }}>
                      {visibleSlice.map((entry, localIdx) => {
                        const visIdx = range.startIndex + localIdx;
                        const rowIdx = entry.origIdx;
                        const row = entry.row;
                        const stagedRow = staged[`row:${rowIdx}`];
                        const isSelected = Boolean(selectedRows[rowIdx]);
                        return (
                          <div
                            key={rowIdx}
                            data-even={visIdx % 2 === 1 ? 'true' : 'false'}
                            data-selected={isSelected ? 'true' : 'false'}
                            className={[
                              'db-grid-row flex h-[30px] items-stretch text-[12px]',
                              stagedRow?.kind === 'delete'
                                ? 'bg-status-deleted/15'
                                : stagedRow
                                  ? 'bg-status-modified/10'
                                  : '',
                            ].join(' ')}
                          >
                            <button
                              type="button"
                              onClick={(e) => {
                                if (e.shiftKey && lastClickedRowRef.current !== null) {
                                  const anchorVisIdx = filteredRowEntries.findIndex(
                                    (item) => item.origIdx === lastClickedRowRef.current,
                                  );
                                  if (anchorVisIdx >= 0) {
                                    const a = Math.min(anchorVisIdx, visIdx);
                                    const b = Math.max(anchorVisIdx, visIdx);
                                    set('selectedRows', (prev) => {
                                      const next = { ...prev };
                                      for (let k = a; k <= b; k += 1) {
                                        const item = filteredRowEntries[k];
                                        if (item) next[item.origIdx] = true;
                                      }
                                      return next;
                                    });
                                    return;
                                  }
                                }
                                set('selectedRows', (prev) => ({
                                  ...prev,
                                  [rowIdx]: !prev[rowIdx],
                                }));
                                lastClickedRowRef.current = rowIdx;
                              }}
                              onContextMenu={(e) => {
                                e.preventDefault();
                                e.stopPropagation();
                                setCtxTarget({
                                  x: e.clientX,
                                  y: e.clientY,
                                  rowIdx,
                                  colIdx: null,
                                  colName: null,
                                });
                              }}
                              className="db-grid-gutter sticky left-0 z-10 flex w-[46px] shrink-0 cursor-pointer items-center justify-center font-mono text-[10px] text-muted tabular-nums-strict hover:text-primary select-none"
                            >
                              {page * pageSize + rowIdx + 1}
                            </button>
                            {columns.map((col, ci) => {
                              const isCellModified = Boolean(
                                stagedRow && col.name in stagedRow.changes,
                              );
                              const cell = stagedRow?.changes[col.name] ?? row[ci];
                              const isEditing =
                                editingCell?.rowIdx === rowIdx && editingCell.colName === col.name;
                              const isCellActive =
                                (activeCell?.rowIdx === rowIdx && activeCell.colIdx === ci) ||
                                (ctxTarget?.rowIdx === rowIdx && ctxTarget.colIdx === ci);
                              const effType = tableColMap[col.name]?.dataType ?? col.dataType;
                              const isNumeric = isNumericColumnType(effType);
                              const dualTime =
                                cell && !cell.isNull && cell.text
                                  ? formatTimestampDual(cell.text)
                                  : null;
                              const tooltipText = dualTime
                                ? `${dualTime.local} | ${dualTime.utc}`
                                : (cell?.text ?? undefined);
                              const hasFkBtn = Boolean(
                                !isEditing &&
                                  col.fkTargetTable &&
                                  cell &&
                                  !cell.isNull &&
                                  cell.text,
                              );

                              return (
                                <div
                                  key={col.name}
                                  data-db-cell={`${rowIdx}:${ci}`}
                                  data-active={isCellActive ? 'true' : 'false'}
                                  data-modified={isCellModified ? 'true' : 'false'}
                                  data-tooltip={tooltipText}
                                  onContextMenu={(e) => {
                                    e.preventDefault();
                                    e.stopPropagation();
                                    set('activeCell', { rowIdx, colIdx: ci });
                                    setCtxTarget({
                                      x: e.clientX,
                                      y: e.clientY,
                                      rowIdx,
                                      colIdx: ci,
                                      colName: col.name,
                                    });
                                  }}
                                  onClick={() => set('activeCell', { rowIdx, colIdx: ci })}
                                  onKeyDown={(e) => {
                                    if (e.key === 'Enter' || e.key === ' ') {
                                      set('activeCell', { rowIdx, colIdx: ci });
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
                                    set('editingCell', initialEdit);
                                  }}
                                  style={{ width: `${resolveColWidth(col)}px` }}
                                  className={[
                                    'db-grid-cell flex shrink-0 items-center gap-1 px-2.5',
                                    stagedRow?.kind === 'delete' ? 'line-through opacity-75' : '',
                                    !isEditing && !hasFkBtn && isNumeric && cell && !cell.isNull
                                      ? 'justify-end'
                                      : 'justify-between',
                                  ].join(' ')}
                                >
                                  {isEditing ? (
                                    <div className="flex w-full items-center gap-1">
                                      <input
                                        type="text"
                                        // biome-ignore lint/a11y/noAutofocus: inline cell edit focuses immediately
                                        autoFocus
                                        value={editingCell.draft}
                                        onChange={(e) => {
                                          const nextEdit = {
                                            ...editingCell,
                                            draft: e.target.value,
                                          };
                                          editingCellRef.current = nextEdit;
                                          set('editingCell', nextEdit);
                                        }}
                                        onBlur={() => commitCellEdit()}
                                        onKeyDown={(e) => {
                                          if (e.nativeEvent.isComposing || e.keyCode === 229)
                                            return;
                                          if (e.key === 'Enter') {
                                            e.stopPropagation();
                                            commitCellEdit();
                                          } else if (e.key === 'Escape') {
                                            e.stopPropagation();
                                            editingCellRef.current = null;
                                            set('editingCell', null);
                                          }
                                        }}
                                        className="skin-input h-[22px] min-w-0 flex-1 px-1.5 font-mono text-[11.5px] text-primary outline-none"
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
                                    <DbCellValueBadge cell={cell} dataType={effType} />
                                  )}

                                  {hasFkBtn ? (
                                    <button
                                      type="button"
                                      data-tooltip={t('db.fkJumpBtn', {
                                        table: col.fkTargetTable ?? '',
                                      })}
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
                                              value: cell?.text ?? '',
                                            },
                                          ],
                                          envTag: connection.envTag,
                                        });
                                      }}
                                      className="inline-flex shrink-0 cursor-pointer items-center rounded-[3px] bg-hover/70 p-0.5 text-accent-alt hover:bg-active"
                                    >
                                      <SkinIcon name="tunnel-link" size={14} packId={packId} />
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
                )}
              </div>
            )}
          </div>

          {inspectorMounted && activeInspector ? (
            <div
              data-phase={inspectorPhase}
              className="drawer-slide-right flex w-[280px] shrink-0 flex-col border-l border-subtle bg-sidebar/75"
            >
              <div className="flex items-center justify-between gap-2 border-b border-subtle px-3 py-2 text-[11px]">
                <span className="truncate font-semibold text-primary">
                  {t('db.inspectorTitle')} · {activeInspector.colName}
                </span>
                <div className="flex shrink-0 items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() =>
                      void copyWithToast(
                        formatCellCopyText(activeInspector.value),
                        t('db.valueCopiedToast'),
                      )
                    }
                    className="cursor-pointer rounded-skin-sm px-1.5 py-0.5 text-[10.5px] text-accent-alt hover:bg-hover"
                  >
                    {t('db.ctxCopyValue')}
                  </button>
                  <IconButton
                    variant="ghost"
                    label={t('pane.closeAria')}
                    onClick={() => set('inspectorOpen', false)}
                    className="h-[22px] w-[22px] px-0"
                  >
                    <SkinIcon name="close" size={14} packId={packId} />
                  </IconButton>
                </div>
              </div>
              <div className="flex-1 space-y-2.5 overflow-y-auto p-3 font-mono text-[11px] text-primary">
                <div className="flex items-center gap-1.5 text-[10px] text-muted">
                  <span className="rounded-[3px] bg-hover px-1.5 py-0.5 text-accent-alt">
                    {activeInspector.dataType}
                  </span>
                  <span>· {activeInspector.value.cellType}</span>
                </div>
                {tableColMap[activeInspector.colName]?.comment ? (
                  <div className="skin-card-section px-2.5 py-1.5 font-ui text-[11px] text-secondary">
                    {tableColMap[activeInspector.colName]?.comment}
                  </div>
                ) : null}
                {activeInspector.value.isNull ? (
                  <div className="italic text-muted">NULL</div>
                ) : (
                  <>
                    {formatTimestampDual(activeInspector.value.text ?? '') ? (
                      <div className="skin-card-section space-y-0.5 p-2 text-[10.5px] text-accent-alt">
                        <div>
                          {t('db.inspectorLocalLabel')}:{' '}
                          {formatTimestampDual(activeInspector.value.text ?? '')?.local}
                        </div>
                        <div>
                          {t('db.inspectorUtcLabel')}:{' '}
                          {formatTimestampDual(activeInspector.value.text ?? '')?.utc}
                        </div>
                      </div>
                    ) : null}
                    <pre className="skin-card-section whitespace-pre-wrap break-all p-2.5 select-text">
                      {activeInspector.value.cellType === 'json'
                        ? (() => {
                            try {
                              return JSON.stringify(
                                JSON.parse(activeInspector.value.text ?? ''),
                                null,
                                2,
                              );
                            } catch {
                              return activeInspector.value.text;
                            }
                          })()
                        : activeInspector.value.text}
                    </pre>
                  </>
                )}
              </div>
            </div>
          ) : null}
        </div>
      )}

      {sqlPreview ? (
        <DbSqlCodeBlock
          code={sqlPreview.join('\n')}
          fillHeight={false}
          className="panel-content-enter max-h-[150px] shrink-0 overflow-hidden border-t border-strong bg-drawer"
        />
      ) : null}

      <DbTableSqlDrawer
        connection={connection}
        schemaTree={schemaTree}
        tableMeta={tableMeta}
        sqlText={effectiveSqlText}
        hasCustomSqlOrResult={customSqlDraft !== null || isCustomResult}
        onSqlChange={(nextSql) => {
          set('customSqlDraft', nextSql);
          updateMetaRef.current(tabId, { draftSql: nextSql });
        }}
        onExecResult={handleSqlExecResult}
        onResetToTable={handleResetToTable}
      />

      <div className="flex h-[30px] shrink-0 items-center justify-between border-t border-subtle bg-sidebar/75 px-3 text-[11px] text-muted">
        <div className="flex items-center gap-2">
          {stagedCount > 0 ? (
            <>
              <span className="font-medium text-status-modified">
                {t('db.stagedCount', { count: stagedCount })}
              </span>
              <button
                type="button"
                onClick={() => void handlePreviewSql()}
                className="skin-btn-secondary h-[22px] cursor-pointer px-2 text-[10.5px]"
              >
                {t('db.previewSqlBtn')}
              </button>
              <button
                type="button"
                disabled={committing}
                onClick={() => void handleCommitStaged()}
                className="skin-btn-primary inline-flex h-[22px] cursor-pointer items-center gap-1.5 px-2.5 text-[10.5px] font-medium"
              >
                <span>{t('db.commitMutationsBtn')}</span>
                <Keycap keys={getShortcutKeycaps('peek.save')} />
              </button>
              <button
                type="button"
                disabled={committing}
                onClick={() => {
                  set('staged', {});
                  set('sqlPreview', null);
                }}
                className="cursor-pointer rounded-skin-sm px-2 py-0.5 text-[10.5px] text-status-deleted hover:bg-hover"
              >
                {t('db.rollbackMutationsBtn')}
              </button>
            </>
          ) : (
            <>
              <span className="font-mono tabular-nums-strict">
                {activeResultSet
                  ? t('db.affectedRows', {
                      count: filteredRowEntries.length,
                      ms: Number(customExec ? customExec.elapsedMs : activeResultSet.elapsedMs),
                    })
                  : ''}
              </span>
              {selectedRowIndices.length > 0 ? (
                <span className="rounded-full bg-active px-2 py-0.5 font-mono text-[10px] font-medium text-accent-alt tabular-nums-strict">
                  {t('db.selectedRowsBadge', { count: selectedRowIndices.length })}
                </span>
              ) : null}
            </>
          )}
        </div>

        {!isCustomResult && viewMode === 'data' ? (
          <div className="flex items-center gap-2 font-mono">
            <Select
              value={String(pageSize)}
              onChange={(val) =>
                runWithStagedGuard(() => {
                  set('pageSize', Number(val));
                  set('page', 0);
                })
              }
              size="sm"
              ariaLabel={t('db.rowsPerPageAria')}
              options={[50, 100, 200, 500].map((sz) => ({
                value: String(sz),
                label: t('db.rowsPerPageOption', { size: sz }),
              }))}
            />
            <span className="tabular-nums-strict">
              {t('db.pageInfo', { page: page + 1, totalPages, total: totalRows })}
            </span>
            <IconButton
              variant="ghost"
              label={t('db.pagePrevAria')}
              disabled={page === 0}
              onClick={() => runWithStagedGuard(() => set('page', (p) => Math.max(0, p - 1)))}
              className="h-[22px] w-[22px] border border-subtle px-0"
            >
              <SkinIcon name="chevron-right" size={14} packId={packId} className="rotate-180" />
            </IconButton>
            <IconButton
              variant="ghost"
              label={t('db.pageNextAria')}
              disabled={page + 1 >= totalPages}
              onClick={() => runWithStagedGuard(() => set('page', (p) => p + 1))}
              className="h-[22px] w-[22px] border border-subtle px-0"
            >
              <SkinIcon name="chevron-right" size={14} packId={packId} />
            </IconButton>
          </div>
        ) : null}
      </div>

      <DbCellContextMenu
        target={ctxTarget}
        onClose={() => setCtxTarget(null)}
        onCopyValue={() => void handleCopyCellValue()}
        onCopyRow={(fmt) => void handleCopyContextRow(fmt)}
        onCopyColumn={() => void handleCopyColumn()}
        onCopyColumnName={() => void handleCopyColumnName()}
      />
    </div>
  );
}
