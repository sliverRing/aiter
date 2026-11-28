import { useEffect, useMemo, useRef, useState } from 'react';

import type {
  DbExportFormat,
  DbImportFormat,
  DbTransferProgressEvent,
} from '@/core/contracts/generated';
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

  const sqlConns = useMemo(() => connections.filter((c) => c.engine !== 'redis'), [connections]);
  const prevOpenRef = useRef(false);
  const [direction, setDirection] = useState<'export' | 'import'>('export');
  const [connectionId, setConnectionId] = useState('');
  const [tableName, setTableName] = useState('');
  const [format, setFormat] = useState<DbExportFormat>('csv');
  const [filePath, setFilePath] = useState('');
  const [includeDdl, setIncludeDdl] = useState(true);
  const [truncateBefore, setTruncateBefore] = useState(false);
  const [running, setRunning] = useState(false);
  const [transferId, setTransferId] = useState('');
  const [progress, setProgress] = useState<DbTransferProgressEvent | null>(null);

  useEffect(() => {
    const justOpened = open && !prevOpenRef.current;
    prevOpenRef.current = open;
    if (!justOpened) return;
    setProgress(null);
    setRunning(false);
    const cid = initialCtx?.connectionId ?? sqlConns[0]?.id ?? '';
    setConnectionId(cid);
    const tree = schemas[cid];
    if (cid && !tree) {
      void connectAndInspect(cid, true);
    }
    const firstTbl = initialCtx?.table ?? tree?.schemas[0]?.tables[0]?.name ?? '';
    setTableName(firstTbl);
    setFilePath('');
  }, [open, initialCtx, sqlConns, schemas, connectAndInspect]);

  const handleChangeConnection = (nextId: string) => {
    setConnectionId(nextId);
    const tree = schemas[nextId];
    if (nextId && !tree) {
      void connectAndInspect(nextId, true).then((loaded) => {
        setTableName((cur) => {
          if (direction === 'export' && format === 'sql') return '';
          return cur || loaded?.schemas[0]?.tables[0]?.name || '';
        });
      });
      setTableName('');
      return;
    }
    setTableName(
      direction === 'export' && format === 'sql' ? '' : (tree?.schemas[0]?.tables[0]?.name ?? ''),
    );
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
  if (!mounted) return null;

  const tables =
    schemas[connectionId]?.schemas.flatMap((s) => s.tables.map((tbl) => tbl.name)) ?? [];

  const handleBrowse = async () => {
    const ext = format === 'jsonl' ? 'jsonl' : format;
    if (direction === 'export') {
      const picked = await pickLocalDownloadPath(
        `${tableName || 'export'}.${ext}`,
        t('db.transferDirectionExport'),
      );
      if (picked) setFilePath(picked);
    } else {
      const picked = await pickExecutableFile(t('db.transferDirectionImport'));
      if (picked) setFilePath(picked);
    }
  };

  const executeTransfer = async () => {
    if (!connectionId || !filePath.trim()) return;
    const tid = `xfer-${Date.now()}`;
    setTransferId(tid);
    setRunning(true);
    setProgress(null);
    try {
      if (direction === 'export') {
        const res = await dbExportData({
          transferId: tid,
          connectionId,
          schema: initialCtx?.schema ?? null,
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
          schema: initialCtx?.schema ?? null,
          table: tableName || null,
          format: format as DbImportFormat,
          inputPath: filePath.trim(),
          columnMapping: {},
          truncateBefore,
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
    if (!connectionId || !filePath.trim()) return;
    if (direction === 'import' && format !== 'sql' && truncateBefore) {
      const targetConn = sqlConns.find((c) => c.id === connectionId);
      const targetLabel = tableName || 'target';
      requestConfirm({
        title: t('db.transferTruncateConfirmTitle'),
        body: t('db.transferTruncateConfirmBody', { table: targetLabel }),
        confirmLabel: t('db.transferTruncateConfirmAction'),
        requireConfirmText: targetConn?.envTag === 'prod' && tableName ? tableName : undefined,
        onConfirm: () => {
          void executeTransfer();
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
                  disabled={!connectionId || !filePath.trim()}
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
            if (!running) setDirection(dir);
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
                value={format}
                onChange={(val) => {
                  const nextFmt = val as DbExportFormat;
                  setFormat(nextFmt);
                  if (direction === 'export' && nextFmt !== 'sql' && !tableName && tables[0]) {
                    setTableName(tables[0]);
                  }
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
            {tables.length > 0 || (direction === 'export' && format === 'sql') ? (
              <Select
                value={tableName}
                onChange={setTableName}
                options={[
                  ...(direction === 'export' && format === 'sql'
                    ? [{ value: '', label: t('db.transferAllTables') }]
                    : []),
                  ...tables.map((tbl) => ({ value: tbl, label: tbl })),
                ]}
                ariaLabel={t('db.openTable')}
                className="w-full"
              />
            ) : (
              <input
                type="text"
                value={tableName}
                onChange={(e) => setTableName(e.target.value)}
                className="skin-input h-[28px] w-full px-2.5 text-primary outline-none"
              />
            )}
          </div>

          <label className="block space-y-1">
            <span className="block text-[11px] text-secondary">{t('db.transferFileLabel')}</span>
            <div className="flex gap-2">
              <input
                type="text"
                value={filePath}
                onChange={(e) => setFilePath(e.target.value)}
                className="skin-input h-[32px] flex-1 px-2.5 font-mono text-[11px] text-primary outline-none"
              />
              <button
                type="button"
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

        {direction === 'import' && format !== 'sql' ? (
          <div className="panel-content-enter skin-card-section flex items-center justify-between gap-3 px-3.5 py-2.5">
            <span className="text-[12px] text-primary">{t('db.transferTruncateBefore')}</span>
            <Switch
              checked={truncateBefore}
              onCheckedChange={setTruncateBefore}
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
