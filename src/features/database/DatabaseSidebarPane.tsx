import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

import type {
  DbConnectionConfig,
  DbDiscoveredSource,
  DbTableMeta,
} from '@/core/contracts/generated';
import { formatAppError, useI18n } from '@/core/i18n';
import { clipboardWriteText, normalizeIpcError } from '@/core/ipc';
import { useToastStore } from '@/core/toast';
import { SkinIcon } from '@/design-system/icons';
import { usePeekStore } from '@/features/peek';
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

export function DatabaseSidebarPane() {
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
  const injectDraftToTarget = useTerminalStore((s) => s.injectDraftToTarget);

  const [expandedConns, setExpandedConns] = useState<Record<string, boolean>>({});
  const [expandedSchemas, setExpandedSchemas] = useState<Record<string, boolean>>({});
  const [filterText, setFilterText] = useState('');
  const [menu, setMenu] = useState<ContextMenuTarget | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const [menuPos, setMenuPos] = useState<{ x: number; y: number }>({ x: 0, y: 0 });

  useEffect(() => {
    void loadConnections();
  }, [loadConnections]);

  useLayoutEffect(() => {
    if (!menu) return;
    const width = menuRef.current?.offsetWidth || 196;
    const height = menuRef.current?.offsetHeight || 260;
    const maxX = Math.max(8, window.innerWidth - width - 8);
    const maxY = Math.max(8, window.innerHeight - height - 8);
    setMenuPos({
      x: Math.max(8, Math.min(menu.x, maxX)),
      y: Math.max(8, Math.min(menu.y, maxY)),
    });
  }, [menu]);

  useEffect(() => {
    if (!menu) return;
    const onMouseDown = (e: MouseEvent) => {
      if (menuRef.current?.contains(e.target as Node)) return;
      setMenu(null);
    };
    const onScroll = () => setMenu(null);
    const onBlur = () => setMenu(null);
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMenu(null);
    };
    window.addEventListener('mousedown', onMouseDown, true);
    window.addEventListener('scroll', onScroll, true);
    window.addEventListener('blur', onBlur);
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('mousedown', onMouseDown, true);
      window.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('blur', onBlur);
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [menu]);

  const sortedConnections = [...connections].sort((a, b) => {
    const ap = projectRoot && a.pinnedProjectRoots.includes(projectRoot) ? 0 : 1;
    const bp = projectRoot && b.pinnedProjectRoots.includes(projectRoot) ? 0 : 1;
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
            sshHostId: null,
            secretRefId: null,
            tlsSecretRefId: null,
            readOnly: false,
            mcpReadonlyAllowed: false,
            pinnedProjectRoots: projectRoot ? [projectRoot] : [],
            redisDb: null,
            extraParams: {},
          },
          password: null,
          clearPassword: false,
          tlsPassphrase: null,
          clearTlsPassphrase: false,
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
    const count = injectDraftToTarget('active', text);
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
      <div className="flex shrink-0 items-center justify-between gap-1 px-2 pb-1.5">
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => openConnectionModal(null, null)}
            data-tooltip={t('db.newConnection')}
            className="inline-flex h-[24px] cursor-pointer items-center gap-1 rounded-skin-sm bg-active/70 px-2 text-[11px] font-medium text-accent-alt hover:bg-hover"
          >
            <SkinIcon name="plus" size={14} packId={packId} />
            <span className="truncate">{t('db.newConnection')}</span>
          </button>
        </div>
        <div className="flex items-center gap-0.5">
          <button
            type="button"
            onClick={() => setDiffModalOpen(true)}
            aria-label={t('db.schemaDiff')}
            data-tooltip={t('db.schemaDiff')}
            className="cursor-pointer rounded-[4px] p-1 text-muted hover:bg-hover hover:text-primary"
          >
            <SkinIcon name="view-diff" size={14} packId={packId} />
          </button>
          <button
            type="button"
            onClick={() => openTransferModal(null)}
            aria-label={t('db.transferTitle')}
            data-tooltip={t('db.transferTitle')}
            className="cursor-pointer rounded-[4px] p-1 text-muted hover:bg-hover hover:text-primary"
          >
            <SkinIcon name="save" size={14} packId={packId} />
          </button>
          <button
            type="button"
            onClick={() => setMcpModalOpen(true)}
            aria-label={t('db.mcpTitle')}
            data-tooltip={t('db.mcpTitle')}
            className="cursor-pointer rounded-[4px] p-1 text-muted hover:bg-hover hover:text-primary"
          >
            <SkinIcon name="tunnel-link" size={14} packId={packId} />
          </button>
        </div>
      </div>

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

      <div className="min-h-0 flex-1 space-y-1 overflow-y-auto px-1.5 pb-2">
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
            const isPinned = Boolean(projectRoot && conn.pinnedProjectRoots.includes(projectRoot));

            return (
              <div key={conn.id} className="rounded-skin-sm">
                <div
                  onContextMenu={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    setMenu({ x: e.clientX, y: e.clientY, conn, schemaName: null, table: null });
                  }}
                  className="group flex items-center gap-1 rounded-[5px] px-1.5 py-1 text-[11.5px] hover:bg-hover"
                >
                  <button
                    type="button"
                    onClick={() => void handleToggleConn(conn)}
                    className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 text-left"
                  >
                    <SkinIcon
                      name={isExpanded ? 'chevron-down' : 'chevron-right'}
                      size={14}
                      packId={packId}
                      className="shrink-0 text-muted"
                    />
                    <SkinIcon
                      name="database"
                      size={14}
                      packId={packId}
                      className={
                        isConnected ? 'shrink-0 text-status-added' : 'shrink-0 text-accent-alt'
                      }
                    />
                    <span className="truncate font-medium text-primary">{conn.name}</span>
                  </button>
                  <span
                    className={[
                      'shrink-0 rounded-[3px] px-1 py-0.2 font-mono text-[9px] font-semibold uppercase',
                      conn.envTag === 'prod'
                        ? 'bg-status-deleted/15 text-status-deleted'
                        : conn.envTag === 'staging'
                          ? 'bg-status-modified/15 text-status-modified'
                          : 'bg-status-added/15 text-status-added',
                    ].join(' ')}
                  >
                    {conn.envTag}
                  </span>
                  {isPinned ? (
                    <SkinIcon
                      name="pin"
                      size={14}
                      packId={packId}
                      className="shrink-0 text-accent-alt"
                    />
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
                    className="cursor-pointer rounded-[3px] p-0.5 text-muted opacity-0 transition-opacity hover:bg-active hover:text-primary group-hover:opacity-100"
                  >
                    <SkinIcon
                      name={conn.engine === 'redis' ? 'db-key' : 'db-console'}
                      size={14}
                      packId={packId}
                    />
                  </button>
                </div>

                {isExpanded ? (
                  <div className="ml-3 border-l border-subtle pl-1.5">
                    {isLoading ? (
                      <div className="px-2 py-1 text-[10.5px] text-muted">{t('peek.loading')}</div>
                    ) : conn.engine === 'redis' ? (
                      <button
                        type="button"
                        onClick={() =>
                          openDbTab({
                            kind: 'db-redis',
                            title: `Redis · ${conn.name}`,
                            connectionId: conn.id,
                            envTag: conn.envTag,
                          })
                        }
                        className="flex w-full cursor-pointer items-center gap-1.5 rounded-[4px] px-2 py-1 text-left text-[11px] text-accent-alt hover:bg-hover"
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
                                name={scOpen ? 'chevron-down' : 'chevron-right'}
                                size={14}
                                packId={packId}
                                className="shrink-0 text-muted"
                              />
                              <span className="truncate">{sc.schemaName}</span>
                              <span className="ml-auto font-mono text-[9.5px] text-muted">
                                {items.length}
                              </span>
                            </button>

                            {scOpen ? (
                              <div className="ml-2.5 space-y-0.5">
                                {items.map((tbl) => (
                                  <button
                                    key={`${tbl.kind}:${tbl.name}`}
                                    type="button"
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
                                    className="flex w-full cursor-pointer items-center gap-1.5 rounded-[4px] px-1.5 py-0.5 text-left text-[11px] text-secondary hover:bg-hover hover:text-primary"
                                  >
                                    <SkinIcon
                                      name={tbl.kind === 'view' ? 'eye' : 'db-table'}
                                      size={14}
                                      packId={packId}
                                      className="shrink-0 text-muted"
                                    />
                                    <span className="truncate">{tbl.name}</span>
                                  </button>
                                ))}
                              </div>
                            ) : null}
                          </div>
                        );
                      })
                    ) : null}
                  </div>
                ) : null}
              </div>
            );
          })
        )}
      </div>

      {menu
        ? (() => {
            const menuNode = (
              <div
                ref={menuRef}
                style={{ left: `${menuPos.x}px`, top: `${menuPos.y}px` }}
                onMouseDown={(e) => e.stopPropagation()}
                className="glass-surface skin-modal fixed z-[100] min-w-[190px] rounded-skin-sm border border-strong p-1 text-[11px] shadow-xl"
              >
                {menu.table ? (
                  <>
                    <button
                      type="button"
                      onClick={() => {
                        const tbl = menu.table;
                        if (tbl) {
                          openDbTab({
                            kind: 'db-table',
                            title: tbl.name,
                            connectionId: menu.conn.id,
                            schemaName: menu.schemaName,
                            tableName: tbl.name,
                            envTag: menu.conn.envTag,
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
                        const tbl = menu.table;
                        if (tbl) {
                          openDbTab({
                            kind: 'db-console',
                            title: `DDL · ${tbl.name}`,
                            connectionId: menu.conn.id,
                            schemaName: menu.schemaName,
                            draftSql: buildTableDdlSnippet(tbl),
                            envTag: menu.conn.envTag,
                            forceNew: true,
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
                        const tbl = menu.table;
                        if (tbl) {
                          openDbTab({
                            kind: 'db-designer',
                            title: `Design · ${tbl.name}`,
                            connectionId: menu.conn.id,
                            schemaName: menu.schemaName,
                            tableName: tbl.name,
                            envTag: menu.conn.envTag,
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
                        if (menu.table) void clipboardWriteText(menu.table.name);
                        setMenu(null);
                      }}
                      className="flex w-full cursor-pointer items-center gap-2 rounded-[4px] px-2 py-1 text-left text-secondary hover:bg-hover hover:text-primary"
                    >
                      {t('db.copyTableName')}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        if (menu.table) {
                          const cols = menu.table.columns.map((c) => c.name).join(', ');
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
                        if (menu.table)
                          void feedTextToAi(
                            `-- Table DDL (${menu.conn.name})\n${buildTableDdlSnippet(menu.table)}`,
                          );
                        setMenu(null);
                      }}
                      className="mt-0.5 flex w-full cursor-pointer items-center gap-2 border-t border-subtle rounded-[4px] px-2 pt-1.5 pb-1 text-left font-medium text-accent-alt hover:bg-hover"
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
                          kind: menu.conn.engine === 'redis' ? 'db-redis' : 'db-console',
                          title:
                            menu.conn.engine === 'redis'
                              ? `Redis · ${menu.conn.name}`
                              : `SQL · ${menu.conn.name}`,
                          connectionId: menu.conn.id,
                          envTag: menu.conn.envTag,
                          forceNew: menu.conn.engine !== 'redis',
                        });
                        setMenu(null);
                      }}
                      className="flex w-full cursor-pointer items-center gap-2 rounded-[4px] px-2 py-1 text-left text-primary hover:bg-hover"
                    >
                      {menu.conn.engine === 'redis' ? t('db.openRedis') : t('db.newConsole')}
                    </button>
                    {menu.conn.engine !== 'redis' ? (
                      <>
                        <button
                          type="button"
                          onClick={() => {
                            openDbTab({
                              kind: 'db-designer',
                              title: `New Table · ${menu.conn.name}`,
                              connectionId: menu.conn.id,
                              envTag: menu.conn.envTag,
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
                              title: `ER · ${menu.conn.name}`,
                              connectionId: menu.conn.id,
                              envTag: menu.conn.envTag,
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
                        void connectAndInspect(menu.conn.id);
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
                          void togglePinToProject(menu.conn, projectRoot);
                          setMenu(null);
                        }}
                        className="flex w-full cursor-pointer items-center gap-2 rounded-[4px] px-2 py-1 text-left text-secondary hover:bg-hover hover:text-primary"
                      >
                        {t('db.pinToggle')}
                      </button>
                    ) : null}
                    <button
                      type="button"
                      onClick={() => {
                        openConnectionModal(menu.conn, null);
                        setMenu(null);
                      }}
                      className="flex w-full cursor-pointer items-center gap-2 rounded-[4px] px-2 py-1 text-left text-secondary hover:bg-hover hover:text-primary"
                    >
                      {t('db.editConnection')}
                    </button>
                    {sessions[menu.conn.id]?.connected ? (
                      <button
                        type="button"
                        onClick={() => {
                          void disconnectConnection(menu.conn.id);
                          setMenu(null);
                        }}
                        className="flex w-full cursor-pointer items-center gap-2 rounded-[4px] px-2 py-1 text-left text-status-deleted hover:bg-hover"
                      >
                        {t('db.disconnectAction')}
                      </button>
                    ) : null}
                  </>
                )}
              </div>
            );
            return typeof document !== 'undefined'
              ? createPortal(menuNode, document.body)
              : menuNode;
          })()
        : null}
    </div>
  );
}
