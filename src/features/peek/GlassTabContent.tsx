import { Suspense, lazy } from 'react';

import type { GitDiffScope, GitHunkAction, PeekViewMode } from '@/core/contracts/generated';
import { useI18n } from '@/core/i18n';
import { GlassPeekBody } from './GlassPeekBody';
import { GlassPeekHeader } from './GlassPeekHeader';
import type { FeedTargetPane } from './SelectionFeedCapsule';
import type { PeekSelection } from './store';
import type { DbGlassTabKind, GlassTabState, PeekDiffLayout } from './tabHelpers';

const LazyDatabaseGlassTabView = lazy(() =>
  import('@/features/database').then((m) => ({ default: m.DatabaseGlassTabView })),
);

export interface SplitTabOption {
  id: string;
  title: string;
  relPath: string;
}

export interface GlassTabContentProps {
  tab: GlassTabState;
  isSecondary?: boolean | undefined;
  projectRoot: string;
  isRemoteSftp: boolean;
  gitEntries: Record<string, string>;
  markdownSplit: boolean;
  wordWrap: boolean;
  formatting: boolean;
  activeSelection: PeekSelection | null;
  feedPanes: FeedTargetPane[];
  splitOptions?: SplitTabOption[] | undefined;
  onToggleMarkdownSplit?: (() => void) | undefined;
  onSendToLocalAi?: (() => void) | undefined;
  ideBridgeMuted?: boolean | undefined;
  onToggleIdeBridgeMuted?: (() => void) | undefined;
  onSendToRivalReview?: (() => void) | undefined;
  onSelectSecondaryTab?: ((tabId: string) => void) | undefined;
  onSwapSplit?: (() => void) | undefined;
  onCloseSplit?: (() => void) | undefined;
  onSetViewMode: (mode: PeekViewMode) => void;
  onSetDiffLayout: (layout: PeekDiffLayout) => void;
  onSetDiffScope: (scope: GitDiffScope) => void;
  onSave: () => void;
  onDiscard: () => void;
  onDraftChange: (next: string) => void;
  onToggleWordWrap: () => void;
  onFormatFile: () => void;
  onChunkNavigate: (dir: 'head' | 'prev' | 'next' | 'tail') => void;
  onToggleTailFollow: () => void;
  onRefreshTail: () => void;
  onApplyHunk: (patch: string, action: GitHunkAction) => void;
  onReloadFromDisk: () => void;
  onDismissConflict: () => void;
  onSelectionChange: (sel: PeekSelection | null) => void;
  onSendLineRef: (target: 'active' | 'all' | string) => void;
  onSendSnippet: (target: 'active' | 'all' | string) => void;
  onOpenRelPath?:
    | ((targetPath: string, opts?: { mode?: PeekViewMode; line?: number | null }) => void)
    | undefined;
  onUpdateDbMeta?: ((patch: Partial<import('./tabHelpers').DbGlassTabMeta>) => void) | undefined;
}

export function GlassTabContent({
  tab,
  isSecondary = false,
  projectRoot,
  isRemoteSftp,
  gitEntries,
  markdownSplit,
  wordWrap,
  formatting,
  activeSelection,
  feedPanes,
  splitOptions,
  onToggleMarkdownSplit,
  onSendToLocalAi,
  ideBridgeMuted,
  onToggleIdeBridgeMuted,
  onSendToRivalReview,
  onSelectSecondaryTab,
  onSwapSplit,
  onCloseSplit,
  onSetViewMode,
  onSetDiffLayout,
  onSetDiffScope,
  onSave,
  onDiscard,
  onDraftChange,
  onToggleWordWrap,
  onFormatFile,
  onChunkNavigate,
  onToggleTailFollow,
  onRefreshTail,
  onApplyHunk,
  onReloadFromDisk,
  onDismissConflict,
  onSelectionChange,
  onSendLineRef,
  onSendSnippet,
  onOpenRelPath,
  onUpdateDbMeta,
}: GlassTabContentProps) {
  const { t } = useI18n();

  if (tab.kind.startsWith('db-') && tab.dbMeta) {
    return (
      <div key={tab.id} className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
        <Suspense
          fallback={
            <div className="flex h-full items-center justify-center text-[12px] text-muted">
              {t('peek.loading')}
            </div>
          }
        >
          <LazyDatabaseGlassTabView
            tabId={tab.id}
            kind={tab.kind as DbGlassTabKind}
            meta={tab.dbMeta}
            onUpdateMeta={onUpdateDbMeta}
          />
        </Suspense>
      </div>
    );
  }

  const tabIsBinary =
    tab.viewMode === 'diff' ? Boolean(tab.diffData?.isBinary) : Boolean(tab.fileData?.isBinary);
  const tabCanSave = !tabIsBinary && !tab.fileData?.truncated;
  const tabHasGitChange = Boolean(gitEntries[tab.relPath]);

  return (
    <div key={tab.id} className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
      <GlassPeekHeader
        relPath={tab.relPath}
        isDirty={tab.isDirty}
        canSave={tabCanSave}
        saving={tab.saving}
        hasGitChange={!isRemoteSftp && tabHasGitChange}
        isRemoteSftp={isRemoteSftp}
        viewMode={tab.viewMode}
        diffLayout={tab.diffLayout}
        diffScope={tab.diffScope}
        commitShortHash={tab.commitShortHash}
        markdownSplit={!isSecondary ? markdownSplit : undefined}
        onToggleMarkdownSplit={!isSecondary ? onToggleMarkdownSplit : undefined}
        onSendToLocalAi={onSendToLocalAi}
        secondaryTabOptions={isSecondary ? splitOptions : undefined}
        selectedSecondaryTabId={isSecondary ? tab.id : undefined}
        onSelectSecondaryTab={isSecondary ? onSelectSecondaryTab : undefined}
        onSwapSplit={isSecondary ? onSwapSplit : undefined}
        onCloseSplit={isSecondary ? onCloseSplit : undefined}
        onSetViewMode={onSetViewMode}
        onSetDiffLayout={onSetDiffLayout}
        onSetDiffScope={onSetDiffScope}
        onSave={onSave}
        onDiscard={onDiscard}
        ideBridgeMuted={!isSecondary ? ideBridgeMuted : undefined}
        onToggleIdeBridgeMuted={!isSecondary ? onToggleIdeBridgeMuted : undefined}
        onSendToRivalReview={!isSecondary ? onSendToRivalReview : undefined}
      />
      <GlassPeekBody
        projectRoot={projectRoot}
        relPath={tab.relPath}
        viewMode={tab.viewMode}
        diffLayout={tab.diffLayout}
        diffScope={tab.diffScope}
        commitShortHash={tab.commitShortHash}
        markdownSplit={!isSecondary ? markdownSplit : false}
        chunkState={tab.chunkState}
        disableLsp={isRemoteSftp}
        wordWrap={wordWrap}
        formatting={formatting}
        loading={tab.loading}
        error={tab.error}
        fileData={tab.fileData}
        diffData={tab.diffData}
        draftContent={tab.draftContent}
        targetLine={tab.targetLine}
        jumpNonce={tab.jumpNonce}
        diskChangedWhileDirty={tab.diskChangedWhileDirty}
        activeSelection={isSecondary ? null : activeSelection}
        panes={feedPanes}
        onDraftChange={onDraftChange}
        onSave={onSave}
        onToggleWordWrap={onToggleWordWrap}
        onFormatFile={onFormatFile}
        onChunkNavigate={onChunkNavigate}
        onToggleTailFollow={onToggleTailFollow}
        onRefreshTail={onRefreshTail}
        onApplyHunk={onApplyHunk}
        onSwitchDiffScope={onSetDiffScope}
        onReloadFromDisk={onReloadFromDisk}
        onDismissConflict={onDismissConflict}
        onSelectionChange={onSelectionChange}
        onSendLineRef={onSendLineRef}
        onSendSnippet={onSendSnippet}
        onOpenRelPath={onOpenRelPath}
      />
    </div>
  );
}
