import { defineTabModel } from '@/core/workbench/tabRuntime';
import { useEffect } from 'react';

import type {
  DbConnectionConfig,
  DbDesignerColumn,
  DbDesignerForeignKey,
  DbDesignerIndex,
} from '@/core/contracts/generated';
import { formatAppError, useI18n } from '@/core/i18n';
import { dbDdlPreview, dbQueryExec, normalizeIpcError } from '@/core/ipc';
import { useToastStore } from '@/core/toast';
import { SkinIcon } from '@/design-system/icons';
import { Checkbox, IconButton } from '@/design-system/primitives';
import type { DbGlassTabMeta } from '@/features/peek';
import { useWorkspaceStore } from '@/features/workspace';
import { DbFeedMenu } from './DbFeedMenu';
import { DbProdBanner } from './DbProdBanner';
import { DbSqlCodeBlock } from './DbSqlCodeBlock';
import { useDatabaseStore } from './store';

export interface DbDesignerTabViewProps {
  connection: DbConnectionConfig;
  meta: DbGlassTabMeta;
  onUpdateMeta?: ((patch: Partial<DbGlassTabMeta>) => void) | undefined;
}

interface DesignerCol extends DbDesignerColumn {
  _uid: string;
}
interface DesignerIdx extends DbDesignerIndex {
  _uid: string;
}
interface DesignerFk extends DbDesignerForeignKey {
  _uid: string;
}

let designerUid = 0;
function nextDesignerUid(): string {
  designerUid += 1;
  return `d_${designerUid}`;
}

const useDesignerState = defineTabModel((meta: DbGlassTabMeta) => ({
  tableName: meta.tableName ?? 'new_table',
  dirty: false,
  columns: [
    {
      _uid: nextDesignerUid(),
      name: 'id',
      dataType: 'INTEGER',
      lengthPrecision: null,
      nullable: false,
      primaryKey: true,
      autoIncrement: true,
      defaultValue: null,
    },
  ] as DesignerCol[],
  indexes: [] as DesignerIdx[],
  foreignKeys: [] as DesignerFk[],
  ddlSql: '',
}));

export function DbDesignerTabView({ connection, meta, onUpdateMeta }: DbDesignerTabViewProps) {
  const { t } = useI18n();
  const {
    state: { tableName, dirty, columns, indexes, foreignKeys, ddlSql },
    set,
  } = useDesignerState(meta);
  const showToast = useToastStore((s) => s.showToast);
  const requestConfirm = useWorkspaceStore((s) => s.requestConfirm);
  const session = useDatabaseStore((s) => s.sessions[connection.id]);
  const schemas = useDatabaseStore((s) => s.schemas[connection.id]);
  const refreshSchemaSilent = useDatabaseStore((s) => s.refreshSchemaSilent);
  const effectiveReadOnly =
    connection.envTag === 'prod' ? (session?.effectiveReadOnly ?? true) : connection.readOnly;

  const isNew = !meta.tableName;

  useEffect(() => {
    if (dirty || !meta.tableName || !schemas) return;
    for (const sc of schemas.schemas) {
      const tbl = sc.tables.find((x) => x.name === meta.tableName);
      if (tbl) {
        set(
          'columns',
          tbl.columns.map((c) => ({
            _uid: nextDesignerUid(),
            name: c.name,
            dataType: c.dataType,
            lengthPrecision: null,
            nullable: c.nullable,
            primaryKey: c.isPrimaryKey,
            autoIncrement: c.isAutoIncrement,
            defaultValue: c.defaultValue,
          })),
        );
        set(
          'indexes',
          tbl.indexes
            .filter((i) => !i.primary)
            .map((i) => ({
              _uid: nextDesignerUid(),
              name: i.name,
              columns: i.columns,
              unique: i.unique,
              indexType: i.indexType,
            })),
        );
        set(
          'foreignKeys',
          tbl.foreignKeys.map((fk) => ({
            _uid: nextDesignerUid(),
            name: fk.name,
            columnName: fk.columnName,
            refTable: fk.refTable,
            refColumn: fk.refColumn,
            onDelete: fk.onDelete,
            onUpdate: fk.onUpdate,
          })),
        );
        break;
      }
    }
  }, [dirty, meta.tableName, schemas, set]);

  useEffect(() => {
    if (!tableName.trim() || columns.length === 0) return;
    let cancelled = false;
    const timer = setTimeout(() => {
      void dbDdlPreview({
        connectionId: connection.id,
        schema: meta.schemaName ?? null,
        tableName: tableName.trim(),
        isNewTable: isNew,
        originalTableName: meta.tableName ?? null,
        columns: columns.map(({ _uid: _ignore, ...c }) => c),
        indexes: indexes.map(({ _uid: _ignore, ...i }) => i),
        foreignKeys: foreignKeys.map(({ _uid: _ignore, ...fk }) => fk),
      }).then(
        (res) => {
          if (!cancelled) set('ddlSql', res.sql);
        },
        () => {},
      );
    }, 200);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [
    connection.id,
    meta.schemaName,
    meta.tableName,
    isNew,
    tableName,
    columns,
    indexes,
    foreignKeys,
    set,
  ]);

  const handleApply = () => {
    if (!ddlSql.trim() || effectiveReadOnly) return;
    requestConfirm({
      title: t('db.designerApplyBtn'),
      body: ddlSql,
      confirmLabel: t('db.designerApplyBtn'),
      onConfirm: () => {
        void dbQueryExec(connection.id, `ddl-${Date.now()}`, ddlSql, {
          confirmUnsafe: true,
          maxRows: 100,
          timeoutSecs: 30,
          explain: false,
        }).then(
          () => {
            const committedName = tableName.trim();
            set('dirty', false);
            if (committedName) {
              onUpdateMeta?.({ tableName: committedName });
            }
            showToast(t('db.designerAppliedToast'), 'info');
            void refreshSchemaSilent(connection.id);
          },
          (err: unknown) => showToast(formatAppError(normalizeIpcError(err), t), 'error'),
        );
      },
    });
  };

  return (
    <div className="flex h-full min-h-0 flex-col overflow-hidden">
      <DbProdBanner connection={connection} session={session} />

      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-subtle bg-sidebar/35 px-3 py-2 text-[11.5px]">
        <div className="flex items-center gap-2">
          <input
            type="text"
            value={tableName}
            disabled={effectiveReadOnly}
            onChange={(e) => {
              set('dirty', true);
              set('tableName', e.target.value);
            }}
            className="skin-input h-[26px] w-[200px] px-2 font-mono font-semibold text-primary outline-none disabled:opacity-60"
          />
          {dirty ? (
            <span className="rounded-[3px] bg-status-modified/20 px-1.5 py-0.5 text-[10px] font-medium text-status-modified">
              *
            </span>
          ) : null}
          <button
            type="button"
            disabled={effectiveReadOnly}
            onClick={() => {
              set('dirty', true);
              set('columns', (prev) => [
                ...prev,
                {
                  _uid: nextDesignerUid(),
                  name: `col_${prev.length + 1}`,
                  dataType: 'TEXT',
                  lengthPrecision: null,
                  nullable: true,
                  primaryKey: false,
                  autoIncrement: false,
                  defaultValue: null,
                },
              ]);
            }}
            className="h-[26px] cursor-pointer rounded-[4px] border border-subtle px-2 text-secondary hover:bg-hover hover:text-primary disabled:cursor-not-allowed disabled:opacity-50"
          >
            + {t('db.designerAddCol')}
          </button>
          <button
            type="button"
            disabled={effectiveReadOnly}
            onClick={() => {
              set('dirty', true);
              set('indexes', (prev) => [
                ...prev,
                {
                  _uid: nextDesignerUid(),
                  name: `idx_${tableName}_${prev.length + 1}`,
                  columns: columns[0] ? [columns[0].name] : [],
                  unique: false,
                  indexType: 'BTREE',
                },
              ]);
            }}
            className="h-[26px] cursor-pointer rounded-[4px] border border-subtle px-2 text-secondary hover:bg-hover hover:text-primary disabled:cursor-not-allowed disabled:opacity-50"
          >
            + {t('db.designerAddIdx')}
          </button>
          <button
            type="button"
            disabled={effectiveReadOnly}
            onClick={() => {
              set('dirty', true);
              set('foreignKeys', (prev) => [
                ...prev,
                {
                  _uid: nextDesignerUid(),
                  name: `fk_${tableName}_${prev.length + 1}`,
                  columnName: columns[0]?.name ?? '',
                  refTable: 'parent_table',
                  refColumn: 'id',
                  onDelete: 'CASCADE',
                  onUpdate: null,
                },
              ]);
            }}
            className="h-[26px] cursor-pointer rounded-[4px] border border-subtle px-2 text-secondary hover:bg-hover hover:text-primary disabled:cursor-not-allowed disabled:opacity-50"
          >
            + {t('db.designerAddFk')}
          </button>
        </div>

        <div className="flex items-center gap-1.5">
          <DbFeedMenu
            label={t('db.feedDdlToAi')}
            compact
            buildPayload={() => `-- Review DDL for ${connection.name}\n${ddlSql}`}
          />
          <button
            type="button"
            disabled={effectiveReadOnly || !ddlSql.trim()}
            onClick={handleApply}
            className="skin-btn-primary h-[26px] cursor-pointer px-3 font-medium disabled:cursor-not-allowed disabled:opacity-50"
          >
            {t('db.designerApplyBtn')}
          </button>
        </div>
      </div>

      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-3 text-[11.5px]">
        <table className="min-w-full border-collapse font-mono">
          <thead>
            <tr className="border-b border-strong text-left text-secondary">
              <th className="px-2 py-1">{t('remote.fieldName')}</th>
              <th className="px-2 py-1">{t('db.colTypeHeader')}</th>
              <th className="px-2 py-1">{t('db.colLengthHeader')}</th>
              <th className="px-2 py-1 text-center">{t('db.colNullableHeader')}</th>
              <th className="px-2 py-1 text-center">{t('db.colPkHeader')}</th>
              <th className="px-2 py-1 text-center">{t('db.colAutoIncHeader')}</th>
              <th className="px-2 py-1">{t('db.colDefaultHeader')}</th>
              <th className="px-2 py-1" />
            </tr>
          </thead>
          <tbody>
            {columns.map((col, idx) => (
              <tr key={col._uid} className="border-b border-subtle">
                <td className="px-1.5 py-1">
                  <input
                    type="text"
                    disabled={effectiveReadOnly}
                    value={col.name}
                    onChange={(e) => {
                      set('dirty', true);
                      set('columns', (p) =>
                        p.map((c, i) => (i === idx ? { ...c, name: e.target.value } : c)),
                      );
                    }}
                    className="skin-input h-[24px] w-full px-1.5 text-primary outline-none disabled:opacity-60"
                  />
                </td>
                <td className="px-1.5 py-1">
                  <input
                    type="text"
                    disabled={effectiveReadOnly}
                    value={col.dataType}
                    onChange={(e) => {
                      set('dirty', true);
                      set('columns', (p) =>
                        p.map((c, i) => (i === idx ? { ...c, dataType: e.target.value } : c)),
                      );
                    }}
                    className="skin-input h-[24px] w-[110px] px-1.5 text-primary outline-none disabled:opacity-60"
                  />
                </td>
                <td className="px-1.5 py-1">
                  <input
                    type="text"
                    disabled={effectiveReadOnly}
                    value={col.lengthPrecision ?? ''}
                    onChange={(e) => {
                      set('dirty', true);
                      set('columns', (p) =>
                        p.map((c, i) =>
                          i === idx ? { ...c, lengthPrecision: e.target.value || null } : c,
                        ),
                      );
                    }}
                    className="skin-input h-[24px] w-[64px] px-1.5 text-primary outline-none disabled:opacity-60"
                  />
                </td>
                <td className="px-1.5 py-1 text-center">
                  <Checkbox
                    checked={col.nullable}
                    disabled={effectiveReadOnly}
                    label="Nullable"
                    onCheckedChange={(checked) => {
                      set('dirty', true);
                      set('columns', (p) =>
                        p.map((c, i) => (i === idx ? { ...c, nullable: checked } : c)),
                      );
                    }}
                  />
                </td>
                <td className="px-1.5 py-1 text-center">
                  <Checkbox
                    checked={col.primaryKey}
                    disabled={effectiveReadOnly}
                    label="Primary key"
                    onCheckedChange={(checked) => {
                      set('dirty', true);
                      set('columns', (p) =>
                        p.map((c, i) => (i === idx ? { ...c, primaryKey: checked } : c)),
                      );
                    }}
                  />
                </td>
                <td className="px-1.5 py-1 text-center">
                  <Checkbox
                    checked={col.autoIncrement}
                    disabled={effectiveReadOnly}
                    label="Auto increment"
                    onCheckedChange={(checked) => {
                      set('dirty', true);
                      set('columns', (p) =>
                        p.map((c, i) => (i === idx ? { ...c, autoIncrement: checked } : c)),
                      );
                    }}
                  />
                </td>
                <td className="px-1.5 py-1">
                  <input
                    type="text"
                    disabled={effectiveReadOnly}
                    value={col.defaultValue ?? ''}
                    onChange={(e) => {
                      set('dirty', true);
                      set('columns', (p) =>
                        p.map((c, i) =>
                          i === idx ? { ...c, defaultValue: e.target.value || null } : c,
                        ),
                      );
                    }}
                    className="skin-input h-[24px] w-[96px] px-1.5 text-primary outline-none disabled:opacity-60"
                  />
                </td>
                <td className="px-1.5 py-1">
                  <IconButton
                    variant="ghost"
                    label={t('common.close')}
                    disabled={effectiveReadOnly}
                    onClick={() => {
                      set('dirty', true);
                      set('columns', (p) => p.filter((_, i) => i !== idx));
                    }}
                    className="h-[22px] w-[22px] px-0 text-status-deleted hover:text-status-deleted"
                  >
                    <SkinIcon name="close" size={14} />
                  </IconButton>
                </td>
              </tr>
            ))}
          </tbody>
        </table>

        {indexes.length > 0 ? (
          <div className="space-y-1">
            {indexes.map((idxItem, i) => (
              <div key={idxItem._uid} className="flex items-center gap-2 font-mono text-[11px]">
                <input
                  type="text"
                  disabled={effectiveReadOnly}
                  value={idxItem.name}
                  onChange={(e) => {
                    set('dirty', true);
                    set('indexes', (p) =>
                      p.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)),
                    );
                  }}
                  className="skin-input h-[24px] w-[160px] px-1.5 text-primary outline-none disabled:opacity-60"
                />
                <input
                  type="text"
                  disabled={effectiveReadOnly}
                  value={idxItem.columns.join(', ')}
                  onChange={(e) => {
                    set('dirty', true);
                    set('indexes', (p) =>
                      p.map((x, j) =>
                        j === i
                          ? {
                              ...x,
                              columns: e.target.value
                                .split(',')
                                .map((s) => s.trim())
                                .filter(Boolean),
                            }
                          : x,
                      ),
                    );
                  }}
                  className="skin-input h-[24px] flex-1 px-1.5 text-primary outline-none disabled:opacity-60"
                />
                <div className="flex items-center gap-1.5 text-secondary">
                  <Checkbox
                    checked={idxItem.unique}
                    disabled={effectiveReadOnly}
                    label="UNIQUE"
                    onCheckedChange={(checked) => {
                      set('dirty', true);
                      set('indexes', (p) =>
                        p.map((x, j) => (j === i ? { ...x, unique: checked } : x)),
                      );
                    }}
                  />
                  <span>UNIQUE</span>
                </div>
                {!effectiveReadOnly ? (
                  <IconButton
                    variant="ghost"
                    label={t('common.close')}
                    onClick={() => {
                      set('dirty', true);
                      set('indexes', (p) => p.filter((_, j) => j !== i));
                    }}
                    className="h-[22px] w-[22px] px-0 text-status-deleted hover:text-status-deleted"
                  >
                    <SkinIcon name="close" size={14} />
                  </IconButton>
                ) : null}
              </div>
            ))}
          </div>
        ) : null}

        {foreignKeys.length > 0 ? (
          <div className="space-y-1">
            {foreignKeys.map((fk, i) => (
              <div key={fk._uid} className="flex items-center gap-2 font-mono text-[11px]">
                <input
                  type="text"
                  disabled={effectiveReadOnly}
                  value={fk.columnName}
                  onChange={(e) => {
                    set('dirty', true);
                    set('foreignKeys', (p) =>
                      p.map((x, j) => (j === i ? { ...x, columnName: e.target.value } : x)),
                    );
                  }}
                  className="skin-input h-[24px] w-[120px] px-1.5 text-primary outline-none disabled:opacity-60"
                />
                <span className="text-muted">→</span>
                <input
                  type="text"
                  disabled={effectiveReadOnly}
                  value={fk.refTable}
                  onChange={(e) => {
                    set('dirty', true);
                    set('foreignKeys', (p) =>
                      p.map((x, j) => (j === i ? { ...x, refTable: e.target.value } : x)),
                    );
                  }}
                  className="skin-input h-[24px] w-[140px] px-1.5 text-primary outline-none disabled:opacity-60"
                />
                <input
                  type="text"
                  disabled={effectiveReadOnly}
                  value={fk.refColumn}
                  onChange={(e) => {
                    set('dirty', true);
                    set('foreignKeys', (p) =>
                      p.map((x, j) => (j === i ? { ...x, refColumn: e.target.value } : x)),
                    );
                  }}
                  className="skin-input h-[24px] w-[100px] px-1.5 text-primary outline-none disabled:opacity-60"
                />
                {!effectiveReadOnly ? (
                  <IconButton
                    variant="ghost"
                    label={t('common.close')}
                    onClick={() => {
                      set('dirty', true);
                      set('foreignKeys', (p) => p.filter((_, j) => j !== i));
                    }}
                    className="h-[22px] w-[22px] px-0 text-status-deleted hover:text-status-deleted"
                  >
                    <SkinIcon name="close" size={14} />
                  </IconButton>
                ) : null}
              </div>
            ))}
          </div>
        ) : null}
      </div>

      <div className="h-[168px] shrink-0 border-t border-subtle bg-terminal/75 p-2">
        <DbSqlCodeBlock
          code={ddlSql}
          className="h-full overflow-hidden rounded-skin-sm border border-subtle bg-terminal/65"
        />
      </div>
    </div>
  );
}
