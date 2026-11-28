import { FitAddon } from '@xterm/addon-fit';
import { SearchAddon } from '@xterm/addon-search';
import { Unicode11Addon } from '@xterm/addon-unicode11';
import { WebglAddon } from '@xterm/addon-webgl';
import { Terminal } from '@xterm/xterm';
import { useEffect, useRef, useState } from 'react';

import { AITER_APP_VERSION } from '@/core/appMeta';
import { formatAppError, translate, useI18n } from '@/core/i18n';
import {
  clipboardReadText,
  clipboardWriteText,
  historyCommandRecord,
  normalizeIpcError,
  openExternalUrl,
  pickExportTextPath,
  platformQuickTerminalPromote,
  ptyExportText,
  ptyKill,
  ptyResize,
  ptySpawn,
  ptyWrite,
  sftpBindWindowHost,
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
import { usePeekStore } from '@/features/peek';
import { usePresetStore } from '@/features/presets';
import { useWorkspaceStore } from '@/features/workspace';
import {
  buildXtermTheme,
  getAnsiPaletteColor,
  installTerminalContrastGuard,
  resolveEffectiveMinContrast,
  useSkinStore,
} from '@/skins';
import { PaneSearchBar } from './PaneSearchBar';
import {
  type TerminalContextAction,
  TerminalContextMenu,
  type TerminalContextMenuState,
} from './TerminalContextMenu';
import { type FailedCommandBannerState, XtermPaneOverlays } from './XtermPaneOverlays';
import {
  CommandBlockTracker,
  type VisibleCommandMarker,
  extractFullBufferText,
  resolveNextPromptJump,
} from './commandBlocks';
import { attachImeInputGuard } from './imeInputGuard';
import { createPromptTitleTracker, isSessionResetSlashCommand } from './promptTitleTracker';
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
  registerPaneFocusTarget,
  registerPaneTailReader,
  shouldInterceptTuiLinkClick,
} from './xtermHelpers';
import { createResizeSettleController, measureTerminalPixels } from './xtermResizeSettle';
import { createSessionBinder } from './xtermSessionBinder';

const encoder = new TextEncoder();

type FailedCommandState = FailedCommandBannerState;

export function areVisibleMarkersEqual(
  a: readonly VisibleCommandMarker[],
  b: readonly VisibleCommandMarker[],
): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    const left = a[i];
    const right = b[i];
    if (
      !left ||
      !right ||
      left.id !== right.id ||
      left.rowOffset !== right.rowOffset ||
      left.exitCode !== right.exitCode
    ) {
      return false;
    }
  }
  return true;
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
  if (isWebglBlocked(paneId)) return;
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
  paneIndex?: number | undefined;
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
  paneIndex = 1,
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
  const contrastGuardRef = useRef<ReturnType<typeof installTerminalContrastGuard> | null>(null);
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
  const paneIndexRef = useRef(paneIndex);
  paneIndexRef.current = paneIndex;
  const isQuickTerminalRef = useRef(isQuickTerminal);
  isQuickTerminalRef.current = isQuickTerminal;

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
  const macOptionIsMeta = useSkinStore((s) => s.macOptionIsMeta);
  const terminalMinContrast = useSkinStore((s) => s.terminalMinContrast);
  const customWorkspaceBg = useSkinStore(
    (s) =>
      !isQuickTerminal &&
      s.backgroundEnabled &&
      Boolean(s.backgroundPath) &&
      (s.backgroundCoverage === 'full' || s.backgroundCoverage === 'workspace'),
  );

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
    const cliKind = resolveSessionCliKind(launchSpec.presetId, launchSpec.command);
    const sessionBinder = createSessionBinder(
      paneId,
      cliKind,
      initialCwdRef.current || projectRoot,
    );
    let lastAutoCopied = '';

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

    const getLinkContext = (): TerminalLinkContext => {
      const currentPane = useTerminalStore.getState().panes[paneId];
      const ws = useWorkspaceStore.getState();
      if (currentPane?.launchSpec?.remoteKind === 'ssh') {
        const sshCwd = currentPane.liveCwd ?? currentPane.launchSpec.sshRemoteDir ?? '/';
        return {
          projectRoot: '/',
          liveCwd: sshCwd.startsWith('/') ? sshCwd : '/',
          localHostname: null,
        };
      }
      const effectiveRoot =
        currentPane?.worktreeRoot ||
        projectRoot ||
        (ws.workspaceKind === 'scratch-home'
          ? ws.homeDir
          : isQuickTerminalRef.current
            ? (currentPane?.liveCwd ?? ws.homeDir)
            : null);
      return {
        projectRoot: effectiveRoot,
        liveCwd: currentPane?.liveCwd ?? null,
        localHostname: useTerminalStore.getState().envSummary?.hostname ?? null,
      };
    };

    const activateResolvedLink = (target: ResolvedTerminalLinkTarget) => {
      if (target.kind === 'url') {
        void openExternalUrl(target.target);
        return;
      }
      const currentPane = useTerminalStore.getState().panes[paneId];
      const sshHostId =
        currentPane?.launchSpec?.remoteKind === 'ssh' ? currentPane.launchSpec.sshHostId : null;
      if (sshHostId) {
        const fullRemotePath = target.absPath.startsWith('/')
          ? target.absPath
          : `/${target.absPath}`;
        const slashIdx = fullRemotePath.lastIndexOf('/');
        const parentDir = slashIdx <= 0 ? '/' : fullRemotePath.slice(0, slashIdx);
        const fileName = fullRemotePath.slice(slashIdx + 1);
        if (!fileName) return;
        void sftpBindWindowHost(sshHostId, parentDir)
          .then((bound) =>
            usePeekStore.getState().openFile(fileName, {
              mode: 'code',
              line: target.line ?? null,
              projectRoot: bound.virtualRoot,
              sftpEnvTag: bound.envTag,
              sftpHostLabel: bound.hostName,
            }),
          )
          .catch((err: unknown) =>
            showGlobalToast(formatAppError(normalizeIpcError(err), translate()), 'error'),
          );
        return;
      }
      if (isQuickTerminalRef.current) {
        const parentDir = target.absPath.includes('/')
          ? target.absPath.slice(0, target.absPath.lastIndexOf('/')) || '/'
          : null;
        void platformQuickTerminalPromote(parentDir).catch(() => {});
        return;
      }
      if (target.kind === 'file') {
        const ws = useWorkspaceStore.getState();
        const peekRoot =
          ws.projectRoot || (ws.workspaceKind === 'scratch-home' ? ws.homeDir : null);
        if (!peekRoot) return;
        void usePeekStore.getState().openFile(target.relPath, {
          mode: 'code',
          line: target.line ?? null,
          projectRoot: peekRoot,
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

    const initialCustomWorkspaceBg =
      !isQuickTerminalRef.current &&
      initialState.backgroundEnabled &&
      Boolean(initialState.backgroundPath) &&
      (initialState.backgroundCoverage === 'full' ||
        initialState.backgroundCoverage === 'workspace');

    const term = new Terminal({
      allowProposedApi: true,
      scrollback: initialState.terminalScrollback,
      cursorBlink: initialState.terminalCursorBlink,
      cursorStyle: initialState.terminalCursorStyle,
      allowTransparency: initialCustomWorkspaceBg,
      drawBoldTextInBrightColors: false,
      macOptionIsMeta: initialState.macOptionIsMeta,
      macOptionClickForcesSelection: true,
      linkHandler: createOsc8LinkHandler(linkRoutingOpts),
      windowOptions: {
        getWinSizePixels: true,
        getCellSizePixels: true,
        getWinSizeChars: true,
      },
      fontSize: initialState.terminalFontSize,
      lineHeight: initialState.terminalLineHeight,
      minimumContrastRatio: resolveEffectiveMinContrast(
        initialSkin.meta.mode,
        initialState.terminalMinContrast,
      ),
      fontFamily: initialState.monoFont?.trim() || initialSkin.typography.monoFontFallback,
      theme: buildXtermTheme(initialSkin, initialCustomWorkspaceBg),
    });
    const fitAddon = new FitAddon();
    const searchAddon = new SearchAddon();
    const unicode11Addon = new Unicode11Addon();
    const blockTracker = new CommandBlockTracker(term);
    term.loadAddon(fitAddon);
    term.loadAddon(searchAddon);
    term.loadAddon(unicode11Addon);
    term.unicode.activeVersion = '11';
    term.open(host);
    const contrastGuard = installTerminalContrastGuard(term);
    contrastGuardRef.current = contrastGuard;
    didInitOptionsRef.current = false;
    prevTabVisibleRef.current = isTabVisibleRef.current;
    if (host.clientWidth > 0 && host.clientHeight > 0) {
      fitAddon.fit();
    }
    if (isTabVisibleRef.current && !initialCustomWorkspaceBg) {
      attachPaneWebglAddon(paneId, term, webglRef);
    }

    termRef.current = term;
    fitRef.current = fitAddon;
    searchAddonRef.current = searchAddon;
    blockTrackerRef.current = blockTracker;
    const unregisterTailReader = registerPaneTailReader(paneId, (maxLines) =>
      extractXtermBufferTail(term, maxLines),
    );
    const unregisterFocusTarget = registerPaneFocusTarget(paneId, () => {
      if (!disposed && !useTerminalStore.getState().panes[paneId]?.searchOpen) {
        term.focus();
      }
    });
    const isPaneActiveForInput = (): boolean => {
      if (isQuickTerminalRef.current) return true;
      const st = useTerminalStore.getState();
      const activeTab = st.tabs.find((item) => item.id === st.activeTabId);
      return activeTab?.focusedPaneId === paneId;
    };
    const onTextareaFocus = () => {
      if (disposed || isQuickTerminalRef.current || !isTabVisibleRef.current) return;
      const st = useTerminalStore.getState();
      const activeTab = st.tabs.find((item) => item.id === st.activeTabId);
      if (activeTab && activeTab.focusedPaneId !== paneId) {
        st.focusPane(paneId);
      }
    };
    term.textarea?.addEventListener('focus', onTextareaFocus);
    const isLivePty = (): boolean => {
      if (disposed || !activePtyId) return false;
      const pane = useTerminalStore.getState().panes[paneId];
      return Boolean(
        pane && pane.mode === 'terminal' && pane.status !== 'exited' && pane.ptyId === activePtyId,
      );
    };
    const shouldTrackPromptTitle = Boolean(
      launchSpec.presetId && launchSpec.presetId !== 'shell' && !launchSpec.remoteKind,
    );
    const promptTitleTracker = shouldTrackPromptTitle
      ? createPromptTitleTracker(
          (summary) => {
            if (!disposed) {
              sessionBinder.setPromptHint(summary);
              useTerminalStore.getState().setPanePromptTitle(paneId, summary);
            }
          },
          (submittedLine, summary) => {
            if (disposed) return;
            if (summary) {
              sessionBinder.setPromptHint(summary);
            }
            if (isSessionResetSlashCommand(submittedLine)) {
              sessionBinder.notifySessionResetCommand();
              const lowerCmd = submittedLine.trim().toLowerCase().split(/\s+/)[0] ?? '';
              if (lowerCmd === '/new' || lowerCmd === '/clear' || lowerCmd === '/reset') {
                useTerminalStore.getState().setPaneAiSessionId(paneId, null);
              }
            }
          },
        )
      : null;

    const writeUserInput = (input: string) => {
      if (!isLivePty() || !activePtyId) return;
      const targetPtyId = activePtyId;
      lastPromptJumpLineRef.current = null;
      const hasEnter = input.includes('\r') || input.includes('\n');
      useTerminalStore.getState().markPaneUserInput(paneId, hasEnter);
      if (hasEnter && promptTitleTracker) {
        const pendingHint = useTerminalStore.getState().panes[paneId]?.pendingPromptHint;
        if (pendingHint) {
          promptTitleTracker.seedPendingText(pendingHint);
        }
      }
      promptTitleTracker?.feed(input);
      if (cliKind !== null && hasEnter) {
        sessionBinder.schedule([600, 1_800, 4_500, 10_000], true);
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
    let pendingProtocolReplies: string[] = [];
    const dispatchProtocolReply = (targetPtyId: string, reply: string) => {
      void ptyWrite(targetPtyId, encoder.encode(reply)).catch((err: unknown) => {
        if (disposed) return;
        const appErr = normalizeIpcError(err);
        if (appErr.code === 'PTY_NOT_FOUND') {
          if (activePtyId === targetPtyId) activePtyId = null;
          useTerminalStore.getState().clearPanePty(paneId, targetPtyId);
        }
      });
    };
    const writeProtocolReply = (reply: string) => {
      if (disposed) return;
      if (!activePtyId) {
        if (pendingProtocolReplies.length < 32) {
          pendingProtocolReplies.push(reply);
        }
        return;
      }
      if (!isLivePty()) return;
      dispatchProtocolReply(activePtyId, reply);
    };
    const imeGuard = attachImeInputGuard(term, (input) => {
      if (isPaneActiveForInput()) {
        writeUserInput(input);
      }
    });

    const protocolController = registerTerminalProtocolHandlers({
      terminal: term,
      appVersion: AITER_APP_VERSION,
      getColors: () => {
        const skin = useSkinStore.getState().activeSkin;
        return {
          mode: skin.meta.mode,
          foreground: skin.terminal.foreground,
          background: skin.terminal.background,
          cursor: skin.terminal.cursor,
        };
      },
      getAnsiColor: (index) => getAnsiPaletteColor(useSkinStore.getState().activeSkin, index),
      onWriteReply: writeProtocolReply,
      onColorSchemeModeChange: (enabled) => {
        if (!disposed) setColorSchemeSubscribed(enabled);
      },
      allowScrollbackClear: () => useSkinStore.getState().allowScrollbackClear,
    });
    protocolControllerRef.current = protocolController;
    const frameGate = new Dec2026FrameGate((chunk) => term.write(chunk));
    const titleDisp = term.onTitleChange((nextTitle) => {
      if (!disposed) useTerminalStore.getState().setPaneOscTitle(paneId, nextTitle);
    });

    const measureCellHeight = () => {
      if (disposed) return;
      const screenHeight =
        term.element?.querySelector('.xterm-screen')?.getBoundingClientRect().height ?? 0;
      if (screenHeight > 0 && term.rows > 0) {
        const nextHeight = screenHeight / term.rows;
        setCellHeightPx((prev) => (Math.abs(prev - nextHeight) < 0.05 ? prev : nextHeight));
      }
    };

    const syncMarkers = () => {
      if (disposed) return;
      const next = blockTracker.getVisibleMarkers(term.buffer.active.viewportY, term.rows);
      setVisibleMarkers((prev) => (areVisibleMarkersEqual(prev, next) ? prev : next));
    };
    syncMarkersRef.current = () => {
      measureCellHeight();
      syncMarkers();
    };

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
      if (!isPaneActiveForInput()) {
        return false;
      }
      if (
        event.type === 'keyup' &&
        (event.key === 'Meta' ||
          event.keyCode === 91 ||
          event.keyCode === 93 ||
          event.keyCode === 224)
      ) {
        return false;
      }
      const action = resolveTerminalKeyEvent(event, {
        isMac,
        newlineSequence: launchSpec.newlineSequence,
        kittyFlags: protocolController.getKittyKeyboardFlags(),
        modifyOtherKeysLevel: protocolController.getModifyOtherKeysLevel(),
        macOptionIsMeta: useSkinStore.getState().macOptionIsMeta,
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
      if (!isPaneActiveForInput()) return;
      writeUserInput(input);
    });

    const syncScrollLock = () => {
      if (!programmaticScrollRef.current) {
        lastPromptJumpLineRef.current = null;
      }
      programmaticScrollRef.current = false;
      const locked = term.buffer.active.viewportY < term.buffer.active.baseY;
      setScrolledUp((prev) => (prev === locked ? prev : locked));
      if (!locked) setHasNewOutput((prev) => (prev ? false : prev));
      syncMarkers();
    };
    const scrollDisp = term.onScroll(syncScrollLock);
    const writeParsedDisp = term.onWriteParsed(() => {
      const locked = term.buffer.active.viewportY < term.buffer.active.baseY;
      setScrolledUp((prev) => (prev === locked ? prev : locked));
      setHasNewOutput((prev) => (locked ? (prev ? prev : true) : prev ? false : prev));
      syncMarkers();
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
      const pasteRoot = useTerminalStore.getState().panes[paneId]?.worktreeRoot || projectRoot;
      handleTerminalImagePaste(
        evt,
        pasteRoot,
        () => activePtyId,
        launchSpec,
        (fileName) => showGlobalToast(translate()('toast.imagePasted', { name: fileName }), 'info'),
        (err) => showGlobalToast(formatAppError(normalizeIpcError(err), translate()), 'error'),
      );
    };
    host.addEventListener('paste', onPasteCapture, true);

    const resizeController = createResizeSettleController({
      term,
      fitAddon,
      host,
      onFitted: () => {
        measureCellHeight();
        syncMarkers();
      },
      onCommitPtySize: (cols, rows, pixelWidth, pixelHeight) => {
        if (isLivePty() && activePtyId) {
          void ptyResize(activePtyId, cols, rows, pixelWidth, pixelHeight).catch(() => {});
        }
      },
    });
    fitAndResizeRef.current = resizeController.flushNow;

    let spawnGen = 0;
    const spawnSession = (isReconnect = false) => {
      if (disposed) return;
      const myGen = ++spawnGen;
      pendingProtocolReplies = [];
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
      const livePolarity = useSkinStore.getState().activeSkin.meta.mode;
      setSpawnPolarity(livePolarity);
      const spawnEnv: Record<string, string> = {
        COLORFGBG: resolveColorFgBg(livePolarity),
        ...(launchSpec.env ?? {}),
      };
      const { pixelWidth, pixelHeight } = measureTerminalPixels(term, host);
      const initialCols = Math.max(10, term.cols || 80);
      const initialRows = Math.max(4, term.rows || 24);
      void ptySpawn(
        {
          windowLabel,
          paneId,
          cwd: launchSpec.cwdOverride || initialCwdRef.current || projectRoot,
          presetId: launchSpec.presetId,
          command: launchSpec.command,
          args: launchSpec.args.length > 0 ? launchSpec.args : null,
          env: spawnEnv,
          triggers: launchSpec.triggers.length > 0 ? launchSpec.triggers : null,
          sshHostId: launchSpec.sshHostId ?? null,
          sshRemoteDir: launchSpec.sshRemoteDir ?? null,
          cols: initialCols,
          rows: initialRows,
          pixelWidth,
          pixelHeight,
        },
        (chunk) => frameGate.push(chunk),
      ).then(
        (resp) => {
          if (disposed || myGen !== spawnGen) {
            void ptyKill(resp.ptyId);
            return;
          }
          activePtyId = resp.ptyId;
          useTerminalStore
            .getState()
            .setPanePty(
              paneId,
              resp.ptyId,
              resp.resolvedTitle,
              resp.resolvedCwd,
              resp.assignedSessionId,
            );
          if (pendingProtocolReplies.length > 0) {
            const queued = pendingProtocolReplies.join('');
            pendingProtocolReplies = [];
            dispatchProtocolReply(resp.ptyId, queued);
          }
          if (cliKind) {
            const spawnedPane = useTerminalStore.getState().panes[paneId];
            sessionBinder.setSpawnContext({
              ptyId: resp.ptyId,
              cwd: resp.resolvedCwd || initialCwdRef.current || projectRoot,
              spawnedAtMs: spawnedPane?.ptySpawnedAtMs ?? Date.now(),
              assignedSessionId: resp.assignedSessionId,
            });
            if (launchSpec.autoResumed || spawnedPane?.aiSessionId) {
              sessionBinder.schedule([1_500, 5_000]);
            }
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
    const staggerMs =
      launchSpec.autoResumed && paneIndexRef.current > 1
        ? Math.min(450, (paneIndexRef.current - 1) * 90)
        : 0;
    const initialSpawnTimer =
      staggerMs > 0 ? setTimeout(() => spawnSession(false), staggerMs) : null;
    if (staggerMs === 0) {
      spawnSession(false);
    }

    const observer = new ResizeObserver(() => {
      resizeController.schedule();
    });
    observer.observe(host);

    return () => {
      disposed = true;
      if (initialSpawnTimer !== null) clearTimeout(initialSpawnTimer);
      spawnPtyRef.current = null;
      resizeController.dispose();
      sessionBinder.dispose();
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
      titleDisp.dispose();
      protocolControllerRef.current = null;
      protocolController.dispose();
      frameGate.dispose();
      blockTracker.dispose();
      searchAddon.dispose();
      if (activePtyId) {
        useTerminalStore.getState().clearPanePty(paneId, activePtyId);
        void ptyKill(activePtyId);
      }
      fitRef.current = null;
      searchAddonRef.current = null;
      blockTrackerRef.current = null;
      term.textarea?.removeEventListener('focus', onTextareaFocus);
      unregisterFocusTarget();
      unregisterTailReader();
      fitAndResizeRef.current = null;
      writeUserInputRef.current = null;
      syncMarkersRef.current = null;
      contrastGuardRef.current = null;
      contrastGuard.dispose();
      termRef.current = null;
      term.dispose();
      releaseWebgl(paneId);
      webglRef.current = null;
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
    if (!customWorkspaceBg) {
      attachPaneWebglAddon(paneId, term, webglRef);
    }
    term.refresh(0, Math.max(0, term.rows - 1));
  }, [customWorkspaceBg, paneId, isTabVisible]);

  useEffect(() => {
    if (!isTabVisible || !isFocused) {
      const term = termRef.current;
      if (
        term?.textarea &&
        typeof document !== 'undefined' &&
        document.activeElement === term.textarea
      ) {
        term.blur();
      }
      return;
    }
    if (!customWorkspaceBg && termRef.current) {
      attachPaneWebglAddon(paneId, termRef.current, webglRef);
    } else {
      touchWebgl(paneId);
    }
    if (!searchOpen) {
      termRef.current?.focus();
    }
  }, [customWorkspaceBg, paneId, isTabVisible, isFocused, searchOpen]);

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
    if (customWorkspaceBg && webglRef.current) {
      releaseWebgl(paneId);
      webglRef.current = null;
    } else if (!customWorkspaceBg && isTabVisibleRef.current && !webglRef.current) {
      attachPaneWebglAddon(paneId, term, webglRef);
    }
    term.options.allowTransparency = customWorkspaceBg;
    term.options.minimumContrastRatio = resolveEffectiveMinContrast(
      activeSkin.meta.mode,
      terminalMinContrast,
    );
    term.options.theme = buildXtermTheme(activeSkin, customWorkspaceBg);
    contrastGuardRef.current?.invalidate();
    term.options.macOptionIsMeta = macOptionIsMeta;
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
    customWorkspaceBg,
    monoFont,
    paneId,
    terminalFontSize,
    terminalLineHeight,
    terminalScrollback,
    terminalCursorStyle,
    terminalCursorBlink,
    macOptionIsMeta,
    terminalMinContrast,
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
        termState.focusPane(paneId);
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
      case 'rename-pane':
        if (!isQuickTerminal) {
          termState.focusPane(paneId);
          termState.setEditingPaneId(paneId);
        }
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
      action !== 'rename-pane' &&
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
      <XtermPaneOverlays
        paneId={paneId}
        packId={activeSkin.icons.packId}
        searchOpen={searchOpen}
        showThemeMismatchPill={showThemeMismatchPill}
        activePreset={activePreset}
        canResumePreset={canResumePreset}
        scrolledUp={scrolledUp}
        hasNewOutput={hasNewOutput}
        scrollBottomClass={scrollBottomClass}
        failedBlock={failedBlock}
        exitMessage={exitMessage}
        isSshPane={isSshPane}
        isQuickTerminal={isQuickTerminal}
        onResumePane={(id, preset, detect) => resumePane(id, preset, detect)}
        onRestartPane={(id) => restartPane(id)}
        onDismissThemeMismatch={() => setThemeMismatchDismissed(true)}
        onScrollToBottom={() => {
          termRef.current?.scrollToBottom();
          termRef.current?.focus();
          setScrolledUp(false);
          setHasNewOutput(false);
        }}
        onCopyFailedOutput={(out) => {
          copyCommandOutput(out, true);
          setFailedBlock(null);
        }}
        onDiagnoseFailed={(blk) => {
          diagnoseFailedCommand(paneId, blk.command, blk.exitCode, blk.output, blk.cwd);
          setFailedBlock(null);
        }}
        onDismissFailed={() => setFailedBlock(null)}
      />
      <TerminalContextMenu
        menu={contextMenu}
        hasSelection={Boolean(termRef.current?.hasSelection())}
        hasLastOutput={hasCompletedBlock}
        canZoom={canZoom}
        isZoomed={isZoomed}
        canRename={!isQuickTerminal}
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
