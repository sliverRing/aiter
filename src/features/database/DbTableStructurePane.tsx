import type { DbConnectionConfig, DbTableMeta } from '@/core/contracts/generated';
import { useI18n } from '@/core/i18n';
import { SkinIcon } from '@/design-system/icons';
import { type OpenDbTabRequest, usePeekStore } from '@/features/peek';
import { useSkinStore } from '@/skins';
import { DbSqlCodeBlock } from './DbSqlCodeBlock';
import { buildTableDdlSnippet } from './privacyMask';

export interface DbTableStructurePaneProps {
  mode: 'structure' | 'ddl';
  connection: DbConnectionConfig;
  schemaName: string | null;
  tableMeta: DbTableMeta | null;
  onOpenDbTab?: ((req: OpenDbTabRequest) => void) | undefined;
}

export function DbTableStructurePane({
  mode,
  connection,
  schemaName,
  tableMeta,
  onOpenDbTab,
}: DbTableStructurePaneProps) {
  const { t } = useI18n();
  const packId = useSkinStore((s) => s.activeSkin.icons.packId);
  const peekOpenDbTab = usePeekStore((s) => s.openDbTab);
  const openDbTab = onOpenDbTab ?? peekOpenDbTab;

  if (!tableMeta) {
    return (
      <div className="flex flex-1 items-center justify-center text-[12px] text-muted">
        {t('peek.loading')}
      </div>
    );
  }

  const ddlText = buildTableDdlSnippet(tableMeta);

  if (mode === 'ddl') {
    return (
      <div className="panel-content-enter flex min-h-0 flex-1 flex-col overflow-hidden">
        <DbSqlCodeBlock code={ddlText} className="min-h-0 flex-1 overflow-hidden" />
      </div>
    );
  }

  return (
    <div className="panel-content-enter flex-1 space-y-4 overflow-y-auto p-4 text-[12px]">
      <section className="space-y-2">
        <h3 className="px-0.5 text-[11px] font-semibold text-muted">
          {t('db.structureColumnsTitle', { count: tableMeta.columns.length })}
        </h3>

        <div className="skin-card-section overflow-hidden">
          <table className="w-full border-collapse text-left text-[11.5px]">
            <thead>
              <tr className="border-b border-subtle bg-sidebar/55 text-[10.5px] font-semibold text-muted">
                <th className="w-[40px] px-3 py-2 text-center">#</th>
                <th className="px-3 py-2">{t('remote.fieldName')}</th>
                <th className="px-3 py-2">{t('db.colTypeHeader')}</th>
                <th className="w-[90px] px-3 py-2">{t('db.colNullableHeader')}</th>
                <th className="px-3 py-2">{t('db.colDefaultHeader')}</th>
                <th className="px-3 py-2">{t('db.colCommentHeader')}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-subtle/60">
              {tableMeta.columns.map((col, idx) => (
                <tr key={col.name} className="hover:bg-hover/55">
                  <td className="px-3 py-2 text-center font-mono text-[10.5px] text-muted">
                    {idx + 1}
                  </td>
                  <td className="px-3 py-2 font-mono font-medium text-primary">
                    <span className="inline-flex items-center gap-1.5">
                      {col.isPrimaryKey ? (
                        <SkinIcon
                          name="db-key"
                          size={14}
                          packId={packId}
                          className="shrink-0 text-accent-alt"
                        />
                      ) : null}
                      <span>{col.name}</span>
                    </span>
                  </td>
                  <td className="px-3 py-2 font-mono text-[11px] text-accent-alt">
                    {col.dataType}
                  </td>
                  <td className="px-3 py-2 font-mono text-[10.5px]">
                    <span
                      className={
                        col.nullable
                          ? 'rounded-[3px] bg-hover px-1.5 py-0.5 text-muted'
                          : 'rounded-[3px] bg-active/70 px-1.5 py-0.5 font-medium text-secondary'
                      }
                    >
                      {col.nullable ? 'NULL' : 'NOT NULL'}
                    </span>
                  </td>
                  <td className="px-3 py-2 font-mono text-[11px] text-secondary">
                    {col.defaultValue ?? <span className="text-muted">—</span>}
                  </td>
                  <td className="px-3 py-2 text-secondary">
                    {col.comment?.trim() ? col.comment : <span className="text-muted">—</span>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {tableMeta.indexes.length > 0 ? (
        <section className="space-y-1.5">
          <h3 className="px-0.5 text-[11px] font-semibold text-muted">
            {t('db.structureIndexesTitle', { count: tableMeta.indexes.length })}
          </h3>
          <div className="skin-card-section divide-y divide-subtle/60">
            {tableMeta.indexes.map((idx) => (
              <div
                key={idx.name}
                className="flex items-center justify-between gap-3 px-3.5 py-2 font-mono text-[11px]"
              >
                <div className="flex min-w-0 items-center gap-2">
                  <span className="truncate font-medium text-primary">{idx.name}</span>
                  {idx.primary ? (
                    <span className="rounded-[3px] bg-active px-1.5 py-0.5 text-[9.5px] font-semibold text-accent-alt">
                      PRIMARY
                    </span>
                  ) : idx.unique ? (
                    <span className="rounded-[3px] bg-status-added/15 px-1.5 py-0.5 text-[9.5px] font-semibold text-status-added">
                      UNIQUE
                    </span>
                  ) : null}
                </div>
                <span className="truncate text-secondary">({idx.columns.join(', ')})</span>
              </div>
            ))}
          </div>
        </section>
      ) : null}

      {tableMeta.foreignKeys.length > 0 ? (
        <section className="space-y-1.5">
          <h3 className="px-0.5 text-[11px] font-semibold text-muted">
            {t('db.structureFksTitle', { count: tableMeta.foreignKeys.length })}
          </h3>
          <div className="skin-card-section divide-y divide-subtle/60">
            {tableMeta.foreignKeys.map((fk) => (
              <div
                key={fk.name}
                className="flex items-center justify-between gap-3 px-3.5 py-2 font-mono text-[11px]"
              >
                <span className="truncate text-secondary">{fk.name}</span>
                <button
                  type="button"
                  onClick={() =>
                    openDbTab({
                      kind: 'db-table',
                      title: fk.refTable,
                      connectionId: connection.id,
                      schemaName,
                      tableName: fk.refTable,
                      envTag: connection.envTag,
                    })
                  }
                  className="cursor-pointer rounded-[4px] bg-hover/70 px-2 py-0.5 text-accent-alt hover:bg-active"
                >
                  {fk.columnName} → {fk.refTable}.{fk.refColumn}
                </button>
              </div>
            ))}
          </div>
        </section>
      ) : null}
    </div>
  );
}
