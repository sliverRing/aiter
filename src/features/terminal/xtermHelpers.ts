import type { Terminal } from '@xterm/xterm';

import type { DetectResult, PtySpawnRequest } from '@/core/contracts/generated';
import { formatAppError, translate } from '@/core/i18n';
import {
  clipboardReadText,
  clipboardSaveImage,
  normalizeIpcError,
  ptyAck,
  ptyWrite,
  sftpUploadTempImage,
} from '@/core/ipc';
import { showToast } from '@/core/toast';
import { formatImagePasteRef, toRelativeFsPath, wrapBracketedPaste } from '@/core/utils';
import type { PaneLaunchSpec } from './storeHelpers';

export {
  attachTerminalLinkProvider,
  collectWrappedLogicalLine,
  createOsc8LinkHandler,
  formatLinkHoverLabel,
  type HoveredLinkState,
  isLinkActivationModifier,
  type LinkCellLike,
  type LinkLineLike,
  mapLogicalRangeToBufferRange,
  mapStringRangeToCellRange,
  shouldInterceptTuiLinkClick,
  type TerminalLinkRoutingOptions,
  type WrappedLineSegment,
  type WrappedLogicalLine,
} from './xtermLinks';

export function reportLivePtyError(err: unknown): void {
  const appErr = normalizeIpcError(err);
  if (appErr.code !== 'PTY_NOT_FOUND') {
    showToast(formatAppError(appErr, translate()), 'error');
  }
}

export function writePtyChecked(ptyId: string, bytes: Uint8Array): void {
  void ptyWrite(ptyId, bytes).catch(reportLivePtyError);
}

const encoder = new TextEncoder();
const paneTailReaders = new Map<string, (maxLines: number) => string[]>();
const paneFocusTargets = new Map<string, () => void>();

export function shouldFocusTerminalTarget(searchOpen: boolean): boolean {
  if (searchOpen) return false;
  if (typeof document === 'undefined') return true;
  const activeEl = document.activeElement as HTMLElement | null;
  return !activeEl?.closest('[data-omni-dialogue], [data-omni-review], [data-pane-search="true"]');
}

export function blurTerminalIfFocused(term: Terminal | null): void {
  if (
    term?.textarea &&
    typeof document !== 'undefined' &&
    document.activeElement === term.textarea
  ) {
    term.blur();
  }
}

export function registerPaneFocusTarget(paneId: string, focusFn: () => void): () => void {
  paneFocusTargets.set(paneId, focusFn);
  return () => {
    if (paneFocusTargets.get(paneId) === focusFn) {
      paneFocusTargets.delete(paneId);
    }
  };
}

export function focusPaneDomSync(paneId: string): boolean {
  if (typeof document === 'undefined') return false;
  const activeEl = document.activeElement as HTMLElement | null;
  if (activeEl && activeEl !== document.body) {
    const ownerSlot = activeEl.closest?.('[data-pane-slot]');
    if (ownerSlot && ownerSlot.getAttribute('data-pane-slot') !== paneId) {
      activeEl.blur();
    }
  }
  const focusFn = paneFocusTargets.get(paneId);
  if (focusFn) {
    focusFn();
  }
  if (typeof requestAnimationFrame === 'function') {
    requestAnimationFrame(() => {
      const currentActive = document.activeElement as HTMLElement | null;
      if (currentActive?.closest?.('[role="dialog"]')) return;
      const targetSlot = document.querySelector<HTMLElement>(`[data-pane-slot="${paneId}"]`);
      if (!targetSlot || targetSlot.classList.contains('hidden')) return;
      if (currentActive && targetSlot.contains(currentActive)) return;
      paneFocusTargets.get(paneId)?.();
    });
  }
  return Boolean(focusFn);
}

export function registerPaneTailReader(
  paneId: string,
  reader: (maxLines: number) => string[],
): { invalidate(): void; dispose(): void } {
  let cached: { limit: number; lines: string[] } | null = null;
  const read = (limit: number) => {
    if (cached?.limit !== limit) cached = { limit, lines: reader(limit) };
    return cached.lines;
  };
  paneTailReaders.set(paneId, read);
  return {
    invalidate: () => {
      cached = null;
    },
    dispose: () => {
      if (paneTailReaders.get(paneId) === read) paneTailReaders.delete(paneId);
    },
  };
}

export function readPaneTailSync(paneId: string, maxLines = 200): string[] | null {
  const reader = paneTailReaders.get(paneId);
  if (!reader) return null;
  try {
    return reader(maxLines);
  } catch {
    return null;
  }
}

export function extractXtermBufferTail(term: Terminal, maxLines = 200): string[] {
  const buf = term.buffer.active;
  let lastNonEmpty = -1;
  for (let row = buf.length - 1; row >= 0; row -= 1) {
    const line = buf.getLine(row);
    if (line && line.translateToString(true).trim().length > 0) {
      lastNonEmpty = row;
      break;
    }
  }
  if (lastNonEmpty < 0) return [];
  const start = Math.max(0, lastNonEmpty - maxLines + 1);
  const out: string[] = [];
  for (let row = start; row <= lastNonEmpty; row += 1) {
    const line = buf.getLine(row);
    if (line) {
      out.push(line.translateToString(true));
    }
  }
  return out;
}

export function clipboardEventHasImage(data: DataTransfer | null | undefined): boolean {
  if (!data) return false;
  if (data.items) {
    for (let i = 0; i < data.items.length; i += 1) {
      const item = data.items[i];
      if (item?.kind === 'file' && item.type.startsWith('image/')) {
        return true;
      }
    }
  }
  if (data.files) {
    for (let i = 0; i < data.files.length; i += 1) {
      if (data.files[i]?.type.startsWith('image/')) {
        return true;
      }
    }
  }
  return false;
}

const IMAGE_REF_TEXT_RE = /\.(?:png|jpe?g|gif|webp|bmp|svg|ico|tiff?|avif|heic)(?:[?#][^\s]*)?$/i;

export function isLikelyImageReferenceText(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return true;
  if (/[\r\n\t]/.test(trimmed)) return false;
  return IMAGE_REF_TEXT_RE.test(trimmed);
}

export function handleTerminalImagePaste(
  event: ClipboardEvent,
  projectRoot: string,
  getPtyId: () => string | null,
  launchSpec: PaneLaunchSpec,
  onPasted: (fileName: string) => void,
  onError: (err: unknown) => void,
  onFallbackText?: (text: string) => void,
  consumeClearPrefix?: () => string | null,
): void {
  const hasImage = clipboardEventHasImage(event.clipboardData);
  const plain = event.clipboardData?.getData('text/plain') ?? '';
  if (plain.length > 0 && (!hasImage || !isLikelyImageReferenceText(plain))) return;

  const ptyId = getPtyId();
  if (!ptyId) return;

  event.preventDefault();
  void clipboardSaveImage(projectRoot)
    .then(async (saved) => {
      if (!saved) {
        if (plain.length > 0) onFallbackText?.(plain);
        return;
      }
      const targetPath = launchSpec.sshHostId
        ? await sftpUploadTempImage(launchSpec.sshHostId, saved.absPath)
        : saved.absPath;
      const livePty = getPtyId();
      if (!livePty) return;
      const refText = formatImagePasteRef(
        launchSpec.imagePasteMode,
        launchSpec.fileRefTemplate,
        targetPath,
      );
      const prefix = consumeClearPrefix?.() ?? '';
      void ptyWrite(livePty, encoder.encode(prefix + refText));
      onPasted(saved.fileName);
    })
    .catch((err: unknown) => onError(err));
}

export function normalizeTerminalPastePayload(text: string, bracketedPasteMode: boolean): string {
  return bracketedPasteMode ? wrapBracketedPaste(text) : text.replace(/\r\n|\n/g, '\r');
}

export function resolveDroppedTerminalPaneId(
  position?: { x: number; y: number } | null,
): string | null {
  if (!position || typeof document === 'undefined') return null;
  const dpr =
    typeof window !== 'undefined' && window.devicePixelRatio > 0 ? window.devicePixelRatio : 1;
  const candidates: Array<[number, number]> =
    dpr !== 1
      ? [
          [position.x / dpr, position.y / dpr],
          [position.x, position.y],
        ]
      : [[position.x, position.y]];
  for (const [x, y] of candidates) {
    const hit = document.elementFromPoint(x, y)?.closest<HTMLElement>('[data-pane-id]')
      ?.dataset.paneId;
    if (hit) return hit;
  }
  return null;
}

export function tryInjectDroppedFiles(
  paths: readonly string[],
  projectRoot: string | null,
  term: {
    panes: Record<string, { mode: string; ptyId: string | null }>;
    injectPathToPane: (paneId: string, rel: string, abs: string) => boolean;
    injectPathToActivePane: (rel: string, abs: string) => boolean;
  },
  position?: { x: number; y: number } | null,
  fallbackActive = false,
): boolean {
  const relFor = (p: string) => (projectRoot ? toRelativeFsPath(p, projectRoot) : null) ?? p;
  if (!fallbackActive) {
    const hitPaneId = resolveDroppedTerminalPaneId(position);
    const hitPane = hitPaneId ? term.panes[hitPaneId] : undefined;
    if (!hitPaneId || hitPane?.mode !== 'terminal' || !hitPane.ptyId) return false;
    return paths.every((p) => term.injectPathToPane(hitPaneId, relFor(p), p));
  }
  return paths.every((p) => term.injectPathToActivePane(relFor(p), p));
}

export async function pasteClipboardIntoTerminal(opts: {
  projectRoot: string;
  term: Terminal | null;
  getPtyId: () => string | null;
  launchSpec: PaneLaunchSpec;
  writeText: (payload: string) => void;
  consumeClearPrefix?: (() => string | null) | undefined;
  onImagePasted: (fileName: string) => void;
  onError: (err: unknown) => void;
}): Promise<void> {
  try {
    const clip = await clipboardReadText().catch(() => '');
    if (clip && !isLikelyImageReferenceText(clip)) {
      const payload = normalizeTerminalPastePayload(
        clip,
        Boolean(opts.term?.modes.bracketedPasteMode),
      );
      opts.writeText(payload);
      return;
    }
    const saved = await clipboardSaveImage(opts.projectRoot);
    if (saved) {
      const targetPath = opts.launchSpec.sshHostId
        ? await sftpUploadTempImage(opts.launchSpec.sshHostId, saved.absPath)
        : saved.absPath;
      const livePty = opts.getPtyId();
      if (!livePty) return;
      const refText = formatImagePasteRef(
        opts.launchSpec.imagePasteMode,
        opts.launchSpec.fileRefTemplate,
        targetPath,
      );
      const prefix = opts.consumeClearPrefix?.() ?? '';
      void ptyWrite(livePty, encoder.encode(prefix + refText));
      opts.onImagePasted(saved.fileName);
      return;
    }
    if (clip) {
      const payload = normalizeTerminalPastePayload(
        clip,
        Boolean(opts.term?.modes.bracketedPasteMode),
      );
      opts.writeText(payload);
    }
  } catch (err) {
    opts.onError(err);
  }
}

const NON_ERROR_EXIT_1_COMMANDS = new Set([
  'grep',
  'egrep',
  'fgrep',
  'rg',
  'ag',
  'ack',
  'diff',
  'cmp',
  'test',
  '[',
  'which',
  'where',
  'whereis',
  'pgrep',
  'lsof',
  'findstr',
]);
const SHELL_WRAPPERS = new Set(['sudo', 'env', 'command', 'time', 'nohup']);
const SUPPRESSED_SIGNAL_EXITS = new Set([130, 141, 143]);

export function shouldSuppressFailedExitBanner(command: string, exitCode: number | null): boolean {
  if (exitCode === null || exitCode === 0 || SUPPRESSED_SIGNAL_EXITS.has(exitCode)) {
    return true;
  }
  if (exitCode !== 1) return false;
  const lastSegment =
    command
      .split('|')
      .map((s) => s.trim())
      .filter((s) => s.length > 0)
      .at(-1) ?? '';
  if (!lastSegment) return false;

  const tokens = lastSegment.split(/\s+/);
  let idx = 0;
  while (idx < tokens.length) {
    const tok = tokens[idx] ?? '';
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(tok) || SHELL_WRAPPERS.has(tok)) {
      idx += 1;
      continue;
    }
    break;
  }
  const rawBin = tokens[idx];
  if (!rawBin) return false;
  const baseBin = rawBin
    .replace(/^.*[/\\]/, '')
    .replace(/\.exe$/i, '')
    .toLowerCase();
  if (NON_ERROR_EXIT_1_COMMANDS.has(baseBin)) return true;
  if (baseBin === 'git') {
    for (let i = idx + 1; i < tokens.length; i += 1) {
      const arg = tokens[i] ?? '';
      if (arg === '-C' || arg === '-c' || arg === '--git-dir' || arg === '--work-tree') {
        i += 1;
        continue;
      }
      if (arg.startsWith('-')) continue;
      return arg === 'diff' || arg === 'status' || arg === 'grep';
    }
  }
  return false;
}

export function writePreservingScrollback(
  term: Terminal,
  chunk: Uint8Array | string,
  onWritten?: () => void,
): void {
  const buf = term.buffer.active;
  const wasLocked = buf.type !== 'alternate' && buf.viewportY < buf.baseY;
  // Distance-from-bottom survives scrollback eviction; absolute viewportY drifts
  // once the ring drops rows from the top.
  const lockedOffsetFromBottom = wasLocked ? buf.baseY - buf.viewportY : 0;
  if (!wasLocked) {
    if (onWritten) {
      term.write(chunk, onWritten);
    } else {
      term.write(chunk);
    }
    return;
  }
  term.write(chunk, () => {
    const cur = term.buffer.active;
    if (cur.type !== 'alternate' && lockedOffsetFromBottom > 0) {
      const target = Math.max(0, cur.baseY - lockedOffsetFromBottom);
      if (cur.viewportY !== target) {
        term.scrollToLine(target);
      }
    }
    onWritten?.();
  });
}

const PTY_ACK_BATCH_BYTES = 64 * 1024;
const PTY_ACK_FLUSH_MS = 32;

export function createPtyBackpressureWriter(
  term: Terminal,
  getPtyId: () => string | null,
): { write: (chunk: Uint8Array | string) => void; dispose: () => void } {
  let pendingBytes = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let disposed = false;

  const flush = () => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    if (pendingBytes <= 0) return;
    const ptyId = getPtyId();
    const bytes = pendingBytes;
    pendingBytes = 0;
    if (ptyId) {
      void ptyAck(ptyId, bytes).catch(() => {});
    }
  };

  const recordAck = (bytes: number) => {
    if (disposed || bytes <= 0) return;
    pendingBytes += bytes;
    if (pendingBytes >= PTY_ACK_BATCH_BYTES) {
      flush();
    } else if (timer === null) {
      timer = setTimeout(flush, PTY_ACK_FLUSH_MS);
    }
  };

  return {
    write(chunk) {
      if (disposed) return;
      const byteLen =
        typeof chunk === 'string' ? encoder.encode(chunk).byteLength : chunk.byteLength;
      writePreservingScrollback(term, chunk, () => recordAck(byteLen));
    },
    dispose() {
      flush();
      disposed = true;
    },
  };
}

export function isMetaKeyUp(event: Pick<KeyboardEvent, 'type' | 'key' | 'keyCode'>): boolean {
  return (
    event.type === 'keyup' &&
    (event.key === 'Meta' || event.keyCode === 91 || event.keyCode === 93 || event.keyCode === 224)
  );
}

export function buildPtySpawnRequest(opts: {
  windowLabel: string;
  paneId: string;
  cwd: string | null;
  installRecipeId?: string | undefined;
  launchSpec: PaneLaunchSpec;
  cols: number;
  rows: number;
  pixelWidth: number;
  pixelHeight: number;
  colorFgBg: string;
}): PtySpawnRequest {
  return {
    windowLabel: opts.windowLabel,
    paneId: opts.paneId,
    cwd: opts.cwd,
    ...(opts.installRecipeId ? { installRecipeId: opts.installRecipeId } : {}),
    presetId: opts.launchSpec.presetId,
    command: opts.launchSpec.command,
    args: opts.launchSpec.args.length ? opts.launchSpec.args : null,
    env: { COLORFGBG: opts.colorFgBg, ...(opts.launchSpec.env ?? {}) },
    triggers: opts.launchSpec.triggers.length > 0 ? opts.launchSpec.triggers : null,
    sshHostId: opts.launchSpec.sshHostId ?? null,
    sshRemoteDir: opts.launchSpec.sshRemoteDir ?? null,
    cols: opts.cols,
    rows: opts.rows,
    pixelWidth: opts.pixelWidth,
    pixelHeight: opts.pixelHeight,
  };
}

export type InstallOutcomeToastKey =
  | 'installModal.failedToast'
  | 'installModal.installedReadyToast'
  | 'installModal.notDetectedToast';

export type InstallOutcomeAction =
  | { kind: 'register-path'; dir: string }
  | { kind: 'toast'; key: InstallOutcomeToastKey; level: 'info' | 'error' }
  | { kind: 'none' };

export function resolveInstallOutcomeAction(
  exitCode: number | null,
  result: DetectResult | undefined,
  error: string | null,
  autoRegisterPath: boolean,
): InstallOutcomeAction {
  if (exitCode !== 0) {
    return { kind: 'toast', key: 'installModal.failedToast', level: 'error' };
  }
  if (error) return { kind: 'none' };
  if (result?.status === 'foundOutsidePath' && autoRegisterPath && result.missingPathDir) {
    return { kind: 'register-path', dir: result.missingPathDir };
  }
  return {
    kind: 'toast',
    key: result?.installed ? 'installModal.installedReadyToast' : 'installModal.notDetectedToast',
    level: result?.installed ? 'info' : 'error',
  };
}

export function formatShellCdCommand(dirPath: string, shellHint?: string | null): string {
  const isWindowsPath = /^[A-Za-z]:[\\/]/.test(dirPath) || /^\\\\/.test(dirPath);
  if (isWindowsPath) {
    const hint = (shellHint ?? '').trim();
    if (/\b(?:bash|zsh|fish|sh)(?:\.exe)?\b/i.test(hint)) {
      const posixPath = dirPath.replace(/\\/g, '/');
      return `cd '${posixPath.replace(/'/g, `'\\''`)}'\r`;
    }
    const winPath = dirPath.replace(/\//g, '\\');
    if (/\bcmd(?:\.exe)?\b/i.test(hint)) {
      return `cd /d "${winPath.replace(/"/g, '')}"\r`;
    }
    return `Set-Location -LiteralPath '${winPath.replace(/'/g, "''")}'\r`;
  }
  return `cd '${dirPath.replace(/'/g, `'\\''`)}'\r`;
}
