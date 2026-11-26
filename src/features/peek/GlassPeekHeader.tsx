import type { GitDiffScope, PeekViewMode } from '@/core/contracts/generated';
import { useI18n } from '@/core/i18n';
import { getShortcutKeycaps } from '@/core/shortcuts/registry';
import { FileTypeIcon, SkinIcon } from '@/design-system/icons';
import { SegmentedControl, Select, encodeTooltipKeys } from '@/design-system/primitives';
import { useSkinStore } from '@/skins';
import { isBinaryImagePath, resolvePreviewKind } from './previewHelpers';
import type { PeekDiffLayout } from './store';

export interface GlassPeekHeaderProps {
  relPath: string;
  isDirty: boolean;
  canSave: boolean;
  saving: boolean;
  hasGitChange: boolean;
  isRemoteSftp?: boolean | undefined;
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
  ideBridgeMuted?: boolean | undefined;
  onToggleIdeBridgeMuted?: (() => void) | undefined;
  onSendToRivalReview?: (() => void) | undefined;
}

export function GlassPeekHeader({
  relPath,
  isDirty,
  canSave,
  saving,
  hasGitChange,
  isRemoteSftp = false,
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
  ideBridgeMuted = false,
  onToggleIdeBridgeMuted,
  onSendToRivalReview,
}: GlassPeekHeaderProps) {
  const { t } = useI18n();
  const packId = useSkinStore((s) => s.activeSkin.icons.packId);
  const fileName = relPath.split('/').pop() ?? relPath;
  const previewKind = resolvePreviewKind(relPath);
  const hideCodeTab = isBinaryImagePath(relPath);

  return (
    <div className="flex h-[32px] shrink-0 items-center justify-between gap-2 border-b border-subtle bg-sidebar/35 px-2.5 select-none">
      <div data-tooltip={relPath} className="flex min-w-0 flex-1 items-center gap-1.5">
        {viewMode === 'diff' ? (
          <SkinIcon
            name="view-diff"
            size={14}
            packId={packId}
            className="shrink-0 text-accent-alt"
          />
        ) : (
          <FileTypeIcon fileName={fileName} size={14} />
        )}
        <span className="truncate font-display text-[12px] font-semibold text-primary">
          {fileName}
        </span>
        {commitShortHash ? (
          <span className="shrink-0 rounded-[4px] bg-active/70 px-1.5 py-0.5 font-mono text-[10px] font-medium text-accent-alt">
            @{commitShortHash}
          </span>
        ) : null}
        {isDirty ? (
          <span
            data-tooltip={t('peek.unsavedDotTitle')}
            className="h-2 w-2 shrink-0 rounded-full bg-status-modified"
          />
        ) : null}
        {relPath.includes('/') ? (
          <span className="min-w-0 truncate font-mono text-[10.5px] text-muted">{relPath}</span>
        ) : null}
      </div>

      <div className="flex shrink-0 items-center gap-1">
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
                ...(!isRemoteSftp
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

        {onToggleIdeBridgeMuted ? (
          <button
            type="button"
            onClick={onToggleIdeBridgeMuted}
            aria-label={t(ideBridgeMuted ? 'peek.ideBridgeMutedAria' : 'peek.ideBridgeLinkedAria')}
            data-tooltip={t(
              ideBridgeMuted ? 'peek.ideBridgeMutedAria' : 'peek.ideBridgeLinkedAria',
            )}
            className={[
              'inline-flex h-[22px] cursor-pointer items-center gap-1 rounded-skin-sm border border-subtle px-1.5 text-[10px] font-medium transition-colors hover:border-strong',
              ideBridgeMuted
                ? 'bg-surface/40 text-muted line-through'
                : 'bg-surface/75 text-accent-alt',
            ].join(' ')}
          >
            <SkinIcon name={ideBridgeMuted ? 'eye-off' : 'eye'} size={14} packId={packId} />
            <span>IDE</span>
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
          <div className="ml-1 flex items-center gap-1 border-l border-subtle pl-1.5">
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
    </div>
  );
}
