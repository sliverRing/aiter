import type { DbConnectionConfig } from '@/core/contracts/generated';
import { formatAppError, useI18n } from '@/core/i18n';
import { normalizeIpcError } from '@/core/ipc';
import { useToastStore } from '@/core/toast';
import { SkinIcon } from '@/design-system/icons';
import { usePeekStore } from '@/features/peek';
import { useSkinStore } from '@/skins';
import { useDatabaseStore } from './store';

export function DatabaseEmptyStage() {
  const { t } = useI18n();
  const packId = useSkinStore((s) => s.activeSkin.icons.packId);
  const showToast = useToastStore((s) => s.showToast);

  const connections = useDatabaseStore((s) => s.connections);
  const sessions = useDatabaseStore((s) => s.sessions);
  const openConnectionModal = useDatabaseStore((s) => s.openConnectionModal);
  const connectAndInspect = useDatabaseStore((s) => s.connectAndInspect);
  const openDbTab = usePeekStore((s) => s.openDbTab);

  const handleQuickOpenConnection = async (conn: DbConnectionConfig) => {
    try {
      const tree = await connectAndInspect(conn.id);
      if (conn.engine === 'redis') {
        openDbTab({
          kind: 'db-redis',
          title: `Redis · ${conn.name}`,
          connectionId: conn.id,
          envTag: conn.envTag,
        });
        return;
      }
      const firstTable = tree?.schemas.flatMap((sc) => sc.tables)[0];
      if (firstTable) {
        openDbTab({
          kind: 'db-table',
          title: firstTable.name,
          connectionId: conn.id,
          schemaName: firstTable.schema,
          tableName: firstTable.name,
          envTag: conn.envTag,
        });
      } else {
        openDbTab({
          kind: 'db-console',
          title: `SQL · ${conn.name}`,
          connectionId: conn.id,
          envTag: conn.envTag,
        });
      }
    } catch (err: unknown) {
      showToast(formatAppError(normalizeIpcError(err), t), 'error');
    }
  };

  return (
    <div
      data-db-empty-stage="true"
      className="panel-island flex h-full w-full flex-col items-center justify-center overflow-y-auto rounded-skin-md bg-drawer px-6 py-8 select-none"
    >
      <div className="flex w-full max-w-[440px] flex-col items-center text-center">
        <div className="flex h-12 w-12 items-center justify-center rounded-skin-lg border border-subtle bg-surface/65 text-accent-alt">
          <SkinIcon name="database" size={24} packId={packId} />
        </div>
        <h2 className="mt-3.5 font-display text-[16px] font-semibold text-primary">
          {t('db.workbenchTitle')}
        </h2>
        <p className="mt-1.5 text-[12px] leading-relaxed text-muted">
          {t('db.workbenchEmptySubtitle')}
        </p>

        <button
          type="button"
          onClick={() => openConnectionModal(null, null)}
          className="skin-btn-primary mt-5 inline-flex h-[32px] cursor-pointer items-center gap-1.5 px-4 text-[12px] font-medium"
        >
          <SkinIcon name="plus" size={14} packId={packId} />
          <span>{t('db.newConnection')}</span>
        </button>

        {connections.length > 0 ? (
          <div className="mt-6 w-full space-y-1 text-left">
            {connections.slice(0, 8).map((conn) => {
              const online = Boolean(sessions[conn.id]?.connected);
              return (
                <button
                  key={conn.id}
                  type="button"
                  onClick={() => void handleQuickOpenConnection(conn)}
                  className="skin-list-item flex h-[36px] w-full cursor-pointer items-center justify-between gap-3 rounded-skin-sm border border-subtle/60 bg-surface/35 px-3 text-[12px]"
                >
                  <div className="flex min-w-0 items-center gap-2">
                    <span
                      className={[
                        'h-1.5 w-1.5 shrink-0 rounded-full',
                        online ? 'bg-status-added' : 'bg-muted/50',
                      ].join(' ')}
                    />
                    <span className="truncate font-medium text-primary">{conn.name}</span>
                    <span className="shrink-0 font-mono text-[10px] uppercase text-muted">
                      {conn.engine}
                    </span>
                  </div>
                  <span
                    className={[
                      'shrink-0 rounded-[4px] px-1.5 py-0.5 font-mono text-[9.5px] font-semibold uppercase',
                      conn.envTag === 'prod'
                        ? 'bg-status-deleted/15 text-status-deleted'
                        : conn.envTag === 'staging'
                          ? 'bg-status-modified/15 text-status-modified'
                          : 'bg-status-added/15 text-status-added',
                    ].join(' ')}
                  >
                    {conn.envTag}
                  </span>
                </button>
              );
            })}
          </div>
        ) : null}
      </div>
    </div>
  );
}
