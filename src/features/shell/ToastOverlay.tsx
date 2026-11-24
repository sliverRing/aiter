import { useEffect, useRef } from 'react';

import { usePresence } from '@/design-system/primitives';
import { useTerminalStore } from '@/features/terminal';

export function ToastOverlay() {
  const toast = useTerminalStore((s) => s.toast);
  const clearToast = useTerminalStore((s) => s.clearToast);
  const lastToastRef = useRef<typeof toast>(null);
  if (toast) lastToastRef.current = toast;
  const activeToast = toast ?? lastToastRef.current;
  const { mounted, phase } = usePresence(Boolean(toast), 170);

  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(clearToast, 2600);
    return () => clearTimeout(timer);
  }, [toast, clearToast]);

  if (!mounted || !activeToast) return null;

  return (
    <div className="pointer-events-none fixed right-4 bottom-4 z-50">
      <output
        data-phase={phase}
        className={[
          'toast-slide glass-surface pointer-events-auto block rounded-skin-md px-3 py-2 text-[12px]',
          activeToast.tone === 'error' ? 'border-strong text-status-deleted' : 'text-primary',
        ].join(' ')}
      >
        {activeToast.text}
      </output>
    </div>
  );
}
