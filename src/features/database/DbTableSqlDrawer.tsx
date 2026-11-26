import { type MouseEvent as ReactMouseEvent, useCallback, useRef, useState } from 'react';

import type {
  DbConnectionConfig,
  DbQueryExecResult,
  DbSchemaTree,
  DbTableMeta,
} from '@/core/contracts/generated';
import { formatAppError, useI18n } from '@/core/i18n';
import { dbQueryCancel, dbQueryExec, normalizeIpcError } from '@/core/ipc';
import { SkinIcon } from '@/design-system/icons';
import { useWorkspaceStore } from '@/features/workspace';
import { useSkinStore } from '@/skins';
import { DbFeedMenu } from './DbFeedMenu';
import { buildTableDdlSnippet } from './privacyMask';
import { resolveStatementAtCursor, useSqlEditorView } from './useSqlEditorView';

export interface DbTableSqlDrawerProps {
  connection: DbConnectionConfig;
  schemaTree: DbSchemaTree | undefined;
  tableMeta: DbTableMeta | null;
  sqlText: string;
  hasCustomSqlOrResult: boolean;
  onSqlChange: (nextSql: string) => void;
  onExecResult: (res: DbQueryExecResult, ranSql: string) => void;
  onResetToTable: () => void;
}

export function DbTableSqlDrawer({
  connection,
  schemaTree,
  tableMeta,
  sqlText,
  hasCustomSqlOrResult,
  onSqlChange,
  onExecResult,
  onResetToTable,
}: DbTableSqlDrawerProps) {
  const { t } = useI18n();
  const packId = useSkinStore((s) => s.activeSkin.icons.packId);
  const requestConfirm = useWorkspaceStore((s) => s.requestConfirm);

  const [open, setOpen] = useState(false);
  const [drawerHeight, setDrawerHeight] = useState(172);
  const [resizing, setResizing] = useState(false);
  const [runningQueryId, setRunningQueryId] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [explainText, setExplainText] = useState<string | null>(null);

  const runQueryRef = useRef<
    (mode: 'all' | 'selection', explain?: boolean, confirmUnsafe?: boolean) => Promise<void>
  >(async () => {});

  const { hostRef, viewRef } = useSqlEditorView({
    enabled: open,
    value: sqlText,
    schemaTree,
    onChange: onSqlChange,
    onRunSelection: () => void runQueryRef.current('selection', false, false),
  });

  const runSql = useCallback(
    async (mode: 'all' | 'selection', explain = false, confirmUnsafe = false) => {
      const targetSql =
        mode === 'selection' ? resolveStatementAtCursor(viewRef.current, sqlText) : sqlText;
      if (!targetSql.trim()) return;

      const qid = `q-${Date.now()}`;
      setRunningQueryId(qid);
      setErrorMsg(null);
      if (!explain) setExplainText(null);
      try {
        const res = await dbQueryExec(connection.id, qid, targetSql, {
          confirmUnsafe,
          maxRows: 2000,
          timeoutSecs: 30,
          explain,
        });
        if (res.requiresUnsafeConfirm && !confirmUnsafe) {
          setRunningQueryId(null);
          requestConfirm({
            title: t('db.unsafeTitle'),
            body: `${t('db.unsafeBody')}\n\n${res.riskPreviewSql ?? targetSql}`,
            confirmLabel: t('db.unsafeConfirmBtn'),
            onConfirm: () => {
              void runSql(mode, explain, true);
            },
          });
          return;
        }
        if (explain && res.explainPlanJson) {
          setExplainText(res.explainPlanJson);
        } else {
          onExecResult(res, targetSql);
        }
      } catch (err: unknown) {
        setErrorMsg(formatAppError(normalizeIpcError(err), t));
      } finally {
        setRunningQueryId(null);
      }
    },
    [connection.id, onExecResult, requestConfirm, sqlText, t, viewRef],
  );
  runQueryRef.current = runSql;

  const startResize = (e: ReactMouseEvent<HTMLDivElement>) => {
    e.preventDefault();
    setResizing(true);
    const startY = e.clientY;
    const startH = drawerHeight;
    const onMove = (ev: MouseEvent) => {
      const delta = startY - ev.clientY;
      setDrawerHeight(Math.min(400, Math.max(112, startH + delta)));
    };
    const onUp = () => {
      setResizing(false);
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  const oneLinePreview = sqlText.replace(/\s+/g, ' ').trim();

  return (
    <div
      style={{ height: open ? `${drawerHeight}px` : '28px' }}
      className={[
        'relative flex shrink-0 flex-col overflow-hidden',
        open ? 'border-t border-strong bg-drawer' : 'border-t border-subtle bg-sidebar/75',
        resizing
          ? 'transition-none'
          : 'transition-[height,background-color,border-color] duration-200 ease-[var(--ease-snappy)]',
      ].join(' ')}
    >
      {open ? (
        <div
          role="presentation"
          onMouseDown={startResize}
          className="-top-[3px] absolute right-0 left-0 z-10 h-[6px] cursor-row-resize"
        />
      ) : null}
      <div
        className={[
          'flex shrink-0 items-center justify-between gap-2 px-2.5 text-[11px]',
          open ? 'h-[30px] border-b border-subtle bg-sidebar/65' : 'h-[28px]',
        ].join(' ')}
      >
        <div className="flex min-w-0 flex-1 items-center gap-1.5">
          <button
            type="button"
            data-sql-drawer-toggle="true"
            onClick={() => setOpen((v) => !v)}
            aria-expanded={open}
            title={!open ? t('db.sqlDrawerExpandHint') : undefined}
            className={[
              'inline-flex cursor-pointer items-center gap-1.5 rounded-skin-sm text-left transition-colors',
              open
                ? 'h-[22px] shrink-0 px-1.5 font-medium text-primary hover:bg-hover'
                : 'min-w-0 flex-1 text-secondary hover:text-primary',
            ].join(' ')}
          >
            <SkinIcon
              name="chevron-right"
              size={14}
              packId={packId}
              className={[
                'shrink-0 text-muted transition-transform duration-200',
                open ? 'rotate-90' : 'rotate-0',
              ].join(' ')}
            />
            <SkinIcon
              name="db-console"
              size={14}
              packId={packId}
              className="shrink-0 text-accent-alt"
            />
            <span className="shrink-0 font-medium">{t('db.sqlDrawerTitle')}</span>
            {!open ? (
              <span className="min-w-0 truncate font-mono text-[10.5px] text-muted">
                {oneLinePreview}
              </span>
            ) : null}
          </button>

          {open ? (
            <div className="panel-content-enter flex items-center gap-1.5">
              <button
                type="button"
                disabled={runningQueryId !== null}
                onClick={() => void runSql('selection', false, false)}
                className="skin-btn-primary h-[22px] cursor-pointer px-2.5 text-[11px] font-medium disabled:opacity-50"
              >
                {t('db.runSelectionBtn')}
              </button>
              <button
                type="button"
                disabled={runningQueryId !== null}
                onClick={() => void runSql('all', false, false)}
                className="h-[22px] cursor-pointer rounded-skin-sm border border-subtle px-2 text-secondary hover:bg-hover hover:text-primary disabled:opacity-50"
              >
                {t('db.runAllBtn')}
              </button>
              <button
                type="button"
                disabled={runningQueryId !== null}
                onClick={() => void runSql('selection', true, false)}
                className="h-[22px] cursor-pointer rounded-skin-sm border border-subtle px-2 text-secondary hover:bg-hover hover:text-primary disabled:opacity-50"
              >
                {t('db.explainBtn')}
              </button>
              {runningQueryId ? (
                <button
                  type="button"
                  onClick={() => void dbQueryCancel(connection.id, runningQueryId)}
                  className="h-[22px] cursor-pointer rounded-skin-sm bg-status-deleted/15 px-2 font-medium text-status-deleted"
                >
                  {t('db.cancelQueryBtn')}
                </button>
              ) : null}
              {hasCustomSqlOrResult ? (
                <button
                  type="button"
                  onClick={onResetToTable}
                  className="h-[22px] cursor-pointer rounded-skin-sm border border-subtle px-2 text-accent-alt hover:bg-hover"
                >
                  {t('db.sqlResetToTableBtn')}
                </button>
              ) : null}
            </div>
          ) : null}
        </div>

        {open ? (
          <div className="panel-content-enter flex shrink-0 items-center gap-1.5">
            <DbFeedMenu
              label={errorMsg ? t('db.feedErrorToAi') : t('db.feedExplainToAi')}
              compact
              buildPayload={() => {
                const ddl = tableMeta
                  ? `Schema:\n\`\`\`sql\n${buildTableDdlSnippet(tableMeta)}\n\`\`\``
                  : '';
                const errPart = errorMsg ? `Error:\n\`\`\`\n${errorMsg}\n\`\`\`` : '';
                const expPart = explainText ? `EXPLAIN:\n\`\`\`json\n${explainText}\n\`\`\`` : '';
                return [`SQL:\n\`\`\`sql\n${sqlText}\n\`\`\``, errPart, expPart, ddl]
                  .filter(Boolean)
                  .join('\n\n');
              }}
            />
            <button
              type="button"
              onClick={() => setOpen(false)}
              className="h-[22px] cursor-pointer rounded-skin-sm px-2 text-muted hover:bg-hover hover:text-primary"
            >
              {t('db.sqlDrawerCollapseBtn')}
            </button>
          </div>
        ) : hasCustomSqlOrResult ? (
          <button
            type="button"
            onClick={onResetToTable}
            className="shrink-0 cursor-pointer rounded-skin-sm border border-subtle px-2 py-0.5 text-[10.5px] text-accent-alt hover:bg-hover"
          >
            {t('db.sqlResetToTableBtn')}
          </button>
        ) : null}
      </div>

      {open ? (
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
          {errorMsg ? (
            <div className="flex shrink-0 items-center justify-between gap-2 border-b border-subtle bg-status-deleted/12 px-3 py-1 font-mono text-[11px] text-status-deleted">
              <span data-tooltip={errorMsg} className="min-w-0 flex-1 truncate">
                {errorMsg}
              </span>
              <button
                type="button"
                onClick={() => setErrorMsg(null)}
                className="shrink-0 cursor-pointer rounded-[3px] px-1 text-muted hover:bg-hover hover:text-primary"
              >
                ×
              </button>
            </div>
          ) : explainText ? (
            <pre className="max-h-[72px] shrink-0 overflow-auto border-b border-subtle bg-terminal/65 px-3 py-1.5 font-mono text-[10.5px] text-accent-alt">
              {explainText}
            </pre>
          ) : null}
          <div ref={hostRef} className="min-h-0 flex-1 overflow-auto bg-terminal/75" />
        </div>
      ) : null}
    </div>
  );
}
