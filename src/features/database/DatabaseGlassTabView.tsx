import { useEffect } from 'react';

import { useI18n } from '@/core/i18n';
import type { DbGlassTabKind, DbGlassTabMeta, OpenDbTabRequest } from '@/features/peek';
import { DbConsoleTabView } from './DbConsoleTabView';
import { DbDesignerTabView } from './DbDesignerTabView';
import { DbErTabView } from './DbErTabView';
import { DbRedisTabView } from './DbRedisTabView';
import { DbTableTabView } from './DbTableTabView';
import { useDatabaseStore } from './store';

export interface DatabaseGlassTabViewProps {
  tabId: string;
  kind: DbGlassTabKind;
  meta: DbGlassTabMeta;
  onUpdateMeta?: ((patch: Partial<DbGlassTabMeta>) => void) | undefined;
  onOpenDbTab?: ((req: OpenDbTabRequest) => void) | undefined;
}

export function DatabaseGlassTabView({
  tabId,
  kind,
  meta,
  onUpdateMeta,
  onOpenDbTab,
}: DatabaseGlassTabViewProps) {
  const { t } = useI18n();
  const connection = useDatabaseStore((s) => s.connections.find((c) => c.id === meta.connectionId));
  const loadConnections = useDatabaseStore((s) => s.loadConnections);

  useEffect(() => {
    if (!connection) {
      void loadConnections();
    }
  }, [connection, loadConnections]);

  if (!connection) {
    return (
      <div className="flex h-full items-center justify-center text-[12px] text-muted">
        {t('db.connectionNotFound')}
      </div>
    );
  }

  const content = (() => {
    if (kind === 'db-table') {
      return (
        <DbTableTabView
          key={tabId}
          tabId={tabId}
          connection={connection}
          meta={meta}
          onUpdateMeta={onUpdateMeta}
          onOpenDbTab={onOpenDbTab}
        />
      );
    }
    if (kind === 'db-console') {
      return (
        <DbConsoleTabView
          key={tabId}
          tabId={tabId}
          connection={connection}
          meta={meta}
          onUpdateMeta={onUpdateMeta}
        />
      );
    }
    if (kind === 'db-redis') {
      return <DbRedisTabView key={tabId} connection={connection} />;
    }
    if (kind === 'db-designer') {
      return (
        <DbDesignerTabView
          key={tabId}
          connection={connection}
          meta={meta}
          onUpdateMeta={onUpdateMeta}
        />
      );
    }
    return <DbErTabView key={tabId} connection={connection} onOpenDbTab={onOpenDbTab} />;
  })();

  return (
    <div className="db-grid-shell flex h-full min-h-0 flex-1 flex-col overflow-hidden">
      {content}
    </div>
  );
}
