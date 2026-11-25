import type {
  NamedLayoutTemplate,
  SkinDefinition,
  WorkspaceSnapshotRecord,
} from '@/core/contracts/generated';
import { useI18n } from '@/core/i18n';
import { SkinIcon } from '@/design-system/icons';

type PackId = SkinDefinition['icons']['packId'];

function formatTimestamp(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString(undefined, {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

function countTemplatePanes(tpl: NamedLayoutTemplate): number {
  const countNode = (node: NamedLayoutTemplate['layout']['tabs'][number]['root']): number =>
    node.type === 'leaf' ? 1 : countNode(node.first) + countNode(node.second);
  return tpl.layout.tabs.reduce((sum, tab) => sum + countNode(tab.root), 0);
}

export interface SnapshotListProps {
  packId: PackId;
  hasProject: boolean;
  snapshots: WorkspaceSnapshotRecord[];
  onRestore: (item: WorkspaceSnapshotRecord) => void;
  onTogglePin: (snapshotId: string) => void;
  onDelete: (snapshotId: string) => void;
}

export function SnapshotList({
  packId,
  hasProject,
  snapshots,
  onRestore,
  onTogglePin,
  onDelete,
}: SnapshotListProps) {
  const { t } = useI18n();
  if (!hasProject) {
    return (
      <div className="py-10 text-center text-[12px] text-muted">
        {t('history.scratchSnapshotsHint')}
      </div>
    );
  }
  if (snapshots.length === 0) {
    return (
      <div className="py-10 text-center text-[12px] text-muted">{t('history.emptySnapshots')}</div>
    );
  }
  return (
    <div className="space-y-1.5">
      {snapshots.map((item) => (
        <div
          key={item.id}
          className="skin-list-item flex items-center justify-between gap-3 rounded-skin-sm border border-subtle px-3 py-2"
        >
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2">
              <span className="truncate font-display text-[12px] font-medium text-primary">
                {item.label || t('history.autoSnapshotLabel')}
              </span>
              <span className="shrink-0 rounded-[4px] bg-hover px-1.5 py-0.5 text-[10px] text-secondary tabular-nums-strict">
                {t('history.snapshotMeta', {
                  tabs: item.tabCount,
                  panes: item.paneCount,
                })}
              </span>
            </div>
            <div className="mt-0.5 font-mono text-[10px] text-muted">
              {formatTimestamp(item.createdAt)}
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              aria-label={t(item.pinned ? 'history.unpinAria' : 'history.pinAria')}
              data-tooltip={t(item.pinned ? 'history.unpinAria' : 'history.pinAria')}
              onClick={() => onTogglePin(item.id)}
              className={[
                'cursor-pointer rounded-skin-sm p-1 transition-colors',
                item.pinned
                  ? 'bg-active text-accent-alt'
                  : 'text-muted hover:bg-hover hover:text-primary',
              ].join(' ')}
            >
              <SkinIcon name={item.pinned ? 'pin' : 'pin-default'} size={14} packId={packId} />
            </button>
            <button
              type="button"
              onClick={() => onRestore(item)}
              className="skin-btn-secondary inline-flex cursor-pointer items-center gap-1 px-2.5 py-1 text-[11px] font-medium"
            >
              <SkinIcon name="resume-session" size={14} packId={packId} />
              <span>{t('history.restoreBtn')}</span>
            </button>
            <button
              type="button"
              aria-label={t('history.deleteAria')}
              data-tooltip={t('history.deleteAria')}
              onClick={() => onDelete(item.id)}
              className="cursor-pointer rounded-skin-sm p-1 text-muted transition-colors hover:bg-hover hover:text-status-deleted"
            >
              <SkinIcon name="trash" size={14} packId={packId} />
            </button>
          </div>
        </div>
      ))}
    </div>
  );
}

export interface LayoutTemplateListProps {
  packId: PackId;
  layouts: NamedLayoutTemplate[];
  onApply: (item: NamedLayoutTemplate) => void;
  onDelete: (templateId: string) => void;
}

export function LayoutTemplateList({
  packId,
  layouts,
  onApply,
  onDelete,
}: LayoutTemplateListProps) {
  const { t } = useI18n();
  if (layouts.length === 0) {
    return (
      <div className="py-10 text-center text-[12px] text-muted">{t('history.emptyLayouts')}</div>
    );
  }
  return (
    <div className="space-y-1.5">
      {layouts.map((item) => (
        <div
          key={item.id}
          className="skin-list-item flex items-center justify-between gap-3 rounded-skin-sm border border-subtle px-3 py-2"
        >
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2">
              <span className="truncate font-display text-[12px] font-medium text-primary">
                {item.name}
              </span>
              <span className="shrink-0 rounded-[4px] bg-hover px-1.5 py-0.5 text-[10px] text-secondary">
                {item.projectRoot ? t('history.scopeProject') : t('history.scopeGlobal')}
              </span>
              <span className="shrink-0 rounded-[4px] bg-hover px-1.5 py-0.5 text-[10px] text-muted tabular-nums-strict">
                {t('history.snapshotMeta', {
                  tabs: item.layout.tabs.length,
                  panes: countTemplatePanes(item),
                })}
              </span>
            </div>
            <div className="mt-0.5 font-mono text-[10px] text-muted">
              {formatTimestamp(item.updatedAt)}
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              onClick={() => onApply(item)}
              className="skin-btn-primary inline-flex cursor-pointer items-center gap-1 px-2.5 py-1 text-[11px] font-medium"
            >
              <SkinIcon name="split-horizontal" size={14} packId={packId} />
              <span>{t('history.applyBtn')}</span>
            </button>
            <button
              type="button"
              aria-label={t('history.deleteAria')}
              data-tooltip={t('history.deleteAria')}
              onClick={() => onDelete(item.id)}
              className="cursor-pointer rounded-skin-sm p-1 text-muted transition-colors hover:bg-hover hover:text-status-deleted"
            >
              <SkinIcon name="trash" size={14} packId={packId} />
            </button>
          </div>
        </div>
      ))}
    </div>
  );
}
