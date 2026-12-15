import type {
  DbEnvTag,
  DbFilterCondition,
  DbSortSpec,
  FileReadResult,
  GitDiffResult,
  GitDiffScope,
  HotExitDbTabEntry,
  HotExitState,
  PeekViewMode,
  SshEnvTag,
} from '@/core/contracts/generated';
import { isSameFsPath, pathBasename } from '@/core/utils';
import type { GlassTabKind, PeekDockSide, PeekPresentation } from './detachHelpers';

type DbMetaForwarder = (tabId: string, patch: Partial<DbGlassTabMeta>) => void;
let workbenchDbMetaForwarder: DbMetaForwarder | null = null;

export function registerWorkbenchDbMetaForwarder(fn: DbMetaForwarder | null): void {
  workbenchDbMetaForwarder = fn;
}

export function forwardDbMetaToWorkbench(tabId: string, patch: Partial<DbGlassTabMeta>): void {
  workbenchDbMetaForwarder?.(tabId, patch);
}

export const OMNI_VIRTUAL_PREVIEW_PREFIX = '__omni_preview__/';
export const EXTERNAL_FILE_ROOT = '__aiter_external__';

export function isVirtualMarkdownRelPath(relPath: string): boolean {
  return relPath.startsWith(OMNI_VIRTUAL_PREVIEW_PREFIX);
}

export function isExternalFileRoot(root: string | null | undefined): boolean {
  return root === EXTERNAL_FILE_ROOT;
}

export type DbGlassTabKind = 'db-table' | 'db-console' | 'db-redis' | 'db-designer' | 'db-er';

export interface DbGlassTabMeta {
  connectionId: string;
  schemaName: string | null;
  tableName: string | null;
  draftSql: string;
  initialFilters?: DbFilterCondition[] | undefined;
  initialSort?: DbSortSpec | null | undefined;
  initialViewMode?: 'data' | 'structure' | 'ddl' | undefined;
  viewModeNonce?: number | undefined;
  queryNonce?: number | undefined;
  envTag?: DbEnvTag | undefined;
}

export type PeekDiffLayout = 'unified' | 'split';

export interface LargeFileChunkState {
  byteSize: number;
  startOffset: number;
  endOffset: number;
  hasPrev: boolean;
  hasNext: boolean;
  tailFollow: boolean;
}

export interface GlassTabState {
  baseRef?: string | null;
  targetEndLine?: number | null;
  readonly lifetime: object;
  id: string;
  kind: GlassTabKind;
  title: string;
  relPath: string;
  viewMode: PeekViewMode;
  diffLayout: PeekDiffLayout;
  diffScope: GitDiffScope;
  commitHash: string | null;
  commitShortHash: string | null;
  targetLine: number | null;
  jumpNonce: number;
  loading: boolean;
  saving: boolean;
  error: string | null;
  fileData: FileReadResult | null;
  diffData: GitDiffResult | null;
  draftContent: string;
  savedContent: string;
  isDirty: boolean;
  diskChangedWhileDirty: boolean;
  chunkState: LargeFileChunkState | null;
  projectRoot?: string | undefined;
  sftpEnvTag?: SshEnvTag | null | undefined;
  sftpHostLabel?: string | null | undefined;
  prodUnlocked?: boolean | undefined;
  pinned?: boolean | undefined;
  dbMeta?: DbGlassTabMeta | undefined;
}

export function isGlassTabProdLocked(tab: GlassTabState): boolean {
  return tab.sftpEnvTag === 'prod' && !tab.prodUnlocked;
}

export interface ClosedGlassTab {
  kind: GlassTabKind;
  title: string;
  relPath: string;
  viewMode: PeekViewMode;
  targetLine: number | null;
  projectRoot?: string | undefined;
  sftpEnvTag?: SshEnvTag | null | undefined;
  sftpHostLabel?: string | null | undefined;
  dbMeta?: DbGlassTabMeta | undefined;
}

export interface ActiveTabMirror {
  relPath: string | null;
  viewMode: PeekViewMode;
  diffLayout: PeekDiffLayout;
  diffScope: GitDiffScope;
  commitHash: string | null;
  commitShortHash: string | null;
  targetLine: number | null;
  jumpNonce: number;
  loading: boolean;
  saving: boolean;
  error: string | null;
  fileData: FileReadResult | null;
  diffData: GitDiffResult | null;
  draftContent: string;
  savedContent: string;
  isDirty: boolean;
  diskChangedWhileDirty: boolean;
  chunkState: LargeFileChunkState | null;
}

export const EMPTY_ACTIVE_MIRROR: ActiveTabMirror = {
  relPath: null,
  viewMode: 'code',
  diffLayout: 'unified',
  diffScope: 'head',
  commitHash: null,
  commitShortHash: null,
  targetLine: null,
  jumpNonce: 0,
  loading: false,
  saving: false,
  error: null,
  fileData: null,
  diffData: null,
  draftContent: '',
  savedContent: '',
  isDirty: false,
  diskChangedWhileDirty: false,
  chunkState: null,
};

export function basenameOfPath(relPath: string): string {
  return pathBasename(relPath) || relPath;
}

export function syncActiveTabMirror(
  tabs: readonly GlassTabState[],
  activeTabId: string | null,
): ActiveTabMirror {
  const active = tabs.find((t) => t.id === activeTabId) ?? tabs[0] ?? null;
  if (!active) return EMPTY_ACTIVE_MIRROR;
  return {
    relPath: active.relPath,
    viewMode: active.viewMode,
    diffLayout: active.diffLayout,
    diffScope: active.diffScope,
    commitHash: active.commitHash,
    commitShortHash: active.commitShortHash,
    targetLine: active.targetLine,
    jumpNonce: active.jumpNonce,
    loading: active.loading,
    saving: active.saving,
    error: active.error,
    fileData: active.fileData,
    diffData: active.diffData,
    draftContent: active.draftContent,
    savedContent: active.savedContent,
    isDirty: active.isDirty,
    diskChangedWhileDirty: active.diskChangedWhileDirty,
    chunkState: active.chunkState,
  };
}

export function updateTabById(
  tabs: readonly GlassTabState[],
  tabId: string,
  updater: Partial<GlassTabState> | ((tab: GlassTabState) => GlassTabState),
): GlassTabState[] {
  return tabs.map((tab) => {
    if (tab.id !== tabId) return tab;
    return typeof updater === 'function' ? updater(tab) : { ...tab, ...updater };
  });
}

export function mergeGlassTabs(
  existingTabs: GlassTabState[],
  existingRoot: string | null,
  incomingTabs: GlassTabState[],
  projectRoot: string,
  incomingActiveTabId: string | null,
) {
  const merged = [...existingTabs];
  let nextActive: string | null = null;
  for (const rawTab of incomingTabs) {
    const tab = rawTab.projectRoot ? rawTab : { ...rawTab, projectRoot };
    const match = merged.findIndex(
      (other) =>
        other.id === tab.id ||
        (isSameFsPath(other.projectRoot ?? existingRoot, tab.projectRoot) &&
          other.relPath === tab.relPath &&
          other.commitHash === tab.commitHash &&
          (other.baseRef ?? null) === (tab.baseRef ?? null)),
    );
    const existing = merged[match];
    let selected = tab;
    if (
      !existing ||
      (existing.dbMeta && tab.dbMeta && existing.dbMeta.draftSql !== tab.dbMeta.draftSql) ||
      (existing.isDirty && tab.isDirty && existing.draftContent !== tab.draftContent)
    ) {
      merged.push(tab);
    } else if (tab.isDirty) {
      merged[match] = tab;
    } else {
      selected = existing;
    }
    if (tab.id === (incomingActiveTabId ?? incomingTabs[0]?.id)) nextActive = selected.id;
  }
  return { tabs: merged, activeTabId: nextActive ?? merged[0]?.id ?? null };
}

function canPersistFile(tab: GlassTabState): boolean {
  return (
    !tab.kind.startsWith('db-') &&
    !tab.baseRef &&
    tab.commitHash === null &&
    !isVirtualMarkdownRelPath(tab.relPath) &&
    !isExternalFileRoot(tab.projectRoot)
  );
}

export function canDetachTabs(root: string | null, tabs: readonly GlassTabState[]): boolean {
  return (
    tabs.length > 0 &&
    !root?.startsWith('sftp://') &&
    !isExternalFileRoot(root) &&
    tabs.every(
      (tab) =>
        !tab.projectRoot?.startsWith('sftp://') &&
        (canPersistFile(tab) || (tab.kind.startsWith('db-') && Boolean(tab.dbMeta))),
    )
  );
}

export function buildHotExitSnapshot(
  tabs: readonly GlassTabState[],
  activeTabId: string | null,
  presentation: PeekPresentation,
  isOpen: boolean,
  dockSide: PeekDockSide = 'right',
): HotExitState {
  const persistable = tabs.filter(canPersistFile);
  const dbPersistable = tabs.filter((tab) => tab.kind.startsWith('db-') && tab.dbMeta);
  const rawActive = tabs.find((t) => t.id === activeTabId) ?? null;
  const dbIdx = rawActive ? dbPersistable.indexOf(rawActive) : -1;
  const activeRelPath =
    dbIdx >= 0
      ? `db-idx:${dbIdx}`
      : (persistable.find((t) => t.id === activeTabId)?.relPath ?? persistable[0]?.relPath ?? null);
  const dbTabs: HotExitDbTabEntry[] = dbPersistable.map((tab) => ({
    kind: tab.kind,
    title: tab.title,
    connectionId: tab.dbMeta?.connectionId ?? '',
    schemaName: tab.dbMeta?.schemaName ?? null,
    tableName: tab.dbMeta?.tableName ?? null,
    draftSql: tab.dbMeta?.draftSql ?? '',
    filtersJson: tab.dbMeta?.initialFilters ? JSON.stringify(tab.dbMeta.initialFilters) : null,
    sortJson: tab.dbMeta?.initialSort ? JSON.stringify(tab.dbMeta.initialSort) : null,
  }));
  return {
    activeRelPath,
    presentation,
    dockSide,
    isOpen,
    tabs: persistable.map((tab) => ({
      relPath: tab.relPath,
      viewMode: tab.viewMode,
      draftContent: tab.draftContent,
      savedContent: tab.savedContent,
      isDirty: tab.isDirty,
      targetLine: tab.targetLine !== null && tab.targetLine >= 0 ? tab.targetLine : null,
      projectRoot: tab.projectRoot ?? null,
      sftpEnvTag: tab.sftpEnvTag ?? null,
      sftpHostLabel: tab.sftpHostLabel ?? null,
    })),
    dbTabs,
  };
}
