import { useEffect, useRef, useState } from 'react';

import type { DbConnectionConfig, DbSessionStatus } from '@/core/contracts/generated';
import { formatAppError, useI18n } from '@/core/i18n';
import { normalizeIpcError } from '@/core/ipc';
import { useToastStore } from '@/core/toast';
import { useWorkspaceStore } from '@/features/workspace';
import { useDatabaseStore } from './store';

export interface DbProdBannerProps {
  connection: DbConnectionConfig;
  session: DbSessionStatus | undefined;
}

export function DbProdBanner({ connection, session }: DbProdBannerProps) {
  const { t } = useI18n();
  const showToast = useToastStore((s) => s.showToast);
  const requestConfirm = useWorkspaceStore((s) => s.requestConfirm);
  const unlockProd = useDatabaseStore((s) => s.unlockProd);
  const relockProd = useDatabaseStore((s) => s.relockProd);
  const refreshSessionStatus = useDatabaseStore((s) => s.refreshSessionStatus);
  const [nowSec, setNowSec] = useState(() => Math.floor(Date.now() / 1000));
  const expiryNotifiedForRef = useRef<bigint | number | null>(null);

  const unlockedUntil = session?.prodUnlockedUntilEpoch ?? null;
  const remaining = unlockedUntil ? Math.max(0, Number(unlockedUntil) - nowSec) : 0;

  useEffect(() => {
    if (!unlockedUntil || connection.envTag !== 'prod') return;
    expiryNotifiedForRef.current = null;
    const id = setInterval(() => {
      const cur = Math.floor(Date.now() / 1000);
      setNowSec(cur);
      if (cur >= unlockedUntil && expiryNotifiedForRef.current !== unlockedUntil) {
        expiryNotifiedForRef.current = unlockedUntil;
        void refreshSessionStatus(connection.id);
      }
    }, 1000);
    return () => clearInterval(id);
  }, [unlockedUntil, connection.id, connection.envTag, refreshSessionStatus]);

  if (connection.envTag !== 'prod') return null;

  const isLocked = session?.effectiveReadOnly ?? true;

  return (
    <div
      className={[
        'flex shrink-0 items-center justify-between gap-2 border-b border-subtle px-3 py-1 text-[11px]',
        isLocked
          ? 'bg-status-deleted/12 text-status-deleted'
          : 'bg-status-modified/15 text-status-modified',
      ].join(' ')}
    >
      <span className="truncate font-medium">
        {isLocked ? t('db.prodBannerLocked') : t('db.prodBannerUnlocked', { secs: remaining })}
      </span>
      {isLocked ? (
        <button
          type="button"
          onClick={() =>
            requestConfirm({
              title: t('db.prodUnlockTitle'),
              body: t('db.prodUnlockBody', { name: connection.name }),
              requireConfirmText: connection.name,
              onConfirm: () => {
                void unlockProd(connection.id, connection.name).catch((err: unknown) =>
                  showToast(formatAppError(normalizeIpcError(err), t), 'error'),
                );
              },
            })
          }
          className="shrink-0 cursor-pointer rounded-[4px] border border-strong bg-surface/80 px-2 py-0.5 text-[10.5px] font-medium text-primary hover:bg-hover"
        >
          {t('db.prodUnlockBtn')}
        </button>
      ) : (
        <button
          type="button"
          onClick={() =>
            void relockProd(connection.id).catch((err: unknown) =>
              showToast(formatAppError(normalizeIpcError(err), t), 'error'),
            )
          }
          className="shrink-0 cursor-pointer rounded-[4px] bg-surface/80 px-2 py-0.5 text-[10.5px] font-medium text-primary hover:bg-hover"
        >
          {t('db.prodRelockBtn')}
        </button>
      )}
    </div>
  );
}
