import type {
  DbCellValue,
  DbFilterCondition,
  DbFilterOp,
  DbQueryExecResult,
  DbSortSpec,
  QueryResultSet,
} from '@/core/contracts/generated';
import { defineTabModel, defineTabResource } from '@/core/workbench/tabRuntime';
import type { DbGlassTabMeta } from '@/features/peek';

export interface StagedEdit {
  rowKey: string;
  rowIdx: number;
  kind: 'insert' | 'update' | 'delete';
  primaryKeys: Record<string, DbCellValue>;
  changes: Record<string, DbCellValue>;
}

export const useTableRequests = defineTabResource((meta: DbGlassTabMeta) => ({
  key: '',
  sequence: 0,
  viewModeNonce: meta.viewModeNonce ?? 0,
  queryNonce: meta.queryNonce ?? 0,
}));

export const useTableState = defineTabModel((meta: DbGlassTabMeta) => ({
  viewMode: meta.initialViewMode ?? 'data',
  page: 0,
  pageSize: 100,
  filters: meta.initialFilters ?? ([] as DbFilterCondition[]),
  filterBarOpen: Boolean(meta.initialFilters?.length),
  quickSearch: '',
  sort: meta.initialSort ?? (null as DbSortSpec | null),
  draftCol: '',
  draftOp: 'eq' as DbFilterOp,
  draftVal: '',
  data: null as QueryResultSet | null,
  customSqlDraft: meta.draftSql || null,
  customExec: null as DbQueryExecResult | null,
  activeResultSetIdx: 0,
  loading: false,
  committing: false,
  selectedRows: {} as Record<number, boolean>,
  activeCell: null as { rowIdx: number; colIdx: number } | null,
  inspectorOpen: false,
  editingCell: null as { rowIdx: number; colName: string; draft: string } | null,
  staged: {} as Record<string, StagedEdit>,
  sqlPreview: null as string[] | null,
  colWidths: {} as Record<string, number>,
}));
