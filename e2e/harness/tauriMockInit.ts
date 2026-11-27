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
  getSavedProjectConfig: () => ProjectConfig;
  getCompiledFragmentShaders: () => string[];
  getClipboardText: () => string;
}

declare global {
  interface Window {
    __AITER_E2E__: AiterE2eBridge;
  }
}

export function installTauriHarness(seed: MockHarnessSeed): void {
  const STORAGE_KEY = '__aiter_e2e_persisted_v1__';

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
      hotExit: null,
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
            },
          ]
        : [],
      aiSessions: [],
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
    if (probe.includes('aider')) return 'aider';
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
      case 'window_get_boot_context':
        return {
          homeDir: seed.homeDir,
          lastProjectPath: seed.openProjectOnBoot ? seed.projectRoot : null,
          pendingProjectPath: null,
          pendingScratch: false,
          pendingSshHost: null,
        };
      case 'history_windows_restore_plan':
        return {
          quarantined: false,
          windows: structuredClone(state.savedWindows),
        };
      case 'history_windows_save':
        state.savedWindows = structuredClone((rec.windows as SavedWindowEntry[]) ?? []);
        persist();
        return null;
      case 'history_heartbeat_ack':
      case 'window_set_vibrancy':
      case 'window_set_title':
      case 'window_mark_scratch':
      case 'window_mark_db_workbench':
      case 'window_close_cleanup':
      case 'window_notify':
      case 'ide_bridge_sync_context':
        return null;
      case 'window_close_check_return_welcome':
        return false;
      case 'presets_list':
        return structuredClone(seed.presets);
      case 'presets_detect':
        return structuredClone(seed.detectMap);
      case 'presets_install_recipes':
        return [];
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
          detectedBins: ['claude', 'codex', 'agy', 'aider', 'opencode', 'git'],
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
      case 'fs_search_content':
        return { matches: [], truncated: false, filesSearched: Object.keys(seed.files).length };
      case 'git_status':
        return structuredClone(seed.gitStatus);
      case 'git_branches':
        return structuredClone(seed.gitBranches);
      case 'git_checkpoint_create':
        return { checkpoint: null };
      case 'git_stash_list':
      case 'git_log':
      case 'git_checkpoint_list':
      case 'ssh_hosts_list':
      case 'docker_list_containers':
      case 'ssh_tunnel_status':
      case 'db_connections_list':
      case 'db_discover_project_sources':
      case 'history_snapshots_list':
      case 'history_layouts_list':
      case 'history_commands_search':
      case 'history_drafts_search':
        return [];
      case 'history_ai_sessions_scan':
        return structuredClone(state.aiSessions);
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

        const resumeIdx = spawnArgs.indexOf('--resume');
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

        const resolvedTitle = req.command || 'zsh';
        setTimeout(() => {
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
      case 'pty_write_batch': {
        const rawIds = options?.headers?.['x-pty-ids'] ?? '';
        const isRaw = args instanceof Uint8Array;
        const bytes = isRaw ? args : new Uint8Array(0);
        for (const id of rawIds.split(',').filter(Boolean)) {
          handlePtyWrite(id, bytes, isRaw);
        }
        return null;
      }
      case 'pty_resize':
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
      getSpawnedPtys: () =>
        Array.from(livePtys.values())
          .filter((p) => !p.killed)
          .map((p) => ({
            ptyId: p.ptyId,
            paneId: p.paneId,
            presetId: p.presetId,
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
    } satisfies AiterE2eBridge,
  });
}
