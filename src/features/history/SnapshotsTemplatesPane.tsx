import { useState } from 'react';

import type {
  NamedLayoutTemplate,
  ProjectLastLayout,
  SkinDefinition,
  WorkspaceSnapshotRecord,
} from '@/core/contracts/generated';
import { useI18n } from '@/core/i18n';
import { isImeComposing } from '@/core/shortcuts/ime';
import { useToastStore } from '@/core/toast';
import { SkinIcon } from '@/design-system/icons';
import {
  buildLastLayout,
  captureLayoutWithGhostTails,
  useTerminalStore,
} from '@/features/terminal';
import { useWorkspaceStore } from '@/features/workspace';
import { HistoryEmptyState, HistoryErrorState, HistoryListSkeleton } from './HistoryStateViews';

type PackId = SkinDefinition['icons']['packId'];

export interface SnapshotsTemplatesPaneProps {
  packId: PackId;
  projectRoot: string | null;
  snapshots: WorkspaceSnapshotRecord[];
  templates: NamedLayoutTemplate[];
  query: string;
  loading: boolean;
  error: string | null;
  onRetry: () => void;
  onSaveSnapshot: (layout: ProjectLastLayout, label: string | null) => Promise<void>;
  onTogglePinSnapshot: (snapshotId: string) => Promise<void>;
  onDeleteSnapshot: (snapshotId: string) => Promise<void>;
  onSaveTemplate: (name: string, layout: ProjectLastLayout) => Promise<void>;
  onDeleteTemplate: (templateId: string) => Promise<void>;
  onCloseModal: () => void;
}

export function SnapshotsTemplatesPane({
  packId,
  projectRoot,
  snapshots,
  templates,
  query,
  loading,
  error,
  onRetry,
  onSaveSnapshot,
  onTogglePinSnapshot,
  onDeleteSnapshot,
  onSaveTemplate,
  onDeleteTemplate,
  onCloseModal,
}: SnapshotsTemplatesPaneProps) {
  const { t } = useI18n();
  const showToast = useToastStore((s) => s.showToast);
  const requestConfirm = useWorkspaceStore((s) => s.requestConfirm);
  const applyLayoutSnapshot = useTerminalStore((s) => s.applyLayoutSnapshot);
  const [snapLabel, setSnapLabel] = useState('');
  const [tplName, setTplName] = useState('');

  const q = query.trim().toLowerCase();
  const filteredSnaps = q
    ? snapshots.filter((s) => (s.label ?? '').toLowerCase().includes(q))
    : snapshots;
  const filteredTpls = q
    ? templates.filter((tpl) => tpl.name.toLowerCase().includes(q))
    : templates;

  const captureCurrent = async (): Promise<ProjectLastLayout> => {
    const term = useTerminalStore.getState();
    const enriched = await captureLayoutWithGhostTails(term.tabs, term.activeTabId, term.panes);
    return enriched ?? buildLastLayout(term.tabs, term.activeTabId, term.panes);
  };

  const handleSaveSnap = async () => {
    if (!projectRoot) return;
    const layout = await captureCurrent();
    await onSaveSnapshot(layout, snapLabel.trim() || null);
    setSnapLabel('');
    showToast(t('history.snapshotSavedToast'), 'info');
  };

  const handleSaveTpl = async () => {
    const name = tplName.trim();
    if (!name) return;
    const layout = await captureCurrent();
    await onSaveTemplate(name, layout);
    setTplName('');
    showToast(t('history.templateSavedToast', { name }), 'info');
  };

  const handleApplyLayout = (layout: ProjectLastLayout, label: string) => {
    applyLayoutSnapshot(layout);
    onCloseModal();
    showToast(t('history.layoutAppliedToast', { name: label }), 'info');
  };

  if (loading && snapshots.length === 0 && templates.length === 0) {
    return <HistoryListSkeleton rows={6} />;
  }
  if (error) {
    return <HistoryErrorState packId={packId} message={error} onRetry={onRetry} />;
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3">
      <div className="grid shrink-0 grid-cols-1 gap-2 sm:grid-cols-2">
        {projectRoot ? (
          <div className="skin-card-section flex items-center gap-2 p-2">
            <input
              type="text"
              value={snapLabel}
              onChange={(e) => setSnapLabel(e.target.value)}
              onKeyDown={(e) => {
                if (!isImeComposing(e) && e.key === 'Enter') void handleSaveSnap();
              }}
              placeholder={t('history.snapshotLabelPlaceholder')}
              className="skin-input h-[28px] min-w-0 flex-1 px-2 text-[11.5px] text-primary placeholder:text-muted outline-none"
            />
            <button
              type="button"
              onClick={() => void handleSaveSnap()}
              className="skin-btn-primary h-[28px] shrink-0 cursor-pointer px-2.5 text-[11px] font-medium"
            >
              {t('history.saveSnapshotBtn')}
            </button>
          </div>
        ) : null}

        <div className="skin-card-section flex items-center gap-2 p-2">
          <input
            type="text"
            value={tplName}
            onChange={(e) => setTplName(e.target.value)}
            onKeyDown={(e) => {
              if (!isImeComposing(e) && e.key === 'Enter') void handleSaveTpl();
            }}
            placeholder={t('history.templateNamePlaceholder')}
            className="skin-input h-[28px] min-w-0 flex-1 px-2 text-[11.5px] text-primary placeholder:text-muted outline-none"
          />
          <button
            type="button"
            disabled={!tplName.trim()}
            onClick={() => void handleSaveTpl()}
            className="skin-btn-primary h-[28px] shrink-0 cursor-pointer px-2.5 text-[11px] font-medium disabled:opacity-50"
          >
            {t('history.saveTemplateBtn')}
          </button>
        </div>
      </div>

      <div className="grid min-h-0 flex-1 grid-cols-1 gap-3 md:grid-cols-2">
        <div className="skin-card-section flex min-h-0 flex-col overflow-hidden">
          <div className="flex shrink-0 items-center justify-between border-b border-subtle px-3 py-2 text-[11.5px] font-semibold text-primary">
            <span>{t('history.snapshotsSection')}</span>
            <span className="font-mono text-[10.5px] text-muted">{filteredSnaps.length}</span>
          </div>
          <div className="min-h-0 flex-1 space-y-1.5 overflow-y-auto p-2.5">
            {filteredSnaps.length === 0 ? (
              <HistoryEmptyState
                packId={packId}
                icon="resume-session"
                title={t('history.emptySnapshots')}
              />
            ) : (
              filteredSnaps.map((snap) => (
                <div
                  key={snap.id}
                  className="skin-list-item flex items-center justify-between gap-2 rounded-skin-sm border border-subtle/60 bg-surface/55 px-2.5 py-2"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      {snap.pinned ? (
                        <SkinIcon
                          name="pin"
                          size={14}
                          packId={packId}
                          className="shrink-0 text-accent-alt"
                        />
                      ) : null}
                      <span className="truncate text-[12px] font-medium text-primary">
                        {snap.label || snap.createdAt}
                      </span>
                    </div>
                    <div className="mt-0.5 truncate font-mono text-[10.5px] text-muted">
                      {snap.layout.tabs.length} views · {snap.createdAt}
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    <button
                      type="button"
                      onClick={() =>
                        handleApplyLayout(snap.layout, snap.label || t('history.snapshotsSection'))
                      }
                      className="skin-btn-primary cursor-pointer px-2 py-1 text-[10.5px] font-medium"
                    >
                      {t('history.applyBtn')}
                    </button>
                    <button
                      type="button"
                      onClick={() => void onTogglePinSnapshot(snap.id)}
                      className="glass-pill cursor-pointer rounded-skin-sm px-2 py-1 text-[10.5px] text-secondary hover:text-primary"
                    >
                      {snap.pinned ? t('history.unpinBtn') : t('history.pinBtn')}
                    </button>
                    <button
                      type="button"
                      aria-label={t('remote.deleteBtn')}
                      data-tooltip={t('remote.deleteBtn')}
                      onClick={() =>
                        requestConfirm({
                          title: t('confirm.closeTitle'),
                          body: `${t('remote.deleteBtn')}: ${snap.label || snap.createdAt}`,
                          confirmLabel: t('remote.deleteBtn'),
                          onConfirm: () => void onDeleteSnapshot(snap.id),
                        })
                      }
                      className="flex h-[24px] w-[24px] cursor-pointer items-center justify-center rounded-skin-sm text-muted transition-colors hover:bg-hover hover:text-status-deleted"
                    >
                      <SkinIcon name="trash" size={14} packId={packId} />
                    </button>
                  </div>
                </div>
              ))
            )}
          </div>
        </div>

        <div className="skin-card-section flex min-h-0 flex-col overflow-hidden">
          <div className="flex shrink-0 items-center justify-between border-b border-subtle px-3 py-2 text-[11.5px] font-semibold text-primary">
            <span>{t('history.templatesSection')}</span>
            <span className="font-mono text-[10.5px] text-muted">{filteredTpls.length}</span>
          </div>
          <div className="min-h-0 flex-1 space-y-1.5 overflow-y-auto p-2.5">
            {filteredTpls.length === 0 ? (
              <HistoryEmptyState
                packId={packId}
                icon="resume-session"
                title={t('history.emptyTemplates')}
              />
            ) : (
              filteredTpls.map((tpl) => (
                <div
                  key={tpl.id}
                  className="skin-list-item flex items-center justify-between gap-2 rounded-skin-sm border border-subtle/60 bg-surface/55 px-2.5 py-2"
                >
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-[12px] font-medium text-primary">{tpl.name}</div>
                    <div className="mt-0.5 truncate font-mono text-[10.5px] text-muted">
                      {tpl.layout.tabs.length} views · {tpl.updatedAt}
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    <button
                      type="button"
                      onClick={() => handleApplyLayout(tpl.layout, tpl.name)}
                      className="skin-btn-primary cursor-pointer px-2 py-1 text-[10.5px] font-medium"
                    >
                      {t('history.applyBtn')}
                    </button>
                    <button
                      type="button"
                      aria-label={t('remote.deleteBtn')}
                      data-tooltip={t('remote.deleteBtn')}
                      onClick={() =>
                        requestConfirm({
                          title: t('confirm.closeTitle'),
                          body: `${t('remote.deleteBtn')}: ${tpl.name}`,
                          confirmLabel: t('remote.deleteBtn'),
                          onConfirm: () => void onDeleteTemplate(tpl.id),
                        })
                      }
                      className="flex h-[24px] w-[24px] cursor-pointer items-center justify-center rounded-skin-sm text-muted transition-colors hover:bg-hover hover:text-status-deleted"
                    >
                      <SkinIcon name="trash" size={14} packId={packId} />
                    </button>
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
