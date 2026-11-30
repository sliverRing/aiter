import { defineTabModel, defineTabResource } from '@/core/workbench/tabRuntime';
import { useCallback, useEffect } from 'react';

import type {
  DbConnectionConfig,
  DbRedisFieldEntry,
  DbRedisKeyDetail,
  DbRedisKeyEntry,
} from '@/core/contracts/generated';
import { formatAppError, useI18n } from '@/core/i18n';
import {
  dbRedisDelete,
  dbRedisExec,
  dbRedisGet,
  dbRedisScan,
  dbRedisUpdate,
  normalizeIpcError,
} from '@/core/ipc';
import { isImeComposing } from '@/core/shortcuts/ime';
import { useToastStore } from '@/core/toast';
import { SkinIcon } from '@/design-system/icons';
import { useWorkspaceStore } from '@/features/workspace';
import { useSkinStore } from '@/skins';
import { DbFeedMenu } from './DbFeedMenu';
import { DbProdBanner } from './DbProdBanner';
import { useDatabaseStore } from './store';

export interface DbRedisTabViewProps {
  connection: DbConnectionConfig;
}

interface EditableRedisEntry extends DbRedisFieldEntry {
  _uid: string;
}

let redisUid = 0;
function nextRedisUid(): string {
  redisUid += 1;
  return `r_${redisUid}`;
}

const useRedisRequests = defineTabResource(() => ({
  pattern: null as string | null,
  scan: 0,
  detail: 0,
}));

const useRedisState = defineTabModel(() => ({
  pattern: '*',
  cursor: '0',
  keys: [] as DbRedisKeyEntry[],
  selectedKey: null as string | null,
  detail: null as DbRedisKeyDetail | null,
  draftStr: '',
  draftEntries: [] as EditableRedisEntry[],
  draftTtl: '-1',
  cmdInput: '',
  cmdOutput: '',
}));

export function DbRedisTabView({ connection }: DbRedisTabViewProps) {
  const { t } = useI18n();
  const {
    state: {
      pattern,
      cursor,
      keys,
      selectedKey,
      detail,
      draftStr,
      draftEntries,
      draftTtl,
      cmdInput,
      cmdOutput,
    },
    set,
    read,
  } = useRedisState();
  const packId = useSkinStore((s) => s.activeSkin.icons.packId);
  const showToast = useToastStore((s) => s.showToast);
  const session = useDatabaseStore((s) => s.sessions[connection.id]);

  const effectiveReadOnly =
    connection.envTag === 'prod' ? (session?.effectiveReadOnly ?? true) : connection.readOnly;

  const requests = useRedisRequests();
  const runScan = useCallback(
    async (cur: string, append: boolean) => {
      requests.pattern = pattern;
      const scan = ++requests.scan;
      try {
        const res = await dbRedisScan({
          connectionId: connection.id,
          cursor: cur,
          pattern: pattern.trim() || '*',
          count: 100,
        });
        if (scan !== requests.scan) return;
        set('cursor', res.nextCursor);
        set('keys', (prev) => (append ? [...prev, ...res.keys] : res.keys));
      } catch (err: unknown) {
        if (requests.scan !== scan) return;
        if (!append) requests.pattern = null;
        showToast(formatAppError(normalizeIpcError(err), t), 'error');
      }
    },
    [connection.id, pattern, showToast, t, requests, set],
  );

  useEffect(() => {
    const timer = setTimeout(() => {
      if (requests.pattern !== pattern) void runScan('0', false);
    }, 200);
    return () => clearTimeout(timer);
  }, [runScan, requests, pattern]);

  const loadDetail = async (key: string) => {
    const seq = ++requests.detail;
    set('selectedKey', key);
    try {
      const res = await dbRedisGet(connection.id, key);
      if (seq !== requests.detail || read().selectedKey !== key) return;
      set('detail', res);
      set('draftStr', res.stringValue ?? '');
      set(
        'draftEntries',
        res.entries.map((ent) => ({ ...ent, _uid: nextRedisUid() })),
      );
      set('draftTtl', String(res.ttlSecs));
    } catch (err: unknown) {
      showToast(formatAppError(normalizeIpcError(err), t), 'error');
    }
  };

  const handleSaveKey = async () => {
    if (!detail) return;
    const ttlNum = Number.parseInt(draftTtl, 10);
    try {
      await dbRedisUpdate({
        connectionId: connection.id,
        key: detail.key,
        valueType: detail.valueType,
        ttlSecs: Number.isFinite(ttlNum) ? BigInt(Math.trunc(ttlNum)) : null,
        stringValue: detail.valueType === 'string' ? draftStr : null,
        entries:
          detail.valueType === 'string'
            ? []
            : draftEntries.map(({ _uid: _ignored, ...rest }) => rest),
      });
      showToast(t('db.mutationsCommittedToast', { count: 1 }), 'info');
      await loadDetail(detail.key);
    } catch (err: unknown) {
      showToast(formatAppError(normalizeIpcError(err), t), 'error');
    }
  };

  const handleDeleteKey = () => {
    if (!detail || effectiveReadOnly) return;
    const targetKey = detail.key;
    useWorkspaceStore.getState().requestConfirm({
      title: t('db.redisDeleteKey'),
      body: `${t('db.redisDeleteKey')}: ${targetKey}`,
      confirmLabel: t('db.redisDeleteKey'),
      onConfirm: () => {
        void dbRedisDelete(connection.id, targetKey).then(
          async () => {
            set('detail', null);
            set('selectedKey', null);
            await runScan('0', false);
          },
          (err: unknown) => showToast(formatAppError(normalizeIpcError(err), t), 'error'),
        );
      },
    });
  };

  const handleExecCmd = async () => {
    if (!cmdInput.trim()) return;
    try {
      const res = await dbRedisExec(connection.id, cmdInput);
      set('cmdOutput', `> ${cmdInput}\n${res.output}\n(${res.elapsedMs}ms)`);
      set('cmdInput', '');
    } catch (err: unknown) {
      showToast(formatAppError(normalizeIpcError(err), t), 'error');
    }
  };

  return (
    <div className="flex h-full min-h-0 flex-col overflow-hidden">
      <DbProdBanner connection={connection} session={session} />

      <div className="flex min-h-0 flex-1 overflow-hidden">
        <div className="flex w-[260px] shrink-0 flex-col border-r border-subtle bg-sidebar/35">
          <div className="flex gap-1 border-b border-subtle p-2">
            <input
              type="text"
              value={pattern}
              onChange={(e) => set('pattern', e.target.value)}
              onKeyDown={(e) => !isImeComposing(e) && e.key === 'Enter' && void runScan('0', false)}
              placeholder={t('db.redisPatternPlaceholder')}
              className="skin-input h-[26px] flex-1 px-2 font-mono text-[11px] text-primary outline-none"
            />
            <button
              type="button"
              onClick={() => void runScan('0', false)}
              className="cursor-pointer rounded-[4px] bg-active px-2 text-[11px] text-accent-alt"
            >
              {t('db.redisScanBtn')}
            </button>
          </div>

          <div className="min-h-0 flex-1 space-y-0.5 overflow-y-auto p-1.5 font-mono text-[11px]">
            {keys.map((item) => (
              <button
                key={item.key}
                type="button"
                onClick={() => void loadDetail(item.key)}
                className={[
                  'flex w-full cursor-pointer items-center justify-between gap-1.5 rounded-[4px] px-2 py-1 text-left',
                  selectedKey === item.key
                    ? 'bg-active font-medium text-primary'
                    : 'text-secondary hover:bg-hover hover:text-primary',
                ].join(' ')}
              >
                <span className="min-w-0 flex-1 truncate">{item.key}</span>
                <span className="shrink-0 rounded-[3px] bg-surface/70 px-1 text-[9px] uppercase text-accent-alt">
                  {item.valueType}
                </span>
              </button>
            ))}
          </div>

          {cursor !== '0' ? (
            <button
              type="button"
              onClick={() => void runScan(cursor, true)}
              className="border-t border-subtle py-1.5 text-center text-[11px] font-medium text-accent-alt hover:bg-hover"
            >
              {t('db.redisScanMore')} (cursor {cursor})
            </button>
          ) : null}
        </div>

        <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
          {detail ? (
            <div
              key={detail.key}
              className="panel-content-enter flex min-h-0 flex-1 flex-col overflow-hidden p-3"
            >
              <div className="mb-2 flex flex-wrap items-center justify-between gap-2 border-b border-subtle pb-2 text-[11px]">
                <div className="flex items-center gap-2 font-mono">
                  <SkinIcon name="db-key" size={14} packId={packId} className="text-accent-alt" />
                  <span className="font-semibold text-primary">{detail.key}</span>
                  <span className="rounded-[3px] bg-active px-1.5 py-0.5 text-[10px] uppercase text-accent-alt">
                    {detail.valueType}
                  </span>
                  {detail.truncated ? (
                    <span className="rounded-[3px] bg-status-waiting/15 px-1.5 py-0.5 text-[10px] font-medium text-status-waiting">
                      {t('db.redisTruncatedBadge')}
                    </span>
                  ) : null}
                </div>
                <div className="flex items-center gap-1.5">
                  <label className="flex items-center gap-1 text-muted">
                    <span>{t('db.redisTtlLabel')}</span>
                    <input
                      type="text"
                      value={draftTtl}
                      disabled={effectiveReadOnly || detail.truncated}
                      onChange={(e) => set('draftTtl', e.target.value)}
                      className="skin-input h-[24px] w-[72px] px-1.5 font-mono text-primary outline-none disabled:opacity-60"
                    />
                  </label>
                  {!effectiveReadOnly ? (
                    <>
                      {!detail.truncated ? (
                        <button
                          type="button"
                          onClick={() => void handleSaveKey()}
                          className="skin-btn-primary h-[24px] cursor-pointer px-2.5 font-medium"
                        >
                          {t('db.redisSaveKey')}
                        </button>
                      ) : null}
                      <button
                        type="button"
                        onClick={() => void handleDeleteKey()}
                        className="h-[24px] cursor-pointer rounded-[4px] bg-status-deleted/15 px-2 text-status-deleted"
                      >
                        {t('db.redisDeleteKey')}
                      </button>
                    </>
                  ) : null}
                  <DbFeedMenu
                    label={t('db.feedSampleToAi')}
                    compact
                    buildPayload={() =>
                      `Redis Key (${connection.name}): ${detail.key} (${detail.valueType}, TTL=${detail.ttlSecs}s)\n${
                        detail.valueType === 'string'
                          ? (detail.stringValue ?? '')
                          : JSON.stringify(detail.entries, null, 2)
                      }`
                    }
                  />
                </div>
              </div>

              {detail.valueType === 'string' ? (
                <textarea
                  value={draftStr}
                  disabled={effectiveReadOnly}
                  onChange={(e) => set('draftStr', e.target.value)}
                  className="skin-input min-h-0 flex-1 resize-none p-2.5 font-mono text-[12px] text-primary outline-none"
                />
              ) : (
                <div className="min-h-0 flex-1 overflow-auto">
                  <table className="min-w-full border-collapse font-mono text-[11.5px]">
                    <thead className="sticky top-0 bg-sidebar/90 text-left text-secondary">
                      <tr className="border-b border-strong">
                        <th className="px-2 py-1">{t('db.redisKeyOrIndexHeader')}</th>
                        <th className="px-2 py-1">{t('db.redisValueHeader')}</th>
                        {detail.valueType === 'zset' ? (
                          <th className="px-2 py-1">{t('db.redisScoreHeader')}</th>
                        ) : null}
                      </tr>
                    </thead>
                    <tbody>
                      {draftEntries.map((ent, idx) => (
                        <tr key={ent._uid} className="border-b border-subtle">
                          <td className="px-2 py-1 text-accent-alt">
                            <input
                              type="text"
                              disabled={effectiveReadOnly}
                              value={ent.keyOrIndex}
                              onChange={(e) =>
                                set('draftEntries', (prev) =>
                                  prev.map((x, i) =>
                                    i === idx ? { ...x, keyOrIndex: e.target.value } : x,
                                  ),
                                )
                              }
                              className="w-full bg-transparent outline-none"
                            />
                          </td>
                          <td className="px-2 py-1 text-primary">
                            <input
                              type="text"
                              disabled={effectiveReadOnly}
                              value={ent.value}
                              onChange={(e) =>
                                set('draftEntries', (prev) =>
                                  prev.map((x, i) =>
                                    i === idx ? { ...x, value: e.target.value } : x,
                                  ),
                                )
                              }
                              className="w-full bg-transparent outline-none"
                            />
                          </td>
                          {detail.valueType === 'zset' ? (
                            <td className="px-2 py-1 text-primary">
                              <input
                                type="number"
                                disabled={effectiveReadOnly}
                                value={ent.score ?? 0}
                                onChange={(e) =>
                                  set('draftEntries', (prev) =>
                                    prev.map((x, i) =>
                                      i === idx ? { ...x, score: Number(e.target.value) } : x,
                                    ),
                                  )
                                }
                                className="w-[90px] bg-transparent outline-none"
                              />
                            </td>
                          ) : null}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          ) : (
            <div className="flex flex-1 items-center justify-center text-[12px] text-muted">
              {t('db.redisEmptyHint')}
            </div>
          )}

          <div className="shrink-0 border-t border-subtle bg-terminal/65 p-2">
            {cmdOutput ? (
              <pre className="mb-1.5 max-h-[110px] overflow-auto font-mono text-[11px] text-accent-alt">
                {cmdOutput}
              </pre>
            ) : null}
            <div className="flex items-center gap-1.5">
              {effectiveReadOnly ? (
                <span className="shrink-0 rounded-skin-sm border border-subtle bg-surface px-1.5 py-0.5 text-[10px] font-semibold text-muted">
                  RO
                </span>
              ) : null}
              <input
                type="text"
                value={cmdInput}
                onChange={(e) => set('cmdInput', e.target.value)}
                onKeyDown={(e) => !isImeComposing(e) && e.key === 'Enter' && void handleExecCmd()}
                placeholder={t('db.redisConsolePlaceholder')}
                className="skin-input h-[26px] flex-1 px-2.5 font-mono text-[11.5px] text-primary outline-none"
              />
              <button
                type="button"
                onClick={() => void handleExecCmd()}
                className="skin-btn-primary h-[26px] cursor-pointer px-3 text-[11px] font-medium"
              >
                {t('db.redisExecBtn')}
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
