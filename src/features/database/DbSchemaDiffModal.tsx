import { useEffect, useMemo, useRef, useState } from 'react';

import type { DbSchemaDiffResult } from '@/core/contracts/generated';
import { formatAppError, useI18n } from '@/core/i18n';
import { clipboardWriteText, dbSchemaDiff, normalizeIpcError } from '@/core/ipc';
import { useToastStore } from '@/core/toast';
import { SkinIcon } from '@/design-system/icons';
import { ModalShell, Select, usePresence } from '@/design-system/primitives';
import { usePeekStore } from '@/features/peek';
import { useSkinStore } from '@/skins';
import { DbFeedMenu } from './DbFeedMenu';
import { DbSqlCodeBlock } from './DbSqlCodeBlock';
import { useDatabaseStore } from './store';

export function DbSchemaDiffModal() {
  const { t } = useI18n();
  const packId = useSkinStore((s) => s.activeSkin.icons.packId);
  const showToast = useToastStore((s) => s.showToast);

  const open = useDatabaseStore((s) => s.diffModalOpen);
  const setOpen = useDatabaseStore((s) => s.setDiffModalOpen);
  const connections = useDatabaseStore((s) => s.connections);
  const openDbTab = usePeekStore((s) => s.openDbTab);

  const sqlConnections = useMemo(
    () => connections.filter((c) => c.engine !== 'redis'),
    [connections],
  );
  const [sourceId, setSourceId] = useState('');
  const [targetId, setTargetId] = useState('');
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<DbSchemaDiffResult | null>(null);
  const prevOpenRef = useRef(false);

  useEffect(() => {
    const justOpened = open && !prevOpenRef.current;
    prevOpenRef.current = open;
    if (!justOpened) return;
    setResult(null);
    if (sqlConnections.length > 0 && !sourceId) {
      setSourceId(sqlConnections[0]?.id ?? '');
      setTargetId((sqlConnections[1] ?? sqlConnections[0])?.id ?? '');
    }
  }, [open, sqlConnections, sourceId]);

  useEffect(() => {
    void sourceId;
    void targetId;
    setResult(null);
  }, [sourceId, targetId]);

  const { mounted, phase } = usePresence(open, 150);
  if (!mounted) return null;

  const connOptions = sqlConnections.map((c) => ({
    value: c.id,
    label: `${c.name} (${c.envTag.toUpperCase()})`,
  }));

  const runDiff = async () => {
    if (!sourceId || !targetId) return;
    setRunning(true);
    try {
      const res = await dbSchemaDiff({
        sourceConnectionId: sourceId,
        sourceSchema: null,
        targetConnectionId: targetId,
        targetSchema: null,
      });
      setResult(res);
    } catch (err: unknown) {
      showToast(formatAppError(normalizeIpcError(err), t), 'error');
    } finally {
      setRunning(false);
    }
  };

  return (
    <ModalShell
      open
      onClose={() => setOpen(false)}
      phase={phase}
      maxWidthClassName="max-w-[740px]"
      sheetClassName="max-h-[85vh]"
      headerIcon={
        <SkinIcon name="view-diff" size={16} packId={packId} className="text-accent-alt" />
      }
      title={t('db.schemaDiff')}
    >
      <div className="flex flex-wrap items-end gap-3 border-b border-subtle/60 px-5 py-3.5 text-[11.5px]">
        <div className="min-w-[180px] flex-1 space-y-1">
          <span className="text-secondary">{t('db.diffSourceLabel')}</span>
          <Select
            value={sourceId}
            onChange={setSourceId}
            options={connOptions}
            ariaLabel={t('db.diffSourceLabel')}
            className="w-full"
          />
        </div>
        <div className="min-w-[180px] flex-1 space-y-1">
          <span className="text-secondary">{t('db.diffTargetLabel')}</span>
          <Select
            value={targetId}
            onChange={setTargetId}
            options={connOptions}
            ariaLabel={t('db.diffTargetLabel')}
            className="w-full"
          />
        </div>
        <button
          type="button"
          disabled={running || !sourceId || !targetId}
          onClick={() => void runDiff()}
          className="skin-btn-primary h-[28px] cursor-pointer px-4 font-medium disabled:opacity-50"
        >
          {running ? t('db.testingLabel') : t('db.diffRunBtn')}
        </button>
      </div>

      <div className="min-h-[220px] flex-1 space-y-3 overflow-y-auto p-4 text-[12px]">
        {!result ? null : result.items.length === 0 ? (
          <div className="py-10 text-center text-muted">{t('db.diffNoDiff')}</div>
        ) : (
          <>
            <div className="space-y-1.5">
              {result.items.map((item) => (
                <div key={`${item.kind}:${item.tableName}`} className="skin-card-section px-3 py-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono font-semibold text-primary">{item.tableName}</span>
                    <span
                      className={[
                        'rounded-skin-sm px-1.5 py-0.5 font-mono text-[10px] uppercase',
                        item.kind === 'added'
                          ? 'bg-status-added/15 text-status-added'
                          : item.kind === 'removed'
                            ? 'bg-status-deleted/15 text-status-deleted'
                            : 'bg-status-modified/15 text-status-modified',
                      ].join(' ')}
                    >
                      {item.kind}
                    </span>
                  </div>
                  <div className="mt-1 text-[11px] text-secondary">{item.summary}</div>
                  {item.detail ? (
                    <div className="mt-0.5 font-mono text-[10.5px] text-muted">{item.detail}</div>
                  ) : null}
                </div>
              ))}
            </div>

            {result.migrationSql.trim() ? (
              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <span className="font-mono text-[11px] font-semibold text-secondary">
                    {t('db.diffMigrationSqlTitle')}
                  </span>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        void clipboardWriteText(result.migrationSql);
                        showToast(t('db.rowCopiedToast', { format: 'SQL' }), 'info');
                      }}
                      className="skin-btn-secondary cursor-pointer px-2 py-0.5 text-[11px]"
                    >
                      {t('db.exportSqlBtn')}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        const tgt = connections.find((c) => c.id === targetId);
                        openDbTab({
                          kind: 'db-console',
                          title: t('db.diffMigrationTabTitle', {
                            name: tgt?.name ?? targetId,
                          }),
                          connectionId: targetId,
                          draftSql: result.migrationSql,
                          envTag: tgt?.envTag,
                          forceNew: true,
                        });
                        setOpen(false);
                      }}
                      className="cursor-pointer rounded-skin-sm bg-active px-2 py-0.5 text-[11px] font-medium text-accent-alt hover:bg-hover"
                    >
                      {t('db.diffOpenConsole')}
                    </button>
                    <DbFeedMenu
                      label={t('db.feedDdlToAi')}
                      compact
                      buildPayload={() =>
                        `-- Migration SQL (${result.sourceLabel} -> ${result.targetLabel})\n${result.migrationSql}`
                      }
                    />
                  </div>
                </div>
                <DbSqlCodeBlock
                  code={result.migrationSql}
                  className="h-[220px] overflow-hidden rounded-skin-sm border border-subtle bg-terminal/70"
                />
              </div>
            ) : null}
          </>
        )}
      </div>
    </ModalShell>
  );
}
