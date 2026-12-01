import { useEffect, useId, useRef, useState } from 'react';

import { useI18n } from '@/core/i18n';
import { getShortcutKeycaps } from '@/core/shortcuts/registry';
import { useToastStore } from '@/core/toast';
import { SkinIcon } from '@/design-system/icons';
import { Keycap, usePresence } from '@/design-system/primitives';
import { useSkinStore } from '@/skins';

export function ToastOverlay() {
  const { t } = useI18n();
  const packId = useSkinStore((s) => s.activeSkin.icons.packId);
  const toast = useToastStore((s) => s.toast);
  const clearToast = useToastStore((s) => s.clearToast);
  const shortcutId = useId();
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);

  const lastToastRef = useRef<typeof toast>(null);
  if (toast) lastToastRef.current = toast;
  const activeToast = toast ?? lastToastRef.current;
  const { mounted, phase } = usePresence(Boolean(toast), 170);

  useEffect(() => {
    if (!toast) {
      setHovered(false);
      setFocused(false);
      return;
    }
    if (hovered || focused) return;
    const delay = toast.action || toast.tone === 'error' ? 7000 : 2600;
    const timer = setTimeout(clearToast, delay);
    return () => clearTimeout(timer);
  }, [toast, hovered, focused, clearToast]);

  if (!mounted || !activeToast) return null;
  const action = activeToast.action;

  return (
    <div className="pointer-events-none fixed top-[calc(var(--dim-titlebar-h)+10px)] right-3 z-[var(--z-toast)] flex max-w-[400px] flex-col items-end">
      <output
        role={activeToast.tone === 'error' ? 'alert' : 'status'}
        data-phase={phase}
        data-tone={activeToast.tone}
        onMouseEnter={() => setHovered(true)}
        onMouseLeave={() => setHovered(false)}
        onFocus={() => setFocused(true)}
        onBlur={(event) => setFocused(event.currentTarget.contains(event.relatedTarget))}
        className="toast-slide skin-toast pointer-events-auto relative flex min-w-[220px] max-w-[400px] items-start gap-2.5 overflow-hidden rounded-skin-md py-2.5 pr-2 pl-2.5 text-[12px] leading-[1.45] text-primary"
      >
        <span className="skin-toast-badge flex h-5 w-5 shrink-0 items-center justify-center rounded-full">
          <SkinIcon
            name={activeToast.tone === 'error' ? 'bell-notice' : 'status-running'}
            size={14}
            packId={packId}
          />
        </span>
        <span
          data-tooltip={activeToast.text.length > 140 ? activeToast.text : undefined}
          className="line-clamp-5 min-w-0 flex-1 break-words whitespace-pre-line pt-0.5 font-medium text-primary"
        >
          {activeToast.text}
        </span>
        {action ? (
          <button
            type="button"
            aria-label={action.label}
            aria-describedby={shortcutId}
            disabled={!toast}
            onClick={() => {
              if (useToastStore.getState().toast?.id !== activeToast.id) return;
              clearToast();
              action.onClick();
            }}
            className="glass-pill inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-skin-sm px-1.5 py-0.5 font-medium text-accent-alt hover:bg-hover focus-visible:ring-1 focus-visible:ring-accent-alt"
          >
            {action.label}
            <span id={shortcutId} className="inline-flex">
              <Keycap keys={getShortcutKeycaps(action.shortcut)} />
            </span>
          </button>
        ) : null}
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
