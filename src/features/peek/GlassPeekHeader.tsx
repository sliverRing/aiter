import type { GitDiffScope, PeekViewMode } from '@/core/contracts/generated';
import { useI18n } from '@/core/i18n';
import { getShortcutKeycaps } from '@/core/shortcuts/registry';
import { SkinIcon } from '@/design-system/icons';
import {
  encodeTooltipKeys,
  SegmentedControl,
  Select,
  useHorizontalTabStrip,
} from '@/design-system/primitives';
import { useSkinStore } from '@/skins';
import { isBinaryMediaPath, resolvePreviewKind } from './previewHelpers';
import type { PeekDiffLayout } from './store';

export interface GlassPeekHeaderProps {
  relPath: string;
  isDirty: boolean;
  canSave: boolean;
  saving: boolean;
  hasGitChange: boolean;
  isRemoteSftp?: boolean | undefined;
  isExternalFile?: boolean | undefined;
  viewMode: PeekViewMode;
  diffLayout: PeekDiffLayout;
  diffScope?: GitDiffScope | undefined;
  commitShortHash?: string | null | undefined;
  markdownSplit?: boolean | undefined;
  onToggleMarkdownSplit?: (() => void) | undefined;
  onSendToLocalAi?: (() => void) | undefined;
  secondaryTabOptions?: ReadonlyArray<{ id: string; title: string; relPath: string }> | undefined;
  selectedSecondaryTabId?: string | undefined;
  onSelectSecondaryTab?: ((tabId: string) => void) | undefined;
  onSwapSplit?: (() => void) | undefined;
  onCloseSplit?: (() => void) | undefined;
  onSetViewMode: (mode: PeekViewMode) => void;
  onSetDiffLayout: (layout: PeekDiffLayout) => void;
  onSetDiffScope?: ((scope: GitDiffScope) => void) | undefined;
  onSave: () => void;
  onDiscard: () => void;
  onSendToRivalReview?: (() => void) | undefined;
}

export function GlassPeekHeader({
  relPath,
  isDirty,
  canSave,
  saving,
  hasGitChange,
  isRemoteSftp = false,
  isExternalFile = false,
  viewMode,
  diffLayout,
  diffScope = 'head',
  commitShortHash = null,
  markdownSplit = false,
  onToggleMarkdownSplit,
  onSendToLocalAi,
  secondaryTabOptions,
  selectedSecondaryTabId,
  onSelectSecondaryTab,
  onSwapSplit,
  onCloseSplit,
  onSetViewMode,
  onSetDiffLayout,
  onSetDiffScope,
  onSave,
  onDiscard,
  onSendToRivalReview,
}: GlassPeekHeaderProps) {
  const { t } = useI18n();
  const packId = useSkinStore((s) => s.activeSkin.icons.packId);
  const previewKind = resolvePreviewKind(relPath);
  const hideCodeTab = isBinaryMediaPath(relPath);
  const headerStrip = useHorizontalTabStrip({
    activeId: viewMode,
    itemCount: secondaryTabOptions?.length ?? 0,
  });

  return (
    <div
      ref={headerStrip.stripRef}
      data-overflow={headerStrip.overflowSide}
      className="scrollbar-none tab-strip-scroll flex h-pane-header shrink-0 items-center gap-1.5 overflow-x-auto border-b border-subtle bg-sidebar/35 px-2.5 select-none"
    >
      {commitShortHash ? (
        <span className="shrink-0 rounded-[4px] bg-active/70 px-1.5 py-0.5 font-mono text-[10px] font-medium text-accent-alt">
          @{commitShortHash}
        </span>
      ) : null}

      {!commitShortHash ? (
        <div className="flex items-center gap-1">
          <SegmentedControl
            value={viewMode}
            onChange={onSetViewMode}
            ariaLabel={t('peek.modeCode')}
            options={[
              ...(!hideCodeTab
                ? [
                    {
                      id: 'code' as const,
                      label: (
                        <span className="inline-flex items-center gap-1">
                          <SkinIcon name="view-code" size={14} packId={packId} />
                          <span>{t('peek.modeCode')}</span>
                        </span>
                      ),
                    },
                  ]
                : []),
              ...(previewKind !== null
                ? [
                    {
                      id: 'preview' as const,
                      label: (
                        <span className="inline-flex items-center gap-1">
                          <SkinIcon name="eye" size={14} packId={packId} />
                          <span>{t('peek.modePreview')}</span>
                        </span>
                      ),
                    },
                  ]
                : []),
              ...(!isRemoteSftp && !isExternalFile
                ? [
                    {
                      id: 'diff' as const,
                      label: (
                        <span className="inline-flex items-center gap-1">
                          <SkinIcon name="view-diff" size={14} packId={packId} />
                          <span>{t('peek.modeDiff')}</span>
                        </span>
                      ),
                    },
                  ]
                : []),
            ]}
          />
          {previewKind === 'markdown' && onToggleMarkdownSplit ? (
            <button
              type="button"
              onClick={onToggleMarkdownSplit}
              data-tooltip={t('peek.mdSplitAria')}
              className={[
                'inline-flex h-[24px] cursor-pointer items-center gap-1 rounded-skin-sm px-1.5 text-[11px] font-medium transition-colors',
                markdownSplit && viewMode === 'preview'
                  ? 'bg-active text-accent-alt'
                  : 'text-muted hover:bg-hover hover:text-primary',
              ].join(' ')}
            >
              <SkinIcon name="split-horizontal" size={14} packId={packId} />
              <span>{t('peek.mdSplitLabel')}</span>
            </button>
          ) : null}
        </div>
      ) : null}

      {isRemoteSftp && onSendToLocalAi ? (
        <button
          type="button"
          onClick={onSendToLocalAi}
          className="glass-pill inline-flex h-[22px] cursor-pointer items-center gap-1 rounded-skin-sm px-2 text-[10.5px] font-medium text-accent-alt hover:border-strong hover:text-primary"
        >
          <SkinIcon name="send-to-terminal" size={14} packId={packId} />
          <span>{t('sftp.sendToAiBtn')}</span>
        </button>
      ) : null}

      {viewMode === 'diff' && !commitShortHash && onSetDiffScope ? (
        <SegmentedControl
          value={diffScope}
          onChange={onSetDiffScope}
          ariaLabel={t('peek.modeDiff')}
          options={[
            { id: 'worktree', label: t('peek.diffScopeWorktree') },
            { id: 'staged', label: t('peek.diffScopeStaged') },
            { id: 'head', label: t('peek.diffScopeHead') },
          ]}
        />
      ) : null}

      {viewMode === 'diff' ? (
        <button
          type="button"
          onClick={() => onSetDiffLayout(diffLayout === 'unified' ? 'split' : 'unified')}
          data-tooltip={t('peek.toggleDiffLayoutAria')}
          className="h-[22px] cursor-pointer rounded-skin-sm border border-subtle bg-surface/65 px-2 text-[10.5px] font-medium text-secondary hover:border-strong hover:text-primary"
        >
          {diffLayout === 'unified' ? t('peek.diffUnified') : t('peek.diffSplit')}
        </button>
      ) : null}

      {!commitShortHash && isDirty && canSave ? (
        <button
          type="button"
          disabled={saving}
          onClick={onSave}
          data-tooltip={t('peek.saveAria')}
          data-tooltip-keys={encodeTooltipKeys(getShortcutKeycaps('peek.save'))}
          className="skin-btn-primary inline-flex h-[22px] cursor-pointer items-center gap-1 px-2 text-[11px] font-medium disabled:opacity-50"
        >
          <SkinIcon name="save" size={14} packId={packId} />
          <span>{t('peek.saveButton')}</span>
        </button>
      ) : null}

      {!commitShortHash && hasGitChange && onSendToRivalReview ? (
        <button
          type="button"
          onClick={onSendToRivalReview}
          aria-label={t('review.sendFileAria')}
          data-tooltip={t('review.sendFileAria')}
          className="glass-pill inline-flex h-[22px] cursor-pointer items-center gap-1 rounded-skin-sm px-2 text-[10.5px] font-medium text-accent-alt hover:border-strong hover:text-primary"
        >
          <SkinIcon name="send-to-terminal" size={14} packId={packId} />
          <span>{t('review.sendBtn')}</span>
        </button>
      ) : null}

      {!commitShortHash && hasGitChange ? (
        <button
          type="button"
          onClick={onDiscard}
          aria-label={t('peek.discardAria')}
          data-tooltip={t('peek.discardAria')}
          className="inline-flex h-[22px] cursor-pointer items-center gap-1 rounded-skin-sm px-1.5 text-[11px] text-muted hover:bg-hover hover:text-status-deleted"
        >
          <SkinIcon name="discard" size={14} packId={packId} />
        </button>
      ) : null}

      {secondaryTabOptions && onSelectSecondaryTab ? (
        <div className="ml-auto flex shrink-0 items-center gap-1 border-l border-subtle pl-1.5">
          <Select
            ariaLabel={t('peek.splitCompareSelectPlaceholder')}
            value={selectedSecondaryTabId ?? ''}
            onChange={onSelectSecondaryTab}
            size="sm"
            className="max-w-[130px]"
            options={secondaryTabOptions.map((opt) => ({ value: opt.id, label: opt.title }))}
          />
          {onSwapSplit ? (
            <button
              type="button"
              onClick={onSwapSplit}
              aria-label={t('peek.splitCompareSwapAria')}
              data-tooltip={t('peek.splitCompareSwapAria')}
              className="cursor-pointer rounded-[4px] p-1 text-muted hover:bg-hover hover:text-primary"
            >
              <SkinIcon name="split-horizontal" size={14} packId={packId} />
            </button>
          ) : null}
          {onCloseSplit ? (
            <button
              type="button"
              onClick={onCloseSplit}
              aria-label={t('peek.splitCompareCloseAria')}
              data-tooltip={t('peek.splitCompareCloseAria')}
              className="cursor-pointer rounded-[4px] p-1 text-muted hover:bg-hover hover:text-primary"
            >
              <SkinIcon name="close" size={14} packId={packId} />
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
