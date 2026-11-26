import type { DbGlassTabKind, DbGlassTabMeta } from '@/features/peek';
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
}

export function DatabaseGlassTabView({
  tabId,
  kind,
  meta,
  onUpdateMeta,
}: DatabaseGlassTabViewProps) {
  const connection = useDatabaseStore((s) => s.connections.find((c) => c.id === meta.connectionId));

  if (!connection) {
    return (
      <div className="flex h-full items-center justify-center text-[12px] text-muted">
        Connection not found
      </div>
    );
  }

  if (kind === 'db-table') {
    return (
      <DbTableTabView
        key={tabId}
        tabId={tabId}
        connection={connection}
        meta={meta}
        onUpdateMeta={onUpdateMeta}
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
    return <DbDesignerTabView key={tabId} connection={connection} meta={meta} />;
  }
  return <DbErTabView key={tabId} connection={connection} />;
}
