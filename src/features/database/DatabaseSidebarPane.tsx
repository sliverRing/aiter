import { useEffect, useRef, useState } from 'react';

import type {
  DbConnectionConfig,
  DbDiscoveredSource,
  DbTableMeta,
} from '@/core/contracts/generated';
import { formatAppError, useI18n } from '@/core/i18n';
import { clipboardWriteText, normalizeIpcError } from '@/core/ipc';
import { useToastStore } from '@/core/toast';
import { pathIncludes } from '@/core/utils';
import { DbTableIcon, SkinIcon } from '@/design-system/icons';
import { Badge, FloatingMenu } from '@/design-system/primitives';
import { useActiveWorkbenchTab, usePeekStore } from '@/features/peek';
import { useTerminalStore } from '@/features/terminal';
import { useSkinStore } from '@/skins';
import { buildTableDdlSnippet } from './privacyMask';
import { useDatabaseStore } from './store';

interface ContextMenuTarget {
  x: number;
  y: number;
  conn: DbConnectionConfig;
  schemaName: string | null;
  table: DbTableMeta | null;
}

function useRefMenu(menu: ContextMenuTarget | null): ContextMenuTarget | null {
  const [cached, setCached] = useState<ContextMenuTarget | null>(menu);
  if (menu && menu !== cached) {
    setCached(menu);
  }
  return menu ?? cached;
}

export interface DatabaseSidebarPaneProps {
  hideToolbar?: boolean | undefined;
}

export function DatabaseSidebarPane({ hideToolbar = false }: DatabaseSidebarPaneProps = {}) {
  const { t } = useI18n();
  const packId = useSkinStore((s) => s.activeSkin.icons.packId);
  const showToast = useToastStore((s) => s.showToast);

  const projectRoot = useDatabaseStore((s) => s.projectRoot);
  const connections = useDatabaseStore((s) => s.connections);
  const discoveredSources = useDatabaseStore((s) => s.discoveredSources);
  const sessions = useDatabaseStore((s) => s.sessions);
  const schemas = useDatabaseStore((s) => s.schemas);
  const loadingSchemas = useDatabaseStore((s) => s.loadingSchemas);
  const loadConnections = useDatabaseStore((s) => s.loadConnections);
  const saveConnection = useDatabaseStore((s) => s.saveConnection);
  const togglePinToProject = useDatabaseStore((s) => s.togglePinToProject);
  const connectAndInspect = useDatabaseStore((s) => s.connectAndInspect);
  const disconnectConnection = useDatabaseStore((s) => s.disconnectConnection);
  const openConnectionModal = useDatabaseStore((s) => s.openConnectionModal);
  const setDiffModalOpen = useDatabaseStore((s) => s.setDiffModalOpen);
  const openTransferModal = useDatabaseStore((s) => s.openTransferModal);
  const setMcpModalOpen = useDatabaseStore((s) => s.setMcpModalOpen);

  const openDbTab = usePeekStore((s) => s.openDbTab);
  const activeTab = useActiveWorkbenchTab();
  const activeDbMeta = activeTab?.kind.startsWith('db-') ? (activeTab.dbMeta ?? null) : null;
  const activeDbSyncKey = activeDbMeta
    ? `${activeTab?.id ?? ''}:${activeDbMeta.connectionId}:${activeDbMeta.schemaName ?? ''}:${activeDbMeta.tableName ?? ''}:${activeTab?.kind ?? ''}`
    : '';
  const hasActiveConnSchema = Boolean(activeDbMeta && schemas[activeDbMeta.connectionId]);
  const injectDraftToTarget = useTerminalStore((s) => s.injectDraftToTarget);

  const listRef = useRef<HTMLDivElement | null>(null);
  const [expandedConns, setExpandedConns] = useState<Record<string, boolean>>({});
  const [expandedSchemas, setExpandedSchemas] = useState<Record<string, boolean>>({});
  const [filterText, setFilterText] = useState('');
  const [menu, setMenu] = useState<ContextMenuTarget | null>(null);
  const lastMenuRef = useRefMenu(menu);

  useEffect(() => {
    void loadConnections();
  }, [loadConnections]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: sync expand + scroll whenever active DB tab or its schema tree becomes ready
  useEffect(() => {
    if (!activeDbMeta) return;
    const connId = activeDbMeta.connectionId;
    setExpandedConns((prev) => (prev[connId] ? prev : { ...prev, [connId]: true }));
    if (activeDbMeta.schemaName) {
      const scKey = `${connId}:${activeDbMeta.schemaName}`;
      setExpandedSchemas((prev) => (prev[scKey] === true ? prev : { ...prev, [scKey]: true }));
    }
    const raf = requestAnimationFrame(() => {
      const activeEl = listRef.current?.querySelector<HTMLElement>('[data-db-tree-active="true"]');
      if (activeEl && typeof activeEl.scrollIntoView === 'function') {
        activeEl.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      }
    });
    return () => cancelAnimationFrame(raf);
  }, [activeDbSyncKey, hasActiveConnSchema]);

  const sortedConnections = [...connections].sort((a, b) => {
    const ap = pathIncludes(a.pinnedProjectRoots, projectRoot) ? 0 : 1;
    const bp = pathIncludes(b.pinnedProjectRoots, projectRoot) ? 0 : 1;
    if (ap !== bp) return ap - bp;
    return a.name.localeCompare(b.name);
  });

  const handleToggleConn = async (conn: DbConnectionConfig) => {
    const next = !expandedConns[conn.id];
    setExpandedConns((prev) => ({ ...prev, [conn.id]: next }));
    if (next && !sessions[conn.id]?.connected) {
      try {
        await connectAndInspect(conn.id);
      } catch (err: unknown) {
        showToast(formatAppError(normalizeIpcError(err), t), 'error');
      }
    }
  };

  const handleUseDiscovered = async (src: DbDiscoveredSource) => {
    if (src.engine === 'sqlite' && src.filePath) {
      try {
        const saved = await saveConnection({
          config: {
            id: '',
            name: src.label,
            engine: 'sqlite',
            envTag: src.suggestedEnvTag,
            host: null,
            port: null,
            database: null,
            username: null,
            filePath: src.filePath,
            sslMode: 'disable',
            caCertPath: null,
            sshHostId: null,
            secretRefId: null,
            tlsSecretRefId: null,
            readOnly: false,
            mcpReadonlyAllowed: false,
            pinnedProjectRoots: projectRoot ? [projectRoot] : [],
            workbenchVisible: false,
            redisDb: null,
            extraParams: {},
          },
          password: null,
          clearPassword: false,
          tlsPassphrase: null,
          clearTlsPassphrase: false,
          discoveredSourceId: src.id,
        });
        setExpandedConns((prev) => ({ ...prev, [saved.id]: true }));
        await connectAndInspect(saved.id);
      } catch (err: unknown) {
        showToast(formatAppError(normalizeIpcError(err), t), 'error');
      }
      return;
    }
    openConnectionModal(null, src);
  };

  const feedTextToAi = async (text: string) => {
    const { sent: count, failed } = await injectDraftToTarget('active', text);
    if (failed.length) return;
    if (count > 0) {
      showToast(t('db.feedSentToast', { count }), 'info');
      window.dispatchEvent(new Event('aiter:focus-terminal'));
    } else {
      await clipboardWriteText(text).catch(() => {});
      showToast(t('db.feedCopiedToast'), 'info');
    }
  };

  const q = filterText.trim().toLowerCase();

  return (
    <div className="flex h-full min-h-0 flex-col overflow-hidden">
      {!hideToolbar ? (
        <div className="flex h-pane-header shrink-0 items-center justify-between gap-1 px-2">
          <button
            type="button"
            onClick={() => openConnectionModal(null, null)}
            data-tooltip={t('db.newConnection')}
            className="inline-flex h-[22px] min-w-0 cursor-pointer items-center gap-1 rounded-skin-sm bg-active/70 px-2 text-[11px] font-medium text-accent-alt hover:bg-hover"
          >
            <SkinIcon name="plus" size={14} packId={packId} className="shrink-0" />
            <span className="truncate">{t('db.newConnection')}</span>
          </button>
          <div className="flex shrink-0 items-center gap-0.5">
            <button
              type="button"
              onClick={() => setDiffModalOpen(true)}
              aria-label={t('db.schemaDiff')}
              data-tooltip={t('db.schemaDiff')}
              className="cursor-pointer rounded-skin-sm p-1 text-muted hover:bg-hover hover:text-primary"
            >
              <SkinIcon name="view-diff" size={14} packId={packId} />
            </button>
            <button
              type="button"
              onClick={() => openTransferModal(null)}
              aria-label={t('db.transferTitle')}
              data-tooltip={t('db.transferTitle')}
              className="cursor-pointer rounded-skin-sm p-1 text-muted hover:bg-hover hover:text-primary"
            >
              <SkinIcon name="save" size={14} packId={packId} />
            </button>
            <button
              type="button"
              onClick={() => setMcpModalOpen(true)}
              aria-label={t('db.mcpTitle')}
              data-tooltip={t('db.mcpTitle')}
              className="cursor-pointer rounded-skin-sm p-1 text-muted hover:bg-hover hover:text-primary"
            >
              <SkinIcon name="tunnel-link" size={14} packId={packId} />
            </button>
          </div>
        </div>
      ) : null}

      <div className="shrink-0 px-2 pb-1.5">
        <div className="skin-input flex h-[26px] items-center gap-1.5 px-2.5">
          <SkinIcon name="search" size={14} packId={packId} className="shrink-0 text-muted" />
          <input
            type="text"
            value={filterText}
            onChange={(e) => setFilterText(e.target.value)}
            placeholder={t('db.erFilterPlaceholder')}
            className="w-full min-w-0 bg-transparent text-[11px] text-primary placeholder:text-muted outline-none"
          />
        </div>
      </div>

      <div ref={listRef} className="min-h-0 flex-1 space-y-1 overflow-y-auto px-1.5 pb-2">
        {discoveredSources.length > 0 ? (
          <div className="mb-1.5 rounded-skin-sm border border-subtle bg-terminal/45 p-1.5">
            <div className="mb-1 flex items-center justify-between px-1 text-[10px] font-medium text-accent-alt">
              <span>{t('db.discoveredTitle', { count: discoveredSources.length })}</span>
            </div>
            <div className="space-y-0.5">
              {discoveredSources.slice(0, 5).map((src) => (
                <div
                  key={src.id}
                  className="flex items-center justify-between gap-1 rounded-[4px] px-1.5 py-1 text-[10.5px] hover:bg-hover"
                >
                  <div className="min-w-0 flex-1">
                    <div className="truncate font-medium text-primary">{src.label}</div>
                    <div className="truncate font-mono text-[9.5px] text-muted">
                      {src.engine} · {src.sourceFile}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleUseDiscovered(src)}
                    className="shrink-0 cursor-pointer rounded-[4px] bg-active px-1.5 py-0.5 text-[10px] font-medium text-accent-alt hover:bg-hover"
                  >
                    {t('db.discoveredUse')}
                  </button>
                </div>
              ))}
            </div>
          </div>
        ) : null}

        {sortedConnections.length === 0 ? (
          <div className="px-3 py-6 text-center text-[11px] text-muted">
            {t('db.emptyConnections')}
          </div>
        ) : (
          sortedConnections.map((conn) => {
            const isConnected = Boolean(sessions[conn.id]?.connected);
            const isExpanded = Boolean(expandedConns[conn.id]);
            const isLoading = Boolean(loadingSchemas[conn.id]);
            const tree = schemas[conn.id];
            const isPinned = pathIncludes(conn.pinnedProjectRoots, projectRoot);
            const isConnDirectlyActive =
              (activeTab?.kind === 'db-console' || activeTab?.kind === 'db-er') &&
              activeDbMeta?.connectionId === conn.id;
            const hasActiveChild = activeDbMeta?.connectionId === conn.id;

            return (
              <div key={conn.id} className="rounded-skin-sm">
                <div
                  data-db-tree-active={isConnDirectlyActive ? 'true' : undefined}
                  data-selected={isConnDirectlyActive ? 'true' : 'false'}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    setMenu({ x: e.clientX, y: e.clientY, conn, schemaName: null, table: null });
                  }}
                  className={[
                    'skin-tree-row group flex h-tree-row items-center gap-1 rounded-skin-sm px-1.5 text-[12px]',
                    isConnDirectlyActive
                      ? 'bg-active text-primary'
                      : hasActiveChild
                        ? 'bg-active/25 text-primary hover:bg-hover'
                        : 'hover:bg-hover',
                  ].join(' ')}
                >
                  <button
                    type="button"
                    onClick={() => void handleToggleConn(conn)}
                    className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 text-left"
                  >
                    <SkinIcon
                      name="chevron-right"
                      size={14}
                      packId={packId}
                      className={[
                        'shrink-0 text-muted transition-transform duration-150',
                        isExpanded ? 'rotate-90' : 'rotate-0',
                      ].join(' ')}
                    />
                    <span className="relative flex shrink-0 items-center">
                      <SkinIcon
                        name="database"
                        size={14}
                        packId={packId}
                        className={
                          isConnected ? 'shrink-0 text-status-added' : 'shrink-0 text-accent-alt'
                        }
                      />
                      {isConnected ? (
                        <span className="-right-0.5 -bottom-0.5 absolute h-1.5 w-1.5 rounded-full bg-status-added ring-1 ring-sidebar" />
                      ) : null}
                    </span>
                    <span className="truncate font-medium text-primary">{conn.name}</span>
                    <span className="shrink-0 font-mono text-[9.5px] uppercase text-muted">
                      {conn.engine === 'postgres'
                        ? 'PG'
                        : conn.engine === 'sqlite'
                          ? 'SQLite'
                          : conn.engine}
                    </span>
                  </button>
                  <Badge
                    mono
                    tone={
                      conn.envTag === 'prod'
                        ? 'deleted'
                        : conn.envTag === 'staging'
                          ? 'modified'
                          : 'added'
                    }
                    className="uppercase"
                  >
                    {conn.envTag}
                  </Badge>
                  {isPinned ? (
                    <SkinIcon
                      name="pin"
                      size={14}
                      packId={packId}
                      className="shrink-0 text-accent-alt"
                    />
                  ) : null}
                  {conn.engine !== 'redis' ? (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        openDbTab({
                          kind: 'db-er',
                          title: `ER · ${conn.name}`,
                          connectionId: conn.id,
                          envTag: conn.envTag,
                        });
                      }}
                      data-tooltip={t('db.openEr')}
                      className="pointer-events-none cursor-pointer rounded-[3px] p-0.5 text-muted opacity-0 transition-opacity hover:bg-active hover:text-primary focus-visible:pointer-events-auto focus-visible:opacity-100 group-hover:pointer-events-auto group-hover:opacity-100"
                    >
                      <SkinIcon name="db-er" size={14} packId={packId} />
                    </button>
                  ) : null}
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      openDbTab(
                        conn.engine === 'redis'
                          ? {
                              kind: 'db-redis',
                              title: `Redis · ${conn.name}`,
                              connectionId: conn.id,
                              envTag: conn.envTag,
                            }
                          : {
                              kind: 'db-console',
                              title: `SQL · ${conn.name}`,
                              connectionId: conn.id,
                              envTag: conn.envTag,
                              forceNew: true,
                            },
                      );
                    }}
                    data-tooltip={conn.engine === 'redis' ? t('db.openRedis') : t('db.newConsole')}
                    className="pointer-events-none cursor-pointer rounded-[3px] p-0.5 text-muted opacity-0 transition-opacity hover:bg-active hover:text-primary focus-visible:pointer-events-auto focus-visible:opacity-100 group-hover:pointer-events-auto group-hover:opacity-100"
                  >
                    <SkinIcon
                      name={conn.engine === 'redis' ? 'db-key' : 'db-console'}
                      size={14}
                      packId={packId}
                    />
                  </button>
                </div>

                <div
                  className={['accordion-grid', !isExpanded ? 'pointer-events-none' : ''].join(' ')}
                  data-open={isExpanded ? 'true' : 'false'}
                  aria-hidden={!isExpanded}
                >
                  <div>
                    <div className="ml-3 border-l border-subtle pl-1.5">
                      {isLoading ? (
                        <div className="px-2 py-1 text-[10.5px] text-muted">
                          {t('peek.loading')}
                        </div>
                      ) : conn.engine === 'redis' ? (
                        <button
                          type="button"
                          data-db-tree-active={
                            activeTab?.kind === 'db-redis' && activeDbMeta?.connectionId === conn.id
                              ? 'true'
                              : undefined
                          }
                          data-selected={
                            activeTab?.kind === 'db-redis' && activeDbMeta?.connectionId === conn.id
                              ? 'true'
                              : 'false'
                          }
                          onClick={() =>
                            openDbTab({
                              kind: 'db-redis',
                              title: `Redis · ${conn.name}`,
                              connectionId: conn.id,
                              envTag: conn.envTag,
                            })
                          }
                          className={[
                            'skin-tree-row flex w-full cursor-pointer items-center gap-1.5 rounded-[4px] px-2 py-1 text-left text-[11px]',
                            activeTab?.kind === 'db-redis' && activeDbMeta?.connectionId === conn.id
                              ? 'bg-active font-medium text-primary'
                              : 'text-accent-alt hover:bg-hover',
                          ].join(' ')}
                        >
                          <SkinIcon name="db-key" size={14} packId={packId} />
                          <span>{t('db.openRedis')}</span>
                        </button>
                      ) : tree ? (
                        tree.schemas.map((sc) => {
                          const scKey = `${conn.id}:${sc.schemaName}`;
                          const scOpen = expandedSchemas[scKey] ?? tree.schemas.length === 1;
                          const items = [...sc.tables, ...sc.views].filter(
                            (item) => !q || item.name.toLowerCase().includes(q),
                          );
                          return (
                            <div key={sc.schemaName}>
                              <button
                                type="button"
                                onClick={() =>
                                  setExpandedSchemas((prev) => ({ ...prev, [scKey]: !scOpen }))
                                }
                                className="flex w-full cursor-pointer items-center gap-1 rounded-[4px] px-1 py-0.5 text-left text-[10.5px] font-medium text-secondary hover:bg-hover"
                              >
                                <SkinIcon
                                  name="chevron-right"
                                  size={14}
                                  packId={packId}
                                  className={[
                                    'shrink-0 text-muted transition-transform duration-150',
                                    scOpen ? 'rotate-90' : 'rotate-0',
                                  ].join(' ')}
                                />
                                <span className="truncate">{sc.schemaName}</span>
                                <span className="ml-auto font-mono text-[9.5px] text-muted">
                                  {items.length}
                                </span>
                              </button>

                              <div
                                className={[
                                  'accordion-grid',
                                  !scOpen ? 'pointer-events-none' : '',
                                ].join(' ')}
                                data-open={scOpen ? 'true' : 'false'}
                                aria-hidden={!scOpen}
                              >
                                <div>
                                  <div className="ml-2.5 space-y-0.5">
                                    {items.map((tbl) => {
                                      const isTableActive =
                                        (activeTab?.kind === 'db-table' ||
                                          activeTab?.kind === 'db-designer') &&
                                        activeDbMeta?.connectionId === conn.id &&
                                        activeDbMeta?.tableName === tbl.name &&
                                        (!activeDbMeta.schemaName ||
                                          activeDbMeta.schemaName === sc.schemaName);
                                      return (
                                        <button
                                          key={`${tbl.kind}:${tbl.name}`}
                                          type="button"
                                          data-db-tree-table={`${conn.id}:${sc.schemaName}:${tbl.name}`}
                                          data-db-tree-active={isTableActive ? 'true' : undefined}
                                          data-selected={isTableActive ? 'true' : 'false'}
                                          onClick={() =>
                                            openDbTab({
                                              kind: 'db-table',
                                              title: tbl.name,
                                              connectionId: conn.id,
                                              schemaName: sc.schemaName,
                                              tableName: tbl.name,
                                              envTag: conn.envTag,
                                            })
                                          }
                                          onContextMenu={(e) => {
                                            e.preventDefault();
                                            e.stopPropagation();
                                            setMenu({
                                              x: e.clientX,
                                              y: e.clientY,
                                              conn,
                                              schemaName: sc.schemaName,
                                              table: tbl,
                                            });
                                          }}
                                          className={[
                                            'skin-tree-row group/tbl flex h-tree-row w-full cursor-pointer items-center gap-1.5 rounded-skin-sm px-1.5 text-left text-[12px]',
                                            isTableActive
                                              ? 'bg-active font-medium text-primary'
                                              : 'text-secondary hover:bg-hover hover:text-primary',
                                          ].join(' ')}
                                        >
                                          <DbTableIcon
                                            tableName={tbl.name}
                                            isView={tbl.kind === 'view'}
                                            size={14}
                                          />
                                          <span className="min-w-0 flex-1 truncate">
                                            {tbl.name}
                                          </span>
                                          <span className="pointer-events-none shrink-0 font-mono text-[10px] text-muted opacity-0 transition-opacity group-hover/tbl:opacity-100">
                                            {tbl.columns.length}c
                                          </span>
                                        </button>
                                      );
                                    })}
                                  </div>
                                </div>
                              </div>
                            </div>
                          );
                        })
                      ) : null}
                    </div>
                  </div>
                </div>
              </div>
            );
          })
        )}
      </div>

      <FloatingMenu
        open={menu !== null}
        onClose={() => setMenu(null)}
        position={lastMenuRef ? { left: lastMenuRef.x, top: lastMenuRef.y } : null}
        minWidth={190}
      >
        {lastMenuRef ? (
          lastMenuRef.table ? (
            <>
              <button
                type="button"
                onClick={() => {
                  const tbl = lastMenuRef.table;
                  if (tbl) {
                    openDbTab({
                      kind: 'db-table',
                      title: tbl.name,
                      connectionId: lastMenuRef.conn.id,
                      schemaName: lastMenuRef.schemaName,
                      tableName: tbl.name,
                      envTag: lastMenuRef.conn.envTag,
                    });
                  }
                  setMenu(null);
                }}
                className="flex w-full cursor-pointer items-center gap-2 rounded-[4px] px-2 py-1 text-left text-primary hover:bg-hover"
              >
                {t('db.openTable')}
              </button>
              <button
                type="button"
                onClick={() => {
                  const tbl = lastMenuRef.table;
                  if (tbl) {
                    openDbTab({
                      kind: 'db-table',
                      title: tbl.name,
                      connectionId: lastMenuRef.conn.id,
                      schemaName: lastMenuRef.schemaName,
                      tableName: tbl.name,
                      initialViewMode: 'ddl',
                      envTag: lastMenuRef.conn.envTag,
                    });
                  }
                  setMenu(null);
                }}
                className="flex w-full cursor-pointer items-center gap-2 rounded-[4px] px-2 py-1 text-left text-secondary hover:bg-hover hover:text-primary"
              >
                {t('db.viewDdl')}
              </button>
              <button
                type="button"
                onClick={() => {
                  const tbl = lastMenuRef.table;
                  if (tbl) {
                    openDbTab({
                      kind: 'db-designer',
                      title: `Design · ${tbl.name}`,
                      connectionId: lastMenuRef.conn.id,
                      schemaName: lastMenuRef.schemaName,
                      tableName: tbl.name,
                      envTag: lastMenuRef.conn.envTag,
                    });
                  }
                  setMenu(null);
                }}
                className="flex w-full cursor-pointer items-center gap-2 rounded-[4px] px-2 py-1 text-left text-secondary hover:bg-hover hover:text-primary"
              >
                {t('db.openDesigner')}
              </button>
              <button
                type="button"
                onClick={() => {
                  if (lastMenuRef.table) void clipboardWriteText(lastMenuRef.table.name);
                  setMenu(null);
                }}
                className="flex w-full cursor-pointer items-center gap-2 rounded-[4px] px-2 py-1 text-left text-secondary hover:bg-hover hover:text-primary"
              >
                {t('db.copyTableName')}
              </button>
              <button
                type="button"
                onClick={() => {
                  if (lastMenuRef.table) {
                    const cols = lastMenuRef.table.columns.map((c) => c.name).join(', ');
                    void clipboardWriteText(cols);
                  }
                  setMenu(null);
                }}
                className="flex w-full cursor-pointer items-center gap-2 rounded-[4px] px-2 py-1 text-left text-secondary hover:bg-hover hover:text-primary"
              >
                {t('db.copyColumns')}
              </button>
              <button
                type="button"
                onClick={() => {
                  if (lastMenuRef.table)
                    void feedTextToAi(
                      `-- Table DDL (${lastMenuRef.conn.name})\n${buildTableDdlSnippet(lastMenuRef.table)}`,
                    );
                  setMenu(null);
                }}
                className="mt-0.5 flex w-full cursor-pointer items-center gap-2 rounded-[4px] border-t border-subtle px-2 pt-1.5 pb-1 text-left font-medium text-accent-alt hover:bg-hover"
              >
                {t('db.feedDdlToAi')}
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                onClick={() => {
                  openDbTab({
                    kind: lastMenuRef.conn.engine === 'redis' ? 'db-redis' : 'db-console',
                    title:
                      lastMenuRef.conn.engine === 'redis'
                        ? `Redis · ${lastMenuRef.conn.name}`
                        : `SQL · ${lastMenuRef.conn.name}`,
                    connectionId: lastMenuRef.conn.id,
                    envTag: lastMenuRef.conn.envTag,
                    forceNew: lastMenuRef.conn.engine !== 'redis',
                  });
                  setMenu(null);
                }}
                className="flex w-full cursor-pointer items-center gap-2 rounded-[4px] px-2 py-1 text-left text-primary hover:bg-hover"
              >
                {lastMenuRef.conn.engine === 'redis' ? t('db.openRedis') : t('db.newConsole')}
              </button>
              {lastMenuRef.conn.engine !== 'redis' ? (
                <>
                  <button
                    type="button"
                    onClick={() => {
                      openDbTab({
                        kind: 'db-designer',
                        title: `New Table · ${lastMenuRef.conn.name}`,
                        connectionId: lastMenuRef.conn.id,
                        envTag: lastMenuRef.conn.envTag,
                      });
                      setMenu(null);
                    }}
                    className="flex w-full cursor-pointer items-center gap-2 rounded-[4px] px-2 py-1 text-left text-secondary hover:bg-hover hover:text-primary"
                  >
                    {t('db.openDesigner')}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      openDbTab({
                        kind: 'db-er',
                        title: `ER · ${lastMenuRef.conn.name}`,
                        connectionId: lastMenuRef.conn.id,
                        envTag: lastMenuRef.conn.envTag,
                      });
                      setMenu(null);
                    }}
                    className="flex w-full cursor-pointer items-center gap-2 rounded-[4px] px-2 py-1 text-left text-secondary hover:bg-hover hover:text-primary"
                  >
                    {t('db.openEr')}
                  </button>
                </>
              ) : null}
              <button
                type="button"
                onClick={() => {
                  void connectAndInspect(lastMenuRef.conn.id);
                  setMenu(null);
                }}
                className="flex w-full cursor-pointer items-center gap-2 rounded-[4px] px-2 py-1 text-left text-secondary hover:bg-hover hover:text-primary"
              >
                {t('db.refreshSchema')}
              </button>
              {projectRoot ? (
                <button
                  type="button"
                  onClick={() => {
                    void togglePinToProject(lastMenuRef.conn, projectRoot);
                    setMenu(null);
                  }}
                  className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-[4px] px-2 py-1 text-left text-secondary hover:bg-hover hover:text-primary"
                >
                  <span>{t('db.pinToggle')}</span>
                  {pathIncludes(lastMenuRef.conn.pinnedProjectRoots, projectRoot) ? (
                    <SkinIcon name="pin" size={14} packId={packId} className="text-accent-alt" />
                  ) : null}
                </button>
              ) : null}
              <button
                type="button"
                onClick={() => {
                  void saveConnection({
                    config: {
                      ...lastMenuRef.conn,
                      workbenchVisible: !lastMenuRef.conn.workbenchVisible,
                    },
                    password: null,
                    clearPassword: false,
                    tlsPassphrase: null,
                    clearTlsPassphrase: false,
                    discoveredSourceId: null,
                  });
                  setMenu(null);
                }}
                className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-[4px] px-2 py-1 text-left text-secondary hover:bg-hover hover:text-primary"
              >
                <span>{t('db.workbenchVisibleLabel')}</span>
                {lastMenuRef.conn.workbenchVisible ? (
                  <SkinIcon name="database" size={14} packId={packId} className="text-accent-alt" />
                ) : null}
              </button>
              <button
                type="button"
                onClick={() => {
                  openConnectionModal(lastMenuRef.conn, null);
                  setMenu(null);
                }}
                className="flex w-full cursor-pointer items-center gap-2 rounded-[4px] px-2 py-1 text-left text-secondary hover:bg-hover hover:text-primary"
              >
                {t('db.editConnection')}
              </button>
              {sessions[lastMenuRef.conn.id]?.connected ? (
                <button
                  type="button"
                  onClick={() => {
                    void disconnectConnection(lastMenuRef.conn.id);
                    setMenu(null);
                  }}
                  className="flex w-full cursor-pointer items-center gap-2 rounded-[4px] px-2 py-1 text-left text-status-deleted hover:bg-hover"
                >
                  {t('db.disconnectAction')}
                </button>
              ) : null}
            </>
          )
        ) : null}
      </FloatingMenu>
    </div>
  );
}
