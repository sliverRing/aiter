import type {
  AiSessionBindRequest,
  AiSessionSummary,
  HotExitState,
  ProjectConfig,
  PtySpawnRequest,
  SavedWindowEntry,
} from '../../src/core/contracts/generated';
import type { MockHarnessSeed } from './mockWorkspaceData';

export interface SpawnedPtySnapshot {
  ptyId: string;
  paneId: string | null;
  presetId: string | null;
  installRecipeId: string | null;
  command: string | null;
  args: string[];
  cwd: string;
  assignedSessionId: string | null;
  rawBinaryWrites: number;
  writtenText: string;
  submittedLines: string[];
  killed: boolean;
}

export interface AiterE2eBridge {
  emitPtyOutput: (ptyId: string, text: string) => void;
  emitTauriEvent: (event: string, payload: unknown) => void;
  getSpawnedPtys: () => SpawnedPtySnapshot[];
  getPtyResizeCount: () => number;
  getDbCalls: () => {
    standaloneOpens: number;
    commits: number;
    pages: number;
    scans: number;
    queries: { id: string; sql: string; confirmed: boolean }[];
    cancellations: string[];
  };
  finishQuery: (id: string) => void;
  finishCommit: () => void;
  failNextDbRead: (kind: 'page' | 'scan') => void;
  getSavedProjectConfig: () => ProjectConfig;
  getCompiledFragmentShaders: () => string[];
  getClipboardText: () => string;
  getGitSyncHistory: () => string[];
  getGitStatusCount: () => number;
}

declare global {
  interface Window {
    __AITER_E2E__: AiterE2eBridge;
  }
}

export function installTauriHarness(seed: MockHarnessSeed): void {
  const STORAGE_KEY = '__aiter_e2e_persisted_v1__';
  const registeredDirs = new Set<string>();
  if (seed.install)
    Object.defineProperty(navigator, 'platform', { configurable: true, value: 'Win32' });

  interface PersistedState {
    settings: MockHarnessSeed['settings'];
    projectConfig: ProjectConfig;
    hotExit: HotExitState | null;
    savedWindows: SavedWindowEntry[];
    aiSessions: Array<
      AiSessionSummary & {
        ptyId: string | null;
        createdAtMs: number;
        firstPrompt: string;
      }
    >;
    ptySeq: number;
    sessionSeq: number;
  }

  const loadPersisted = (): PersistedState => {
    const raw = window.sessionStorage.getItem(STORAGE_KEY);
    if (raw) {
      try {
        return JSON.parse(raw) as PersistedState;
      } catch {
        // ignore corrupt state
      }
    }
    const initial: PersistedState = {
      settings: structuredClone(seed.settings),
      projectConfig: structuredClone(seed.projectConfig),
      hotExit: structuredClone(seed.database?.hotExit ?? null),
      savedWindows: seed.openProjectOnBoot
        ? [
            {
              windowLabel: 'main',
              workspaceKind: 'local-project',
              projectRoot: seed.projectRoot,
              scratchCwd: null,
              remoteHostId: null,
              remoteRoot: null,
              focused: true,
              x: null,
              y: null,
              width: 1280,
              height: 800,
              maximized: false,
            },
          ]
        : [],
      aiSessions: (seed.historySessions ?? []).map((session) => ({
        ...session,
        ptyId: null,
        createdAtMs: Date.parse(session.updatedAt),
        firstPrompt: session.preview,
      })),
      ptySeq: 0,
      sessionSeq: 0,
    };
    window.sessionStorage.setItem(STORAGE_KEY, JSON.stringify(initial));
    return initial;
  };

  const state = loadPersisted();
  const persist = () => {
    window.sessionStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  };

  const compiledFragmentShaders: string[] = [];
  let ptyResizeCount = 0;
  const dbCalls: ReturnType<AiterE2eBridge['getDbCalls']> = {
    standaloneOpens: 0,
    pages: 0,
    commits: 0,
    scans: 0,
    queries: [],
    cancellations: [],
  };
  let pendingCommit: (() => void) | null = null;
  let failRead: 'page' | 'scan' | null = null;
  const checkRead = (kind: typeof failRead) => {
    if (kind === failRead) {
      failRead = null;
      throw new Error('fixture temporarily offline');
    }
  };
  const pendingQueries = new Map<string, () => void>();
  const resultSet = (text: string, withOwners = false) => ({
    columns: (withOwners ? ['id', 'name', 'owner'] : ['id', 'name']).map((name) => ({
      name,
      dataType: 'TEXT',
      isPrimaryKey: name === 'id',
      nullable: false,
      comment: null,
      fkTargetSchema: null,
      fkTargetTable: name === 'owner' ? 'owners' : null,
      fkTargetColumn: name === 'owner' ? 'id' : null,
    })),
    rows: (withOwners
      ? [
          ['1', text, 'A'],
          ['2', 'second-cell', 'B'],
        ]
      : [['1', text]]
    ).map((row) => row.map((value) => ({ cellType: 'text', text: value, isNull: false }))),
    affectedRows: 0,
    totalRows: 1,
    truncated: false,
    elapsedMs: 1,
    sourceTable: 'items',
    sourceSchema: null,
  });
  if (typeof WebGL2RenderingContext !== 'undefined') {
    const proto = WebGL2RenderingContext.prototype;
    const nativeShaderSource = proto.shaderSource;
    const shaderTypeMap = new WeakMap<WebGLShader, number>();
    const nativeCreateShader = proto.createShader;
    proto.createShader = function (type: number): WebGLShader | null {
      const sh = nativeCreateShader.call(this, type);
      if (sh) shaderTypeMap.set(sh, type);
      return sh;
    };
    proto.shaderSource = function (shader: WebGLShader, source: string): void {
      if (shaderTypeMap.get(shader) === this.FRAGMENT_SHADER) {
        compiledFragmentShaders.push(source);
      }
      nativeShaderSource.call(this, shader, source);
    };
  }

  const callbacks = new Map<number, (data: unknown) => void>();
  let nextCallbackId = 1;
  const eventListeners = new Map<string, number[]>();
  let clipboardText = '';
  const gitState = structuredClone(seed.gitStatus);
  const gitBranchState = structuredClone(seed.gitBranches);
  const gitSyncHistory: string[] = [];
  let gitStatusCount = 0;
  let divergedRemote = false;
  let commitSeq = 1;
  const gitStashes: Array<{
    index: number;
    reference: string;
    message: string;
    relativeTime: string;
    savedEntries: MockHarnessSeed['gitStatus']['entries'];
  }> = [];
  const gitLogs: Array<{
    hash: string;
    shortHash: string;
    subject: string;
    author: string;
    relativeDate: string;
    files: Array<{ relPath: string; status: 'modified' | 'added' }>;
  }> = [
    {
      hash: '97a36c0000000000000000000000000000000001',
      shortHash: '97a36c0',
      subject: 'init demo-service',
      author: 'Tester',
      relativeDate: '2 minutes ago',
      files: [{ relPath: 'README.md', status: 'modified' }],
    },
  ];

  interface LivePtyEntry extends SpawnedPtySnapshot {
    channelId: number | null;
    channelIndex: number;
    lineBuf: string;
  }
  const livePtys = new Map<string, LivePtyEntry>();
  const encoder = new TextEncoder();
  const decoder = new TextDecoder();

  const registerCallback = (cb?: (data: unknown) => void, once = false): number => {
    const id = nextCallbackId++;
    callbacks.set(id, (data: unknown) => {
      if (once) callbacks.delete(id);
      cb?.(data);
    });
    return id;
  };

  const unregisterCallback = (id: number): void => {
    callbacks.delete(id);
  };

  const runCallback = (id: number, data: unknown): void => {
    const fn = callbacks.get(id);
    if (fn) fn(data);
  };

  const sendPtyBytes = (pty: LivePtyEntry, text: string): void => {
    if (pty.killed || pty.channelId === null) return;
    const bytes = encoder.encode(text);
    const idx = pty.channelIndex++;
    runCallback(pty.channelId, { index: idx, message: bytes });
  };

  const emitTauriEvent = (event: string, payload: unknown): void => {
    const ids = eventListeners.get(event) ?? [];
    for (const handlerId of [...ids]) {
      runCallback(handlerId, { event, id: handlerId, payload });
    }
  };

  const extractChannelId = (rawChannel: unknown): number | null => {
    if (!rawChannel || typeof rawChannel !== 'object') return null;
    const candidate = rawChannel as { id?: unknown; toJSON?: () => unknown };
    if (typeof candidate.id === 'number') return candidate.id;
    if (typeof candidate.toJSON === 'function') {
      const str = String(candidate.toJSON());
      if (str.startsWith('__CHANNEL__:')) {
        return Number.parseInt(str.slice('__CHANNEL__:'.length), 10);
      }
    }
    return null;
  };

  const resolveCliKind = (
    presetId: string | null,
    cmd: string | null,
  ): AiSessionSummary['cliType'] | null => {
    const probe = `${presetId ?? ''} ${cmd ?? ''}`.toLowerCase();
    if (probe.includes('antigravity') || probe.includes('agy')) return 'antigravity';
    if (probe.includes('claude')) return 'claude';
    if (probe.includes('codex')) return 'codex';
    if (probe.includes('opencode')) return 'opencode';
    return null;
  };

  const handlePtyWrite = (ptyId: string, bytes: Uint8Array, isRawBinary: boolean): void => {
    const pty = livePtys.get(ptyId);
    if (!pty || pty.killed) return;
    if (isRawBinary) pty.rawBinaryWrites += 1;
    const chunkText = decoder.decode(bytes, { stream: false });
    pty.writtenText += chunkText;

    for (const ch of chunkText) {
      if (ch === '\r' || ch === '\n') {
        const cleanLine = pty.lineBuf
          .replaceAll('\x1b[200~', '')
          .replaceAll('\x1b[201~', '')
          .trim();
        pty.lineBuf = '';
        sendPtyBytes(pty, '\r\n');
        if (cleanLine.length > 0) {
          pty.submittedLines.push(cleanLine);
          const session = state.aiSessions.find((s) => s.ptyId === ptyId);
          if (session) {
            if (!session.firstPrompt) {
              session.firstPrompt = cleanLine;
              session.title = cleanLine.slice(0, 48);
            }
            session.preview = cleanLine;
            session.messageCount += 1;
            session.updatedAt = new Date().toISOString();
            persist();
          }
          sendPtyBytes(pty, `\x1b[32m●\x1b[0m Handled: ${cleanLine}\r\n`);
        }
      } else if (ch === '\x7f' || ch === '\b') {
        pty.lineBuf = pty.lineBuf.slice(0, -1);
      } else if (ch >= ' ') {
        pty.lineBuf += ch;
        sendPtyBytes(pty, ch);
      }
    }
  };

  const bindAiSession = (req: AiSessionBindRequest): AiSessionSummary | null => {
    const excluded = new Set(req.excludeSessionIds);
    if (req.expectedSessionId) {
      const exact = state.aiSessions.find(
        (s) => s.cliType === req.cliType && s.sessionId === req.expectedSessionId,
      );
      return exact ?? null;
    }
    if (req.cliType === 'antigravity' && req.ptyId) {
      const byPty = state.aiSessions.find(
        (s) => s.cliType === 'antigravity' && s.ptyId === req.ptyId && !excluded.has(s.sessionId),
      );
      return byPty ?? null;
    }
    const candidates = state.aiSessions
      .filter((s) => {
        if (s.cliType !== req.cliType) return false;
        if (excluded.has(s.sessionId)) return false;
        if (req.spawnedAfterMs !== null && s.createdAtMs < req.spawnedAfterMs - 2000) return false;
        return s.cwd === req.cwd;
      })
      .sort((a, b) => b.createdAtMs - a.createdAtMs);

    if (req.promptHint?.trim()) {
      const hint = req.promptHint.trim();
      const matched = candidates.find(
        (s) => s.firstPrompt.includes(hint) || s.title.includes(hint),
      );
      if (matched) return matched;
    }
    return candidates[0] ?? null;
  };

  const invoke = async (
    cmd: string,
    args?: unknown,
    options?: { headers?: Record<string, string> },
  ): Promise<unknown> => {
    const rec = (args && typeof args === 'object' ? args : {}) as Record<string, unknown>;

    if (cmd === 'plugin:event|listen') {
      const event = String(rec.event ?? '');
      const handlerId = Number(rec.handler ?? 0);
      const list = eventListeners.get(event) ?? [];
      list.push(handlerId);
      eventListeners.set(event, list);
      return handlerId;
    }
    if (cmd === 'plugin:event|unlisten') {
      const event = String(rec.event ?? '');
      const eventId = Number(rec.eventId ?? 0);
      const list = eventListeners.get(event);
      if (list) {
        const idx = list.indexOf(eventId);
        if (idx >= 0) list.splice(idx, 1);
      }
      return null;
    }
    if (cmd === 'plugin:event|emit') {
      emitTauriEvent(String(rec.event ?? ''), rec.payload);
      return null;
    }
    if (cmd.startsWith('plugin:window|')) {
      if (cmd.endsWith('|is_fullscreen')) return false;
      if (cmd.endsWith('|get_all_windows')) return ['main'];
      return null;
    }
    if (cmd === 'plugin:clipboard-manager|write_text') {
      clipboardText = String(rec.text ?? '');
      return null;
    }
    if (cmd === 'plugin:clipboard-manager|read_text') {
      return clipboardText;
    }
    if (cmd.startsWith('plugin:opener|') || cmd.startsWith('plugin:dialog|')) {
      return null;
    }

    switch (cmd) {
      case 'settings_get':
        return structuredClone(state.settings);
      case 'settings_save':
        state.settings = structuredClone(rec.settings as MockHarnessSeed['settings']);
        persist();
        emitTauriEvent('settings-changed', structuredClone(state.settings));
        return null;
      case 'window_open_db_workbench':
        dbCalls.standaloneOpens++;
        return { windowLabel: 'db-fixture' };
      case 'window_get_boot_context':
        return {
          homeDir: seed.homeDir,
          pendingProjectPath: null,
          pendingScratch: false,
          pendingSshHost: null,
        };
      case 'history_windows_restore_plan':
        return {
          quarantined: false,
          windows: structuredClone(state.savedWindows),
        };
      case 'history_heartbeat_ack':
      case 'window_set_vibrancy':
      case 'window_set_title':
      case 'window_mark_scratch':
      case 'window_mark_db_workbench':
      case 'window_close_cleanup':
      case 'window_notify':
      case 'ide_bridge_sync_context':
      case 'omni_mirror_sync':
      case 'omni_dialogue_reply':
      case 'omni_review_reply':
        return null;
      case 'omni_workspace_snapshot':
        return {
          generatedAtMs: Date.now(),
          focusedWindowLabel: 'main',
          windows: [],
        };
      case 'window_close_check_return_welcome':
        return false;
      case 'presets_list':
        return structuredClone(seed.presets);
      case 'presets_detect':
        return structuredClone(seed.detectMap);
      case 'presets_install_recipes':
        return structuredClone(seed.install?.recipes ?? []);
      case 'env_list_path_registrations':
        return [...registeredDirs];
      case 'env_apply_path_register':
      case 'env_undo_path_register': {
        const dir = String(rec.targetDir);
        const apply = cmd === 'env_apply_path_register';
        if (apply) registeredDirs.add(dir);
        else registeredDirs.delete(dir);
        for (const result of Object.values(seed.detectMap)) {
          if (result.binPath?.startsWith(`${dir}\\`)) {
            result.status = apply ? 'inPath' : 'foundOutsidePath';
            result.missingPathDir = apply ? null : dir;
          }
        }
        return {
          configPath: 'HKCU\\Environment\\Path',
          backupPath: 'HKCU\\Software\\Aiter',
          applied: true,
          canUndo: apply,
        };
      }
      case 'env_plan_path_register':
        return {
          targetDir: rec.targetDir,
          shell: 'Windows',
          configPath: 'HKCU\\Environment\\Path',
          backupPath: 'HKCU\\Software\\Aiter',
          snippet: rec.targetDir,
          alreadyRegistered: registeredDirs.has(String(rec.targetDir)),
          canUndo: registeredDirs.has(String(rec.targetDir)),
        };
      case 'snippets_list':
        return [];
      case 'snippets_save':
        return null;
      case 'env_get_summary':
        return {
          shell: '/bin/zsh',
          pathEntries: 12,
          source: 'loginShell',
          durationMs: 4,
          hasNode: true,
          detectedBins: ['claude', 'codex', 'agy', 'opencode', 'git'],
          hostname: 'macbook-pro.local',
        };
      case 'platform_get_status':
        return {
          cli: {
            installed: true,
            symlinkPath: '/usr/local/bin/aiter',
            targetPath: '/Applications/Aiter.app',
          },
          finderAction: { installed: false, workflowPath: '' },
          quickTerminalHotkeyActive: false,
          quickTerminalHotkeyError: null,
        };
      case 'project_list_recent':
        return [
          {
            path: state.projectConfig.path,
            name: state.projectConfig.name,
            lastOpenedAt: state.projectConfig.lastOpenedAt,
            gitBranch: state.projectConfig.gitBranch,
            exists: true,
          },
        ];
      case 'window_register_project':
        if (!rec.projectRoot) return null;
        return structuredClone(state.projectConfig);
      case 'project_get_config':
        return structuredClone(state.projectConfig);
      case 'project_save_config': {
        const patch = (rec.patch ?? {}) as {
          autoLaunchPresetId?: string | null;
          clearAutoLaunch?: boolean | null;
          sidebarWidth?: number | null;
          sidebarCollapsed?: boolean | null;
          lastLayout?: ProjectConfig['lastLayout'];
          customPresets?: ProjectConfig['customPresets'] | null;
          trustLocalBinaries?: boolean | null;
        };
        state.projectConfig = {
          ...state.projectConfig,
          ...(patch.clearAutoLaunch
            ? { autoLaunchPresetId: null }
            : patch.autoLaunchPresetId !== undefined && patch.autoLaunchPresetId !== null
              ? { autoLaunchPresetId: patch.autoLaunchPresetId }
              : {}),
          ...(patch.sidebarWidth !== undefined && patch.sidebarWidth !== null
            ? { sidebarWidth: patch.sidebarWidth }
            : {}),
          ...(patch.sidebarCollapsed !== undefined && patch.sidebarCollapsed !== null
            ? { sidebarCollapsed: patch.sidebarCollapsed }
            : {}),
          ...(patch.lastLayout !== undefined && patch.lastLayout !== null
            ? { lastLayout: patch.lastLayout }
            : {}),
          ...(Array.isArray(patch.customPresets) ? { customPresets: patch.customPresets } : {}),
          ...(patch.trustLocalBinaries !== undefined && patch.trustLocalBinaries !== null
            ? { trustLocalBinaries: patch.trustLocalBinaries }
            : {}),
        };
        persist();
        return structuredClone(state.projectConfig);
      }
      case 'fs_read_dir': {
        const relDir = String(rec.relDir ?? '');
        return structuredClone(seed.dirs[relDir] ?? []);
      }
      case 'fs_read_file': {
        const relPath = String(rec.relPath ?? '');
        const content = seed.files[relPath] ?? `// ${relPath}\n`;
        return {
          relPath,
          content,
          encoding: 'utf-8',
          isBinary: false,
          byteSize: content.length,
          truncated: false,
        };
      }
      case 'fs_write_file': {
        const relPath = String(rec.relPath ?? '');
        seed.files[relPath] = String(rec.content ?? '');
        return null;
      }
      case 'fs_fuzzy_search': {
        const q = String(rec.query ?? '').toLowerCase();
        return Object.keys(seed.files)
          .filter((p) => !q || p.toLowerCase().includes(q))
          .slice(0, Number(rec.limit ?? 40))
          .map((relPath, i) => ({
            relPath,
            fileName: relPath.split('/').pop() ?? relPath,
            score: 100 - i,
          }));
      }
      case 'fs_search_content': {
        const req = (rec.req ?? {}) as { query?: string };
        const q = String(req.query ?? '').trim();
        if (!q) {
          return {
            groups: [],
            totalMatches: 0,
            totalFiles: 0,
            truncated: false,
            skippedLargeFiles: 0,
          };
        }
        const groups = Object.entries(seed.files)
          .map(([relPath, content]) => {
            const matches = content
              .split('\n')
              .map((lineText, idx) => ({ lineText, lineNumber: idx + 1, col: lineText.indexOf(q) }))
              .filter((m) => m.col >= 0)
              .map((m) => ({
                lineNumber: m.lineNumber,
                column: m.col + 1,
                matchLength: q.length,
                lineText: m.lineText,
              }));
            return { relPath, matches };
          })
          .filter((g) => g.matches.length > 0);
        const totalMatches = groups.reduce((acc, g) => acc + g.matches.length, 0);
        return {
          groups,
          totalMatches,
          totalFiles: groups.length,
          truncated: false,
          skippedLargeFiles: 0,
        };
      }
      case 'fs_replace_content': {
        const req = (rec.req ?? {}) as {
          query?: string;
          replacement?: string;
          relPaths?: string[] | null;
          dryRun?: boolean;
        };
        const q = String(req.query ?? '');
        const rep = String(req.replacement ?? '');
        const dryRun = Boolean(req.dryRun);
        const allowed = req.relPaths ? new Set(req.relPaths) : null;
        const filesSummary: Array<{ relPath: string; replacements: number }> = [];
        let totalReplacements = 0;
        for (const [relPath, content] of Object.entries(seed.files)) {
          if (allowed && !allowed.has(relPath)) continue;
          if (!q || !content.includes(q)) continue;
          const parts = content.split(q);
          const count = parts.length - 1;
          if (!dryRun) {
            seed.files[relPath] = parts.join(rep);
            gitState.entries[relPath] = 'modified';
            gitState.unstagedEntries[relPath] = 'modified';
          }
          filesSummary.push({ relPath, replacements: count });
          totalReplacements += count;
        }
        return {
          files: filesSummary,
          totalReplacements,
          totalFiles: filesSummary.length,
          dryRun,
        };
      }
      case 'git_status':
        gitStatusCount++;
        return structuredClone(gitState);
      case 'git_diff_file':
      case 'git_commit_diff': {
        const relPath = String(rec.relPath ?? 'README.md');
        const mod = seed.files[relPath] ?? '// modified\n';
        return {
          relPath,
          originalContent: '// base\n',
          modifiedContent: mod,
          unifiedPatch: `--- a/${relPath}\n+++ b/${relPath}\n@@ -1 +1 @@\n-// base\n+${mod.split('\n')[0] ?? ''}\n`,
          status: 'modified',
          isBinary: false,
          scope: (rec.scope as 'head' | 'worktree' | 'staged') ?? 'head',
        };
      }
      case 'git_stage_files': {
        const paths = Array.isArray(rec.relPaths) ? (rec.relPaths as string[]) : [];
        const targets = paths.length === 0 ? Object.keys(gitState.unstagedEntries) : paths;
        for (const p of targets) {
          const st = gitState.unstagedEntries[p] ?? gitState.entries[p];
          if (st) {
            gitState.stagedEntries[p] = st === 'untracked' ? 'added' : st;
            delete gitState.unstagedEntries[p];
            gitState.entries[p] = gitState.stagedEntries[p];
          }
        }
        return null;
      }
      case 'git_unstage_files': {
        const paths = Array.isArray(rec.relPaths) ? (rec.relPaths as string[]) : [];
        const targets = paths.length === 0 ? Object.keys(gitState.stagedEntries) : paths;
        for (const p of targets) {
          const st = gitState.stagedEntries[p];
          if (st) {
            gitState.unstagedEntries[p] = st;
            delete gitState.stagedEntries[p];
          }
        }
        return null;
      }
      case 'git_commit': {
        const msg = String(rec.message ?? '').trim();
        const isAmend = Boolean(rec.amend);
        const stagedKeys = Object.keys(gitState.stagedEntries);
        if (!msg || (stagedKeys.length === 0 && !isAmend)) {
          throw { code: 'GIT_ERROR', message: 'nothing added to commit' };
        }
        if (isAmend && gitState.ahead === 0) {
          divergedRemote = true;
        }
        const files = stagedKeys.map((relPath) => ({
          relPath,
          status: 'modified' as const,
        }));
        gitState.stagedEntries = {};
        const nextEntries: typeof gitState.entries = {};
        for (const [k, v] of Object.entries(gitState.unstagedEntries)) {
          nextEntries[k] = v;
        }
        gitState.entries = nextEntries;
        gitState.ahead = isAmend && gitState.ahead > 0 ? gitState.ahead : gitState.ahead + 1;
        if (divergedRemote) gitState.behind = 1;
        commitSeq += 1;
        const shortHash = `c0ffee${commitSeq}`;
        gitLogs.unshift({
          hash: `${shortHash}000000000000000000000000000000000`,
          shortHash,
          subject: msg,
          author: 'Tester',
          relativeDate: 'just now',
          files,
        });
        return { hash: shortHash, summary: `[${gitState.branch ?? 'main'} ${shortHash}] ${msg}` };
      }
      case 'git_sync': {
        const action = String(rec.action ?? 'fetch');
        gitSyncHistory.push(action);
        await new Promise((r) => setTimeout(r, 40));
        if (action === 'push' && divergedRemote) {
          throw {
            code: 'GIT_ERROR',
            message: '! [rejected] main -> main (non-fast-forward)',
          };
        }
        if (action === 'push' || action === 'pushForceWithLease') {
          divergedRemote = false;
          gitState.ahead = 0;
          gitState.behind = 0;
          return { action, summary: 'main -> main' };
        }
        if (action === 'pull') {
          gitState.behind = 0;
          return { action, summary: 'Already up to date.' };
        }
        return { action, summary: 'Fetched origin' };
      }
      case 'git_branches':
        return structuredClone(gitBranchState);
      case 'git_checkout': {
        const branch = String(rec.branch ?? '').trim();
        const create = Boolean(rec.create);
        for (const b of gitBranchState.branches) b.isCurrent = false;
        if (create) {
          gitBranchState.branches.unshift({
            name: branch,
            isCurrent: true,
            upstream: null,
            lastCommitSubject: gitLogs[0]?.subject ?? 'HEAD',
          });
        } else {
          const found = gitBranchState.branches.find((b) => b.name === branch);
          if (found) found.isCurrent = true;
        }
        gitBranchState.currentBranch = branch;
        gitState.branch = branch;
        return null;
      }
      case 'git_stash_list':
        return gitStashes.map(({ savedEntries: _s, ...rest }) => structuredClone(rest));
      case 'git_stash_action': {
        const action = String(rec.action ?? 'save');
        if (action === 'save') {
          const idx = gitStashes.length;
          gitStashes.unshift({
            index: idx,
            reference: `stash@{${idx}}`,
            message: String(rec.message ?? '') || 'WIP on main',
            relativeTime: 'just now',
            savedEntries: structuredClone(gitState.entries),
          });
          gitState.entries = {};
          gitState.stagedEntries = {};
          gitState.unstagedEntries = {};
        } else if (action === 'pop' || action === 'apply') {
          const item = gitStashes[0];
          if (item) {
            gitState.entries = structuredClone(item.savedEntries);
            gitState.unstagedEntries = structuredClone(item.savedEntries);
            if (action === 'pop') gitStashes.shift();
          }
        } else if (action === 'drop') {
          gitStashes.shift();
        }
        return 'ok';
      }
      case 'git_log':
        return structuredClone(gitLogs);
      case 'docker_list_containers':
      case 'ssh_tunnel_status':
      case 'db_discover_project_sources':
      case 'history_commands_search':
      case 'history_drafts_search':
        return [];
      case 'db_connections_list':
        return structuredClone(seed.database?.connections ?? []);
      case 'db_connect':
      case 'db_session_status':
        return {
          connectionId: rec.connectionId,
          connected: true,
          effectiveReadOnly: false,
          prodUnlockedUntilEpoch: null,
          tunnelId: null,
          tunnelLocalPort: null,
          serverVersion: 'fixture',
        };
      case 'db_driver_status':
        return [];
      case 'db_schema_tree':
        return {
          connectionId: rec.connectionId,
          engine: seed.database?.connections.find((c) => c.id === rec.connectionId)?.engine,
          databaseName: null,
          schemas: [],
          fetchedAtEpoch: 0,
        };
      case 'db_table_page': {
        dbCalls.pages++;
        checkRead('page');
        const req = rec.req as { table: string; filters: { value: string }[] };
        return req.table === 'owners'
          ? resultSet(`owner-${req.filters[0]?.value}`)
          : resultSet('original-cell', true);
      }
      case 'db_redis_scan':
        dbCalls.scans++;
        checkRead('scan');
        return {
          nextCursor: '0',
          keys: [{ key: 'fixture-key', valueType: 'string', ttlSecs: -1 }],
        };
      case 'db_query_exec': {
        const id = String(rec.queryId);
        const sql = String(rec.sql);
        const confirmed = Boolean((rec.opts as { confirmUnsafe?: boolean })?.confirmUnsafe);
        dbCalls.queries.push({ id, sql, confirmed });
        const result = {
          queryId: id,
          resultSets: [resultSet('finished-query')],
          elapsedMs: 1,
          explainPlanJson: null,
          requiresUnsafeConfirm: false,
          riskKind: null,
          riskPreviewSql: null,
        };
        if (sql.startsWith('DROP') && !confirmed)
          Object.assign(result, { requiresUnsafeConfirm: true, riskPreviewSql: sql });
        return new Promise((resolve) => {
          pendingQueries.set(id, () => {
            pendingQueries.delete(id);
            resolve(result);
          });
        });
      }
      case 'db_query_cancel': {
        const id = String(rec.queryId);
        dbCalls.cancellations.push(id);
        pendingQueries.get(id)?.();
        return null;
      }
      case 'db_apply_mutations':
        dbCalls.commits++;
        return new Promise((resolve) => {
          pendingCommit = () => {
            pendingCommit = null;
            resolve({ appliedRows: 1 });
          };
        });
      case 'db_preview_mutations':
        return { statements: ['UPDATE items SET name = ...'] };
      case 'history_ai_sessions_scan':
        return structuredClone(state.aiSessions);
      case 'history_ai_session_read': {
        const summary = state.aiSessions.find((item) => item.id === rec.id);
        if (!summary) throw new Error('Unknown test session');
        return { summary: structuredClone(summary), messages: [] };
      }
      case 'history_ai_sessions_active':
        return [];
      case 'history_ai_session_focus_active':
        return true;
      case 'history_ai_session_delete': {
        const targetId = String(rec.id ?? '');
        state.aiSessions = state.aiSessions.filter((s) => s.id !== targetId);
        return { id: targetId, outcome: 'trashedSource' };
      }
      case 'history_ai_session_bind_latest':
        return bindAiSession(rec.req as AiSessionBindRequest);
      case 'history_hot_exit_load':
        return structuredClone(state.hotExit);
      case 'history_hot_exit_save':
        state.hotExit = structuredClone((rec.hotExit as HotExitState) ?? null);
        persist();
        return null;
      case 'history_hot_exit_clear':
        state.hotExit = null;
        persist();
        return null;
      case 'lsp_detect':
        return [];
      case 'pty_spawn': {
        const req = rec.req as PtySpawnRequest;
        const channelId = extractChannelId(rec.onOutput);
        state.ptySeq += 1;
        const ptyId = `pty-e2e-${state.ptySeq}`;
        const resolvedCwd = req.cwd || seed.projectRoot;
        const spawnArgs = [...(req.args ?? [])];
        const cliKind = resolveCliKind(req.presetId, req.command);
        let assignedSessionId: string | null = null;

        const resumeIdx = spawnArgs.indexOf(
          cliKind === 'codex' ? 'resume' : cliKind === 'opencode' ? '--session' : '--resume',
        );
        const resumedId =
          resumeIdx >= 0 && spawnArgs[resumeIdx + 1] ? (spawnArgs[resumeIdx + 1] ?? null) : null;

        if (cliKind) {
          if (resumedId) {
            assignedSessionId = cliKind === 'claude' ? resumedId : null;
          } else {
            state.sessionSeq += 1;
            const newSessionId = `${cliKind}-sess-${state.sessionSeq}`;
            if (cliKind === 'claude') {
              assignedSessionId = newSessionId;
            }
            state.aiSessions.push({
              id: `${cliKind}:${newSessionId}`,
              cliType: cliKind,
              sessionId: newSessionId,
              cwd: resolvedCwd,
              gitBranch: 'main',
              title: '',
              preview: '',
              messageCount: 0,
              pinned: false,
              archived: false,
              updatedAt: new Date().toISOString(),
              ptyId,
              createdAtMs: Date.now(),
              firstPrompt: '',
            });
            persist();
          }
        }

        const entry: LivePtyEntry = {
          ptyId,
          paneId: req.paneId,
          presetId: req.presetId,
          installRecipeId: req.installRecipeId ?? null,
          command: req.command,
          args: spawnArgs,
          cwd: resolvedCwd,
          assignedSessionId,
          rawBinaryWrites: 0,
          writtenText: '',
          submittedLines: [],
          killed: false,
          channelId,
          channelIndex: 0,
          lineBuf: '',
        };
        livePtys.set(ptyId, entry);

        if (req.installRecipeId && seed.install) {
          const preset = seed.install.recipes.find((p) =>
            p.recipes.some((r) => r.id === req.installRecipeId),
          );
          if (!preset) throw new Error('Unknown test install recipe');
          const id = channelId;
          if (id === null) throw new Error('Missing install exit channel');
          const outputIndex = entry.channelIndex++;
          seed.detectMap[preset.presetId] = seed.install.detected;
          // Intentionally finish before the spawn response to cover a fast installer.
          runCallback(id, {
            index: entry.channelIndex++,
            message: { ptyId, exitCode: seed.install.exitCode, signal: null },
          });
          // Large PTY chunks are fetched asynchronously by Tauri and can arrive last.
          runCallback(id, {
            index: outputIndex,
            message: encoder.encode(
              `${'installer output\r\n'.repeat(128)}installer-final-line\r\n`,
            ),
          });
          runCallback(id, { index: entry.channelIndex, end: true });
        }
        const resolvedTitle = req.command || 'zsh';
        setTimeout(() => {
          if (req.installRecipeId) return;
          if (cliKind === 'antigravity') {
            sendPtyBytes(
              entry,
              '\x1b]0;Antigravity\x07\x1b[1;36mAntigravity CLI ready\x1b[0m\r\n> ',
            );
          } else if (cliKind === 'claude') {
            sendPtyBytes(entry, '\x1b]0;Claude Code\x07\x1b[1;35mClaude Code ready\x1b[0m\r\n> ');
          } else if (cliKind === 'codex') {
            sendPtyBytes(entry, '\x1b]0;Codex\x07\x1b[1;32mCodex CLI ready\x1b[0m\r\n> ');
          } else {
            sendPtyBytes(entry, '\x1b]0;zsh\x07demo-service % ');
          }
        }, 15);

        return {
          ptyId,
          pid: 10_000 + state.ptySeq,
          resolvedTitle,
          resolvedCwd,
          shell: '/bin/zsh',
          assignedSessionId,
        };
      }
      case 'pty_write': {
        const ptyId = options?.headers?.['x-pty-id'] ?? '';
        const isRaw = args instanceof Uint8Array;
        const bytes = isRaw ? args : new Uint8Array(0);
        handlePtyWrite(ptyId, bytes, isRaw);
        return null;
      }
      case 'pty_resize':
        ptyResizeCount++;
        return null;
      case 'pty_kill': {
        const pty = livePtys.get(String(rec.ptyId ?? ''));
        if (pty) pty.killed = true;
        return null;
      }
      case 'pty_read_tail': {
        const pty = livePtys.get(String(rec.ptyId ?? ''));
        return {
          lines: pty ? pty.submittedLines.slice(-20) : [],
          truncated: false,
        };
      }
      case 'ssh_hosts_list':
        return [
          {
            id: 'aiter:prod-gateway',
            name: 'prod-gateway',
            group: null,
            host: '10.168.80.106',
            port: 22,
            username: 'root',
            authMethod: 'agent',
            privateKeyPath: null,
            secretRefId: null,
            jumpHostId: null,
            defaultRemoteDir: '/srv/app',
            envTag: 'prod',
            env: null,
            source: 'aiter',
            role: 'server',
            roleOverride: null,
            pinnedProjectRoots: [],
            workbenchVisible: true,
            lastConnectedAtMs: null,
          },
          {
            id: 'ssh-config:gitee.com',
            name: 'gitee.com',
            group: null,
            host: 'gitee.com',
            port: 22,
            username: 'git',
            authMethod: 'agent',
            privateKeyPath: null,
            secretRefId: null,
            jumpHostId: null,
            defaultRemoteDir: null,
            envTag: null,
            env: null,
            source: 'ssh-config',
            role: 'git-identity',
            roleOverride: null,
            pinnedProjectRoots: [],
            workbenchVisible: false,
            lastConnectedAtMs: null,
          },
        ];
      case 'ssh_host_test':
        return {
          ok: true,
          latencyMs: 659,
          message: 'Git SSH',
          serverBanner: String(rec.hostId ?? '').includes('gitee') ? 'Git SSH' : 'OpenSSH_9.6',
        };
      default:
        return null;
    }
  };

  Object.assign(window, {
    isTauri: true,
    __TAURI_INTERNALS__: {
      metadata: {
        currentWindow: { label: 'main' },
        currentWebview: { windowLabel: 'main', label: 'main' },
        windows: [{ label: 'main' }],
        webviews: [{ windowLabel: 'main', label: 'main' }],
      },
      invoke,
      transformCallback: registerCallback,
      unregisterCallback,
      runCallback,
      callbacks,
      convertFileSrc: (filePath: string) => filePath,
    },
    __TAURI_EVENT_PLUGIN_INTERNALS__: {
      unregisterListener: (_event: string, id: number) => unregisterCallback(id),
    },
    __AITER_E2E__: {
      emitPtyOutput: (ptyId: string, text: string) => {
        const pty = livePtys.get(ptyId);
        if (pty) sendPtyBytes(pty, text);
      },
      emitTauriEvent,
      getPtyResizeCount: () => ptyResizeCount,
      getDbCalls: () => structuredClone(dbCalls),
      finishQuery: (id) => pendingQueries.get(id)?.(),
      finishCommit: () => pendingCommit?.(),
      failNextDbRead: (kind) => {
        failRead = kind;
      },
      getSpawnedPtys: () =>
        Array.from(livePtys.values())
          .filter((p) => !p.killed)
          .map((p) => ({
            ptyId: p.ptyId,
            paneId: p.paneId,
            presetId: p.presetId,
            installRecipeId: p.installRecipeId,
            command: p.command,
            args: [...p.args],
            cwd: p.cwd,
            assignedSessionId: p.assignedSessionId,
            rawBinaryWrites: p.rawBinaryWrites,
            writtenText: p.writtenText,
            submittedLines: [...p.submittedLines],
            killed: p.killed,
          })),
      getSavedProjectConfig: () => structuredClone(state.projectConfig),
      getCompiledFragmentShaders: () => [...compiledFragmentShaders],
      getClipboardText: () => clipboardText,
      getGitSyncHistory: () => [...gitSyncHistory],
      getGitStatusCount: () => gitStatusCount,
    } satisfies AiterE2eBridge,
  });
}
