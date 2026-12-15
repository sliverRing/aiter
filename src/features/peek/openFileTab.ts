import type {
  GitDiffScope,
  HotExitTabEntry,
  PeekViewMode,
  SshEnvTag,
} from '@/core/contracts/generated';
import { formatAppError, translate } from '@/core/i18n';
import { normalizeIpcError, sftpBindWindowHost } from '@/core/ipc';
import { parseSftpVirtualRoot } from '@/core/sftpVirtualRoot';
import { isSameFsPath } from '@/core/utils';
import { useRemoteStore } from '@/features/remote';
import { useWorkspaceStore } from '@/features/workspace';
import { loadPeekPayload } from './peekLoader';
import { isBinaryMediaPath } from './previewHelpers';
import {
  setTabDiffScope,
  setTabViewMode,
  type TabControllerAdapter,
} from './tabDocumentController';
import { basenameOfPath, type GlassTabState } from './tabHelpers';

export interface FileOpenOptions {
  baseRef?: string | null | undefined;
  endLine?: number | null | undefined;
  mode?: PeekViewMode | undefined;
  diffScope?: GitDiffScope | undefined;
  line?: number | null | undefined;
  projectRoot?: string | undefined;
  sftpEnvTag?: SshEnvTag | null | undefined;
  sftpHostLabel?: string | null | undefined;
  revision?: { hash: string; shortHash: string } | undefined;
}

export function findFileTab(
  tabs: readonly GlassTabState[],
  paneRoot: string | null,
  root: string,
  relPath: string,
  commitHash: string | null,
  activeTabId?: string | null,
  baseRef?: string | null,
): GlassTabState | undefined {
  const matches = (tab: GlassTabState) =>
    !tab.dbMeta &&
    isSameFsPath(tab.projectRoot ?? paneRoot, root) &&
    tab.relPath === relPath &&
    tab.commitHash === commitHash &&
    (tab.baseRef ?? null) === (baseRef ?? null);
  const active = activeTabId && tabs.find((tab) => tab.id === activeTabId);
  return active && matches(active) ? active : tabs.find(matches);
}

function fileRemoteContext(root: string, options: FileOpenOptions) {
  const parsed = parseSftpVirtualRoot(root);
  if (!parsed) return { sftpEnvTag: null, sftpHostLabel: null };
  const ws = useWorkspaceStore.getState();
  const remote = useRemoteStore.getState();
  const host =
    remote.globalHosts.find((h) => h.id === parsed.hostId) ??
    remote.hosts.find((h) => h.id === parsed.hostId);
  const inSftpWindow = ws.workspaceKind === 'remote-sftp' && ws.remoteHostId === parsed.hostId;
  return {
    sftpEnvTag:
      options.sftpEnvTag !== undefined
        ? options.sftpEnvTag
        : ((inSftpWindow ? ws.remoteEnvTag : host?.envTag) ?? null),
    sftpHostLabel:
      options.sftpHostLabel !== undefined
        ? options.sftpHostLabel
        : ((inSftpWindow ? ws.remoteHostName : host?.name) ?? null),
  };
}

export function restoreFileTab(
  id: string,
  paneRoot: string,
  entry: HotExitTabEntry,
): GlassTabState {
  const root =
    entry.projectRoot ??
    (paneRoot.startsWith('__aiter_') && paneRoot.endsWith('__') ? undefined : paneRoot);
  return {
    lifetime: {},
    id,
    kind: entry.viewMode,
    title: basenameOfPath(entry.relPath),
    relPath: entry.relPath,
    viewMode: entry.viewMode,
    diffLayout: 'unified',
    diffScope: 'head',
    commitHash: null,
    commitShortHash: null,
    targetLine: entry.targetLine,
    jumpNonce: entry.targetLine === null ? 0 : 1,
    loading: Boolean(root),
    saving: false,
    error: null,
    fileData: null,
    diffData: null,
    draftContent: entry.draftContent,
    savedContent: entry.savedContent,
    isDirty: entry.isDirty,
    diskChangedWhileDirty: false,
    chunkState: null,
    projectRoot: root,
    prodUnlocked: false,
    ...fileRemoteContext(root ?? '', {
      sftpEnvTag: entry.sftpEnvTag ?? undefined,
      sftpHostLabel: entry.sftpHostLabel ?? undefined,
    }),
  };
}

async function bindRestoredFileRoots(tabs: GlassTabState[]) {
  const roots = new Set(tabs.map((tab) => tab.projectRoot));
  await Promise.all(
    Array.from(roots, async (root) => {
      const remote = parseSftpVirtualRoot(root);
      if (remote) await sftpBindWindowHost(remote.hostId, remote.remoteRoot).catch(() => null);
    }),
  );
}

export function resumeFileTabLoads(adapter: TabControllerAdapter, tabs: GlassTabState[]) {
  const pending = tabs.filter((tab) => tab.loading && !tab.dbMeta);
  const bound = bindRestoredFileRoots(pending);
  return Promise.all(pending.map((tab) => loadOpenFileTab(adapter, tab, bound)));
}

export async function loadOpenFileTab(
  adapter: TabControllerAdapter,
  tab: GlassTabState,
  bound?: Promise<void>,
) {
  const root = tab.projectRoot ?? adapter.getRoot();
  if (!root) return;
  const seq = adapter.nextLoadSeq(tab.id);
  try {
    if (bound) {
      await bound;
      if (!adapter.isCurrentLoadSeq(tab.id, seq) || !adapter.getTab(tab.id)) return;
    }
    const loaded = await loadPeekPayload(
      root,
      tab.relPath,
      tab.viewMode,
      tab.diffScope,
      tab.commitHash,
      tab.baseRef,
    );
    if (!adapter.isCurrentLoadSeq(tab.id, seq)) return;
    adapter.patchTab(tab.id, (current) => ({
      ...current,
      loading: false,
      error: null,
      fileData: loaded.fileData,
      diffData: loaded.diffData,
      chunkState: loaded.chunkState,
      diskChangedWhileDirty:
        current.isDirty && tab.isDirty
          ? loaded.content !== tab.savedContent
          : current.diskChangedWhileDirty,
      draftContent: current.isDirty ? current.draftContent : loaded.content,
      savedContent: current.isDirty ? current.savedContent : loaded.content,
    }));
  } catch (err: unknown) {
    if (adapter.isCurrentLoadSeq(tab.id, seq)) {
      adapter.patchTab(tab.id, {
        loading: false,
        error: formatAppError(normalizeIpcError(err), translate()),
      });
    }
  }
}

export async function openFileTab(
  root: string,
  relPath: string,
  options: FileOpenOptions,
  existing: GlassTabState | undefined,
  surface: {
    adapter: TabControllerAdapter;
    nextId: () => string;
    select: (id: string) => void;
    append: (tab: GlassTabState) => void;
  },
) {
  const mode = options.revision
    ? 'diff'
    : (options.mode ?? existing?.viewMode ?? (isBinaryMediaPath(relPath) ? 'preview' : 'code'));
  const line = options.line ?? null;
  if (existing) {
    surface.select(existing.id);
    if (line !== null) {
      surface.adapter.patchTab(existing.id, (t) => ({
        ...t,
        targetLine: line,
        targetEndLine: options.endLine ?? null,
        jumpNonce: t.jumpNonce + 1,
      }));
    }
    if (options.revision) return;
    if (mode === 'diff' && options.diffScope && options.diffScope !== existing.diffScope) {
      await setTabDiffScope(surface.adapter, existing.id, options.diffScope);
    } else if (mode !== existing.viewMode) {
      await setTabViewMode(surface.adapter, existing.id, mode);
    }
    return;
  }

  const basename = basenameOfPath(relPath);
  const tab: GlassTabState = {
    lifetime: {},
    id: surface.nextId(),
    kind: mode,
    title: options.revision
      ? `${basename} (${options.revision.shortHash})`
      : options.baseRef
        ? `${basename} (${options.baseRef.slice(0, 10)})`
        : basename,
    relPath,
    viewMode: mode,
    diffLayout: 'unified',
    baseRef: options.baseRef ?? null,
    diffScope: options.diffScope ?? 'head',
    commitHash: options.revision?.hash ?? null,
    commitShortHash: options.revision?.shortHash ?? null,
    targetLine: line,
    targetEndLine: options.endLine ?? null,
    jumpNonce: line === null ? 0 : 1,
    loading: true,
    saving: false,
    error: null,
    fileData: null,
    diffData: null,
    draftContent: '',
    savedContent: '',
    isDirty: false,
    diskChangedWhileDirty: false,
    chunkState: null,
    projectRoot: root,
    ...fileRemoteContext(root, options),
    prodUnlocked: false,
  };
  surface.append(tab);
  await loadOpenFileTab(surface.adapter, tab);
}
