import { type CompletionContext, autocompletion } from '@codemirror/autocomplete';
import { defaultKeymap, history, historyKeymap } from '@codemirror/commands';
import { Compartment, EditorState } from '@codemirror/state';
import { EditorView, keymap, lineNumbers } from '@codemirror/view';
import {
  type MouseEvent as ReactMouseEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';

import type {
  DbConnectionConfig,
  DbQueryExecResult,
  DbQueryHistoryEntry,
} from '@/core/contracts/generated';
import { formatAppError, useI18n } from '@/core/i18n';
import {
  dbQueryCancel,
  dbQueryExec,
  dbQueryHistoryDelete,
  dbQueryHistorySearch,
  dbQueryHistoryToggleFavorite,
  normalizeIpcError,
} from '@/core/ipc';
import { getShortcutKeycaps } from '@/core/shortcuts/registry';
import { copyWithToast } from '@/core/utils';
import { SkinIcon } from '@/design-system/icons';
import {
  IconButton,
  Keycap,
  SegmentedControl,
  usePresence,
  useResizeDrag,
} from '@/design-system/primitives';
import {
  type DbGlassTabMeta,
  buildCodemirrorTheme,
  sqlLanguage,
  usePeekStore,
} from '@/features/peek';
import { useWorkspaceStore } from '@/features/workspace';
import { useSkinStore } from '@/skins';
import { DbFeedMenu } from './DbFeedMenu';
import { DbProdBanner } from './DbProdBanner';
import { DbReadonlyGrid } from './DbReadonlyGrid';
import { buildTableDdlSnippet, formatRowsAs } from './privacyMask';
import { useDatabaseStore } from './store';

export interface DbConsoleTabViewProps {
  tabId: string;
  connection: DbConnectionConfig;
  meta: DbGlassTabMeta;
  onUpdateMeta?: ((patch: Partial<DbGlassTabMeta>) => void) | undefined;
}

let consoleItemUid = 0;
const consoleObjIds = new WeakMap<object, string>();
function getStableKey(obj: object): string {
  const existing = consoleObjIds.get(obj);
  if (existing) return existing;
  consoleItemUid += 1;
  const created = `c_${consoleItemUid}`;
  consoleObjIds.set(obj, created);
  return created;
}

export function DbConsoleTabView({ tabId, connection, meta, onUpdateMeta }: DbConsoleTabViewProps) {
  const { t } = useI18n();
  const trackResize = useResizeDrag();
  const requestConfirm = useWorkspaceStore((s) => s.requestConfirm);
  const activeSkin = useSkinStore((s) => s.activeSkin);
  const monoFont = useSkinStore((s) => s.monoFont);
  const [editorHeight, setEditorHeight] = useState(220);

  const startEditorResize = (e: ReactMouseEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const startY = e.clientY;
    const startH = editorHeight;
    trackResize('row-resize', (ev) => {
      setEditorHeight(Math.min(520, Math.max(110, startH + (ev.clientY - startY))));
    });
  };

  const session = useDatabaseStore((s) => s.sessions[connection.id]);
  const schemaTree = useDatabaseStore((s) => s.schemas[connection.id]);
  const refreshSchemaSilent = useDatabaseStore((s) => s.refreshSchemaSilent);
  const storeUpdateDbTabMeta = usePeekStore((s) => s.updateDbTabMeta);
  const updateDbTabMeta = onUpdateMeta
    ? (_id: string, patch: Partial<DbGlassTabMeta>) => onUpdateMeta(patch)
    : storeUpdateDbTabMeta;

  const hostRef = useRef<HTMLDivElement | null>(null);
  const viewRef = useRef<EditorView | null>(null);
  const initialSqlRef = useRef(meta.draftSql || 'SELECT 1;');
  const [sqlText, setSqlText] = useState(meta.draftSql || 'SELECT 1;');
  const [runningQueryId, setRunningQueryId] = useState<string | null>(null);
  const [execResult, setExecResult] = useState<DbQueryExecResult | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [activeResultIdx, setActiveResultIdx] = useState(0);

  const [historyOpen, setHistoryOpen] = useState(false);
  const { mounted: historyMounted, phase: historyPhase } = usePresence(historyOpen, 160);
  const [historyQuery, setHistoryQuery] = useState('');
  const [favoritesOnly, setFavoritesOnly] = useState(false);
  const [historyItems, setHistoryItems] = useState<DbQueryHistoryEntry[]>([]);

  const completionOptions = useMemo(() => {
    const opts: { label: string; type: string; detail?: string }[] = [];
    for (const sc of schemaTree?.schemas ?? []) {
      for (const tbl of [...sc.tables, ...sc.views]) {
        opts.push({ label: tbl.name, type: 'class', detail: `${sc.schemaName} (${tbl.kind})` });
        for (const col of tbl.columns) {
          opts.push({
            label: col.name,
            type: 'property',
            detail: `${tbl.name}.${col.dataType}`,
          });
        }
      }
    }
    return opts;
  }, [schemaTree]);

  const completionRef = useRef(completionOptions);
  completionRef.current = completionOptions;

  const runSql = useCallback(
    async (mode: 'all' | 'selection', explain = false, confirmUnsafe = false) => {
      const view = viewRef.current;
      let targetSql = sqlText;
      if (mode === 'selection' && view) {
        const sel = view.state.selection.main;
        if (!sel.empty) {
          targetSql = view.state.sliceDoc(sel.from, sel.to);
        } else {
          const docText = view.state.doc.toString();
          const before = docText.slice(0, sel.head);
          const after = docText.slice(sel.head);
          const start = before.lastIndexOf(';') + 1;
          const endOffset = after.indexOf(';');
          const end = endOffset === -1 ? docText.length : sel.head + endOffset;
          targetSql = docText.slice(start, end).trim() || docText;
        }
      }
      if (!targetSql.trim()) return;

      const qid = `q-${Date.now()}`;
      setRunningQueryId(qid);
      setErrorMsg(null);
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
        setExecResult(res);
        setActiveResultIdx(0);
        if (/\b(?:create|alter|drop|truncate)\b/i.test(targetSql)) {
          void refreshSchemaSilent(connection.id);
        }
      } catch (err: unknown) {
        setErrorMsg(formatAppError(normalizeIpcError(err), t));
      } finally {
        setRunningQueryId(null);
      }
    },
    [connection.id, sqlText, requestConfirm, refreshSchemaSilent, t],
  );

  const runSqlRef = useRef(runSql);
  runSqlRef.current = runSql;
  const updateMetaRef = useRef(updateDbTabMeta);
  updateMetaRef.current = updateDbTabMeta;
  const themeCompRef = useRef(new Compartment());
  const initialSkinRef = useRef(activeSkin);
  const initialFontRef = useRef(monoFont);
  initialSkinRef.current = activeSkin;
  initialFontRef.current = monoFont;

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const schemaComplete = (ctx: CompletionContext) => {
      const word = ctx.matchBefore(/[\w.]+/);
      if (!word || (word.from === word.to && !ctx.explicit)) return null;
      return {
        from: word.from,
        options: completionRef.current,
      };
    };

    const view = new EditorView({
      parent: host,
      state: EditorState.create({
        doc: initialSqlRef.current,
        extensions: [
          lineNumbers(),
          history(),
          sqlLanguage,
          autocompletion({ override: [schemaComplete] }),
          themeCompRef.current.of(
            buildCodemirrorTheme(initialSkinRef.current, initialFontRef.current),
          ),
          keymap.of([
            {
              key: 'Mod-Enter',
              run: () => {
                void runSqlRef.current('selection', false, false);
                return true;
              },
            },
            ...defaultKeymap,
            ...historyKeymap,
          ]),
          EditorView.updateListener.of((upd) => {
            if (upd.docChanged) {
              const next = upd.state.doc.toString();
              setSqlText(next);
              updateMetaRef.current(tabId, { draftSql: next });
            }
          }),
        ],
      }),
    });
    viewRef.current = view;
    return () => {
      view.destroy();
      viewRef.current = null;
    };
  }, [tabId]);

  useEffect(() => {
    viewRef.current?.dispatch({
      effects: themeCompRef.current.reconfigure(buildCodemirrorTheme(activeSkin, monoFont)),
    });
  }, [activeSkin, monoFont]);

  const loadHistory = useCallback(async () => {
    try {
      const rows = await dbQueryHistorySearch(historyQuery, connection.id, favoritesOnly, 40);
      setHistoryItems(rows);
    } catch {
      // ignore
    }
  }, [historyQuery, connection.id, favoritesOnly]);

  useEffect(() => {
    if (historyOpen) void loadHistory();
  }, [historyOpen, loadHistory]);

  const currentRs = execResult?.resultSets[activeResultIdx] ?? null;

  const exportCurrentResult = async (fmt: 'csv' | 'json' | 'sql') => {
    if (!currentRs) return;
    const content = formatRowsAs(fmt, currentRs.columns, currentRs.rows, 'query_result');
    await copyWithToast(content, t('db.rowCopiedToast', { format: fmt.toUpperCase() }));
  };

  return (
    <div className="flex h-full min-h-0 flex-col overflow-hidden">
      <DbProdBanner connection={connection} session={session} />

      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-subtle bg-sidebar/35 px-2.5 py-1.5 text-[11px]">
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            disabled={runningQueryId !== null}
            onClick={() => void runSql('selection', false, false)}
            className="skin-btn-primary inline-flex h-[24px] cursor-pointer items-center gap-1.5 px-2.5 font-medium disabled:opacity-50"
          >
            <span>{t('db.runSelectionBtn')}</span>
            <Keycap keys={getShortcutKeycaps('terminal.draftSend')} />
          </button>
          <button
            type="button"
            disabled={runningQueryId !== null}
            onClick={() => void runSql('all', false, false)}
            className="h-[24px] cursor-pointer rounded-[4px] border border-subtle px-2 text-secondary hover:bg-hover hover:text-primary disabled:opacity-50"
          >
            {t('db.runAllBtn')}
          </button>
          <button
            type="button"
            disabled={runningQueryId !== null}
            onClick={() => void runSql('selection', true, false)}
            className="h-[24px] cursor-pointer rounded-[4px] border border-subtle px-2 text-secondary hover:bg-hover hover:text-primary disabled:opacity-50"
          >
            {t('db.explainBtn')}
          </button>
          {runningQueryId ? (
            <button
              type="button"
              onClick={() => void dbQueryCancel(connection.id, runningQueryId)}
              className="h-[24px] cursor-pointer rounded-[4px] bg-status-deleted/15 px-2 font-medium text-status-deleted"
            >
              {t('db.cancelQueryBtn')}
            </button>
          ) : null}
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => setHistoryOpen((v) => !v)}
            className={[
              'h-[24px] cursor-pointer rounded-[4px] border border-subtle px-2',
              historyOpen ? 'bg-active text-accent-alt' : 'text-secondary hover:bg-hover',
            ].join(' ')}
          >
            {t('db.queryHistoryBtn')}
          </button>
          <DbFeedMenu
            label={errorMsg ? t('db.feedErrorToAi') : t('db.feedExplainToAi')}
            compact
            buildPayload={() => {
              const ddlChunks = (schemaTree?.schemas ?? [])
                .flatMap((s) => s.tables)
                .filter((tbl) => sqlText.toLowerCase().includes(tbl.name.toLowerCase()))
                .slice(0, 4)
                .map((tbl) => buildTableDdlSnippet(tbl))
                .join('\n\n');
              const parts = [
                `SQL (${connection.name} / ${connection.engine}):\n\`\`\`sql\n${sqlText}\n\`\`\``,
              ];
              if (errorMsg) parts.push(`Error:\n\`\`\`\n${errorMsg}\n\`\`\``);
              if (execResult?.explainPlanJson) {
                parts.push(`EXPLAIN:\n\`\`\`json\n${execResult.explainPlanJson}\n\`\`\``);
              }
              if (ddlChunks) parts.push(`Related Schema:\n\`\`\`sql\n${ddlChunks}\n\`\`\``);
              return parts.join('\n\n');
            }}
          />
        </div>
      </div>

      <div className="flex min-h-0 flex-1 overflow-hidden">
        <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
          <div
            ref={hostRef}
            style={{ height: `${editorHeight}px` }}
            className="shrink-0 overflow-hidden bg-terminal/75"
          />
          <div
            role="presentation"
            onMouseDown={startEditorResize}
            className="relative h-[5px] shrink-0 cursor-row-resize border-y border-subtle bg-sidebar/50 hover:bg-accent/35"
          />

          {errorMsg ? (
            <div className="flex max-h-[56px] shrink-0 items-start justify-between gap-2 border-b border-subtle bg-status-deleted/12 px-3 py-1.5 font-mono text-[11px] text-status-deleted">
              <span className="max-h-[40px] min-w-0 flex-1 overflow-y-auto break-words">
                {errorMsg}
              </span>
              <IconButton
                variant="ghost"
                label={t('pane.closeAria')}
                onClick={() => setErrorMsg(null)}
                className="h-[20px] w-[20px] shrink-0 px-0"
              >
                <SkinIcon name="close" size={14} />
              </IconButton>
            </div>
          ) : null}

          <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
            {execResult ? (
              <>
                <div className="flex shrink-0 items-center justify-between border-b border-subtle bg-sidebar/40 px-2.5 py-1 text-[11px]">
                  <div className="flex items-center gap-1">
                    {execResult.resultSets.length > 1 ? (
                      <SegmentedControl
                        size="xs"
                        value={String(activeResultIdx)}
                        onChange={(val) => setActiveResultIdx(Number(val))}
                        ariaLabel={t('db.resultSetTab', { idx: activeResultIdx + 1 })}
                        options={execResult.resultSets.map((rs, idx) => ({
                          id: String(idx),
                          label: t('db.resultSetTab', { idx: idx + 1 }),
                          title: getStableKey(rs),
                        }))}
                      />
                    ) : (
                      <span className="rounded-[4px] bg-active px-2 py-0.5 font-medium text-primary">
                        {t('db.resultSetTab', { idx: 1 })}
                      </span>
                    )}
                  </div>
                  <div className="flex items-center gap-2 font-mono text-[10.5px] text-muted">
                    {currentRs ? (
                      <>
                        <span>
                          {t('db.affectedRows', {
                            count: Number(currentRs.rows.length || currentRs.affectedRows),
                            ms: Number(execResult.elapsedMs),
                          })}
                        </span>
                        <button
                          type="button"
                          onClick={() => void exportCurrentResult('csv')}
                          className="cursor-pointer rounded-[3px] px-1.5 hover:bg-hover hover:text-primary"
                        >
                          {t('db.exportCsvBtn')}
                        </button>
                        <button
                          type="button"
                          onClick={() => void exportCurrentResult('json')}
                          className="cursor-pointer rounded-[3px] px-1.5 hover:bg-hover hover:text-primary"
                        >
                          {t('db.exportJsonBtn')}
                        </button>
                        <button
                          type="button"
                          onClick={() => void exportCurrentResult('sql')}
                          className="cursor-pointer rounded-[3px] px-1.5 hover:bg-hover hover:text-primary"
                        >
                          {t('db.exportSqlBtn')}
                        </button>
                      </>
                    ) : null}
                  </div>
                </div>

                {execResult.explainPlanJson ? (
                  <pre className="flex-1 overflow-auto p-3 font-mono text-[11.5px] text-accent-alt">
                    {execResult.explainPlanJson}
                  </pre>
                ) : currentRs ? (
                  <div
                    key={activeResultIdx}
                    className="panel-content-enter flex min-h-0 flex-1 flex-col overflow-hidden"
                  >
                    <DbReadonlyGrid resultSet={currentRs} exportName="query_result" />
                  </div>
                ) : null}
              </>
            ) : (
              <div className="flex flex-1 flex-col items-center justify-center gap-1.5 text-[11.5px] text-muted">
                <Keycap variant="tactile" keys={getShortcutKeycaps('terminal.draftSend')} />
                <span>{t('db.runSelectionBtn')}</span>
              </div>
            )}
          </div>
        </div>

        {historyMounted ? (
          <div
            data-phase={historyPhase}
            className="drawer-slide-right flex w-[260px] shrink-0 flex-col border-l border-subtle bg-sidebar/55 p-2 text-[11px]"
          >
            <div className="mb-1.5 flex items-center gap-1">
              <input
                type="text"
                value={historyQuery}
                onChange={(e) => setHistoryQuery(e.target.value)}
                placeholder={t('db.queryHistorySearch')}
                className="skin-input h-[24px] flex-1 px-2 text-primary outline-none"
              />
              <button
                type="button"
                aria-pressed={favoritesOnly}
                aria-label={t('history.pinBtn')}
                data-tooltip={t('history.pinBtn')}
                onClick={() => setFavoritesOnly((v) => !v)}
                className={[
                  'flex h-[24px] w-[24px] cursor-pointer items-center justify-center rounded-[4px] transition-colors',
                  favoritesOnly
                    ? 'bg-active text-accent-alt'
                    : 'text-muted hover:bg-hover hover:text-primary',
                ].join(' ')}
              >
                <SkinIcon name="pin" size={14} />
              </button>
            </div>
            <div className="flex-1 space-y-1 overflow-y-auto">
              {historyItems.map((h) => (
                <div
                  key={h.id}
                  className="rounded-[4px] border border-subtle bg-surface/45 p-1.5 hover:bg-hover"
                >
                  <button
                    type="button"
                    onClick={() => {
                      setSqlText(h.sqlText);
                      updateDbTabMeta(tabId, { draftSql: h.sqlText });
                      const v = viewRef.current;
                      if (v) {
                        v.dispatch({
                          changes: { from: 0, to: v.state.doc.length, insert: h.sqlText },
                        });
                      }
                    }}
                    className="block w-full cursor-pointer text-left font-mono text-[10.5px] text-primary line-clamp-3"
                  >
                    {h.sqlText}
                  </button>
                  <div className="mt-1 flex items-center justify-between text-[9.5px] text-muted">
                    <span>{h.elapsedMs}ms</span>
                    <div className="flex items-center gap-1">
                      <IconButton
                        variant="ghost"
                        active={h.favorite}
                        label={h.favorite ? t('history.unpinBtn') : t('history.pinBtn')}
                        onClick={() =>
                          void dbQueryHistoryToggleFavorite(h.id).then(() => loadHistory())
                        }
                        className="h-[18px] w-[18px] px-0"
                      >
                        <SkinIcon name="pin" size={14} />
                      </IconButton>
                      <IconButton
                        variant="ghost"
                        label={t('pane.closeAria')}
                        onClick={() => void dbQueryHistoryDelete(h.id).then(() => loadHistory())}
                        className="h-[18px] w-[18px] px-0 hover:text-status-deleted"
                      >
                        <SkinIcon name="trash" size={14} />
                      </IconButton>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </div>
        ) : null}
      </div>
    </div>
  );
}
