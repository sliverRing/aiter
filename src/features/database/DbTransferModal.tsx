import { useEffect, useState } from 'react';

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
} from '@/core/ipc';
import { useToastStore } from '@/core/toast';
import { SkinIcon } from '@/design-system/icons';
import { IconButton, Switch, usePresence } from '@/design-system/primitives';
import { useSkinStore } from '@/skins';
import { useDatabaseStore } from './store';

export function DbTransferModal() {
  const { t } = useI18n();
  const packId = useSkinStore((s) => s.activeSkin.icons.packId);
  const showToast = useToastStore((s) => s.showToast);

  const open = useDatabaseStore((s) => s.transferModalOpen);
  const initialCtx = useDatabaseStore((s) => s.transferInitialTable);
  const close = useDatabaseStore((s) => s.closeTransferModal);
  const connections = useDatabaseStore((s) => s.connections);
  const schemas = useDatabaseStore((s) => s.schemas);

  const sqlConns = connections.filter((c) => c.engine !== 'redis');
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
    if (!open) return;
    setProgress(null);
    setRunning(false);
    const cid = initialCtx?.connectionId ?? sqlConns[0]?.id ?? '';
    setConnectionId(cid);
    const tree = schemas[cid];
    const firstTbl = initialCtx?.table ?? tree?.schemas[0]?.tables[0]?.name ?? '';
    setTableName(firstTbl);
    setFilePath('');
  }, [open, initialCtx, sqlConns, schemas]);

  useEffect(() => {
    if (!open) return;
    let unlisten: (() => void) | undefined;
    void onDbTransferProgress((evt) => {
      if (evt.transferId === transferId) {
        setProgress(evt);
      }
    }).then((fn) => {
      unlisten = fn;
    });
    return () => {
      if (unlisten) unlisten();
    };
  }, [open, transferId]);

  useEffect(() => {
    if (!open || running) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        close();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, running, close]);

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

  const handleStart = async () => {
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

  return (
    <div
      data-phase={phase}
      className="overlay-backdrop fixed inset-0 z-50 flex items-center justify-center bg-app/60 backdrop-blur-xs"
      onMouseDown={(e) => e.target === e.currentTarget && !running && close()}
    >
      <div
        data-phase={phase}
        className="overlay-sheet glass-surface skin-modal flex w-full max-w-[520px] flex-col overflow-hidden rounded-skin-md"
      >
        <div className="flex items-center justify-between border-b border-subtle/60 px-5 py-3.5">
          <div className="flex items-center gap-2">
            <SkinIcon name="save" size={16} packId={packId} className="text-accent-alt" />
            <span className="font-display text-[13px] font-semibold text-primary">
              {t('db.transferTitle')}
            </span>
          </div>
          <IconButton label={t('confirm.cancel')} disabled={running} onClick={close}>
            <SkinIcon name="close" size={14} packId={packId} />
          </IconButton>
        </div>

        <div className="space-y-3.5 p-5 text-[12px]">
          <div className="grid grid-cols-2 gap-1 rounded-skin-sm bg-sidebar p-0.5">
            {(['export', 'import'] as const).map((dir) => (
              <button
                key={dir}
                type="button"
                disabled={running}
                onClick={() => setDirection(dir)}
                className={[
                  'h-[28px] cursor-pointer rounded-[5px] text-[11.5px] font-medium transition-colors',
                  direction === dir
                    ? 'bg-active text-primary'
                    : 'text-secondary hover:text-primary',
                ].join(' ')}
              >
                {dir === 'export'
                  ? t('db.transferDirectionExport')
                  : t('db.transferDirectionImport')}
              </button>
            ))}
          </div>

          <div className="skin-card-section space-y-3 p-3.5">
            <div className="grid grid-cols-2 gap-3">
              <label className="space-y-1">
                <span className="block text-[11px] text-secondary">{t('db.title')}</span>
                <select
                  value={connectionId}
                  onChange={(e) => setConnectionId(e.target.value)}
                  className="skin-input h-[32px] w-full px-2.5 text-primary outline-none"
                >
                  {sqlConns.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </label>

              <label className="space-y-1">
                <span className="block text-[11px] text-secondary">
                  {t('db.transferFormatLabel')}
                </span>
                <select
                  value={format}
                  onChange={(e) => setFormat(e.target.value as DbExportFormat)}
                  className="skin-input h-[32px] w-full px-2.5 text-primary outline-none"
                >
                  <option value="csv">CSV</option>
                  <option value="jsonl">JSON Lines (.jsonl)</option>
                  <option value="sql">SQL Dump / INSERT</option>
                </select>
              </label>
            </div>

            <div className="block space-y-1">
              <span className="block text-[11px] text-secondary">{t('db.openTable')}</span>
              {tables.length > 0 ? (
                <select
                  value={tableName}
                  onChange={(e) => setTableName(e.target.value)}
                  className="skin-input h-[32px] w-full px-2.5 text-primary outline-none"
                >
                  {tables.map((tbl) => (
                    <option key={tbl} value={tbl}>
                      {tbl}
                    </option>
                  ))}
                </select>
              ) : (
                <input
                  type="text"
                  value={tableName}
                  onChange={(e) => setTableName(e.target.value)}
                  className="skin-input h-[32px] w-full px-2.5 text-primary outline-none"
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
            <div className="skin-card-section flex items-center justify-between gap-3 px-3.5 py-2.5">
              <span className="text-[12px] text-primary">{t('db.transferIncludeDdl')}</span>
              <Switch
                checked={includeDdl}
                onCheckedChange={setIncludeDdl}
                label={t('db.transferIncludeDdl')}
              />
            </div>
          ) : null}

          {direction === 'import' && format !== 'sql' ? (
            <div className="skin-card-section flex items-center justify-between gap-3 px-3.5 py-2.5">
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

        <div className="flex items-center justify-end gap-2 border-t border-subtle/60 bg-sidebar/35 px-5 py-3">
          {running ? (
            <button
              type="button"
              onClick={() => void dbTransferCancel(transferId)}
              className="h-[30px] cursor-pointer rounded-skin-sm bg-status-deleted/15 px-3 text-[11.5px] font-medium text-status-deleted"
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
      </div>
    </div>
  );
}
