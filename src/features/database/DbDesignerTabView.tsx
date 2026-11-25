import { useEffect, useState } from 'react';

import type {
  DbConnectionConfig,
  DbDesignerColumn,
  DbDesignerForeignKey,
  DbDesignerIndex,
} from '@/core/contracts/generated';
import { formatAppError, useI18n } from '@/core/i18n';
import { dbDdlPreview, dbQueryExec, normalizeIpcError } from '@/core/ipc';
import { useToastStore } from '@/core/toast';
import type { DbGlassTabMeta } from '@/features/peek';
import { DbFeedMenu } from './DbFeedMenu';
import { DbProdBanner } from './DbProdBanner';
import { useDatabaseStore } from './store';

export interface DbDesignerTabViewProps {
  connection: DbConnectionConfig;
  meta: DbGlassTabMeta;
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

export function DbDesignerTabView({ connection, meta }: DbDesignerTabViewProps) {
  const { t } = useI18n();
  const showToast = useToastStore((s) => s.showToast);
  const session = useDatabaseStore((s) => s.sessions[connection.id]);
  const schemas = useDatabaseStore((s) => s.schemas[connection.id]);
  const refreshSchemaSilent = useDatabaseStore((s) => s.refreshSchemaSilent);

  const isNew = !meta.tableName;
  const [tableName, setTableName] = useState(meta.tableName ?? 'new_table');
  const [columns, setColumns] = useState<DesignerCol[]>(() => [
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
  ]);
  const [indexes, setIndexes] = useState<DesignerIdx[]>([]);
  const [foreignKeys, setForeignKeys] = useState<DesignerFk[]>([]);
  const [ddlSql, setDdlSql] = useState('');

  useEffect(() => {
    if (!meta.tableName || !schemas) return;
    for (const sc of schemas.schemas) {
      const tbl = sc.tables.find((x) => x.name === meta.tableName);
      if (tbl) {
        setColumns(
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
        setIndexes(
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
        setForeignKeys(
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
  }, [meta.tableName, schemas]);

  useEffect(() => {
    if (!tableName.trim() || columns.length === 0) return;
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
      (res) => setDdlSql(res.sql),
      () => {},
    );
  }, [
    connection.id,
    meta.schemaName,
    meta.tableName,
    isNew,
    tableName,
    columns,
    indexes,
    foreignKeys,
  ]);

  const handleApply = async () => {
    if (!ddlSql.trim()) return;
    try {
      await dbQueryExec(connection.id, `ddl-${Date.now()}`, ddlSql, {
        confirmUnsafe: true,
        maxRows: 100,
        timeoutSecs: 30,
        explain: false,
      });
      showToast(t('db.designerAppliedToast'), 'info');
      void refreshSchemaSilent(connection.id);
    } catch (err: unknown) {
      showToast(formatAppError(normalizeIpcError(err), t), 'error');
    }
  };

  return (
    <div className="flex h-full min-h-0 flex-col overflow-hidden">
      <DbProdBanner connection={connection} session={session} />

      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-subtle bg-sidebar/35 px-3 py-2 text-[11.5px]">
        <div className="flex items-center gap-2">
          <input
            type="text"
            value={tableName}
            onChange={(e) => setTableName(e.target.value)}
            className="skin-input h-[26px] w-[200px] px-2 font-mono font-semibold text-primary outline-none"
          />
          <button
            type="button"
            onClick={() =>
              setColumns((prev) => [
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
              ])
            }
            className="h-[26px] cursor-pointer rounded-[4px] border border-subtle px-2 text-secondary hover:bg-hover hover:text-primary"
          >
            + {t('db.designerAddCol')}
          </button>
          <button
            type="button"
            onClick={() =>
              setIndexes((prev) => [
                ...prev,
                {
                  _uid: nextDesignerUid(),
                  name: `idx_${tableName}_${prev.length + 1}`,
                  columns: columns[0] ? [columns[0].name] : [],
                  unique: false,
                  indexType: 'BTREE',
                },
              ])
            }
            className="h-[26px] cursor-pointer rounded-[4px] border border-subtle px-2 text-secondary hover:bg-hover hover:text-primary"
          >
            + {t('db.designerAddIdx')}
          </button>
          <button
            type="button"
            onClick={() =>
              setForeignKeys((prev) => [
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
              ])
            }
            className="h-[26px] cursor-pointer rounded-[4px] border border-subtle px-2 text-secondary hover:bg-hover hover:text-primary"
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
            onClick={() => void handleApply()}
            className="skin-btn-primary h-[26px] cursor-pointer px-3 font-medium"
          >
            {t('db.designerApplyBtn')}
          </button>
        </div>
      </div>

      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-3 text-[11.5px]">
        <table className="min-w-full border-collapse font-mono">
          <thead>
            <tr className="border-b border-strong text-left text-secondary">
              <th className="px-2 py-1">Name</th>
              <th className="px-2 py-1">Type</th>
              <th className="px-2 py-1">Len</th>
              <th className="px-2 py-1 text-center">Null</th>
              <th className="px-2 py-1 text-center">PK</th>
              <th className="px-2 py-1 text-center">AI</th>
              <th className="px-2 py-1">Default</th>
              <th className="px-2 py-1" />
            </tr>
          </thead>
          <tbody>
            {columns.map((col, idx) => (
              <tr key={col._uid} className="border-b border-subtle">
                <td className="px-1.5 py-1">
                  <input
                    type="text"
                    value={col.name}
                    onChange={(e) =>
                      setColumns((p) =>
                        p.map((c, i) => (i === idx ? { ...c, name: e.target.value } : c)),
                      )
                    }
                    className="skin-input h-[24px] w-full px-1.5 text-primary outline-none"
                  />
                </td>
                <td className="px-1.5 py-1">
                  <input
                    type="text"
                    value={col.dataType}
                    onChange={(e) =>
                      setColumns((p) =>
                        p.map((c, i) => (i === idx ? { ...c, dataType: e.target.value } : c)),
                      )
                    }
                    className="skin-input h-[24px] w-[110px] px-1.5 text-primary outline-none"
                  />
                </td>
                <td className="px-1.5 py-1">
                  <input
                    type="text"
                    value={col.lengthPrecision ?? ''}
                    onChange={(e) =>
                      setColumns((p) =>
                        p.map((c, i) =>
                          i === idx ? { ...c, lengthPrecision: e.target.value || null } : c,
                        ),
                      )
                    }
                    className="skin-input h-[24px] w-[64px] px-1.5 text-primary outline-none"
                  />
                </td>
                <td className="px-1.5 py-1 text-center">
                  <input
                    type="checkbox"
                    checked={col.nullable}
                    onChange={(e) =>
                      setColumns((p) =>
                        p.map((c, i) => (i === idx ? { ...c, nullable: e.target.checked } : c)),
                      )
                    }
                  />
                </td>
                <td className="px-1.5 py-1 text-center">
                  <input
                    type="checkbox"
                    checked={col.primaryKey}
                    onChange={(e) =>
                      setColumns((p) =>
                        p.map((c, i) => (i === idx ? { ...c, primaryKey: e.target.checked } : c)),
                      )
                    }
                  />
                </td>
                <td className="px-1.5 py-1 text-center">
                  <input
                    type="checkbox"
                    checked={col.autoIncrement}
                    onChange={(e) =>
                      setColumns((p) =>
                        p.map((c, i) =>
                          i === idx ? { ...c, autoIncrement: e.target.checked } : c,
                        ),
                      )
                    }
                  />
                </td>
                <td className="px-1.5 py-1">
                  <input
                    type="text"
                    value={col.defaultValue ?? ''}
                    onChange={(e) =>
                      setColumns((p) =>
                        p.map((c, i) =>
                          i === idx ? { ...c, defaultValue: e.target.value || null } : c,
                        ),
                      )
                    }
                    className="skin-input h-[24px] w-[96px] px-1.5 text-primary outline-none"
                  />
                </td>
                <td className="px-1.5 py-1">
                  <button
                    type="button"
                    onClick={() => setColumns((p) => p.filter((_, i) => i !== idx))}
                    className="cursor-pointer text-status-deleted"
                  >
                    ×
                  </button>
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
                  value={idxItem.name}
                  onChange={(e) =>
                    setIndexes((p) =>
                      p.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)),
                    )
                  }
                  className="skin-input h-[24px] w-[160px] px-1.5 text-primary outline-none"
                />
                <input
                  type="text"
                  value={idxItem.columns.join(', ')}
                  onChange={(e) =>
                    setIndexes((p) =>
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
                    )
                  }
                  className="skin-input h-[24px] flex-1 px-1.5 text-primary outline-none"
                />
                <label className="flex items-center gap-1 text-secondary">
                  <input
                    type="checkbox"
                    checked={idxItem.unique}
                    onChange={(e) =>
                      setIndexes((p) =>
                        p.map((x, j) => (j === i ? { ...x, unique: e.target.checked } : x)),
                      )
                    }
                  />
                  UNIQUE
                </label>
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
                  value={fk.columnName}
                  onChange={(e) =>
                    setForeignKeys((p) =>
                      p.map((x, j) => (j === i ? { ...x, columnName: e.target.value } : x)),
                    )
                  }
                  className="skin-input h-[24px] w-[120px] px-1.5 text-primary outline-none"
                />
                <span className="text-muted">→</span>
                <input
                  type="text"
                  value={fk.refTable}
                  onChange={(e) =>
                    setForeignKeys((p) =>
                      p.map((x, j) => (j === i ? { ...x, refTable: e.target.value } : x)),
                    )
                  }
                  className="skin-input h-[24px] w-[140px] px-1.5 text-primary outline-none"
                />
                <input
                  type="text"
                  value={fk.refColumn}
                  onChange={(e) =>
                    setForeignKeys((p) =>
                      p.map((x, j) => (j === i ? { ...x, refColumn: e.target.value } : x)),
                    )
                  }
                  className="skin-input h-[24px] w-[100px] px-1.5 text-primary outline-none"
                />
              </div>
            ))}
          </div>
        ) : null}
      </div>

      <div className="h-[150px] shrink-0 border-t border-subtle bg-terminal/75 p-2.5">
        <pre className="h-full overflow-auto font-mono text-[11.5px] text-accent-alt">{ddlSql}</pre>
      </div>
    </div>
  );
}
