import { useEffect } from 'react';

import { useTerminalStore } from '@/features/terminal';

export function ToastOverlay() {
  const toast = useTerminalStore((s) => s.toast);
  const clearToast = useTerminalStore((s) => s.clearToast);

  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(clearToast, 2600);
    return () => clearTimeout(timer);
  }, [toast, clearToast]);

  if (!toast) return null;

  return (
    <div className="pointer-events-none fixed right-4 bottom-4 z-50">
      <output
        className={[
          'glass-surface pointer-events-auto block rounded-skin-md px-3 py-2 text-[12px]',
          toast.tone === 'error' ? 'border-strong text-status-deleted' : 'text-primary',
        ].join(' ')}
      >
        {toast.text}
      </output>
    </div>
  );
}
