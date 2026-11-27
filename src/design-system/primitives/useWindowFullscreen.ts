import { useEffect, useState } from 'react';

import * as ipc from '@/core/ipc';

export function useWindowFullscreen(): boolean {
  const [isFullscreen, setIsFullscreen] = useState(false);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    let cancelled = false;
    let settleFastTimer: ReturnType<typeof setTimeout> | null = null;
    let settleSlowTimer: ReturnType<typeof setTimeout> | null = null;

    const syncFullscreen = () => {
      if (typeof ipc.isCurrentWindowFullscreen !== 'function') return;
      void ipc.isCurrentWindowFullscreen().then(
        (fs) => {
          if (!cancelled) setIsFullscreen(Boolean(fs));
        },
        () => {},
      );
    };

    const scheduleCheck = () => {
      syncFullscreen();
      if (settleFastTimer) clearTimeout(settleFastTimer);
      if (settleSlowTimer) clearTimeout(settleSlowTimer);
      // Re-sample across macOS Spaces ~450ms native fullscreen animation
      settleFastTimer = setTimeout(syncFullscreen, 120);
      settleSlowTimer = setTimeout(syncFullscreen, 520);
    };

    syncFullscreen();
    window.addEventListener('resize', scheduleCheck);
    window.addEventListener('focus', syncFullscreen);

    let unlistenTauri: (() => void) | null = null;
    if (typeof ipc.onWindowResized === 'function') {
      void ipc.onWindowResized(scheduleCheck).then(
        (unlisten) => {
          if (cancelled) unlisten();
          else unlistenTauri = unlisten;
        },
        () => {},
      );
    }

    return () => {
      cancelled = true;
      if (settleFastTimer) clearTimeout(settleFastTimer);
      if (settleSlowTimer) clearTimeout(settleSlowTimer);
      window.removeEventListener('resize', scheduleCheck);
      window.removeEventListener('focus', syncFullscreen);
      unlistenTauri?.();
    };
  }, []);

  return isFullscreen;
}
