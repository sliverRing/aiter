import { useEffect, useRef, useState } from 'react';

import { useI18n } from '@/core/i18n';
import { SkinIcon } from '@/design-system/icons';
import { usePresence } from '@/design-system/primitives';
import { useTerminalStore } from '@/features/terminal';
import { useSkinStore } from '@/skins';

export function ToastOverlay() {
  const { t } = useI18n();
  const packId = useSkinStore((s) => s.activeSkin.icons.packId);
  const toast = useTerminalStore((s) => s.toast);
  const clearToast = useTerminalStore((s) => s.clearToast);
  const [hovered, setHovered] = useState(false);

  const lastToastRef = useRef<typeof toast>(null);
  if (toast) lastToastRef.current = toast;
  const activeToast = toast ?? lastToastRef.current;
  const { mounted, phase } = usePresence(Boolean(toast), 170);

  useEffect(() => {
    if (!toast || hovered) return;
    const delay = toast.tone === 'error' ? 4500 : 2600;
    const timer = setTimeout(clearToast, delay);
    return () => clearTimeout(timer);
  }, [toast, hovered, clearToast]);

  if (!mounted || !activeToast) return null;

  return (
    <div className="pointer-events-none fixed top-[calc(var(--dim-titlebar-h)+10px)] right-3 z-50 flex max-w-[360px] flex-col items-end">
      <output
        role={activeToast.tone === 'error' ? 'alert' : 'status'}
        data-phase={phase}
        data-tone={activeToast.tone}
        onMouseEnter={() => setHovered(true)}
        onMouseLeave={() => setHovered(false)}
        className="toast-slide skin-toast pointer-events-auto relative flex min-w-[220px] max-w-[360px] items-start gap-2.5 overflow-hidden rounded-skin-md py-2.5 pr-2 pl-3.5 text-[12px] leading-[1.45] text-primary"
      >
        <span className="skin-toast-rail" aria-hidden="true" />
        <span className="skin-toast-badge flex h-5 w-5 shrink-0 items-center justify-center rounded-full">
          <SkinIcon
            name={activeToast.tone === 'error' ? 'bell-notice' : 'status-running'}
            size={14}
            packId={packId}
          />
        </span>
        <span className="min-w-0 flex-1 break-words pt-0.5 font-medium text-primary">
          {activeToast.text}
        </span>
        <button
          type="button"
          aria-label={t('toast.dismissAria')}
          onClick={clearToast}
          className="skin-toast-close shrink-0 cursor-pointer rounded-skin-sm p-1 text-muted transition-colors hover:bg-hover hover:text-primary"
        >
          <SkinIcon name="close" size={14} packId={packId} />
        </button>
      </output>
    </div>
  );
}
