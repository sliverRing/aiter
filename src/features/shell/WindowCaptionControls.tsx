import { useEffect, useState } from 'react';

import { useI18n } from '@/core/i18n';
import {
  closeCurrentWindow,
  isCurrentWindowMaximized,
  minimizeCurrentWindow,
  onWindowResized,
  toggleMaximizeCurrentWindow,
} from '@/core/ipc';
import { isMacPlatform } from '@/core/shortcuts/registry';
import { useWindowFullscreen } from './useWindowFullscreen';

export function WindowCaptionControls() {
  const { t } = useI18n();
  const isMac = isMacPlatform();
  const isFullscreen = useWindowFullscreen();
  const [maximized, setMaximized] = useState(false);

  useEffect(() => {
    if (isMac || typeof document === 'undefined') return;
    document.documentElement.dataset.windowFrame =
      !maximized && !isFullscreen ? 'bordered' : 'none';
    return () => {
      delete document.documentElement.dataset.windowFrame;
    };
  }, [isMac, maximized, isFullscreen]);

  useEffect(() => {
    if (isMac) return;
    let disposed = false;
    const syncMaximized = () => {
      void isCurrentWindowMaximized().then((val) => {
        if (!disposed) setMaximized(val);
      });
    };
    syncMaximized();
    let unlisten: (() => void) | null = null;
    void onWindowResized(syncMaximized).then((fn) => {
      if (disposed) fn();
      else unlisten = fn;
    });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [isMac]);

  if (isMac) return null;

  const maxLabel = maximized ? t('titlebar.winRestoreAria') : t('titlebar.winMaximizeAria');

  return (
    <div
      data-tauri-drag-region="false"
      data-window-controls="true"
      className="-mr-2 ml-1 flex h-full shrink-0 items-stretch border-l border-subtle"
    >
      <button
        type="button"
        aria-label={t('titlebar.winMinimizeAria')}
        data-tooltip={t('titlebar.winMinimizeAria')}
        onClick={() => void minimizeCurrentWindow()}
        className="window-caption-btn"
      >
        <svg width="10" height="10" viewBox="0 0 10 10" fill="none" aria-hidden="true">
          <path d="M1 5H9" stroke="currentColor" strokeWidth="1" shapeRendering="crispEdges" />
        </svg>
      </button>
      <button
        type="button"
        aria-label={maxLabel}
        data-tooltip={maxLabel}
        onClick={() => void toggleMaximizeCurrentWindow()}
        className="window-caption-btn"
      >
        {maximized ? (
          <svg width="10" height="10" viewBox="0 0 10 10" fill="none" aria-hidden="true">
            <path
              d="M3 1.5H8.5V7M1.5 3H7V8.5H1.5V3Z"
              stroke="currentColor"
              strokeWidth="1"
              shapeRendering="crispEdges"
            />
          </svg>
        ) : (
          <svg width="10" height="10" viewBox="0 0 10 10" fill="none" aria-hidden="true">
            <rect
              x="1.5"
              y="1.5"
              width="7"
              height="7"
              stroke="currentColor"
              strokeWidth="1"
              shapeRendering="crispEdges"
            />
          </svg>
        )}
      </button>
      <button
        type="button"
        aria-label={t('titlebar.winCloseAria')}
        data-tooltip={t('titlebar.winCloseAria')}
        onClick={() => void closeCurrentWindow()}
        className="window-caption-btn window-caption-btn-close"
      >
        <svg width="10" height="10" viewBox="0 0 10 10" fill="none" aria-hidden="true">
          <path
            d="M1.5 1.5L8.5 8.5M8.5 1.5L1.5 8.5"
            stroke="currentColor"
            strokeWidth="1"
            strokeLinecap="round"
            shapeRendering="geometricPrecision"
          />
        </svg>
      </button>
    </div>
  );
}
