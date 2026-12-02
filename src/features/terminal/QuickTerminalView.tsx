import { useEffect, useState } from 'react';

import { useI18n, useI18nStore } from '@/core/i18n';
import {
  envGetSummary,
  getCurrentWindowLabel,
  onPtyExit,
  onPtyOscCwd,
  onPtyStatus,
  onQuickTerminalShown,
  onSettingsChanged,
  platformQuickTerminalHide,
  platformQuickTerminalPromote,
  settingsGet,
  windowGetBootContext,
} from '@/core/ipc';
import {
  formatAcceleratorKeycaps,
  isAltGraphEvent,
  isBlockedBrowserShortcut,
  isMacPlatform,
  shouldYieldCtrlKeyToTerminal,
} from '@/core/shortcuts/registry';
import { showToast } from '@/core/toast';
import { abbreviatePath, resolveHomeFallback } from '@/core/utils';
import { SkinIcon } from '@/design-system/icons';
import { IconButton, Keycap, SkinAmbientStage } from '@/design-system/primitives';
import { usePresetStore } from '@/features/presets';
import { applySkin, useSkinStore } from '@/skins';
import { useTerminalStore } from './store';
import { XtermPane } from './XtermPane';

export function QuickTerminalView() {
  const { t } = useI18n();
  const packId = useSkinStore((s) => s.activeSkin.icons.packId);
  const chromeStyle = useSkinStore((s) => s.activeSkin.meta.chromeStyle);
  const fxEnabled = useSkinStore((s) => s.fxEnabled);
  const hotkey = useSkinStore((s) => s.quickTerminalHotkey);

  const tabs = useTerminalStore((s) => s.tabs);
  const activeTabId = useTerminalStore((s) => s.activeTabId);
  const panes = useTerminalStore((s) => s.panes);
  const [homeDir, setHomeDir] = useState<string>(() => resolveHomeFallback(null));
  const [windowLabel] = useState(() => getCurrentWindowLabel());

  useEffect(() => {
    const { activeSkin, glassEnabled, fxEnabled: fx, monoFont } = useSkinStore.getState();
    void applySkin(activeSkin, glassEnabled, fx, windowLabel, monoFont);

    void Promise.all([
      settingsGet().catch(() => null),
      windowGetBootContext(windowLabel).catch(() => null),
      usePresetStore
        .getState()
        .loadPresets()
        .then(() => usePresetStore.getState().presets),
    ]).then(async ([saved, bootCtx, presets]) => {
      if (saved) {
        useI18nStore.getState().setPreference(saved.locale);
        await useSkinStore.getState().hydrateFromSettings(saved);
      }
      const dir = resolveHomeFallback(bootCtx?.homeDir);
      setHomeDir(dir);
      useTerminalStore.getState().initForScratch(presets, dir);
    });

    void envGetSummary().then(
      (summary) => useTerminalStore.getState().setEnvSummary(summary),
      () => {},
    );

    const unlisteners: Array<() => void> = [];
    let cancelled = false;
    void Promise.all([
      onPtyStatus((evt) => useTerminalStore.getState().applyStatusEvent(evt)),
      onPtyOscCwd((evt) => useTerminalStore.getState().applyOscCwdEvent(evt)),
      onPtyExit((evt) => useTerminalStore.getState().applyExitEvent(evt)),
      onSettingsChanged((next) => {
        useI18nStore.getState().setPreference(next.locale);
        void useSkinStore.getState().hydrateFromSettings(next);
      }),
      onQuickTerminalShown(() => {
        window.dispatchEvent(new Event('resize'));
        window.dispatchEvent(new Event('aiter:focus-terminal'));
      }),
    ]).then((fns) => {
      if (cancelled) {
        for (const fn of fns) fn();
        return;
      }
      unlisteners.push(...fns);
    });

    return () => {
      cancelled = true;
      for (const fn of unlisteners) fn();
    };
  }, [windowLabel]);

  useEffect(() => {
    const isMac = isMacPlatform();
    const onKeyDown = (e: KeyboardEvent) => {
      const mod = isMac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
      if (!mod) return;
      if (isAltGraphEvent(e, isMac)) return;
      if (shouldYieldCtrlKeyToTerminal(e, document.activeElement, isMac)) return;

      const term = useTerminalStore.getState();
      const tab = term.tabs.find((item) => item.id === term.activeTabId) ?? term.tabs[0];
      const paneId = tab?.focusedPaneId;
      const key = e.key.toLowerCase();

      if (key === 'f' && (isMac ? !e.shiftKey : e.shiftKey) && !e.altKey && paneId) {
        e.preventDefault();
        term.setPaneSearchOpen(paneId, true);
      } else if (key === 'k' && e.shiftKey && !e.altKey) {
        e.preventDefault();
        term.clearActivePane();
      } else if (
        !e.altKey &&
        (e.key === '=' || e.key === '+' || e.code === 'Equal' || e.code === 'NumpadAdd')
      ) {
        e.preventDefault();
        const size = useSkinStore.getState().stepTerminalFontSize(1);
        showToast(t('toast.fontZoomed', { size }), 'info');
      } else if (
        !e.altKey &&
        (e.key === '-' || e.key === '_' || e.code === 'Minus' || e.code === 'NumpadSubtract')
      ) {
        e.preventDefault();
        const size = useSkinStore.getState().stepTerminalFontSize(-1);
        showToast(t('toast.fontZoomed', { size }), 'info');
      } else if (
        !e.shiftKey &&
        !e.altKey &&
        (e.key === '0' || e.code === 'Digit0' || e.code === 'Numpad0')
      ) {
        e.preventDefault();
        const size = useSkinStore.getState().resetTerminalFontSize();
        showToast(t('toast.fontZoomed', { size }), 'info');
      } else if (
        (e.key === 'ArrowUp' || e.code === 'ArrowUp') &&
        !e.altKey &&
        (isMac ? !e.shiftKey : e.shiftKey)
      ) {
        e.preventDefault();
        window.dispatchEvent(new Event('aiter:terminal-prev-command'));
      } else if (
        (e.key === 'ArrowDown' || e.code === 'ArrowDown') &&
        !e.altKey &&
        (isMac ? !e.shiftKey : e.shiftKey)
      ) {
        e.preventDefault();
        window.dispatchEvent(new Event('aiter:terminal-next-command'));
      } else if (
        (key === 'c' || e.code === 'KeyC') &&
        (isMac ? e.shiftKey && !e.altKey : e.altKey && !e.shiftKey)
      ) {
        e.preventDefault();
        window.dispatchEvent(new Event('aiter:terminal-copy-last-output'));
      } else if (key === 'r' && (isMac ? !e.shiftKey : e.shiftKey) && !e.altKey && paneId) {
        e.preventDefault();
        term.restartPane(paneId);
      } else if (key === 'w' && (isMac ? !e.shiftKey : e.shiftKey) && !e.altKey) {
        e.preventDefault();
        void platformQuickTerminalHide();
      }
    };

    const onBubbleKeyDown = (e: KeyboardEvent) => {
      if (isBlockedBrowserShortcut(e, isMac)) {
        e.preventDefault();
      }
    };

    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('keydown', onBubbleKeyDown, false);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('keydown', onBubbleKeyDown, false);
    };
  }, [t]);

  const activeTab = tabs.find((tab) => tab.id === activeTabId) ?? tabs[0] ?? null;
  const pane = activeTab ? panes[activeTab.focusedPaneId] : undefined;
  const liveCwd = pane?.liveCwd || homeDir;

  return (
    <div className="app-shell relative flex h-screen w-screen flex-col overflow-hidden rounded-skin-lg border border-strong/70">
      <SkinAmbientStage variant="workspace" chromeStyle={chromeStyle} fxEnabled={fxEnabled} />
      <header className="glass-chrome relative z-20 flex h-[32px] w-full shrink-0 items-center justify-between gap-2 border-b border-subtle/60 px-2.5 select-none">
        <div
          data-tauri-drag-region="deep"
          className="flex min-w-0 flex-1 items-center gap-2 text-[11px] font-medium text-primary"
        >
          <SkinIcon
            name="cli-shell"
            size={14}
            packId={packId}
            className="pointer-events-none shrink-0 text-accent-alt"
          />
          <span className="pointer-events-none truncate font-display">
            {t('quickTerminal.title')}
          </span>
          <span className="pointer-events-none truncate font-mono text-[10px] text-muted">
            {abbreviatePath(liveCwd)}
          </span>
        </div>
        <div data-tauri-drag-region="false" className="flex shrink-0 items-center gap-1.5">
          {hotkey ? <Keycap keys={formatAcceleratorKeycaps(hotkey)} /> : null}
          <IconButton
            label={t('quickTerminal.promoteAria')}
            onClick={() => void platformQuickTerminalPromote(liveCwd)}
          >
            <SkinIcon name="detach-window" size={14} packId={packId} />
          </IconButton>
          <IconButton
            label={t('quickTerminal.hideAria')}
            onClick={() => void platformQuickTerminalHide()}
          >
            <SkinIcon name="close" size={14} packId={packId} />
          </IconButton>
        </div>
      </header>
      <main className="relative z-10 min-h-0 flex-1 overflow-hidden bg-terminal p-1">
        {pane && pane.mode === 'terminal' && pane.launchSpec ? (
          <XtermPane
            paneId={pane.id}
            projectRoot={homeDir}
            windowLabel={windowLabel}
            launchSpec={pane.launchSpec}
            initialCwd={pane.initialCwd}
            canZoom={false}
            isZoomed={false}
            isQuickTerminal={true}
            isTabVisible={true}
            isFocused={true}
          />
        ) : null}
      </main>
    </div>
  );
}
