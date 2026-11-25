import { FitAddon } from '@xterm/addon-fit';
import { SearchAddon } from '@xterm/addon-search';
import { WebglAddon } from '@xterm/addon-webgl';
import { Terminal } from '@xterm/xterm';
import { useEffect, useRef, useState } from 'react';

import { formatAppError, translate, useI18n } from '@/core/i18n';
import {
  clipboardReadText,
  clipboardWriteText,
  historyAiSessionBindLatest,
  historyCommandRecord,
  normalizeIpcError,
  openExternalUrl,
  pickExportTextPath,
  ptyExportText,
  ptyKill,
  ptyResize,
  ptySpawn,
  ptyWrite,
  sshTunnelReconnectHost,
} from '@/core/ipc';
import { isMacPlatform } from '@/core/shortcuts/registry';
import { showToast as showGlobalToast, useToastStore } from '@/core/toast';
import {
  Dec2026FrameGate,
  type ResolvedTerminalLinkTarget,
  type TerminalLinkContext,
  type TerminalProtocolController,
  isTerminalProtocolReply,
  parseOsc7Payload,
  parseOsc52ClipboardPayload,
  registerTerminalProtocolHandlers,
  resolveColorFgBg,
  trimSelectionTrailingSpaces,
  wrapBracketedPaste,
} from '@/core/utils';
import { SkinIcon } from '@/design-system/icons';
import { IconButton } from '@/design-system/primitives';
import { usePeekStore } from '@/features/peek';
import { usePresetStore } from '@/features/presets';
import { useWorkspaceStore } from '@/features/workspace';
import { TERMINAL_MIN_CONTRAST_RATIO, buildXtermTheme, useSkinStore } from '@/skins';
import { PaneSearchBar } from './PaneSearchBar';
import {
  type TerminalContextAction,
  TerminalContextMenu,
  type TerminalContextMenuState,
} from './TerminalContextMenu';
import {
  CommandBlockTracker,
  type VisibleCommandMarker,
  extractFullBufferText,
  resolveNextPromptJump,
} from './commandBlocks';
import { attachImeInputGuard } from './imeInputGuard';
import { useTerminalStore } from './store';
import {
  type PaneLaunchSpec,
  canClosePaneInWorkspace,
  resolveSessionCliKind,
} from './storeHelpers';
import { createTerminalHoverPopup } from './terminalHoverPopup';
import { resolveTerminalKeyEvent } from './terminalKeymap';
import {
  acquireWebgl,
  isWebglBlocked,
  isWebkitWebglAtlasUnsafe,
  markWebglContextLost,
  releaseWebgl,
  touchWebgl,
} from './webglPool';
import {
  type HoveredLinkState,
  attachTerminalLinkProvider,
  createOsc8LinkHandler,
  extractXtermBufferTail,
  handleTerminalImagePaste,
  registerPaneTailReader,
  shouldInterceptTuiLinkClick,
} from './xtermHelpers';

const encoder = new TextEncoder();
const AITER_APP_VERSION = '0.1.0';

interface FailedCommandState {
  id: number;
  command: string;
  exitCode: number;
  output: string;
  cwd: string;
}

function attachPaneWebglAddon(
  paneId: string,
  term: Terminal,
  webglRef: { current: WebglAddon | null },
): void {
  if (webglRef.current) {
    touchWebgl(paneId);
    return;
  }
  if (isWebglBlocked(paneId) || isWebkitWebglAtlasUnsafe()) return;
  try {
    webglRef.current = acquireWebgl(
      paneId,
      () => {
        const webgl = new WebglAddon();
        webgl.onContextLoss(() => {
          markWebglContextLost(paneId);
          if (webglRef.current === webgl) webglRef.current = null;
        });
        term.loadAddon(webgl);
        return webgl;
      },
      () => {
        webglRef.current = null;
      },
    );
  } catch {
    markWebglContextLost(paneId);
    webglRef.current = null;
  }
}

export interface XtermPaneProps {
  paneId: string;
  projectRoot: string;
  windowLabel: string;
  launchSpec: PaneLaunchSpec;
  initialCwd: string | null;
  canZoom: boolean;
  isZoomed: boolean;
  isQuickTerminal?: boolean | undefined;
  isTabVisible: boolean;
  isFocused: boolean;
  canSplitRight?: boolean | undefined;
  canSplitDown?: boolean | undefined;
}

export function XtermPane({
  paneId,
  projectRoot,
  windowLabel,
  launchSpec,
  initialCwd,
  canZoom,
  isZoomed,
  isQuickTerminal = false,
  isTabVisible,
  isFocused,
  canSplitRight = true,
  canSplitDown = true,
}: XtermPaneProps) {
  const { t } = useI18n();
  const containerRef = useRef<HTMLDivElement | null>(null);
  const termRef = useRef<Terminal | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const searchAddonRef = useRef<SearchAddon | null>(null);
  const webglRef = useRef<WebglAddon | null>(null);
  const blockTrackerRef = useRef<CommandBlockTracker | null>(null);
  const fitAndResizeRef = useRef<(() => void) | null>(null);
  const writeUserInputRef = useRef<((input: string) => void) | null>(null);
  const protocolControllerRef = useRef<TerminalProtocolController | null>(null);
  const syncMarkersRef = useRef<(() => void) | null>(null);
  const spawnPtyRef = useRef<(() => void) | null>(null);
  const lastPromptJumpLineRef = useRef<number | null>(null);
  const programmaticScrollRef = useRef(false);
  const didInitOptionsRef = useRef(false);
  const isTabVisibleRef = useRef(isTabVisible);
  isTabVisibleRef.current = isTabVisible;
  const prevTabVisibleRef = useRef(isTabVisible);
  const initialCwdRef = useRef(initialCwd);

  const activeSkin = useSkinStore((s) => s.activeSkin);
  const committedSkin = useSkinStore((s) => s.committedSkin);
  const customPresets = useWorkspaceStore((s) => s.projectConfig?.customPresets);
  const activePreset = usePresetStore((s) => s.getPresetById(launchSpec.presetId, customPresets));
  const canResumePreset = Boolean(activePreset?.resumeArgs && activePreset.resumeArgs.length > 0);
  const monoFont = useSkinStore((s) => s.monoFont);
  const terminalFontSize = useSkinStore((s) => s.terminalFontSize);
  const terminalLineHeight = useSkinStore((s) => s.terminalLineHeight);
  const terminalScrollback = useSkinStore((s) => s.terminalScrollback);
  const terminalCursorStyle = useSkinStore((s) => s.terminalCursorStyle);
  const terminalCursorBlink = useSkinStore((s) => s.terminalCursorBlink);

  const exitInfo = useTerminalStore((s) => s.panes[paneId]?.exitInfo ?? null);
  const clearNonce = useTerminalStore((s) => s.panes[paneId]?.clearNonce ?? 0);
  const searchOpen = useTerminalStore((s) => s.panes[paneId]?.searchOpen ?? false);
  const searchFocusNonce = useTerminalStore((s) => s.panes[paneId]?.searchFocusNonce ?? 0);
  const setPaneSearchOpen = useTerminalStore((s) => s.setPaneSearchOpen);
  const restartPane = useTerminalStore((s) => s.restartPane);
  const resumePane = useTerminalStore((s) => s.resumePane);
  const splitPane = useTerminalStore((s) => s.splitPane);
  const toggleZoomPane = useTerminalStore((s) => s.toggleZoomPane);
  const diagnoseFailedCommand = useTerminalStore((s) => s.diagnoseFailedCommand);
  const showToast = useToastStore((s) => s.showToast);

  const [scrolledUp, setScrolledUp] = useState(false);
  const [hasNewOutput, setHasNewOutput] = useState(false);
  const [contextMenu, setContextMenu] = useState<TerminalContextMenuState | null>(null);
  const [visibleMarkers, setVisibleMarkers] = useState<VisibleCommandMarker[]>([]);
  const [cellHeightPx, setCellHeightPx] = useState(() =>
    Math.max(12, Math.round(terminalFontSize * terminalLineHeight)),
  );
  const [failedBlock, setFailedBlock] = useState<FailedCommandState | null>(null);
  const [hasCompletedBlock, setHasCompletedBlock] = useState(false);
  const [spawnPolarity, setSpawnPolarity] = useState<'dark' | 'light'>(
    () => useSkinStore.getState().committedSkin.meta.mode,
  );
  const [colorSchemeSubscribed, setColorSchemeSubscribed] = useState(false);
  const [themeMismatchDismissed, setThemeMismatchDismissed] = useState(false);
  const [sshReconnectSecs, setSshReconnectSecs] = useState<number | null>(null);
  const [sshReconnectCancelled, setSshReconnectCancelled] = useState(false);
  const prevClearNonceRef = useRef(clearNonce);

  useEffect(() => {
    const host = containerRef.current;
    if (!host) return;

    let disposed = false;
    let activePtyId: string | null = null;
    let resizeTimer: ReturnType<typeof setTimeout> | null = null;
    const bindSessionTimers: Array<ReturnType<typeof setTimeout>> = [];
    let inputBindTimers: Array<ReturnType<typeof setTimeout>> = [];
    let resolvedBindCwd = initialCwdRef.current || projectRoot;
    const cliKind = resolveSessionCliKind(launchSpec.presetId, launchSpec.command);
    let lastAutoCopied = '';

    const tryBindLatestSession = () => {
      if (disposed || !cliKind) return;
      const bindCwd = useTerminalStore.getState().panes[paneId]?.liveCwd || resolvedBindCwd;
      void historyAiSessionBindLatest(cliKind, bindCwd).then(
        (found) => {
          if (disposed || !found) return;
          const store = useTerminalStore.getState();
          const currentPane = store.panes[paneId];
          if (!currentPane) return;
          if (!currentPane.aiSessionId) {
            const claimedElsewhere = Object.values(store.panes).some(
              (p) => p.id !== paneId && p.ptyId && p.aiSessionId === found.sessionId,
            );
            if (!claimedElsewhere) {
              store.setPaneAiSessionId(paneId, found.sessionId, found.title);
            }
          } else if (
            currentPane.aiSessionId === found.sessionId &&
            found.title.trim() &&
            found.title.trim() !== currentPane.title
          ) {
            store.setPaneAiSessionId(paneId, found.sessionId, found.title);
          }
        },
        () => {},
      );
    };

    const scheduleBindSession = (delays: readonly number[], fromInput = false) => {
      if (!cliKind) return;
      if (fromInput) {
        for (const timer of inputBindTimers) clearTimeout(timer);
        inputBindTimers = [];
      }
      for (const delayMs of delays) {
        const timer = setTimeout(tryBindLatestSession, delayMs);
        if (fromInput) {
          inputBindTimers.push(timer);
        } else {
          bindSessionTimers.push(timer);
        }
      }
    };

    const initialState = useSkinStore.getState();
    const initialSkin = initialState.activeSkin;
    const spawnSkin = initialState.committedSkin;
    setScrolledUp(false);
    setHasNewOutput(false);
    setContextMenu(null);
    setVisibleMarkers([]);
    setFailedBlock(null);
    setHasCompletedBlock(false);
    setCellHeightPx(
      Math.max(12, Math.round(initialState.terminalFontSize * initialState.terminalLineHeight)),
    );
    lastPromptJumpLineRef.current = null;
    setSpawnPolarity(spawnSkin.meta.mode);
    setColorSchemeSubscribed(false);
    setThemeMismatchDismissed(false);
    const isMac = isMacPlatform();
    let hoveredLink: HoveredLinkState | null = null;
    let interceptedTuiLink: ResolvedTerminalLinkTarget | null = null;
    let handledInstallCompletion = false;
    const hoverPopup = createTerminalHoverPopup(host);

    const getLinkContext = (): TerminalLinkContext => ({
      projectRoot,
      liveCwd: useTerminalStore.getState().panes[paneId]?.liveCwd ?? null,
      localHostname: useTerminalStore.getState().envSummary?.hostname ?? null,
    });

    const activateResolvedLink = (target: ResolvedTerminalLinkTarget) => {
      if (target.kind === 'url') {
        void openExternalUrl(target.target);
        return;
      }
      if (target.kind === 'file') {
        if (!useWorkspaceStore.getState().projectRoot) return;
        void usePeekStore.getState().openFile(target.relPath, {
          mode: 'code',
          line: target.line ?? null,
        });
        return;
      }
      showGlobalToast(translate()('terminal.linkOutsideProject', { path: target.absPath }), 'info');
    };

    const linkRoutingOpts = {
      isMac,
      hoverHint: translate()('terminal.linkHoverHint', { mod: isMac ? 'Cmd' : 'Ctrl' }),
      getContext: getLinkContext,
      hoverPopup,
      onActivateResolved: activateResolvedLink,
      onHoverChange: (next: HoveredLinkState | null) => {
        hoveredLink = next;
      },
    };

    const term = new Terminal({
      allowProposedApi: true,
      scrollback: initialState.terminalScrollback,
      cursorBlink: initialState.terminalCursorBlink,
      cursorStyle: initialState.terminalCursorStyle,
      allowTransparency: false,
      drawBoldTextInBrightColors: false,
      linkHandler: createOsc8LinkHandler(linkRoutingOpts),
      windowOptions: {
        getWinSizePixels: true,
        getCellSizePixels: true,
        getWinSizeChars: true,
      },
      fontSize: initialState.terminalFontSize,
      lineHeight: initialState.terminalLineHeight,
      minimumContrastRatio: TERMINAL_MIN_CONTRAST_RATIO,
      fontFamily: initialState.monoFont?.trim() || initialSkin.typography.monoFontFallback,
      theme: buildXtermTheme(initialSkin),
    });
    const fitAddon = new FitAddon();
    const searchAddon = new SearchAddon();
    const blockTracker = new CommandBlockTracker(term);
    term.loadAddon(fitAddon);
    term.loadAddon(searchAddon);
    term.open(host);
    didInitOptionsRef.current = false;
    prevTabVisibleRef.current = isTabVisibleRef.current;
    if (host.clientWidth > 0 && host.clientHeight > 0) {
      fitAddon.fit();
    }
    if (isTabVisibleRef.current) {
      attachPaneWebglAddon(paneId, term, webglRef);
    }

    termRef.current = term;
    fitRef.current = fitAddon;
    searchAddonRef.current = searchAddon;
    blockTrackerRef.current = blockTracker;
    const unregisterTailReader = registerPaneTailReader(paneId, (maxLines) =>
      extractXtermBufferTail(term, maxLines),
    );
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
      lastPromptJumpLineRef.current = null;
      useTerminalStore.getState().markPaneUserInput(paneId);
      if (
        cliKind !== null &&
        (input.includes('\r') || input.includes('\n')) &&
        !useTerminalStore.getState().panes[paneId]?.aiSessionId
      ) {
        scheduleBindSession([3_000, 10_000], true);
      }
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
        showGlobalToast(formatAppError(appErr, translate()), 'error');
      });
    };
    writeUserInputRef.current = writeUserInput;
    const writeProtocolReply = (reply: string) => {
      if (!isLivePty() || !activePtyId) return;
      const targetPtyId = activePtyId;
      void ptyWrite(targetPtyId, encoder.encode(reply)).catch((err: unknown) => {
        if (disposed) return;
        const appErr = normalizeIpcError(err);
        if (appErr.code === 'PTY_NOT_FOUND') {
          if (activePtyId === targetPtyId) activePtyId = null;
          useTerminalStore.getState().clearPanePty(paneId, targetPtyId);
        }
      });
    };
    const imeGuard = attachImeInputGuard(term, (input) => writeUserInput(input));

    const protocolController = registerTerminalProtocolHandlers({
      terminal: term,
      appVersion: AITER_APP_VERSION,
      getColors: () => {
        const skin = useSkinStore.getState().committedSkin;
        return {
          mode: skin.meta.mode,
          foreground: skin.terminal.foreground,
          background: skin.terminal.background,
          cursor: skin.terminal.cursor,
        };
      },
      onWriteReply: writeProtocolReply,
      onColorSchemeModeChange: (enabled) => {
        if (!disposed) setColorSchemeSubscribed(enabled);
      },
    });
    protocolControllerRef.current = protocolController;
    const frameGate = new Dec2026FrameGate((chunk) => term.write(chunk));

    const syncMarkers = () => {
      if (disposed) return;
      const screenHeight =
        term.element?.querySelector('.xterm-screen')?.getBoundingClientRect().height ?? 0;
      if (screenHeight > 0 && term.rows > 0) {
        setCellHeightPx(screenHeight / term.rows);
      }
      setVisibleMarkers(blockTracker.getVisibleMarkers(term.buffer.active.viewportY, term.rows));
    };
    syncMarkersRef.current = syncMarkers;

    const osc7Disp = term.parser.registerOscHandler(7, (payload) => {
      const localHostname = useTerminalStore.getState().envSummary?.hostname ?? null;
      const cwd = parseOsc7Payload(payload, localHostname);
      if (cwd) useTerminalStore.getState().setPaneLiveCwd(paneId, cwd);
      return true;
    });

    const osc133Disp = term.parser.registerOscHandler(133, (payload) => {
      const completed = blockTracker.handleOsc133(payload);
      syncMarkers();
      if (completed) {
        lastPromptJumpLineRef.current = null;
        setHasCompletedBlock(true);
        if (completed.command.trim().length > 0) {
          const cmdCwd = useTerminalStore.getState().panes[paneId]?.liveCwd ?? projectRoot;
          void historyCommandRecord(
            useWorkspaceStore.getState().projectRoot,
            cmdCwd,
            completed.command,
            completed.exitCode,
            completed.durationMs,
          ).catch(() => {});
        }
        if (completed.exitCode === 0) {
          setFailedBlock(null);
          const installTarget = launchSpec.installTarget;
          if (installTarget && !handledInstallCompletion) {
            handledInstallCompletion = true;
            void usePresetStore
              .getState()
              .rescanPresets()
              .then(() => {
                if (disposed) return;
                const updated = usePresetStore.getState().detectMap[installTarget.presetId];
                if (!updated?.installed) return;
                if (
                  updated.status === 'foundOutsidePath' &&
                  installTarget.autoRegisterPath &&
                  updated.missingPathDir
                ) {
                  usePresetStore.getState().openPathRegisterModal(updated.missingPathDir);
                } else {
                  showGlobalToast(
                    translate()('installModal.installedReadyToast', {
                      name: installTarget.presetName,
                    }),
                    'info',
                  );
                }
              });
          }
        } else if (completed.exitCode !== null && completed.exitCode !== 130) {
          const blockData = blockTracker.extractBlockOutput(completed.id);
          const cwd = useTerminalStore.getState().panes[paneId]?.liveCwd ?? projectRoot;
          setFailedBlock({
            id: completed.id,
            command: completed.command,
            exitCode: completed.exitCode,
            output: blockData?.output ?? '',
            cwd,
          });
        }
      }
      return true;
    });

    const osc52Disp = term.parser.registerOscHandler(52, (payload) => {
      const decoded = parseOsc52ClipboardPayload(payload);
      if (decoded === null) return true;
      void clipboardWriteText(decoded).then(
        () => showGlobalToast(translate()('toast.osc52Copied', { chars: decoded.length }), 'info'),
        () => showGlobalToast(translate()('toast.clipboardFailed'), 'error'),
      );
      return true;
    });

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
            showGlobalToast(translate()('toast.copiedSelection', { chars: text.length }), 'info'),
          () => showGlobalToast(translate()('toast.clipboardFailed'), 'error'),
        );
      }
      return false;
    });

    const dataDisp = term.onData((input) => {
      if (isTerminalProtocolReply(input)) {
        writeProtocolReply(input);
        return;
      }
      imeGuard.onTerminalData(input);
      writeUserInput(input);
    });

    const syncScrollLock = () => {
      if (!programmaticScrollRef.current) {
        lastPromptJumpLineRef.current = null;
      }
      programmaticScrollRef.current = false;
      const locked = term.buffer.active.viewportY < term.buffer.active.baseY;
      setScrolledUp(locked);
      if (!locked) setHasNewOutput(false);
      syncMarkers();
    };
    const scrollDisp = term.onScroll(syncScrollLock);
    const writeParsedDisp = term.onWriteParsed(() => {
      const locked = term.buffer.active.viewportY < term.buffer.active.baseY;
      if (locked) setHasNewOutput(true);
      syncScrollLock();
    });

    const onMouseUp = () => {
      if (disposed || !useSkinStore.getState().copyOnSelect || !term.hasSelection()) return;
      const text = trimSelectionTrailingSpaces(term.getSelection());
      if (!text || text === lastAutoCopied) return;
      lastAutoCopied = text;
      void clipboardWriteText(text).then(
        () => showGlobalToast(translate()('toast.copiedSelection', { chars: text.length }), 'info'),
        () => {},
      );
    };
    host.addEventListener('mouseup', onMouseUp);

    const onMouseDownCapture = (evt: MouseEvent) => {
      if (shouldInterceptTuiLinkClick(term.modes.mouseTrackingMode, evt, isMac) && hoveredLink) {
        interceptedTuiLink = hoveredLink.resolved;
        evt.preventDefault();
        evt.stopPropagation();
      }
    };
    const onMouseUpCapture = (evt: MouseEvent) => {
      if (!interceptedTuiLink) return;
      const target = interceptedTuiLink;
      interceptedTuiLink = null;
      evt.preventDefault();
      evt.stopPropagation();
      activateResolvedLink(target);
    };
    const onMouseLeave = () => {
      interceptedTuiLink = null;
      hoveredLink = null;
      hoverPopup.hide();
    };
    host.addEventListener('mousedown', onMouseDownCapture, true);
    host.addEventListener('mouseup', onMouseUpCapture, true);
    host.addEventListener('mouseleave', onMouseLeave);

    const linkDisp = attachTerminalLinkProvider(term, linkRoutingOpts);

    const onPasteCapture = (evt: ClipboardEvent) => {
      handleTerminalImagePaste(
        evt,
        projectRoot,
        () => activePtyId,
        launchSpec,
        (fileName) => showGlobalToast(translate()('toast.imagePasted', { name: fileName }), 'info'),
        (err) => showGlobalToast(formatAppError(normalizeIpcError(err), translate()), 'error'),
      );
    };
    host.addEventListener('paste', onPasteCapture, true);

    let lastCols = Math.max(10, term.cols || 80);
    let lastRows = Math.max(4, term.rows || 24);
    const spawnEnv: Record<string, string> = {
      COLORFGBG: resolveColorFgBg(spawnSkin.meta.mode),
      ...(launchSpec.env ?? {}),
    };

    const fitAndResize = () => {
      if (disposed || host.clientWidth <= 0 || host.clientHeight <= 0) return;
      fitAddon.fit();
      syncMarkers();
      if (isLivePty() && activePtyId && (term.cols !== lastCols || term.rows !== lastRows)) {
        lastCols = term.cols;
        lastRows = term.rows;
        void ptyResize(activePtyId, lastCols, lastRows).catch(() => {});
      }
    };
    fitAndResizeRef.current = fitAndResize;

    const spawnSession = (isReconnect = false) => {
      if (disposed) return;
      if (isReconnect) {
        if (activePtyId) {
          void ptyKill(activePtyId);
          activePtyId = null;
        }
        term.write('\r\n\x1b[2m─── Reconnecting SSH session… ───\x1b[0m\r\n');
        if (launchSpec.sshHostId) {
          void sshTunnelReconnectHost(launchSpec.sshHostId).catch(() => {});
        }
      }
      void ptySpawn(
        {
          windowLabel,
          cwd: initialCwdRef.current || projectRoot,
          presetId: launchSpec.presetId,
          command: launchSpec.command,
          args: launchSpec.args.length > 0 ? launchSpec.args : null,
          env: spawnEnv,
          triggers: launchSpec.triggers.length > 0 ? launchSpec.triggers : null,
          sshHostId: launchSpec.sshHostId ?? null,
          sshRemoteDir: launchSpec.sshRemoteDir ?? null,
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
          useTerminalStore
            .getState()
            .setPanePty(paneId, resp.ptyId, resp.resolvedTitle, resp.resolvedCwd);
          if (cliKind) {
            resolvedBindCwd = resp.resolvedCwd || initialCwdRef.current || projectRoot;
            scheduleBindSession([4_000, 14_000, 32_000]);
          }
        },
        (err: unknown) => {
          if (!disposed) {
            if (launchSpec.autoResumed) {
              useTerminalStore.getState().fallbackPaneToResumeSkeleton(paneId, 'resume-failed');
            }
            showGlobalToast(formatAppError(normalizeIpcError(err), translate()), 'error');
          }
        },
      );
    };
    spawnPtyRef.current = () => spawnSession(true);
    spawnSession(false);

    const observer = new ResizeObserver(() => {
      if (resizeTimer !== null) clearTimeout(resizeTimer);
      resizeTimer = setTimeout(fitAndResize, 60);
    });
    observer.observe(host);

    return () => {
      disposed = true;
      spawnPtyRef.current = null;
      if (resizeTimer !== null) clearTimeout(resizeTimer);
      for (const timer of bindSessionTimers) clearTimeout(timer);
      for (const timer of inputBindTimers) clearTimeout(timer);
      host.removeEventListener('paste', onPasteCapture, true);
      host.removeEventListener('mousedown', onMouseDownCapture, true);
      host.removeEventListener('mouseup', onMouseUpCapture, true);
      host.removeEventListener('mouseleave', onMouseLeave);
      host.removeEventListener('mouseup', onMouseUp);
      observer.disconnect();
      scrollDisp.dispose();
      writeParsedDisp.dispose();
      linkDisp.dispose();
      hoverPopup.dispose();
      imeGuard.dispose();
      dataDisp.dispose();
      osc7Disp.dispose();
      osc133Disp.dispose();
      osc52Disp.dispose();
      protocolControllerRef.current = null;
      protocolController.dispose();
      frameGate.dispose();
      blockTracker.dispose();
      searchAddon.dispose();
      if (activePtyId) {
        useTerminalStore.getState().clearPanePty(paneId, activePtyId);
        void ptyKill(activePtyId);
      }
      releaseWebgl(paneId);
      webglRef.current = null;
      fitRef.current = null;
      searchAddonRef.current = null;
      blockTrackerRef.current = null;
      unregisterTailReader();
      fitAndResizeRef.current = null;
      writeUserInputRef.current = null;
      syncMarkersRef.current = null;
      termRef.current = null;
      term.dispose();
    };
  }, [paneId, projectRoot, windowLabel, launchSpec]);

  useEffect(() => {
    const term = termRef.current;
    if (!term) return;
    if (prevTabVisibleRef.current === isTabVisible) return;
    prevTabVisibleRef.current = isTabVisible;
    if (!isTabVisible) {
      releaseWebgl(paneId);
      webglRef.current = null;
      return;
    }
    fitAndResizeRef.current?.();
    attachPaneWebglAddon(paneId, term, webglRef);
    term.refresh(0, Math.max(0, term.rows - 1));
  }, [paneId, isTabVisible]);

  useEffect(() => {
    if (!isTabVisible || !isFocused) return;
    touchWebgl(paneId);
    if (!searchOpen) {
      termRef.current?.focus();
    }
  }, [paneId, isTabVisible, isFocused, searchOpen]);

  useEffect(() => {
    if (!isTabVisible || !isFocused) return;
    const copyLastCommandOutput = () => {
      const extracted = blockTrackerRef.current?.extractBlockOutput();
      const text = extracted?.output.trim() ?? '';
      if (!text) {
        showToast(translate()('toast.noCommandOutput'), 'info');
        return;
      }
      void clipboardWriteText(text).then(
        () => showToast(translate()('toast.lastOutputCopied', { chars: text.length }), 'info'),
        () => showToast(translate()('toast.clipboardFailed'), 'error'),
      );
    };
    const jumpPrompt = (direction: -1 | 1) => {
      const term = termRef.current;
      const tracker = blockTrackerRef.current;
      if (!term || !tracker) return;
      const active = term.buffer.active;
      const result = resolveNextPromptJump(
        tracker,
        {
          viewportY: active.viewportY,
          baseY: active.baseY,
          cursorY: active.cursorY,
          lastJumpLine: lastPromptJumpLineRef.current,
        },
        direction,
      );
      lastPromptJumpLineRef.current = result.nextLastJumpLine;
      if (result.targetLine !== null) {
        programmaticScrollRef.current = true;
        term.scrollToLine(result.targetLine);
        programmaticScrollRef.current = false;
      } else if (result.scrollToBottom) {
        programmaticScrollRef.current = true;
        term.scrollToBottom();
        programmaticScrollRef.current = false;
      }
    };
    const onFocusTerminal = () => termRef.current?.focus();
    const onPrevCmd = () => jumpPrompt(-1);
    const onNextCmd = () => jumpPrompt(1);
    window.addEventListener('aiter:focus-terminal', onFocusTerminal);
    window.addEventListener('aiter:terminal-prev-command', onPrevCmd);
    window.addEventListener('aiter:terminal-next-command', onNextCmd);
    window.addEventListener('aiter:terminal-copy-last-output', copyLastCommandOutput);
    return () => {
      window.removeEventListener('aiter:focus-terminal', onFocusTerminal);
      window.removeEventListener('aiter:terminal-prev-command', onPrevCmd);
      window.removeEventListener('aiter:terminal-next-command', onNextCmd);
      window.removeEventListener('aiter:terminal-copy-last-output', copyLastCommandOutput);
    };
  }, [isTabVisible, isFocused, showToast]);

  useEffect(() => {
    if (!didInitOptionsRef.current) {
      didInitOptionsRef.current = true;
      return;
    }
    const term = termRef.current;
    if (!term) return;
    term.options.theme = buildXtermTheme(activeSkin);
    term.options.minimumContrastRatio = TERMINAL_MIN_CONTRAST_RATIO;
    term.options.fontFamily = monoFont?.trim() || activeSkin.typography.monoFontFallback;
    term.options.fontSize = terminalFontSize;
    term.options.lineHeight = terminalLineHeight;
    term.options.scrollback = terminalScrollback;
    term.options.cursorStyle = terminalCursorStyle;
    term.options.cursorBlink = terminalCursorBlink;
    webglRef.current?.clearTextureAtlas();
    fitAndResizeRef.current?.();
    term.refresh(0, Math.max(0, term.rows - 1));
  }, [
    activeSkin,
    monoFont,
    terminalFontSize,
    terminalLineHeight,
    terminalScrollback,
    terminalCursorStyle,
    terminalCursorBlink,
  ]);

  useEffect(() => {
    const pushed =
      protocolControllerRef.current?.pushColorSchemeIfSubscribed(committedSkin.meta.mode) ?? false;
    if (pushed || committedSkin.meta.mode === spawnPolarity) {
      setThemeMismatchDismissed(false);
    }
  }, [committedSkin.meta.mode, spawnPolarity]);

  useEffect(() => {
    if (clearNonce === prevClearNonceRef.current) return;
    prevClearNonceRef.current = clearNonce;
    const term = termRef.current;
    if (!term) return;
    term.clear();
    blockTrackerRef.current?.clear();
    lastPromptJumpLineRef.current = null;
    setVisibleMarkers([]);
    setFailedBlock(null);
    setHasCompletedBlock(false);
    setScrolledUp(false);
    setHasNewOutput(false);
    showGlobalToast(translate()('terminal.clearedNotice'), 'info');
  }, [clearNonce]);

  const isSshPane = launchSpec.remoteKind === 'ssh';

  useEffect(() => {
    if (!isSshPane || !exitInfo) {
      setSshReconnectSecs(null);
      setSshReconnectCancelled(false);
      return;
    }
    const unexpectedExit = exitInfo.exitCode !== 0 || exitInfo.signal !== null;
    if (!unexpectedExit || sshReconnectCancelled) {
      setSshReconnectSecs(null);
      return;
    }
    let remaining = 3;
    setSshReconnectSecs(remaining);
    const interval = setInterval(() => {
      remaining -= 1;
      if (remaining <= 0) {
        clearInterval(interval);
        setSshReconnectSecs(null);
        spawnPtyRef.current?.();
      } else {
        setSshReconnectSecs(remaining);
      }
    }, 1000);
    return () => clearInterval(interval);
  }, [isSshPane, exitInfo, sshReconnectCancelled]);

  const copyCommandOutput = (text: string, emptyFallback = true) => {
    const trimmed = text.trimEnd();
    if (!trimmed) {
      if (emptyFallback) showToast(t('toast.noCommandOutput'), 'info');
      return;
    }
    void clipboardWriteText(trimmed).then(
      () => showToast(t('toast.lastOutputCopied', { chars: trimmed.length }), 'info'),
      () => showToast(t('toast.clipboardFailed'), 'error'),
    );
  };

  const handleExportBuffer = async () => {
    const term = termRef.current;
    if (!term) return;
    const text = extractFullBufferText(
      term as unknown as Parameters<typeof extractFullBufferText>[0],
    );
    const defaultName = `${projectRoot.replace(/\/+$/, '')}/aiter-terminal.log`;
    const savePath = await pickExportTextPath(defaultName, t('terminal.exportTitle'));
    if (!savePath) return;
    try {
      await ptyExportText(savePath, text);
      showToast(t('toast.exportedText', { path: savePath }), 'info');
    } catch (err) {
      showToast(formatAppError(normalizeIpcError(err), t), 'error');
    }
  };

  const handleContextAction = (action: TerminalContextAction) => {
    const term = termRef.current;
    const termState = useTerminalStore.getState();
    switch (action) {
      case 'copy':
        if (term?.hasSelection()) {
          const selected = trimSelectionTrailingSpaces(term.getSelection());
          void clipboardWriteText(selected).then(
            () => showToast(t('toast.copiedSelection', { chars: selected.length }), 'info'),
            () => showToast(t('toast.clipboardFailed'), 'error'),
          );
        }
        break;
      case 'paste':
        void clipboardReadText()
          .then((clip) => {
            if (!clip) return;
            const payload = term?.modes.bracketedPasteMode ? wrapBracketedPaste(clip) : clip;
            writeUserInputRef.current?.(payload);
          })
          .catch(() => showToast(t('toast.clipboardFailed'), 'error'));
        break;
      case 'select-all':
        term?.selectAll();
        break;
      case 'find':
        setPaneSearchOpen(paneId, true);
        break;
      case 'copy-last-output':
        copyCommandOutput(blockTrackerRef.current?.extractBlockOutput()?.output ?? '', true);
        break;
      case 'clear':
        termState.focusPane(paneId);
        termState.clearActivePane();
        break;
      case 'export':
        void handleExportBuffer();
        break;
      case 'split-right':
        if (!isQuickTerminal) splitPane(paneId, 'horizontal');
        break;
      case 'split-down':
        if (!isQuickTerminal) splitPane(paneId, 'vertical');
        break;
      case 'toggle-zoom':
        toggleZoomPane(paneId);
        break;
      case 'resume':
        if (activePreset && canResumePreset) {
          resumePane(paneId, activePreset, usePresetStore.getState().detectMap[activePreset.id]);
        }
        break;
      case 'restart':
        restartPane(paneId);
        break;
      case 'close': {
        if (isQuickTerminal || !canClosePaneInWorkspace(termState.tabs, termState.panes, paneId))
          return;
        const busy = termState.countBusyInPane(paneId);
        if (busy === 0) {
          termState.closePaneForce(paneId);
        } else {
          useWorkspaceStore.getState().requestConfirm({
            title: t('confirm.closeTitle'),
            body: t('confirm.closePaneBody', { count: busy }),
            onConfirm: () => termState.closePaneForce(paneId),
          });
        }
        break;
      }
    }
    if (
      action !== 'find' &&
      action !== 'export' &&
      action !== 'close' &&
      action !== 'restart' &&
      action !== 'resume'
    ) {
      term?.focus();
    }
  };

  const exitMessage = exitInfo
    ? exitInfo.signal
      ? t('terminal.exitedSignal', { signal: exitInfo.signal })
      : t('terminal.exitedNotice', { code: exitInfo.exitCode ?? 0 })
    : null;
  const showThemeMismatchPill = Boolean(
    !exitInfo &&
      launchSpec.command &&
      !colorSchemeSubscribed &&
      !themeMismatchDismissed &&
      committedSkin.meta.mode !== spawnPolarity,
  );

  const scrollBottomClass =
    exitMessage && failedBlock
      ? 'bottom-24'
      : exitMessage || failedBlock
        ? 'bottom-14'
        : 'bottom-3';
  const menuStoreSnap = contextMenu ? useTerminalStore.getState() : null;
  const canCloseFromMenu = menuStoreSnap
    ? canClosePaneInWorkspace(menuStoreSnap.tabs, menuStoreSnap.panes, paneId)
    : false;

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
      onContextMenu={(e) => {
        const term = termRef.current;
        if (term && term.modes.mouseTrackingMode !== 'none' && !e.shiftKey) return;
        e.preventDefault();
        setContextMenu({ x: e.clientX, y: e.clientY });
      }}
    >
      {visibleMarkers.length > 0 ? (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute top-1.5 left-0.5 z-10 w-[5px]"
        >
          {visibleMarkers.map((marker) => (
            <span
              key={marker.id}
              style={{
                top: `${marker.rowOffset * cellHeightPx + Math.max(2, Math.floor((cellHeightPx - 6) / 2))}px`,
              }}
              className={[
                'absolute left-0 h-[6px] w-[4px] rounded-full',
                marker.exitCode === null || marker.exitCode === 0
                  ? 'bg-status-added/55'
                  : 'bg-status-deleted/90',
              ].join(' ')}
            />
          ))}
        </div>
      ) : null}

      <div ref={containerRef} className="relative h-full w-full" />
      {isSshPane && exitInfo ? (
        <div
          className={[
            'glass-surface modal-enter absolute right-3 left-3 z-20 flex flex-wrap items-center justify-between gap-2 rounded-skin-md border border-status-modified/40 px-3 py-1.5 text-[11px] text-primary',
            searchOpen ? 'top-12' : 'top-2',
          ].join(' ')}
        >
          <span className="truncate text-secondary">
            {sshReconnectSecs !== null
              ? t('terminal.sshReconnectingBar', { secs: sshReconnectSecs })
              : t('terminal.sshDisconnectedBar')}
          </span>
          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              onClick={() => {
                setSshReconnectCancelled(false);
                setSshReconnectSecs(null);
                spawnPtyRef.current?.();
              }}
              className="skin-btn-primary cursor-pointer px-2.5 py-0.5 text-[10px] font-medium"
            >
              {t('terminal.sshReconnectNow')}
            </button>
            {sshReconnectSecs !== null ? (
              <button
                type="button"
                onClick={() => {
                  setSshReconnectCancelled(true);
                  setSshReconnectSecs(null);
                }}
                className="glass-pill cursor-pointer rounded-skin-sm px-2 py-0.5 text-[10px] text-secondary hover:text-primary"
              >
                {t('terminal.sshReconnectCancel')}
              </button>
            ) : null}
          </div>
        </div>
      ) : null}
      {searchOpen ? (
        <PaneSearchBar
          term={termRef.current}
          searchAddon={searchAddonRef.current}
          focusNonce={searchFocusNonce}
          onClose={() => setPaneSearchOpen(paneId, false)}
        />
      ) : null}
      {showThemeMismatchPill ? (
        <div
          className={[
            'glass-surface modal-enter absolute right-3 z-20 flex max-w-[calc(100%-24px)] items-center gap-1.5 rounded-skin-md px-2.5 py-1 text-[11px] text-primary',
            searchOpen ? 'top-12' : 'top-2',
          ].join(' ')}
        >
          <span className="truncate text-secondary">{t('terminal.themeMismatchNotice')}</span>
          {activePreset && canResumePreset ? (
            <button
              type="button"
              onClick={() =>
                resumePane(
                  paneId,
                  activePreset,
                  usePresetStore.getState().detectMap[activePreset.id],
                )
              }
              className="skin-btn-primary shrink-0 cursor-pointer px-2 py-0.5 text-[10px] font-medium"
            >
              {t('terminal.themeMismatchResume')}
            </button>
          ) : (
            <button
              type="button"
              onClick={() => restartPane(paneId)}
              className="skin-btn-primary shrink-0 cursor-pointer px-2 py-0.5 text-[10px] font-medium"
            >
              {t('terminal.themeMismatchRestart')}
            </button>
          )}
          <button
            type="button"
            aria-label={t('common.close')}
            onClick={() => setThemeMismatchDismissed(true)}
            className="shrink-0 cursor-pointer rounded-[4px] p-0.5 text-muted hover:bg-hover hover:text-primary"
          >
            <SkinIcon name="close" size={14} packId={activeSkin.icons.packId} />
          </button>
        </div>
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
            scrollBottomClass,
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
      {failedBlock ? (
        <div
          className={[
            'glass-surface modal-enter absolute right-3 z-20 flex max-w-[calc(100%-24px)] items-center gap-1.5 rounded-skin-md px-2.5 py-1 text-[11px] text-primary',
            exitMessage ? 'bottom-14' : 'bottom-3',
          ].join(' ')}
        >
          <span className="shrink-0 rounded-[4px] bg-status-deleted/15 px-1.5 py-0.5 font-mono text-[10px] font-medium text-status-deleted tabular-nums-strict">
            {t('terminal.failedExitLabel', { code: failedBlock.exitCode })}
          </span>
          {failedBlock.command ? (
            <span className="max-w-[140px] truncate font-mono text-[10px] text-muted">
              {failedBlock.command}
            </span>
          ) : null}
          <button
            type="button"
            onClick={() => {
              copyCommandOutput(failedBlock.output, true);
              setFailedBlock(null);
            }}
            className="glass-pill cursor-pointer rounded-skin-sm px-2 py-0.5 text-[10px] font-medium text-secondary hover:text-primary"
          >
            {t('terminal.copyOutputBtn')}
          </button>
          {!isQuickTerminal ? (
            <button
              type="button"
              onClick={() => {
                diagnoseFailedCommand(
                  paneId,
                  failedBlock.command,
                  failedBlock.exitCode,
                  failedBlock.output,
                  failedBlock.cwd,
                );
                setFailedBlock(null);
              }}
              className="skin-btn-primary inline-flex cursor-pointer items-center gap-1 px-2 py-0.5 text-[10px] font-medium"
            >
              <SkinIcon name="send-to-terminal" size={14} packId={activeSkin.icons.packId} />
              <span>{t('terminal.diagnoseWithAiBtn')}</span>
            </button>
          ) : null}
          <button
            type="button"
            aria-label={t('common.close')}
            onClick={() => setFailedBlock(null)}
            className="cursor-pointer rounded-[4px] p-0.5 text-muted hover:bg-hover hover:text-primary"
          >
            <SkinIcon name="close" size={14} packId={activeSkin.icons.packId} />
          </button>
        </div>
      ) : null}
      {exitMessage && !isSshPane ? (
        <div className="glass-surface absolute right-3 bottom-3 z-20 flex items-center gap-2 rounded-skin-md px-3 py-1.5 text-[12px] text-primary">
          <span>{exitMessage}</span>
          <IconButton label={t('terminal.restartButton')} onClick={() => restartPane(paneId)}>
            <SkinIcon name="resume-session" size={14} packId={activeSkin.icons.packId} />
            <span>{t('terminal.restartButton')}</span>
          </IconButton>
        </div>
      ) : null}
      <TerminalContextMenu
        menu={contextMenu}
        hasSelection={Boolean(termRef.current?.hasSelection())}
        hasLastOutput={hasCompletedBlock}
        canZoom={canZoom}
        isZoomed={isZoomed}
        canSplit={!isQuickTerminal}
        canSplitRight={canSplitRight}
        canSplitDown={canSplitDown}
        canResume={canResumePreset}
        canClose={!isQuickTerminal && canCloseFromMenu}
        onClose={() => setContextMenu(null)}
        onAction={handleContextAction}
      />
    </div>
  );
}
