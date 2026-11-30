import { useCallback } from 'react';

import type { DbQueryExecResult } from '@/core/contracts/generated';
import { formatAppError, useI18n } from '@/core/i18n';
import { dbQueryExec, normalizeIpcError } from '@/core/ipc';
import { defineTabModel } from '@/core/workbench/tabRuntime';
import { useWorkspaceStore } from '@/features/workspace';

const useQueryState = defineTabModel(() => ({
  runningQueryId: null as string | null,
  errorMsg: null as string | null,
}));

export function useTabQuery(
  connectionId: string,
  onResult: (res: DbQueryExecResult, sql: string, explain: boolean) => void,
) {
  const { t } = useI18n();
  const { state, read, set } = useQueryState();
  const requestConfirm = useWorkspaceStore((s) => s.requestConfirm);
  const execute = useCallback(
    async function run(sql: string, explain: boolean, confirmed = false) {
      if (!sql.trim() || read().runningQueryId) return;
      const id = crypto.randomUUID();
      set('runningQueryId', id);
      set('errorMsg', null);
      try {
        const result = await dbQueryExec(connectionId, id, sql, {
          confirmUnsafe: confirmed,
          maxRows: 2000,
          timeoutSecs: 30,
          explain,
        });
        if (result.requiresUnsafeConfirm && !confirmed) {
          requestConfirm({
            title: t('db.unsafeTitle'),
            body: `${t('db.unsafeBody')}\n\n${result.riskPreviewSql ?? sql}`,
            confirmLabel: t('db.unsafeConfirmBtn'),
            onConfirm: () => {
              void run(sql, explain, true);
            },
          });
        } else {
          onResult(result, sql, explain);
        }
      } catch (err) {
        set('errorMsg', formatAppError(normalizeIpcError(err), t));
      } finally {
        if (read().runningQueryId === id) set('runningQueryId', null);
      }
    },
    [connectionId, read, set, onResult, requestConfirm, t],
  );
  return { ...state, execute, clearError: () => set('errorMsg', null) };
}
