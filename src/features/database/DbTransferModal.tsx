import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';

import type { DbExportFormat, DbTransferProgressEvent } from '@/core/contracts/generated';
import { formatAppError, useI18n } from '@/core/i18n';
import {
  dbExportData,
  dbImportData,
  dbTransferCancel,
  normalizeIpcError,
  onDbTransferProgress,
  pickExecutableFile,
  pickLocalDownloadPath,
  subscribeTauriEvent,
} from '@/core/ipc';
import { useToastStore } from '@/core/toast';
import { SkinIcon } from '@/design-system/icons';
import {
  ModalShell,
  SegmentedControl,
  Select,
  Switch,
  usePresence,
} from '@/design-system/primitives';
import { useWorkspaceStore } from '@/features/workspace';
import { useSkinStore } from '@/skins';
import { useDatabaseStore } from './store';

interface TransferTable {
  schema: string | null;
  name: string;
}

function tableKey(table: TransferTable) {
  return table.name ? JSON.stringify([table.schema, table.name]) : '';
}

export function DbTransferModal() {
  const { t } = useI18n();
  const packId = useSkinStore((s) => s.activeSkin.icons.packId);
  const showToast = useToastStore((s) => s.showToast);
  const requestConfirm = useWorkspaceStore((s) => s.requestConfirm);

  const open = useDatabaseStore((s) => s.transferModalOpen);
  const initialCtx = useDatabaseStore((s) => s.transferInitialTable);
  const close = useDatabaseStore((s) => s.closeTransferModal);
  const connections = useDatabaseStore((s) => s.connections);
  const schemas = useDatabaseStore((s) => s.schemas);
  const connectAndInspect = useDatabaseStore((s) => s.connectAndInspect);
  const drivers = useDatabaseStore((s) => s.drivers);
  const loadDrivers = useDatabaseStore((s) => s.loadDrivers);

  const sqlConns = useMemo(() => connections.filter((c) => c.engine !== 'redis'), [connections]);
  const prevOpenRef = useRef(false);
  const revision = useRef(0);
  const [direction, setDirection] = useState<'export' | 'import'>('export');
  const [connectionId, setConnectionId] = useState('');
  const [selectedTable, setSelectedTable] = useState<(TransferTable & { manual?: boolean }) | null>(
    null,
  );
  const [format, setFormat] = useState<DbExportFormat>('csv');
  const [filePath, setFilePath] = useState('');
  const [includeDdl, setIncludeDdl] = useState(true);
  const [replaceTarget, setReplaceTarget] = useState<string | null>(null);
  const [running, setRunning] = useState(false);
  const [transferId, setTransferId] = useState('');
  const [progress, setProgress] = useState<DbTransferProgressEvent | null>(null);

  useEffect(() => {
    const justOpened = open && !prevOpenRef.current;
    if (open !== prevOpenRef.current) revision.current++;
    prevOpenRef.current = open;
    if (!justOpened) return;
    setProgress(null);
    setReplaceTarget(null);
    void loadDrivers();
    setRunning(false);
    const cid = initialCtx?.connectionId ?? sqlConns[0]?.id ?? '';
    setConnectionId(cid);
    const tree = schemas[cid];
    if (cid && !tree) {
      void connectAndInspect(cid, true);
    }
    setSelectedTable(
      initialCtx?.table ? { schema: initialCtx.schema, name: initialCtx.table } : null,
    );
    setFilePath('');
  }, [open, initialCtx, sqlConns, schemas, connectAndInspect, loadDrivers]);

  const clearReplace = () => {
    revision.current++;
    setReplaceTarget(null);
  };

  const handleChangeConnection = (nextId: string) => {
    clearReplace();
    setConnectionId(nextId);
    setSelectedTable(null);
    if (nextId && !schemas[nextId]) void connectAndInspect(nextId, true);
  };

  useEffect(() => {
    if (!open) return;
    return subscribeTauriEvent(onDbTransferProgress, (evt) => {
      if (evt.transferId === transferId) {
        setProgress(evt);
      }
    });
  }, [open, transferId]);

  const { mounted, phase } = usePresence(open, 150);
  const tables = schemas[connectionId]?.schemas.flatMap((s) => s.tables) ?? [];
  const allowAll = direction === 'export' && format === 'sql';
  const emptyTable = {
    schema: initialCtx?.connectionId === connectionId ? initialCtx.schema : null,
    name: '',
  };
  const selected = selectedTable ?? (!allowAll && tables[0] ? tables[0] : emptyTable);
  const match = tables.find(
    (tbl) =>
      tbl.name === selected.name && (selected.schema === null || tbl.schema === selected.schema),
  );
  const missingTable = Boolean(
    selectedTable?.name && !selectedTable.manual && schemas[connectionId] && !match,
  );
  const target = missingTable ? emptyTable : (match ?? selected);
  const tableName = target.name;
  const targetConn = sqlConns.find((c) => c.id === connectionId);
  const canReplace =
    direction === 'import' &&
    format !== 'sql' &&
    !!tableName &&
    drivers.some((d) => d.engine === targetConn?.engine && d.capabilities.supportsAtomicReplace);
  const selectedKey = tableKey(target);
  const replace = canReplace && replaceTarget === selectedKey;
  const canStart =
    !!connectionId &&
    !!filePath.trim() &&
    ((format === 'sql' && direction === 'import') ||
      (!missingTable && (format === 'sql' || !!tableName)));
  const scope = JSON.stringify([
    open,
    connectionId,
    selectedKey,
    canReplace,
    targetConn?.envTag,
    format,
    direction,
  ]);
  const currentScope = useRef<string | null>(null);

  useLayoutEffect(() => {
    currentScope.current = scope;
    setReplaceTarget(null);
    return () => {
      currentScope.current = null;
      revision.current++;
    };
  }, [scope]);

  if (!mounted) return null;

  const handleBrowse = async () => {
    const version = revision.current;
    const picked =
      direction === 'export'
        ? await pickLocalDownloadPath(
            `${tableName || 'export'}.${format}`,
            t('db.transferDirectionExport'),
          )
        : await pickExecutableFile(t('db.transferDirectionImport'));
    if (picked && revision.current === version && useDatabaseStore.getState().transferModalOpen) {
      revision.current++;
      setFilePath(picked);
    }
  };

  const executeTransfer = async (confirmedReplace = false) => {
    if (!canStart) return;
    revision.current++;
    const tid = crypto.randomUUID();
    setTransferId(tid);
    setRunning(true);
    setProgress(null);
    try {
      if (direction === 'export') {
        const res = await dbExportData({
          transferId: tid,
          connectionId,
          schema: target.schema,
          tables: tableName ? [tableName] : [],
          sql: null,
          format,
          outputPath: filePath.trim(),
          includeDdl,
        });
        showToast(
          t('db.transferDoneToast', {
            rows: Number(res.rowsExported),
            mode: res.cliUsed ?? res.engineMode,
          }),
          'info',
        );
      } else {
        const res = await dbImportData({
          transferId: tid,
          connectionId,
          schema: format === 'sql' ? null : target.schema,
          table: tableName || null,
          format,
          inputPath: filePath.trim(),
          columnMapping: {},
          truncateBefore: confirmedReplace && replace,
        });
        showToast(
          t('db.transferDoneToast', {
            rows: Number(res.rowsImported),
            mode: res.cliUsed ?? res.engineMode,
          }),
          'info',
        );
      }
      close();
    } catch (err: unknown) {
      showToast(formatAppError(normalizeIpcError(err), t), 'error');
    } finally {
      setRunning(false);
    }
  };

  const handleStart = () => {
    if (!canStart) return;
    if (replace) {
      const version = revision.current;
      const targetLabel = [targetConn?.name, target.schema, tableName].filter(Boolean).join(' / ');
      requestConfirm({
        title: t('db.transferTruncateConfirmTitle'),
        body: t('db.transferTruncateConfirmBody', { table: targetLabel }),
        confirmLabel: t('db.transferTruncateConfirmAction'),
        requireConfirmText: targetConn?.envTag === 'prod' && tableName ? tableName : undefined,
        onConfirm: () => {
          if (
            revision.current === version &&
            currentScope.current === scope &&
            useDatabaseStore.getState().transferModalOpen
          ) {
            void executeTransfer(true);
          }
        },
      });
      return;
    }
    void executeTransfer();
  };

  return (
    <ModalShell
      open
      onClose={() => {
        if (!running) close();
      }}
      closeOnBackdrop={!running}
      showCloseButton={!running}
      phase={phase}
      maxWidthClassName="max-w-[520px]"
      headerIcon={<SkinIcon name="save" size={16} packId={packId} className="text-accent-alt" />}
      title={t('db.transferTitle')}
      footer={
        <>
          <div />
          <div className="flex items-center gap-2">
            {running ? (
              <button
                type="button"
                onClick={() => void dbTransferCancel(transferId)}
                className="skin-btn-danger h-[30px] cursor-pointer px-3 text-[11.5px] font-medium"
              >
                {t('db.transferCancelBtn')}
              </button>
            ) : (
              <>
                <button
                  type="button"
                  onClick={close}
                  className="skin-btn-secondary h-[30px] cursor-pointer px-3 text-[11.5px]"
                >
                  {t('db.transferCancelBtn')}
                </button>
                <button
                  type="button"
                  disabled={!canStart}
                  onClick={() => void handleStart()}
                  className="skin-btn-primary h-[30px] cursor-pointer px-4 text-[11.5px] font-medium disabled:opacity-50"
                >
                  {t('db.transferStartBtn')}
                </button>
              </>
            )}
          </div>
        </>
      }
    >
      <div className="space-y-3.5 p-5 text-[12px]">
        <SegmentedControl
          fullWidth
          value={direction}
          onChange={(dir) => {
            if (!running && dir !== direction) {
              clearReplace();
              setDirection(dir);
            }
          }}
          ariaLabel={t('db.transferTitle')}
          options={[
            { id: 'export', label: t('db.transferDirectionExport'), disabled: running },
            { id: 'import', label: t('db.transferDirectionImport'), disabled: running },
          ]}
        />

        <div className="skin-card-section space-y-3 p-3.5">
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1">
              <span className="block text-[11px] text-secondary">{t('db.title')}</span>
              <Select
                disabled={running}
                value={connectionId}
                onChange={handleChangeConnection}
                options={sqlConns.map((c) => ({ value: c.id, label: c.name }))}
                ariaLabel={t('db.title')}
                className="w-full"
              />
            </div>

            <div className="space-y-1">
              <span className="block text-[11px] text-secondary">
                {t('db.transferFormatLabel')}
              </span>
              <Select
                disabled={running}
                value={format}
                onChange={(val) => {
                  clearReplace();
                  setFormat(val as DbExportFormat);
                  if (!tableName) setSelectedTable(null);
                }}
                options={[
                  { value: 'csv', label: 'CSV' },
                  { value: 'jsonl', label: 'JSON Lines (.jsonl)' },
                  { value: 'sql', label: 'SQL Dump / INSERT' },
                ]}
                ariaLabel={t('db.transferFormatLabel')}
                className="w-full"
              />
            </div>
          </div>

          <div className="block space-y-1">
            <span className="block text-[11px] text-secondary">{t('db.openTable')}</span>
            {tables.length > 0 || allowAll ? (
              <Select
                disabled={running}
                value={selectedKey}
                onChange={(key) => {
                  clearReplace();
                  setSelectedTable(tables.find((tbl) => tableKey(tbl) === key) ?? emptyTable);
                }}
                options={[
                  ...(allowAll ? [{ value: '', label: t('db.transferAllTables') }] : []),
                  ...tables.map((tbl) => ({
                    value: tableKey(tbl),
                    label:
                      (schemas[connectionId]?.schemas.length ?? 0) > 1
                        ? `${tbl.schema}.${tbl.name}`
                        : tbl.name,
                  })),
                ]}
                ariaLabel={t('db.openTable')}
                className="w-full"
              />
            ) : (
              <input
                type="text"
                disabled={running}
                value={tableName}
                onChange={(e) => {
                  clearReplace();
                  setSelectedTable({ schema: target.schema, name: e.target.value, manual: true });
                }}
                className="skin-input h-[28px] w-full px-2.5 text-primary outline-none"
              />
            )}
          </div>

          <label className="block space-y-1">
            <span className="block text-[11px] text-secondary">{t('db.transferFileLabel')}</span>
            <div className="flex gap-2">
              <input
                type="text"
                disabled={running}
                value={filePath}
                onChange={(e) => {
                  revision.current++;
                  setFilePath(e.target.value);
                }}
                className="skin-input h-[32px] flex-1 px-2.5 font-mono text-[11px] text-primary outline-none"
              />
              <button
                type="button"
                disabled={running}
                onClick={() => void handleBrowse()}
                className="skin-btn-secondary h-[32px] shrink-0 cursor-pointer px-3 text-[11px]"
              >
                {t('db.transferPickFile')}
              </button>
            </div>
          </label>
        </div>

        {direction === 'export' && format === 'sql' ? (
          <div className="panel-content-enter skin-card-section flex items-center justify-between gap-3 px-3.5 py-2.5">
            <span className="text-[12px] text-primary">{t('db.transferIncludeDdl')}</span>
            <Switch
              checked={includeDdl}
              onCheckedChange={setIncludeDdl}
              label={t('db.transferIncludeDdl')}
            />
          </div>
        ) : null}

        {canReplace ? (
          <div className="panel-content-enter skin-card-section flex items-center justify-between gap-3 px-3.5 py-2.5">
            <span className="text-[12px] text-primary">{t('db.transferTruncateBefore')}</span>
            <Switch
              disabled={running}
              checked={replace}
              onCheckedChange={(checked) => {
                revision.current++;
                setReplaceTarget(checked ? selectedKey : null);
              }}
              label={t('db.transferTruncateBefore')}
            />
          </div>
        ) : null}

        {progress ? (
          <div className="rounded-skin-sm border border-subtle bg-terminal/55 px-3 py-2 font-mono text-[11px] text-accent-alt">
            {progress.direction.toUpperCase()} · {progress.processedRows} rows{' '}
            {progress.message ? `(${progress.message})` : ''}
          </div>
        ) : null}
      </div>
    </ModalShell>
  );
}
