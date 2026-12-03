import type { Completion } from '@codemirror/autocomplete';
import type { Diagnostic } from '@codemirror/lint';
import type { Text } from '@codemirror/state';

import type { LspDetectItem, LspRpcRecvEvent, LspServerId } from '@/core/contracts/generated';
import { resolveFileMetadata } from '@/core/fileRegistry';
import {
  getCurrentWindowLabel,
  lspDetect,
  lspRpcSend,
  lspStart,
  lspStop,
  onLspRpcRecv,
} from '@/core/ipc';

export type LspUiStatus =
  | { state: 'off' }
  | { state: 'unavailable' }
  | { state: 'starting'; serverId: LspServerId }
  | { state: 'ready'; serverId: LspServerId; languageLabel: string };

export interface LspCompletionItemRaw {
  label?: string;
  detail?: string;
  kind?: number;
  insertText?: string;
  sortText?: string;
}

export interface LspPosition {
  line: number;
  character: number;
}

export interface LspRange {
  start: LspPosition;
  end: LspPosition;
}

export interface LspRawDiagnostic {
  range?: LspRange;
  severity?: number;
  message?: string;
  source?: string;
}

export function detectLspServerForPath(relPath: string): LspServerId | null {
  return resolveFileMetadata(relPath)?.lspServerId ?? null;
}

export function detectLspLanguageId(relPath: string): string {
  return resolveFileMetadata(relPath)?.lspLanguageId ?? 'plaintext';
}

function stripWindowsVerbatimPrefix(rawPath: string): string {
  const normalized = rawPath.replace(/\\/g, '/');
  if (/^\/\/\?\/unc\//i.test(normalized)) {
    return `//${normalized.slice(8)}`;
  }
  if (/^\/\/\?\//.test(normalized)) {
    return normalized.slice(4);
  }
  return normalized;
}

function trimTrailingSlashPreserveRoot(fsPath: string): string {
  const normalized = fsPath.replace(/\\/g, '/');
  if (/^[A-Za-z]:\/+$/.test(normalized)) {
    return `${normalized.slice(0, 2)}/`;
  }
  if (/^[A-Za-z]:$/.test(normalized)) {
    return `${normalized}/`;
  }
  if (normalized === '/' || normalized === '//') {
    return normalized;
  }
  return normalized.replace(/\/+$/, '') || '/';
}

function normalizeProjectPathForUri(projectRoot: string, relPath: string): string {
  const cleanRoot = stripWindowsVerbatimPrefix(projectRoot.trim());
  const normalizedRoot = cleanRoot ? trimTrailingSlashPreserveRoot(cleanRoot) : '';
  const normalizedRel = relPath.replace(/\\/g, '/').replace(/^\/+/, '');
  if (!normalizedRel) return normalizedRoot;
  if (!normalizedRoot) return normalizedRel;
  return normalizedRoot.endsWith('/')
    ? `${normalizedRoot}${normalizedRel}`
    : `${normalizedRoot}/${normalizedRel}`;
}

function decodeFileUriToPath(uri: string): string | null {
  if (!/^file:\/\//i.test(uri)) return null;
  let afterScheme = uri.slice('file://'.length);
  const cleanVerbatim = stripWindowsVerbatimPrefix(afterScheme);
  if (cleanVerbatim !== afterScheme) {
    afterScheme = cleanVerbatim;
  }
  let rawPath: string;
  if (/^localhost(?:[/?#]|$)/i.test(afterScheme)) {
    rawPath = afterScheme.slice('localhost'.length) || '/';
  } else if (afterScheme.startsWith('/') || /^[A-Za-z](?::|%3[Aa])/.test(afterScheme)) {
    rawPath = afterScheme;
  } else {
    // UNC authority such as file://server/share/file.ts
    rawPath = `//${afterScheme}`;
  }
  let decoded: string;
  try {
    decoded = decodeURIComponent(rawPath);
  } catch {
    decoded = rawPath;
  }
  decoded = stripWindowsVerbatimPrefix(decoded);
  if (/^\/[A-Za-z]:(?:\/|$)/.test(decoded)) {
    decoded = decoded.slice(1);
  }
  return decoded;
}

export function normalizeFileUriKey(uri: string): string {
  const fsPath = decodeFileUriToPath(uri);
  if (!fsPath) return uri;
  const normalized = trimTrailingSlashPreserveRoot(fsPath);
  const isWindows = /^[A-Za-z]:/.test(normalized) || normalized.startsWith('//');
  const folded = isWindows ? normalized.toLowerCase() : normalized;
  if (folded.startsWith('//')) {
    return `file:${folded}`;
  }
  return folded.startsWith('/') ? `file://${folded}` : `file:///${folded}`;
}

export function toFileUri(projectRoot: string, relPath: string): string {
  const joined = normalizeProjectPathForUri(projectRoot, relPath);
  if (joined.startsWith('//')) {
    const [host = '', ...rest] = joined.slice(2).split('/');
    const encodedRest = rest.map((seg) => encodeURIComponent(seg)).join('/');
    return `file://${host}${encodedRest ? `/${encodedRest}` : ''}`;
  }
  const encoded = joined
    .split('/')
    .map((seg, idx) => (idx === 0 && /^[A-Za-z]:$/.test(seg) ? seg : encodeURIComponent(seg)))
    .join('/');
  return encoded.startsWith('/') ? `file://${encoded}` : `file:///${encoded}`;
}

export function fromFileUriToRelPath(projectRoot: string, uri: string): string | null {
  const fsPath = decodeFileUriToPath(uri);
  if (!fsPath) return null;
  const normalizedRoot = trimTrailingSlashPreserveRoot(
    stripWindowsVerbatimPrefix(projectRoot.trim()),
  );
  const normalizedPath = trimTrailingSlashPreserveRoot(fsPath);
  const isWindows =
    /^[A-Za-z]:/.test(normalizedRoot) ||
    /^[A-Za-z]:/.test(normalizedPath) ||
    normalizedRoot.startsWith('//') ||
    normalizedPath.startsWith('//');
  const cmpRoot = isWindows ? normalizedRoot.toLowerCase() : normalizedRoot;
  const cmpPath = isWindows ? normalizedPath.toLowerCase() : normalizedPath;
  if (cmpPath === cmpRoot) return '';
  if (cmpRoot.endsWith('/')) {
    if (!cmpPath.startsWith(cmpRoot)) return null;
    return normalizedPath.slice(normalizedRoot.length);
  }
  if (!cmpPath.startsWith(`${cmpRoot}/`)) return null;
  return normalizedPath.slice(normalizedRoot.length + 1);
}

function mapCompletionKind(kind?: number): string {
  switch (kind) {
    case 2:
    case 3:
    case 4:
      return 'function';
    case 5:
    case 10:
      return 'property';
    case 6:
      return 'variable';
    case 7:
    case 22:
      return 'class';
    case 8:
      return 'interface';
    case 9:
      return 'namespace';
    case 12:
    case 21:
      return 'constant';
    case 13:
      return 'enum';
    case 14:
      return 'keyword';
    case 15:
      return 'snippet';
    case 25:
      return 'type';
    default:
      return 'text';
  }
}

export function mapLspCompletionItem(item: LspCompletionItemRaw): Completion {
  return {
    label: item.label ?? '',
    ...(item.detail !== undefined ? { detail: item.detail } : {}),
    type: mapCompletionKind(item.kind),
    apply: item.insertText ?? item.label ?? '',
    boost: 10,
  };
}

export function formatLspHoverContent(hover: unknown): string | null {
  if (!hover || typeof hover !== 'object') return null;
  const contents = (hover as { contents?: unknown }).contents;
  if (!contents) return null;
  const extract = (entry: unknown): string => {
    if (typeof entry === 'string') return entry;
    if (entry && typeof entry === 'object') {
      const value = (entry as { value?: unknown }).value;
      if (typeof value === 'string') return value;
    }
    return '';
  };
  const text = Array.isArray(contents)
    ? contents.map(extract).filter(Boolean).join('\n\n')
    : extract(contents);
  const trimmed = text.trim();
  return trimmed ? trimmed : null;
}

export function positionToOffset(doc: Text, pos: LspPosition): number {
  const lineNumber = Math.max(1, Math.min(doc.lines, pos.line + 1));
  const line = doc.line(lineNumber);
  return Math.min(line.to, line.from + Math.max(0, pos.character));
}

export function offsetToPosition(doc: Text, offset: number): LspPosition {
  const clamped = Math.max(0, Math.min(doc.length, offset));
  const line = doc.lineAt(clamped);
  return {
    line: line.number - 1,
    character: clamped - line.from,
  };
}

export function mapLspDiagnosticsToCm(doc: Text, items: readonly LspRawDiagnostic[]): Diagnostic[] {
  const result: Diagnostic[] = [];
  for (const item of items) {
    if (!item.message) continue;
    const from = item.range ? positionToOffset(doc, item.range.start) : 0;
    const rawTo = item.range ? positionToOffset(doc, item.range.end) : from;
    const to = Math.max(
      from,
      Math.min(doc.length, rawTo > from ? rawTo : Math.min(doc.length, from + 1)),
    );
    const severity: Diagnostic['severity'] =
      item.severity === 1 ? 'error' : item.severity === 2 ? 'warning' : 'info';
    result.push({
      from,
      to,
      severity,
      ...(item.source !== undefined ? { source: item.source } : {}),
      message: item.message,
    });
  }
  return result;
}

export function extractDefinitionTarget(
  projectRoot: string,
  raw: unknown,
): { relPath: string; line: number; col: number } | null {
  const first = Array.isArray(raw) ? raw[0] : raw;
  if (!first || typeof first !== 'object') return null;
  const loc = first as {
    uri?: string;
    targetUri?: string;
    range?: LspRange;
    targetSelectionRange?: LspRange;
    targetRange?: LspRange;
  };
  const uri = loc.targetUri ?? loc.uri;
  const range = loc.targetSelectionRange ?? loc.targetRange ?? loc.range;
  if (!uri || !range) return null;
  const relPath = fromFileUriToRelPath(projectRoot, uri);
  if (!relPath) return null;
  return {
    relPath,
    line: range.start.line + 1,
    col: range.start.character + 1,
  };
}

interface SessionEntry {
  sessionId: string | null;
  serverId: LspServerId;
  projectRoot: string;
  languageLabel: string;
  ready: boolean;
  startPromise: Promise<string | null> | null;
  openDocs: Map<string, { version: number; refCount: number }>;
  changeTimers: Map<string, ReturnType<typeof setTimeout>>;
}

interface PendingRpc {
  sessionId: string;
  resolve: (val: unknown) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

const SERVER_LABELS: Record<LspServerId, string> = {
  typescript: 'TS/JS',
  rust: 'Rust',
  python: 'Python',
  go: 'Go',
  clangd: 'C/C++',
  yaml: 'YAML',
  json: 'JSON',
};

class LspClientManager {
  private detectCache = new Map<string, Promise<LspDetectItem[]>>();
  private sessions = new Map<string, SessionEntry>();
  private desiredRefCounts = new Map<string, number>();
  private rpcSeq = 1;
  private pending = new Map<string, PendingRpc>();
  private diagnosticsByUri = new Map<string, LspRawDiagnostic[]>();
  private diagListeners = new Map<string, Set<(items: LspRawDiagnostic[]) => void>>();
  private anyDiagListeners = new Set<() => void>();
  private statusListeners = new Set<(key: string, status: LspUiStatus) => void>();
  private listening = false;
  private listenPromise: Promise<void> | null = null;
  private unlistenFn: (() => void) | null = null;

  private sessionKey(projectRoot: string, serverId: LspServerId): string {
    return `${projectRoot}::${serverId}`;
  }

  private docRefKey(projectRoot: string, serverId: LspServerId, uri: string): string {
    return `${projectRoot}::${serverId}::${uri}`;
  }

  private async ensureListener(): Promise<void> {
    if (this.listening) return;
    if (!this.listenPromise) {
      this.listenPromise = onLspRpcRecv((evt) => this.handleIncoming(evt))
        .then((unlisten) => {
          this.unlistenFn = unlisten;
          this.listening = true;
        })
        .catch(() => {
          this.listenPromise = null;
        });
    }
    await this.listenPromise;
  }

  private handleIncoming(evt: LspRpcRecvEvent): void {
    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(evt.message) as Record<string, unknown>;
    } catch {
      return;
    }

    if ((typeof msg.id === 'string' || typeof msg.id === 'number') && !msg.method) {
      const idKey = String(msg.id);
      const pending = this.pending.get(idKey);
      if (!pending || pending.sessionId !== evt.sessionId) return;
      this.pending.delete(idKey);
      clearTimeout(pending.timer);
      if (msg.error && typeof msg.error === 'object') {
        const errMsg = String((msg.error as { message?: unknown }).message ?? 'LSP request failed');
        pending.reject(new Error(errMsg));
      } else {
        pending.resolve(msg.result);
      }
      return;
    }

    if (
      msg.method === 'textDocument/publishDiagnostics' &&
      msg.params &&
      typeof msg.params === 'object'
    ) {
      const params = msg.params as { uri?: unknown; diagnostics?: unknown };
      if (typeof params.uri === 'string' && Array.isArray(params.diagnostics)) {
        const items = params.diagnostics as LspRawDiagnostic[];
        const key = normalizeFileUriKey(params.uri);
        this.diagnosticsByUri.set(key, items);
        const listeners = this.diagListeners.get(key);
        if (listeners) {
          for (const cb of listeners) cb(items);
        }
        for (const cb of this.anyDiagListeners) cb();
      }
    }
  }

  private notifyStatus(projectRoot: string, serverId: LspServerId, status: LspUiStatus): void {
    const key = this.sessionKey(projectRoot, serverId);
    for (const cb of this.statusListeners) cb(key, status);
  }

  private async detectForProject(projectRoot: string): Promise<LspDetectItem[]> {
    let promise = this.detectCache.get(projectRoot);
    if (!promise) {
      promise = lspDetect(projectRoot).catch(() => []);
      this.detectCache.set(projectRoot, promise);
    }
    return promise;
  }

  private async ensureSession(
    projectRoot: string,
    serverId: LspServerId,
  ): Promise<SessionEntry | null> {
    const key = this.sessionKey(projectRoot, serverId);
    const detected = await this.detectForProject(projectRoot);
    const spec = detected.find((item) => item.serverId === serverId);
    if (!spec?.available) {
      this.notifyStatus(projectRoot, serverId, { state: 'unavailable' });
      return null;
    }

    let entry = this.sessions.get(key);
    if (!entry) {
      entry = {
        sessionId: spec.sessionId ?? null,
        serverId,
        projectRoot,
        languageLabel: SERVER_LABELS[serverId],
        ready: Boolean(spec.running && spec.sessionId),
        startPromise: null,
        openDocs: new Map(),
        changeTimers: new Map(),
      };
      this.sessions.set(key, entry);
    }

    if (entry.ready && entry.sessionId) {
      return entry;
    }

    if (!entry.startPromise) {
      this.notifyStatus(projectRoot, serverId, { state: 'starting', serverId });
      entry.startPromise = (async () => {
        try {
          await this.ensureListener();
          const started = await lspStart(projectRoot, serverId);
          entry.sessionId = started.sessionId;
          if (!started.reused) {
            await this.sendRequestRaw(started.sessionId, 'initialize', {
              processId: null,
              rootUri: toFileUri(projectRoot, ''),
              capabilities: {
                textDocument: {
                  synchronization: { dynamicRegistration: false, didSave: true },
                  completion: { completionItem: { snippetSupport: false } },
                  hover: { contentFormat: ['markdown', 'plaintext'] },
                  definition: { linkSupport: true },
                  publishDiagnostics: {},
                },
              },
            });
            await this.sendNotificationRaw(started.sessionId, 'initialized', {});
          }
          entry.ready = true;
          this.notifyStatus(projectRoot, serverId, {
            state: 'ready',
            serverId,
            languageLabel: entry.languageLabel,
          });
          return started.sessionId;
        } catch {
          entry.ready = false;
          entry.sessionId = null;
          entry.startPromise = null;
          this.notifyStatus(projectRoot, serverId, { state: 'unavailable' });
          return null;
        }
      })();
    }

    const sid = await entry.startPromise;
    return sid ? entry : null;
  }

  private async sendNotificationRaw(
    sessionId: string,
    method: string,
    params: unknown,
  ): Promise<void> {
    await lspRpcSend(sessionId, JSON.stringify({ jsonrpc: '2.0', method, params }));
  }

  private sendRequestRaw(sessionId: string, method: string, params: unknown): Promise<unknown> {
    const id = `${getCurrentWindowLabel()}:${sessionId}:${this.rpcSeq++}`;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`LSP timeout: ${method}`));
      }, 6000);
      this.pending.set(id, { sessionId, resolve, reject, timer });
      void lspRpcSend(sessionId, JSON.stringify({ jsonrpc: '2.0', id, method, params })).catch(
        (err: unknown) => {
          const entry = this.pending.get(id);
          if (entry) {
            clearTimeout(entry.timer);
            this.pending.delete(id);
            entry.reject(err instanceof Error ? err : new Error(String(err)));
          }
        },
      );
    });
  }

  getStatus(projectRoot: string, relPath: string): LspUiStatus {
    const serverId = detectLspServerForPath(relPath);
    if (!serverId) return { state: 'unavailable' };
    const entry = this.sessions.get(this.sessionKey(projectRoot, serverId));
    if (!entry) return { state: 'off' };
    if (entry.ready) {
      return { state: 'ready', serverId, languageLabel: entry.languageLabel };
    }
    if (entry.startPromise) {
      return { state: 'starting', serverId };
    }
    return { state: 'unavailable' };
  }

  subscribeStatus(
    projectRoot: string,
    relPath: string,
    cb: (status: LspUiStatus) => void,
  ): () => void {
    const serverId = detectLspServerForPath(relPath);
    if (!serverId) {
      cb({ state: 'unavailable' });
      return () => {};
    }
    const targetKey = this.sessionKey(projectRoot, serverId);
    const handler = (key: string, status: LspUiStatus) => {
      if (key === targetKey) cb(status);
    };
    this.statusListeners.add(handler);
    cb(this.getStatus(projectRoot, relPath));
    return () => {
      this.statusListeners.delete(handler);
    };
  }

  subscribeAnyDiagnostics(cb: () => void): () => void {
    this.anyDiagListeners.add(cb);
    return () => {
      this.anyDiagListeners.delete(cb);
    };
  }

  subscribeDiagnostics(
    projectRoot: string,
    relPath: string,
    cb: (items: LspRawDiagnostic[]) => void,
  ): () => void {
    const key = normalizeFileUriKey(toFileUri(projectRoot, relPath));
    let set = this.diagListeners.get(key);
    if (!set) {
      set = new Set();
      this.diagListeners.set(key, set);
    }
    set.add(cb);
    const existing = this.diagnosticsByUri.get(key);
    if (existing) cb(existing);
    return () => {
      const current = this.diagListeners.get(key);
      if (current) {
        current.delete(cb);
        if (current.size === 0) this.diagListeners.delete(key);
      }
    };
  }

  getCachedDiagnostics(projectRoot: string, relPath: string): LspRawDiagnostic[] {
    return this.diagnosticsByUri.get(normalizeFileUriKey(toFileUri(projectRoot, relPath))) ?? [];
  }

  async openDocument(projectRoot: string, relPath: string, text: string): Promise<void> {
    const serverId = detectLspServerForPath(relPath);
    if (!serverId) return;
    const uri = toFileUri(projectRoot, relPath);
    const refKey = this.docRefKey(projectRoot, serverId, uri);
    this.desiredRefCounts.set(refKey, (this.desiredRefCounts.get(refKey) ?? 0) + 1);

    const entry = await this.ensureSession(projectRoot, serverId);
    const desired = this.desiredRefCounts.get(refKey) ?? 0;
    if (!entry?.sessionId || desired <= 0) return;

    const existing = entry.openDocs.get(uri);
    if (existing) {
      existing.refCount = desired;
      return;
    }
    entry.openDocs.set(uri, { version: 1, refCount: desired });
    await this.sendNotificationRaw(entry.sessionId, 'textDocument/didOpen', {
      textDocument: {
        uri,
        languageId: detectLspLanguageId(relPath),
        version: 1,
        text,
      },
    }).catch(() => {});
  }

  changeDocument(projectRoot: string, relPath: string, text: string): void {
    const serverId = detectLspServerForPath(relPath);
    if (!serverId) return;
    const entry = this.sessions.get(this.sessionKey(projectRoot, serverId));
    if (!entry?.ready || !entry.sessionId) return;
    const uri = toFileUri(projectRoot, relPath);
    const existingTimer = entry.changeTimers.get(uri);
    if (existingTimer) clearTimeout(existingTimer);
    const timer = setTimeout(() => {
      entry.changeTimers.delete(uri);
      if (!entry.sessionId || !entry.ready) return;
      const doc = entry.openDocs.get(uri);
      if (!doc) return;
      doc.version += 1;
      void this.sendNotificationRaw(entry.sessionId, 'textDocument/didChange', {
        textDocument: { uri, version: doc.version },
        contentChanges: [{ text }],
      }).catch(() => {});
    }, 150);
    entry.changeTimers.set(uri, timer);
  }

  saveDocument(projectRoot: string, relPath: string): void {
    const serverId = detectLspServerForPath(relPath);
    if (!serverId) return;
    const entry = this.sessions.get(this.sessionKey(projectRoot, serverId));
    if (!entry?.ready || !entry.sessionId) return;
    const uri = toFileUri(projectRoot, relPath);
    void this.sendNotificationRaw(entry.sessionId, 'textDocument/didSave', {
      textDocument: { uri },
    }).catch(() => {});
  }

  closeDocument(projectRoot: string, relPath: string): void {
    const serverId = detectLspServerForPath(relPath);
    if (!serverId) return;
    const uri = toFileUri(projectRoot, relPath);
    const refKey = this.docRefKey(projectRoot, serverId, uri);
    const nextDesired = (this.desiredRefCounts.get(refKey) ?? 0) - 1;
    if (nextDesired > 0) {
      this.desiredRefCounts.set(refKey, nextDesired);
    } else {
      this.desiredRefCounts.delete(refKey);
    }

    const entry = this.sessions.get(this.sessionKey(projectRoot, serverId));
    if (!entry) return;
    const timer = entry.changeTimers.get(uri);
    if (timer) {
      clearTimeout(timer);
      entry.changeTimers.delete(uri);
    }
    const doc = entry.openDocs.get(uri);
    if (!doc) return;
    if (nextDesired > 0) {
      doc.refCount = nextDesired;
      return;
    }
    entry.openDocs.delete(uri);
    if (entry.sessionId && entry.ready) {
      void this.sendNotificationRaw(entry.sessionId, 'textDocument/didClose', {
        textDocument: { uri },
      }).catch(() => {});
    }
  }

  async requestCompletion(
    projectRoot: string,
    relPath: string,
    line: number,
    character: number,
  ): Promise<Completion[]> {
    const serverId = detectLspServerForPath(relPath);
    if (!serverId) return [];
    const entry = this.sessions.get(this.sessionKey(projectRoot, serverId));
    if (!entry?.ready || !entry.sessionId) return [];
    try {
      const res = await this.sendRequestRaw(entry.sessionId, 'textDocument/completion', {
        textDocument: { uri: toFileUri(projectRoot, relPath) },
        position: { line, character },
      });
      const items = Array.isArray(res)
        ? res
        : res && typeof res === 'object' && Array.isArray((res as { items?: unknown }).items)
          ? ((res as { items: LspCompletionItemRaw[] }).items ?? [])
          : [];
      return items
        .filter((item): item is LspCompletionItemRaw => Boolean(item?.label))
        .slice(0, 80)
        .map(mapLspCompletionItem);
    } catch {
      return [];
    }
  }

  async requestHover(
    projectRoot: string,
    relPath: string,
    line: number,
    character: number,
  ): Promise<string | null> {
    const serverId = detectLspServerForPath(relPath);
    if (!serverId) return null;
    const entry = this.sessions.get(this.sessionKey(projectRoot, serverId));
    if (!entry?.ready || !entry.sessionId) return null;
    try {
      const res = await this.sendRequestRaw(entry.sessionId, 'textDocument/hover', {
        textDocument: { uri: toFileUri(projectRoot, relPath) },
        position: { line, character },
      });
      return formatLspHoverContent(res);
    } catch {
      return null;
    }
  }

  async requestDefinition(
    projectRoot: string,
    relPath: string,
    line: number,
    character: number,
  ): Promise<{ relPath: string; line: number; col: number } | null> {
    const serverId = detectLspServerForPath(relPath);
    if (!serverId) return null;
    const entry = this.sessions.get(this.sessionKey(projectRoot, serverId));
    if (!entry?.ready || !entry.sessionId) return null;
    try {
      const res = await this.sendRequestRaw(entry.sessionId, 'textDocument/definition', {
        textDocument: { uri: toFileUri(projectRoot, relPath) },
        position: { line, character },
      });
      return extractDefinitionTarget(projectRoot, res);
    } catch {
      return null;
    }
  }

  shutdownAll(): void {
    for (const [id, pending] of this.pending.entries()) {
      clearTimeout(pending.timer);
      pending.reject(new Error('LSP client shut down'));
      this.pending.delete(id);
    }
    for (const [key, entry] of this.sessions.entries()) {
      for (const timer of entry.changeTimers.values()) clearTimeout(timer);
      entry.changeTimers.clear();
      if (entry.sessionId) {
        void lspStop(entry.sessionId).catch(() => {});
      }
      this.notifyStatus(entry.projectRoot, entry.serverId, { state: 'off' });
      this.sessions.delete(key);
    }
    if (this.unlistenFn) {
      this.unlistenFn();
      this.unlistenFn = null;
    }
    this.listening = false;
    this.listenPromise = null;
    this.detectCache.clear();
  }
}

export const lspClient = new LspClientManager();
