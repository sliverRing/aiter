import type { PeekViewMode } from '@/core/contracts/generated';
import { useI18n } from '@/core/i18n';
import { getShortcutKeycaps } from '@/core/shortcuts/registry';
import { FileTypeIcon, SkinIcon } from '@/design-system/icons';
import { encodeTooltipKeys } from '@/design-system/primitives';
import { useSkinStore } from '@/skins';
import type { PeekDiffLayout, PeekPresentation } from './store';

export interface GlassPeekHeaderProps {
  relPath: string;
  isDirty: boolean;
  canSave: boolean;
  saving: boolean;
  hasGitChange: boolean;
  viewMode: PeekViewMode;
  diffLayout: PeekDiffLayout;
  presentation?: PeekPresentation | undefined;
  detached?: boolean | undefined;
  onSetViewMode: (mode: PeekViewMode) => void;
  onSetDiffLayout: (layout: PeekDiffLayout) => void;
  onSave: () => void;
  onDiscard: () => void;
  onTogglePin?: (() => void) | undefined;
  onToggleExpand?: (() => void) | undefined;
  onDetach?: (() => void) | undefined;
  onClose?: (() => void) | undefined;
}

export function GlassPeekHeader({
  relPath,
  isDirty,
  canSave,
  saving,
  hasGitChange,
  viewMode,
  diffLayout,
  presentation,
  detached = false,
  onSetViewMode,
  onSetDiffLayout,
  onSave,
  onDiscard,
  onTogglePin,
  onToggleExpand,
  onDetach,
  onClose,
}: GlassPeekHeaderProps) {
  const { t } = useI18n();
  const packId = useSkinStore((s) => s.activeSkin.icons.packId);
  const fileName = relPath.split('/').pop() ?? relPath;

  return (
    <div className="flex h-[36px] shrink-0 items-center justify-between gap-2 border-b border-subtle bg-sidebar/55 px-2.5 select-none">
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
        <div className="flex items-center rounded-skin-sm bg-terminal/55 p-0.5 text-[11px]">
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
        </div>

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

        {isDirty && canSave ? (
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

        {hasGitChange ? (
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

        {!detached && onToggleExpand ? (
          <button
            type="button"
            onClick={onToggleExpand}
            aria-label={
              presentation === 'expanded' ? t('peek.collapseAction') : t('peek.expandAction')
            }
            data-tooltip={
              presentation === 'expanded' ? t('peek.collapseAction') : t('peek.expandAction')
            }
            data-tooltip-keys={encodeTooltipKeys(getShortcutKeycaps('peek.toggleExpand'))}
            className={[
              'cursor-pointer rounded-[4px] p-1 transition-colors hover:bg-hover',
              presentation === 'expanded'
                ? 'bg-active text-accent-alt'
                : 'text-muted hover:text-primary',
            ].join(' ')}
          >
            <SkinIcon
              name={presentation === 'expanded' ? 'pane-unzoom' : 'pane-zoom'}
              size={14}
              packId={packId}
            />
          </button>
        ) : null}

        {!detached && onTogglePin ? (
          <button
            type="button"
            onClick={onTogglePin}
            aria-label={presentation === 'pinned' ? t('peek.unpinAction') : t('peek.pinAction')}
            data-tooltip={presentation === 'pinned' ? t('peek.unpinAction') : t('peek.pinAction')}
            data-tooltip-keys={encodeTooltipKeys(getShortcutKeycaps('peek.togglePin'))}
            className={[
              'cursor-pointer rounded-[4px] p-1 transition-colors hover:bg-hover',
              presentation === 'pinned'
                ? 'bg-active text-accent-alt'
                : 'text-muted hover:text-primary',
            ].join(' ')}
          >
            <SkinIcon name="pin" size={14} packId={packId} />
          </button>
        ) : null}

        {!detached && onDetach ? (
          <button
            type="button"
            onClick={onDetach}
            aria-label={t('peek.detachAria')}
            data-tooltip={t('peek.detachAria')}
            className="cursor-pointer rounded-[4px] p-1 text-muted hover:bg-hover hover:text-primary"
          >
            <SkinIcon name="detach-window" size={14} packId={packId} />
          </button>
        ) : null}

        {!detached && onClose ? (
          <button
            type="button"
            onClick={onClose}
            aria-label={t('peek.closeAria')}
            data-tooltip={t('peek.closeAria')}
            className="cursor-pointer rounded-[4px] p-1 text-muted hover:bg-hover hover:text-primary"
          >
            <SkinIcon name="close" size={14} packId={packId} />
          </button>
        ) : null}
      </div>
    </div>
  );
}
