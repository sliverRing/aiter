import { FitAddon } from '@xterm/addon-fit';
import { WebglAddon } from '@xterm/addon-webgl';
import { Terminal } from '@xterm/xterm';
import { useEffect, useRef, useState } from 'react';

import { formatAppError, translate, useI18n } from '@/core/i18n';
import {
  clipboardWriteText,
  normalizeIpcError,
  openExternalUrl,
  ptyKill,
  ptyResize,
  ptySpawn,
  ptyWrite,
} from '@/core/ipc';
import { isMacPlatform } from '@/core/shortcuts/registry';
import {
  Dec2026FrameGate,
  formatOscColorReply,
  parseOsc52ClipboardPayload,
  registerDec2026Handler,
  resolveColorFgBg,
  trimSelectionTrailingSpaces,
} from '@/core/utils';
import { SkinIcon } from '@/design-system/icons';
import { IconButton } from '@/design-system/primitives';
import { usePeekStore } from '@/features/peek';
import { TERMINAL_MIN_CONTRAST_RATIO, buildXtermTheme, useSkinStore } from '@/skins';
import { PaneSearchBar } from './PaneSearchBar';
import { attachImeInputGuard } from './imeInputGuard';
import { useTerminalStore } from './store';
import type { PaneLaunchSpec } from './storeHelpers';
import { resolveTerminalKeyEvent } from './terminalKeymap';
import { attachTerminalLinkProvider, handleTerminalImagePaste } from './xtermHelpers';

const encoder = new TextEncoder();

export interface XtermPaneProps {
  paneId: string;
  projectRoot: string;
  windowLabel: string;
  launchSpec: PaneLaunchSpec;
  isTabVisible: boolean;
  isFocused: boolean;
}

export function XtermPane({
  paneId,
  projectRoot,
  windowLabel,
  launchSpec,
  isTabVisible,
  isFocused,
}: XtermPaneProps) {
  const { t } = useI18n();
  const containerRef = useRef<HTMLDivElement | null>(null);
  const termRef = useRef<Terminal | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const webglRef = useRef<WebglAddon | null>(null);

  const activeSkin = useSkinStore((s) => s.activeSkin);
  const monoFont = useSkinStore((s) => s.monoFont);
  const exitInfo = useTerminalStore((s) => s.panes[paneId]?.exitInfo ?? null);
  const clearNonce = useTerminalStore((s) => s.panes[paneId]?.clearNonce ?? 0);
  const searchOpen = useTerminalStore((s) => s.panes[paneId]?.searchOpen ?? false);
  const setPaneSearchOpen = useTerminalStore((s) => s.setPaneSearchOpen);
  const restartPane = useTerminalStore((s) => s.restartPane);
  const [scrolledUp, setScrolledUp] = useState(false);
  const [hasNewOutput, setHasNewOutput] = useState(false);
  const prevClearNonceRef = useRef(clearNonce);

  useEffect(() => {
    const host = containerRef.current;
    if (!host) return;

    let disposed = false;
    let activePtyId: string | null = null;
    let resizeTimer: ReturnType<typeof setTimeout> | null = null;

    const initialState = useSkinStore.getState();
    const initialSkin = initialState.activeSkin;
    const term = new Terminal({
      scrollback: 10_000,
      cursorBlink: true,
      allowTransparency: false,
      fontSize: 13,
      lineHeight: 1.25,
      minimumContrastRatio: TERMINAL_MIN_CONTRAST_RATIO,
      fontFamily: initialState.monoFont?.trim() || initialSkin.typography.monoFontFallback,
      theme: buildXtermTheme(initialSkin),
    });
    const fitAddon = new FitAddon();
    term.loadAddon(fitAddon);
    term.open(host);
    fitAddon.fit();
    termRef.current = term;
    fitRef.current = fitAddon;

    const isMac = isMacPlatform();
    const isLivePty = (): boolean => {
      if (disposed || !activePtyId) return false;
      const pane = useTerminalStore.getState().panes[paneId];
      return Boolean(
        pane && pane.mode === 'terminal' && pane.status !== 'exited' && pane.ptyId === activePtyId,
      );
    };
    const writeUserInput = (input: string) => {
      if (!isLivePty() || !activePtyId) return;
      const targetPtyId = activePtyId;
      useTerminalStore.getState().markPaneUserInput(paneId);
      if (term.buffer.active.viewportY < term.buffer.active.baseY) {
        term.scrollToBottom();
        setScrolledUp(false);
        setHasNewOutput(false);
      }
      void ptyWrite(targetPtyId, encoder.encode(input)).catch((err: unknown) => {
        if (disposed) return;
        const appErr = normalizeIpcError(err);
        if (appErr.code === 'PTY_NOT_FOUND') {
          if (activePtyId === targetPtyId) activePtyId = null;
          useTerminalStore.getState().clearPanePty(paneId, targetPtyId);
          const pane = useTerminalStore.getState().panes[paneId];
          if (!pane || pane.mode !== 'terminal' || pane.status === 'exited') {
            return;
          }
        }
        useTerminalStore.getState().showToast(formatAppError(appErr, translate()), 'error');
      });
    };
    const imeGuard = attachImeInputGuard(term, (input) => writeUserInput(input));

    const decDisp = registerDec2026Handler(term);
    const frameGate = new Dec2026FrameGate((chunk) => term.write(chunk));

    const osc52Disp = term.parser.registerOscHandler(52, (payload) => {
      const decoded = parseOsc52ClipboardPayload(payload);
      if (decoded === null) return true;
      void clipboardWriteText(decoded).then(
        () =>
          useTerminalStore
            .getState()
            .showToast(translate()('toast.osc52Copied', { chars: decoded.length }), 'info'),
        () => useTerminalStore.getState().showToast(translate()('toast.clipboardFailed'), 'error'),
      );
      return true;
    });

    const respondOscColor = (code: 10 | 11, payload: string) => {
      if (payload.trim() !== '?') return false;
      if (!isLivePty() || !activePtyId) return true;
      const palette = useSkinStore.getState().activeSkin.terminal;
      const hex = code === 10 ? palette.foreground : palette.background;
      const reply = formatOscColorReply(code, hex);
      if (reply) void ptyWrite(activePtyId, encoder.encode(reply)).catch(() => {});
      return true;
    };
    const osc10Disp = term.parser.registerOscHandler(10, (payload) => respondOscColor(10, payload));
    const osc11Disp = term.parser.registerOscHandler(11, (payload) => respondOscColor(11, payload));

    term.attachCustomKeyEventHandler((event) => {
      const action = resolveTerminalKeyEvent(event, {
        isMac,
        newlineSequence: launchSpec.newlineSequence,
      });
      if (action.type === 'xterm') return true;
      if (action.type === 'passthrough') return false;
      if (action.type === 'write') {
        event.preventDefault();
        if (action.clearTextarea && term.textarea) {
          term.textarea.value = '';
        }
        writeUserInput(action.data);
        return false;
      }
      if (term.hasSelection()) {
        const text = trimSelectionTrailingSpaces(term.getSelection());
        void clipboardWriteText(text).then(
          () =>
            useTerminalStore
              .getState()
              .showToast(translate()('toast.copiedSelection', { chars: text.length }), 'info'),
          () =>
            useTerminalStore.getState().showToast(translate()('toast.clipboardFailed'), 'error'),
        );
      }
      return false;
    });

    const dataDisp = term.onData((input) => {
      imeGuard.onTerminalData(input);
      writeUserInput(input);
    });

    const syncScrollLock = () => {
      const locked = term.buffer.active.viewportY < term.buffer.active.baseY;
      setScrolledUp(locked);
      if (!locked) setHasNewOutput(false);
    };
    const scrollDisp = term.onScroll(syncScrollLock);
    const writeParsedDisp = term.onWriteParsed(() => {
      const locked = term.buffer.active.viewportY < term.buffer.active.baseY;
      if (locked) setHasNewOutput(true);
      syncScrollLock();
    });

    const linkDisp = attachTerminalLinkProvider(
      term,
      (url) => void openExternalUrl(url),
      (relPath, line) => {
        void usePeekStore.getState().openFile(relPath, { mode: 'code', line: line ?? null });
      },
    );

    const onPasteCapture = (evt: ClipboardEvent) => {
      handleTerminalImagePaste(
        evt,
        projectRoot,
        () => activePtyId,
        launchSpec,
        (fileName) =>
          useTerminalStore
            .getState()
            .showToast(translate()('toast.imagePasted', { name: fileName }), 'info'),
        (err) =>
          useTerminalStore
            .getState()
            .showToast(formatAppError(normalizeIpcError(err), translate()), 'error'),
      );
    };
    host.addEventListener('paste', onPasteCapture, true);

    let lastCols = Math.max(10, term.cols || 80);
    let lastRows = Math.max(4, term.rows || 24);
    const spawnEnv: Record<string, string> = {
      COLORFGBG: resolveColorFgBg(initialSkin.meta.mode),
      ...(launchSpec.env ?? {}),
    };

    void ptySpawn(
      {
        windowLabel,
        cwd: projectRoot,
        presetId: launchSpec.presetId,
        command: launchSpec.command,
        args: launchSpec.args.length > 0 ? launchSpec.args : null,
        env: spawnEnv,
        cols: lastCols,
        rows: lastRows,
      },
      (chunk) => frameGate.push(chunk),
    ).then(
      (resp) => {
        if (disposed) {
          void ptyKill(resp.ptyId);
          return;
        }
        activePtyId = resp.ptyId;
        useTerminalStore.getState().setPanePty(paneId, resp.ptyId, resp.resolvedTitle);
      },
      (err: unknown) => {
        if (!disposed) {
          useTerminalStore
            .getState()
            .showToast(formatAppError(normalizeIpcError(err), translate()), 'error');
        }
      },
    );

    const observer = new ResizeObserver(() => {
      if (resizeTimer !== null) clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => {
        if (disposed) return;
        fitAddon.fit();
        if (isLivePty() && activePtyId && (term.cols !== lastCols || term.rows !== lastRows)) {
          lastCols = term.cols;
          lastRows = term.rows;
          void ptyResize(activePtyId, lastCols, lastRows).catch(() => {});
        }
      }, 60);
    });
    observer.observe(host);

    return () => {
      disposed = true;
      if (resizeTimer !== null) clearTimeout(resizeTimer);
      host.removeEventListener('paste', onPasteCapture, true);
      observer.disconnect();
      scrollDisp.dispose();
      writeParsedDisp.dispose();
      linkDisp.dispose();
      imeGuard.dispose();
      dataDisp.dispose();
      osc52Disp.dispose();
      osc10Disp.dispose();
      osc11Disp.dispose();
      decDisp.dispose();
      frameGate.dispose();
      if (activePtyId) {
        useTerminalStore.getState().clearPanePty(paneId, activePtyId);
        void ptyKill(activePtyId);
      }
      webglRef.current?.dispose();
      webglRef.current = null;
      fitRef.current = null;
      termRef.current = null;
      term.dispose();
    };
  }, [paneId, projectRoot, windowLabel, launchSpec]);

  useEffect(() => {
    const term = termRef.current;
    if (!term) return;
    if (!isTabVisible) {
      webglRef.current?.dispose();
      webglRef.current = null;
      return;
    }
    fitRef.current?.fit();
    if (!webglRef.current) {
      try {
        const webgl = new WebglAddon();
        webgl.onContextLoss(() => {
          webgl.dispose();
          if (webglRef.current === webgl) webglRef.current = null;
        });
        term.loadAddon(webgl);
        webglRef.current = webgl;
      } catch {
        webglRef.current = null;
      }
    }
    if (isFocused) term.focus();
  }, [isTabVisible, isFocused]);

  useEffect(() => {
    if (!isTabVisible || !isFocused) return;
    const onFocusTerminal = () => termRef.current?.focus();
    window.addEventListener('aiter:focus-terminal', onFocusTerminal);
    return () => window.removeEventListener('aiter:focus-terminal', onFocusTerminal);
  }, [isTabVisible, isFocused]);

  useEffect(() => {
    const term = termRef.current;
    if (!term) return;
    term.options.theme = buildXtermTheme(activeSkin);
    term.options.minimumContrastRatio = TERMINAL_MIN_CONTRAST_RATIO;
    term.options.fontFamily = monoFont?.trim() || activeSkin.typography.monoFontFallback;
    webglRef.current?.clearTextureAtlas();
    fitRef.current?.fit();
  }, [activeSkin, monoFont]);

  useEffect(() => {
    if (clearNonce === prevClearNonceRef.current) return;
    prevClearNonceRef.current = clearNonce;
    const term = termRef.current;
    if (!term) return;
    term.clear();
    setScrolledUp(false);
    setHasNewOutput(false);
    useTerminalStore.getState().showToast(translate()('terminal.clearedNotice'), 'info');
  }, [clearNonce]);

  const exitMessage = exitInfo
    ? exitInfo.signal
      ? t('terminal.exitedSignal', { signal: exitInfo.signal })
      : t('terminal.exitedNotice', { code: exitInfo.exitCode ?? 0 })
    : null;

  return (
    <div
      className="terminal-canvas relative h-full w-full overflow-hidden py-1.5 pr-1 pl-2.5"
      onMouseDown={(e) => {
        if (searchOpen) return;
        const target = e.target as HTMLElement | null;
        if (target?.closest('button, a, input, select, [role="button"]')) return;
        if (!target?.closest('.xterm')) {
          e.preventDefault();
        }
        termRef.current?.focus();
      }}
    >
      <div ref={containerRef} className="h-full w-full" />
      {searchOpen ? (
        <PaneSearchBar term={termRef.current} onClose={() => setPaneSearchOpen(paneId, false)} />
      ) : null}
      {scrolledUp ? (
        <button
          type="button"
          onClick={() => {
            termRef.current?.scrollToBottom();
            termRef.current?.focus();
            setScrolledUp(false);
            setHasNewOutput(false);
          }}
          className={[
            'glass-surface modal-enter absolute right-3 z-20 inline-flex cursor-pointer items-center gap-1.5 rounded-full px-3 py-1 text-[11px] font-medium text-primary transition-colors hover:border-strong',
            exitMessage ? 'bottom-14' : 'bottom-3',
          ].join(' ')}
        >
          <SkinIcon
            name="scroll-bottom"
            size={14}
            packId={activeSkin.icons.packId}
            className="text-accent-alt"
          />
          <span>{hasNewOutput ? t('terminal.newOutputJump') : t('terminal.scrollToBottom')}</span>
        </button>
      ) : null}
      {exitMessage ? (
        <div className="glass-surface absolute right-3 bottom-3 z-20 flex items-center gap-2 rounded-skin-md px-3 py-1.5 text-[12px] text-primary">
          <span>{exitMessage}</span>
          <IconButton label={t('terminal.restartButton')} onClick={() => restartPane(paneId)}>
            <SkinIcon name="resume-session" size={14} packId={activeSkin.icons.packId} />
            <span>{t('terminal.restartButton')}</span>
          </IconButton>
        </div>
      ) : null}
    </div>
  );
}
