import type {
  FileReadResult,
  GitDiffResult,
  GitDiffScope,
  HotExitState,
  PeekViewMode,
} from '@/core/contracts/generated';
import type { GlassTabKind, PeekPresentation } from './detachHelpers';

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
  pinned?: boolean | undefined;
}

export interface ClosedGlassTab {
  relPath: string;
  viewMode: PeekViewMode;
  targetLine: number | null;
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
  return relPath.split('/').pop() || relPath;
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

export function buildHotExitSnapshot(
  tabs: readonly GlassTabState[],
  activeTabId: string | null,
  presentation: PeekPresentation,
  isOpen: boolean,
): HotExitState {
  const persistable = tabs.filter((tab) => tab.commitHash === null);
  const active = persistable.find((t) => t.id === activeTabId) ?? persistable[0] ?? null;
  return {
    activeRelPath: active?.relPath ?? null,
    presentation,
    isOpen,
    tabs: persistable.map((tab) => ({
      relPath: tab.relPath,
      viewMode: tab.viewMode,
      draftContent: tab.draftContent,
      savedContent: tab.savedContent,
      isDirty: tab.isDirty,
      targetLine: tab.targetLine !== null && tab.targetLine >= 0 ? tab.targetLine : null,
    })),
  };
}
