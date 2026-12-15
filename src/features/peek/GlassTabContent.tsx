import { Component, type ErrorInfo, type ReactNode } from 'react';

import type { GitDiffScope, GitHunkAction, PeekViewMode } from '@/core/contracts/generated';
import { formatAppError, translate } from '@/core/i18n';
import { fsOpenInOs, fsRevealInOs, normalizeIpcError } from '@/core/ipc';
import { showToast } from '@/core/toast';
import { WorkbenchTabContext } from '@/core/workbench/tabRuntime';
import { SkinIcon } from '@/design-system/icons';
import { DatabaseGlassTabView } from '@/features/database';
import { useSkinStore } from '@/skins';
import { GlassPeekBody } from './GlassPeekBody';
import { GlassPeekHeader } from './GlassPeekHeader';
import type { FeedTargetPane } from './SelectionFeedCapsule';
import type { PeekSelection } from './store';
import {
  type DbGlassTabKind,
  type GlassTabState,
  isExternalFileRoot,
  isGlassTabProdLocked,
  type PeekDiffLayout,
} from './tabHelpers';

interface TabBoundaryProps {
  resetKey: string;
  children: ReactNode;
}

interface TabBoundaryState {
  error: Error | null;
}

class GlassTabErrorBoundary extends Component<TabBoundaryProps, TabBoundaryState> {
  override state: TabBoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): TabBoundaryState {
    return { error };
  }

  override componentDidUpdate(prevProps: TabBoundaryProps) {
    if (prevProps.resetKey !== this.props.resetKey && this.state.error !== null) {
      this.setState({ error: null });
    }
  }

  override componentDidCatch(_error: Error, _info: ErrorInfo) {
    // Isolate unexpected tab render errors inside the Glass pane so active PTYs stay intact.
  }

  override render() {
    if (this.state.error) {
      return (
        <div className="flex h-full flex-col items-center justify-center gap-2 p-4 text-center text-[12px]">
          <div className="font-medium text-status-deleted">{this.state.error.message}</div>
          <button
            type="button"
            onClick={() => this.setState({ error: null })}
            className="glass-pill cursor-pointer rounded-skin-sm px-3 py-1 text-[11px] text-secondary hover:text-primary"
          >
            {translate()('peek.errorRetry')}
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}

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
  onOpenDbTab?: ((req: import('./store').OpenDbTabRequest) => void) | undefined;
  onToggleProdUnlock?: (() => void) | undefined;
}

export function GlassTabContent(props: GlassTabContentProps) {
  return (
    <WorkbenchTabContext.Provider value={props.tab.lifetime}>
      <TabContent {...props} />
    </WorkbenchTabContext.Provider>
  );
}

function TabContent({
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
  onOpenDbTab,
  onToggleProdUnlock,
}: GlassTabContentProps) {
  const packId = useSkinStore((s) => s.activeSkin.icons.packId);
  if (tab.kind.startsWith('db-') && tab.dbMeta) {
    return (
      <div key={tab.id} className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
        <GlassTabErrorBoundary resetKey={tab.id}>
          <DatabaseGlassTabView
            tabId={tab.id}
            kind={tab.kind as DbGlassTabKind}
            meta={tab.dbMeta}
            onUpdateMeta={onUpdateDbMeta}
            onOpenDbTab={onOpenDbTab}
          />
        </GlassTabErrorBoundary>
      </div>
    );
  }

  const effectiveRoot = tab.projectRoot || projectRoot;
  const effectiveRemoteSftp = isRemoteSftp || Boolean(tab.projectRoot?.startsWith('sftp://'));
  const isExternalFile = isExternalFileRoot(effectiveRoot);
  const prodLocked = isGlassTabProdLocked(tab);
  const tabIsBinary =
    tab.viewMode === 'diff' ? Boolean(tab.diffData?.isBinary) : Boolean(tab.fileData?.isBinary);
  const tabCanSave = !tabIsBinary && !tab.fileData?.truncated && !prodLocked && !isExternalFile;
  const tabHasGitChange = !isExternalFile && Boolean(gitEntries[tab.relPath]);
  const t = translate();
  const prodLockBanner =
    tab.sftpEnvTag === 'prod' ? (
      <div
        data-sftp-prod-banner={prodLocked ? 'locked' : 'unlocked'}
        className="flex shrink-0 items-center justify-between gap-2 border-b border-subtle bg-status-deleted/10 px-3 py-1 text-[11px] text-status-deleted select-none"
      >
        <span className="truncate font-medium">{t('remote.sftpProdLockedNotice')}</span>
        {onToggleProdUnlock ? (
          <button
            type="button"
            onClick={onToggleProdUnlock}
            className="shrink-0 cursor-pointer rounded-[4px] bg-surface px-2 py-0.5 text-[10.5px] font-medium text-primary hover:bg-hover"
          >
            {prodLocked ? t('remote.sftpProdUnlockBtn') : t('remote.sftpProdRelockBtn')}
          </button>
        ) : null}
      </div>
    ) : undefined;

  const externalFileBanner = isExternalFile ? (
    <div
      data-external-file-banner="true"
      className="flex shrink-0 items-center justify-between gap-2 border-b border-subtle bg-sidebar/45 px-3 py-1 text-[11px] text-secondary select-none"
    >
      <span className="shrink-0 rounded-[4px] bg-active/70 px-1.5 py-0.5 text-[10px] font-medium text-accent-alt">
        {t('peek.externalReadOnlyBadge')}
      </span>
      <span
        className="min-w-0 flex-1 truncate font-mono text-[10.5px] text-muted"
        data-tooltip={tab.relPath}
      >
        {tab.relPath}
      </span>
      <div className="flex shrink-0 items-center gap-1.5">
        <button
          type="button"
          onClick={() =>
            void fsOpenInOs(effectiveRoot, tab.relPath).catch((err: unknown) =>
              showToast(formatAppError(normalizeIpcError(err), translate()), 'error'),
            )
          }
          className="cursor-pointer rounded-[4px] bg-surface px-2 py-0.5 text-[10.5px] font-medium text-secondary hover:bg-hover hover:text-primary"
        >
          {t('peek.openInOsBtn')}
        </button>
        <button
          type="button"
          onClick={() =>
            void fsRevealInOs(effectiveRoot, tab.relPath).catch((err: unknown) =>
              showToast(formatAppError(normalizeIpcError(err), translate()), 'error'),
            )
          }
          className="inline-flex cursor-pointer items-center gap-1 rounded-[4px] bg-surface px-2 py-0.5 text-[10.5px] font-medium text-secondary hover:bg-hover hover:text-primary"
        >
          <SkinIcon name="reveal-os" size={14} packId={packId} />
          <span>{t('peek.revealInOsBtn')}</span>
        </button>
      </div>
    </div>
  ) : undefined;

  return (
    <div key={tab.id} className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
      <GlassPeekHeader
        relPath={tab.relPath}
        isDirty={tab.isDirty}
        canSave={tabCanSave}
        saving={tab.saving}
        hasGitChange={!effectiveRemoteSftp && !isExternalFile && tabHasGitChange}
        isRemoteSftp={effectiveRemoteSftp}
        isExternalFile={isExternalFile}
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
        onSendToRivalReview={!isSecondary && !isExternalFile ? onSendToRivalReview : undefined}
      />
      <GlassPeekBody
        projectRoot={effectiveRoot}
        relPath={tab.relPath}
        viewMode={tab.viewMode}
        diffLayout={tab.diffLayout}
        diffScope={tab.diffScope}
        commitShortHash={tab.commitShortHash}
        markdownSplit={!isSecondary ? markdownSplit : false}
        chunkState={tab.chunkState}
        isRemoteSftp={effectiveRemoteSftp}
        disableLsp={effectiveRemoteSftp || isExternalFile}
        forceReadOnly={prodLocked || isExternalFile}
        prodLockBanner={prodLockBanner}
        externalFileBanner={externalFileBanner}
        wordWrap={wordWrap}
        formatting={formatting}
        loading={tab.loading}
        error={tab.error}
        fileData={tab.fileData}
        diffData={tab.diffData}
        draftContent={tab.draftContent}
        targetLine={tab.targetLine}
        targetEndLine={tab.targetEndLine}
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
        onSwitchDiffScope={tab.baseRef ? undefined : onSetDiffScope}
        onReloadFromDisk={onReloadFromDisk}
        onDismissConflict={onDismissConflict}
        restoreActiveSelection={!isSecondary}
        onSelectionChange={onSelectionChange}
        onSendLineRef={onSendLineRef}
        onSendSnippet={onSendSnippet}
        onOpenRelPath={onOpenRelPath}
      />
    </div>
  );
}
