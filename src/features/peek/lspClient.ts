import type { Completion } from '@codemirror/autocomplete';

import type {
  LspDetectItem,
  LspRpcRecvEvent,
  LspServerId,
  OmniLspLocationItem,
} from '@/core/contracts/generated';
import {
  getCurrentWindowLabel,
  lspDetect,
  lspRpcSend,
  lspStart,
  lspStop,
  onLspRpcRecv,
} from '@/core/ipc';
import {
  detectLspLanguageId,
  detectLspServerForPath,
  extractLspLocations,
  formatLspHoverContent,
  type LspCompletionItemRaw,
  type LspRawDiagnostic,
  type LspUiStatus,
  mapLspCompletionItem,
  normalizeFileUriKey,
  toFileUri,
} from './lspHelpers';

export type {
  LspCompletionItemRaw,
  LspPosition,
  LspRange,
  LspRawDiagnostic,
  LspUiStatus,
} from './lspHelpers';
export {
  detectLspLanguageId,
  detectLspServerForPath,
  extractDefinitionTarget,
  extractLspLocations,
  formatLspHoverContent,
  fromFileUriToRelPath,
  mapLspCompletionItem,
  mapLspDiagnosticsToCm,
  normalizeFileUriKey,
  offsetToPosition,
  positionToOffset,
  toFileUri,
} from './lspHelpers';

interface SessionEntry {
  sessionId: string | null;
  serverId: LspServerId;
  projectRoot: string;
  languageLabel: string;
  ready: boolean;
  startPromise: Promise<string | null> | null;
  openDocs: Map<string, { version: number; refCount: number }>;
  changeTimers: Map<string, ReturnType<typeof setTimeout>>;
  idleTimer: ReturnType<typeof setTimeout> | null;
  activeHeadlessOps: number;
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

const MAX_CACHED_DIAGNOSTIC_URIS = 500;
export const IDLE_SESSION_SHUTDOWN_MS = 180_000;

export class LspClientManager {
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
  private readonly idleShutdownMs: number;

  constructor(idleShutdownMs = IDLE_SESSION_SHUTDOWN_MS) {
    this.idleShutdownMs = idleShutdownMs;
  }

  private sessionKey(projectRoot: string, serverId: LspServerId): string {
    return `${projectRoot}::${serverId}`;
  }

  private docRefKey(projectRoot: string, serverId: LspServerId, uri: string): string {
    return `${projectRoot}::${serverId}::${uri}`;
  }

  private clearIdleTimer(entry: SessionEntry): void {
    if (entry.idleTimer !== null) {
      clearTimeout(entry.idleTimer);
      entry.idleTimer = null;
    }
  }

  private scheduleIdleShutdownIfUnused(entry: SessionEntry): void {
    this.clearIdleTimer(entry);
    if (
      this.idleShutdownMs <= 0 ||
      !entry.ready ||
      !entry.sessionId ||
      entry.openDocs.size > 0 ||
      entry.activeHeadlessOps > 0
    ) {
      return;
    }
    const key = this.sessionKey(entry.projectRoot, entry.serverId);
    entry.idleTimer = setTimeout(() => {
      entry.idleTimer = null;
      const current = this.sessions.get(key);
      if (
        !current ||
        current !== entry ||
        current.openDocs.size > 0 ||
        current.activeHeadlessOps > 0
      ) {
        return;
      }
      for (const timer of current.changeTimers.values()) clearTimeout(timer);
      current.changeTimers.clear();
      const sid = current.sessionId;
      this.sessions.delete(key);
      this.detectCache.delete(current.projectRoot);
      this.notifyStatus(current.projectRoot, current.serverId, { state: 'off' });
      if (sid) {
        void lspStop(sid).catch(() => {});
      }
    }, this.idleShutdownMs);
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
      if (typeof params.uri !== 'string' || !Array.isArray(params.diagnostics)) return;
      const items = params.diagnostics as LspRawDiagnostic[];
      const key = normalizeFileUriKey(params.uri);
      if (items.length === 0) {
        this.diagnosticsByUri.delete(key);
      } else {
        if (
          !this.diagnosticsByUri.has(key) &&
          this.diagnosticsByUri.size >= MAX_CACHED_DIAGNOSTIC_URIS
        ) {
          const oldest = this.diagnosticsByUri.keys().next().value;
          if (oldest !== undefined) this.diagnosticsByUri.delete(oldest);
        }
        this.diagnosticsByUri.set(key, items);
      }
      const listeners = this.diagListeners.get(key);
      if (listeners) for (const cb of listeners) cb(items);
      for (const cb of this.anyDiagListeners) cb();
    }
  }

  ingestRpcMessageForTests(evt: LspRpcRecvEvent): void {
    this.handleIncoming(evt);
  }

  getActiveSessionCountForTests(): number {
    return this.sessions.size;
  }

  hasRunningSession(projectRoot: string, serverId: LspServerId): boolean {
    const entry = this.sessions.get(this.sessionKey(projectRoot, serverId));
    return Boolean(entry?.ready && entry.sessionId);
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
    startIfStopped = true,
  ): Promise<SessionEntry | null> {
    const key = this.sessionKey(projectRoot, serverId);
    const cached = this.sessions.get(key);
    if (cached) {
      this.clearIdleTimer(cached);
      if (cached.ready && cached.sessionId) {
        return cached;
      }
    }

    const detected = await this.detectForProject(projectRoot);
    const spec = detected.find((item) => item.serverId === serverId);
    if (!spec?.available) {
      this.notifyStatus(projectRoot, serverId, { state: 'unavailable' });
      return null;
    }

    if (!startIfStopped && !(spec.running && spec.sessionId) && !cached?.startPromise) {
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
        idleTimer: null,
        activeHeadlessOps: 0,
      };
      this.sessions.set(key, entry);
    }
    this.clearIdleTimer(entry);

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
                  references: { dynamicRegistration: false },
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

  async beginHeadlessOp(
    projectRoot: string,
    serverId: LspServerId,
    startIfStopped: boolean,
  ): Promise<boolean> {
    const entry = await this.ensureSession(projectRoot, serverId, startIfStopped);
    if (!entry?.ready || !entry.sessionId) return false;
    this.clearIdleTimer(entry);
    entry.activeHeadlessOps += 1;
    return true;
  }

  endHeadlessOp(projectRoot: string, serverId: LspServerId): void {
    const entry = this.sessions.get(this.sessionKey(projectRoot, serverId));
    if (!entry) return;
    entry.activeHeadlessOps = Math.max(0, entry.activeHeadlessOps - 1);
    this.scheduleIdleShutdownIfUnused(entry);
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

    this.clearIdleTimer(entry);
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
      const normKey = normalizeFileUriKey(uri);
      if (!this.diagListeners.has(normKey)) {
        this.diagnosticsByUri.delete(normKey);
      }
    }

    const entry = this.sessions.get(this.sessionKey(projectRoot, serverId));
    if (!entry) return;
    const timer = entry.changeTimers.get(uri);
    if (timer) {
      clearTimeout(timer);
      entry.changeTimers.delete(uri);
    }
    const doc = entry.openDocs.get(uri);
    if (doc) {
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
    this.scheduleIdleShutdownIfUnused(entry);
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
    const first = (await this.requestDefinitionLocations(projectRoot, relPath, line, character))[0];
    if (!first) return null;
    return { relPath: first.relPath, line: first.line, col: first.column };
  }

  async requestDefinitionLocations(
    projectRoot: string,
    relPath: string,
    line: number,
    character: number,
  ): Promise<OmniLspLocationItem[]> {
    const serverId = detectLspServerForPath(relPath);
    if (!serverId) return [];
    const entry = this.sessions.get(this.sessionKey(projectRoot, serverId));
    if (!entry?.ready || !entry.sessionId) return [];
    try {
      const res = await this.sendRequestRaw(entry.sessionId, 'textDocument/definition', {
        textDocument: { uri: toFileUri(projectRoot, relPath) },
        position: { line, character },
      });
      return extractLspLocations(projectRoot, res);
    } catch {
      return [];
    }
  }

  async requestReferences(
    projectRoot: string,
    relPath: string,
    line: number,
    character: number,
  ): Promise<OmniLspLocationItem[]> {
    const serverId = detectLspServerForPath(relPath);
    if (!serverId) return [];
    const entry = this.sessions.get(this.sessionKey(projectRoot, serverId));
    if (!entry?.ready || !entry.sessionId) return [];
    try {
      const res = await this.sendRequestRaw(entry.sessionId, 'textDocument/references', {
        textDocument: { uri: toFileUri(projectRoot, relPath) },
        position: { line, character },
        context: { includeDeclaration: true },
      });
      return extractLspLocations(projectRoot, res);
    } catch {
      return [];
    }
  }

  shutdownAll(): void {
    for (const [id, pending] of this.pending.entries()) {
      clearTimeout(pending.timer);
      pending.reject(new Error('LSP client shut down'));
      this.pending.delete(id);
    }
    for (const [key, entry] of this.sessions.entries()) {
      this.clearIdleTimer(entry);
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
    this.diagnosticsByUri.clear();
  }
}

export const lspClient = new LspClientManager();
