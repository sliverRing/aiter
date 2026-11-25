import type { GitDiffScope, PeekViewMode } from '@/core/contracts/generated';
import { useI18n } from '@/core/i18n';
import { getShortcutKeycaps } from '@/core/shortcuts/registry';
import { FileTypeIcon, SkinIcon } from '@/design-system/icons';
import { encodeTooltipKeys } from '@/design-system/primitives';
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
          <div className="flex items-center rounded-skin-sm bg-terminal/55 p-0.5 text-[11px]">
            {!hideCodeTab ? (
              <button
                type="button"
                onClick={() => onSetViewMode('code')}
                className={[
                  'inline-flex h-[20px] cursor-pointer items-center gap-1 rounded-[4px] px-1.5 font-medium transition-colors',
                  viewMode === 'code' ? 'bg-active text-primary' : 'text-muted hover:text-primary',
                ].join(' ')}
              >
                <SkinIcon name="view-code" size={14} packId={packId} />
                <span>{t('peek.modeCode')}</span>
              </button>
            ) : null}
            {previewKind !== null ? (
              <button
                type="button"
                onClick={() => onSetViewMode('preview')}
                className={[
                  'inline-flex h-[20px] cursor-pointer items-center gap-1 rounded-[4px] px-1.5 font-medium transition-colors',
                  viewMode === 'preview'
                    ? 'bg-active text-primary'
                    : 'text-muted hover:text-primary',
                ].join(' ')}
              >
                <SkinIcon name="eye" size={14} packId={packId} />
                <span>{t('peek.modePreview')}</span>
              </button>
            ) : null}
            {previewKind === 'markdown' && onToggleMarkdownSplit ? (
              <button
                type="button"
                onClick={onToggleMarkdownSplit}
                data-tooltip={t('peek.mdSplitAria')}
                className={[
                  'inline-flex h-[20px] cursor-pointer items-center gap-1 rounded-[4px] px-1.5 font-medium transition-colors',
                  markdownSplit && viewMode === 'preview'
                    ? 'bg-active text-accent-alt'
                    : 'text-muted hover:text-primary',
                ].join(' ')}
              >
                <SkinIcon name="split-horizontal" size={14} packId={packId} />
                <span>{t('peek.mdSplitLabel')}</span>
              </button>
            ) : null}
            {!isRemoteSftp ? (
              <button
                type="button"
                onClick={() => onSetViewMode('diff')}
                className={[
                  'inline-flex h-[20px] cursor-pointer items-center gap-1 rounded-[4px] px-1.5 font-medium transition-colors',
                  viewMode === 'diff' ? 'bg-active text-primary' : 'text-muted hover:text-primary',
                ].join(' ')}
              >
                <SkinIcon name="view-diff" size={14} packId={packId} />
                <span>{t('peek.modeDiff')}</span>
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
          <div className="flex items-center rounded-skin-sm bg-terminal/55 p-0.5 text-[10.5px]">
            {(['worktree', 'staged', 'head'] as const).map((sc) => (
              <button
                key={sc}
                type="button"
                onClick={() => onSetDiffScope(sc)}
                className={[
                  'h-[20px] cursor-pointer rounded-[4px] px-1.5 font-medium transition-colors',
                  diffScope === sc ? 'bg-active text-primary' : 'text-muted hover:text-primary',
                ].join(' ')}
              >
                {sc === 'worktree'
                  ? t('peek.diffScopeWorktree')
                  : sc === 'staged'
                    ? t('peek.diffScopeStaged')
                    : t('peek.diffScopeHead')}
              </button>
            ))}
          </div>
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
            <select
              aria-label={t('peek.splitCompareSelectPlaceholder')}
              value={selectedSecondaryTabId ?? ''}
              onChange={(e) => onSelectSecondaryTab(e.target.value)}
              className="skin-input h-[22px] max-w-[130px] cursor-pointer px-1.5 text-[10.5px] text-primary outline-none"
            >
              {secondaryTabOptions.map((opt) => (
                <option key={opt.id} value={opt.id}>
                  {opt.title}
                </option>
              ))}
            </select>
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
