import { type RefObject, useCallback, useEffect, useRef } from 'react';
import type { TablePageRequest } from '@/core/contracts/generated';
import { formatAppError, useI18n } from '@/core/i18n';
import { dbTablePage, normalizeIpcError } from '@/core/ipc';
import { useToastStore } from '@/core/toast';
import type { DbGlassTabMeta } from '@/features/peek';
import { useWorkspaceStore } from '@/features/workspace';
import { useTableRequests, type useTableState } from './tableTabState';

export function useTablePage(
  model: ReturnType<typeof useTableState>,
  tabId: string,
  meta: DbGlassTabMeta,
  updateMetaRef: RefObject<(id: string, patch: Partial<DbGlassTabMeta>) => void>,
) {
  const {
    state: { page, pageSize, filters, sort, committing },
    set,
    read,
  } = model;
  const connectionId = meta.connectionId;
  const { t } = useI18n();
  const showToast = useToastStore((s) => s.showToast);
  const requestConfirm = useWorkspaceStore((s) => s.requestConfirm);
  const didMountMetaSyncRef = useRef(false);

  const tableName = meta.tableName ?? '';
  const schemaName = meta.schemaName ?? null;
  const requests = useTableRequests(meta);
  useEffect(() => {
    const nextNonce = meta.viewModeNonce ?? 0;
    if (nextNonce !== requests.viewModeNonce) {
      requests.viewModeNonce = nextNonce;
      if (meta.initialViewMode) {
        set('viewMode', meta.initialViewMode);
      }
    }
  }, [meta.initialViewMode, meta.viewModeNonce, requests, set]);

  // Only an explicit navigation (e.g. following a different foreign key) changes the cached page.
  useEffect(() => {
    const nonce = meta.queryNonce ?? 0;
    if (requests.queryNonce === nonce || committing) return;
    requests.queryNonce = nonce;
    const current = read();
    const nextFilters = meta.initialFilters ?? [];
    const nextSort = meta.initialSort ?? null;
    const apply = () => {
      if (requests.queryNonce !== nonce || read().committing) return;
      set('filters', nextFilters);
      set('sort', nextSort);
      set('page', 0);
      set('customExec', null);
      set('filterBarOpen', nextFilters.length > 0);
      set('selectedRows', {});
      set('editingCell', null);
      set('staged', {});
      set('sqlPreview', null);
    };
    if (
      JSON.stringify([current.filters, current.sort]) === JSON.stringify([nextFilters, nextSort]) &&
      !current.customExec &&
      current.page === 0
    )
      return;
    const count = Object.keys(current.staged).length + (current.editingCell ? 1 : 0);
    if (!count) {
      apply();
      return;
    }
    // Keep hot exit aligned with the page on screen if the navigation is cancelled.
    updateMetaRef.current(tabId, { initialFilters: current.filters, initialSort: current.sort });
    requestConfirm({
      title: t('confirm.closeTitle'),
      body: `${t('db.stagedCount', { count })} — ${t('db.rollbackMutationsBtn')}?`,
      onConfirm: apply,
    });
  }, [
    meta.queryNonce,
    meta.initialFilters,
    meta.initialSort,
    requests,
    committing,
    read,
    set,
    tabId,
    updateMetaRef,
    requestConfirm,
    t,
  ]);

  const fetchPage = useCallback(
    async (
      criteria: Pick<TablePageRequest, 'page' | 'pageSize' | 'filters' | 'sort'> = read(),
      force = true,
    ) => {
      if (!tableName) return;
      const query = {
        connectionId: connectionId,
        schema: schemaName,
        table: tableName,
        page: criteria.page,
        pageSize: criteria.pageSize,
        filters: criteria.filters,
        sort: criteria.sort,
      };
      const key = JSON.stringify(query);
      if (
        !force &&
        (requests.key === key || (read().data && Object.keys(read().staged).length > 0))
      )
        return;
      requests.key = key;
      const seq = ++requests.sequence;
      set('loading', true);
      try {
        const res = await dbTablePage(query);
        if (requests.sequence !== seq) return;
        set('data', res);
        const firstColName = res.columns[0]?.name;
        if (firstColName) {
          set('draftCol', (prev) => prev || firstColName);
        }
      } catch (err: unknown) {
        if (requests.sequence !== seq) return;
        requests.key = '';
        showToast(formatAppError(normalizeIpcError(err), t), 'error');
      } finally {
        if (requests.sequence === seq) {
          set('loading', false);
        }
      }
    },
    [connectionId, schemaName, tableName, read, showToast, t, requests, set],
  );

  useEffect(() => {
    void fetchPage({ page, pageSize, filters, sort }, false);
  }, [fetchPage, page, pageSize, filters, sort]);

  useEffect(() => {
    if (!didMountMetaSyncRef.current) {
      didMountMetaSyncRef.current = true;
      return;
    }
    updateMetaRef.current(tabId, { initialFilters: filters, initialSort: sort });
  }, [tabId, filters, sort, updateMetaRef]);

  return fetchPage;
}
