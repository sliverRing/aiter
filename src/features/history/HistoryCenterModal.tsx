import { useEffect, useState } from 'react';

import type { NamedLayoutTemplate, WorkspaceSnapshotRecord } from '@/core/contracts/generated';
import { formatAppError, useI18n } from '@/core/i18n';
import { normalizeIpcError } from '@/core/ipc';
import { SkinIcon } from '@/design-system/icons';
import { usePresence } from '@/design-system/primitives';
import { captureLayoutWithGhostTails, useTerminalStore } from '@/features/terminal';
import { useWorkspaceStore } from '@/features/workspace';
import { useSkinStore } from '@/skins';
import { AiSessionsPane } from './AiSessionsPane';
import { LayoutTemplateList, SnapshotList } from './HistoryLists';
import { CommandHistoryPane, DraftHistoryPane } from './OmniHistoryPanes';
import { type HistoryCenterTab, useHistoryStore } from './store';

const TAB_DEFS: Array<{
  id: HistoryCenterTab;
  labelKey:
    | 'history.tabSessions'
    | 'history.tabCommands'
    | 'history.tabDrafts'
    | 'history.tabSnapshots'
    | 'history.tabLayouts';
}> = [
  { id: 'sessions', labelKey: 'history.tabSessions' },
  { id: 'commands', labelKey: 'history.tabCommands' },
  { id: 'drafts', labelKey: 'history.tabDrafts' },
  { id: 'snapshots', labelKey: 'history.tabSnapshots' },
  { id: 'layouts', labelKey: 'history.tabLayouts' },
];

export function HistoryCenterModal() {
  const { t } = useI18n();
  const packId = useSkinStore((s) => s.activeSkin.icons.packId);
  const projectRoot = useWorkspaceStore((s) => s.projectRoot);
  const workspaceKind = useWorkspaceStore((s) => s.workspaceKind);
  const isWorkspaceActive = projectRoot !== null || workspaceKind === 'scratch-home';

  const open = useHistoryStore((s) => s.open);
  const activeTab = useHistoryStore((s) => s.activeTab);
  const initialQuery = useHistoryStore((s) => s.initialQuery);
  const scope = useHistoryStore((s) => s.scope);
  const cliFilter = useHistoryStore((s) => s.cliFilter);
  const failedOnly = useHistoryStore((s) => s.failedOnly);
  const aiSessions = useHistoryStore((s) => s.aiSessions);
  const selectedSessionId = useHistoryStore((s) => s.selectedSessionId);
  const selectedSessionDetail = useHistoryStore((s) => s.selectedSessionDetail);
  const detailLoading = useHistoryStore((s) => s.detailLoading);
  const commands = useHistoryStore((s) => s.commands);
  const drafts = useHistoryStore((s) => s.drafts);
  const snapshots = useHistoryStore((s) => s.snapshots);
  const layouts = useHistoryStore((s) => s.layouts);
  const loading = useHistoryStore((s) => s.loading);
  const setOpen = useHistoryStore((s) => s.setOpen);
  const setActiveTab = useHistoryStore((s) => s.setActiveTab);
  const setScope = useHistoryStore((s) => s.setScope);
  const setCliFilter = useHistoryStore((s) => s.setCliFilter);
  const setFailedOnly = useHistoryStore((s) => s.setFailedOnly);
  const loadSessions = useHistoryStore((s) => s.loadSessions);
  const selectSession = useHistoryStore((s) => s.selectSession);
  const togglePinSession = useHistoryStore((s) => s.togglePinSession);
  const loadCommands = useHistoryStore((s) => s.loadCommands);
  const deleteCommand = useHistoryStore((s) => s.deleteCommand);
  const loadDrafts = useHistoryStore((s) => s.loadDrafts);
  const deleteDraft = useHistoryStore((s) => s.deleteDraft);
  const load = useHistoryStore((s) => s.load);
  const saveSnapshot = useHistoryStore((s) => s.saveSnapshot);
  const togglePin = useHistoryStore((s) => s.togglePin);
  const deleteSnapshot = useHistoryStore((s) => s.deleteSnapshot);
  const saveLayout = useHistoryStore((s) => s.saveLayout);
  const deleteLayout = useHistoryStore((s) => s.deleteLayout);

  const applyLayoutSnapshot = useTerminalStore((s) => s.applyLayoutSnapshot);
  const writeRawToActivePane = useTerminalStore((s) => s.writeRawToActivePane);
  const showToast = useTerminalStore((s) => s.showToast);

  const { mounted, phase } = usePresence(open && isWorkspaceActive, 150);
  const [searchQuery, setSearchQuery] = useState('');
  const [labelDraft, setLabelDraft] = useState('');
  const [layoutNameDraft, setLayoutNameDraft] = useState('');
  const [globalScope, setGlobalScope] = useState(false);

  useEffect(() => {
    if (open) {
      setSearchQuery(initialQuery);
    } else {
      setSearchQuery('');
    }
  }, [open, initialQuery]);

  useEffect(() => {
    if (!open || !isWorkspaceActive) return;
    if (activeTab === 'snapshots' || activeTab === 'layouts') {
      void load(projectRoot);
      return;
    }
    const timer = setTimeout(() => {
      if (activeTab === 'sessions') {
        void loadSessions(projectRoot, searchQuery, scope, cliFilter);
      } else if (activeTab === 'commands') {
        void loadCommands(projectRoot, searchQuery, failedOnly);
      } else if (activeTab === 'drafts') {
        void loadDrafts(projectRoot, searchQuery);
      }
    }, 120);
    return () => clearTimeout(timer);
  }, [
    open,
    isWorkspaceActive,
    activeTab,
    projectRoot,
    searchQuery,
    scope,
    cliFilter,
    failedOnly,
    load,
    loadSessions,
    loadCommands,
    loadDrafts,
  ]);

  useEffect(() => {
    if (!mounted) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [mounted, setOpen]);

  if (!mounted || !isWorkspaceActive) return null;

  const handleSaveSnapshot = async () => {
    if (!projectRoot) return;
    try {
      const term = useTerminalStore.getState();
      const layout = await captureLayoutWithGhostTails(term.tabs, term.activeTabId, term.panes);
      await saveSnapshot(projectRoot, layout, labelDraft.trim() || null, true);
      setLabelDraft('');
      showToast(t('history.snapshotSavedToast'), 'info');
    } catch (err: unknown) {
      showToast(formatAppError(normalizeIpcError(err)), 'error');
    }
  };

  const handleSaveLayout = async () => {
    const trimmed = layoutNameDraft.trim();
    if (!trimmed) return;
    try {
      const term = useTerminalStore.getState();
      const layout = await captureLayoutWithGhostTails(term.tabs, term.activeTabId, term.panes);
      const scopeRoot = globalScope || !projectRoot ? null : projectRoot;
      await saveLayout(trimmed, scopeRoot, layout);
      setLayoutNameDraft('');
      showToast(t('history.layoutSavedToast', { name: trimmed }), 'info');
    } catch (err: unknown) {
      showToast(formatAppError(normalizeIpcError(err)), 'error');
    }
  };

  const handleRestoreSnapshot = (item: WorkspaceSnapshotRecord) => {
    applyLayoutSnapshot(item.layout);
    setOpen(false);
    showToast(t('history.snapshotRestoredToast'), 'info');
  };

  const handleApplyLayout = (item: NamedLayoutTemplate) => {
    applyLayoutSnapshot(item.layout);
    setOpen(false);
    showToast(t('history.layoutAppliedToast', { name: item.name }), 'info');
  };

  return (
    <div
      data-phase={phase}
      className="overlay-backdrop fixed inset-0 z-50 flex items-center justify-center bg-app/55 px-4 backdrop-blur-xs"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) setOpen(false);
      }}
    >
      <div
        data-phase={phase}
        className="overlay-sheet glass-surface skin-modal flex h-[78vh] w-full max-w-[920px] flex-col rounded-skin-md p-4"
      >
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 font-display text-[13px] font-semibold text-primary">
            <SkinIcon name="resume-session" size={16} packId={packId} className="text-accent-alt" />
            <span>{t('history.modalTitle')}</span>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            {TAB_DEFS.map((tab) => {
              const active = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setActiveTab(tab.id)}
                  className={[
                    'glass-pill cursor-pointer rounded-skin-sm px-2.5 py-1 text-[11px] font-medium transition-colors',
                    active ? 'bg-active text-primary' : 'text-secondary hover:text-primary',
                  ].join(' ')}
                >
                  {t(tab.labelKey)}
                </button>
              );
            })}
            <button
              type="button"
              aria-label={t('common.close')}
              onClick={() => setOpen(false)}
              className="cursor-pointer rounded-skin-sm p-1 text-muted hover:bg-hover hover:text-primary"
            >
              <SkinIcon name="close" size={14} packId={packId} />
            </button>
          </div>
        </div>

        {activeTab === 'sessions' || activeTab === 'commands' || activeTab === 'drafts' ? (
          <div className="mb-3 flex items-center gap-2 rounded-skin-sm border border-subtle bg-terminal px-2.5 py-1.5">
            <SkinIcon name="search" size={14} packId={packId} className="shrink-0 text-muted" />
            <input
              type="text"
              // biome-ignore lint/a11y/noAutofocus: modal search focuses immediately for instant FTS5 query
              autoFocus
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              onKeyDown={(e) => {
                if (activeTab !== 'commands' || e.nativeEvent.isComposing) return;
                const first = commands[0];
                if (!first) return;
                if (e.key === 'Tab') {
                  e.preventDefault();
                  if (writeRawToActivePane(first.command)) {
                    setOpen(false);
                    showToast(t('history.cmdFilledToast'), 'info');
                  } else showToast(t('draft.noRunningPane'), 'error');
                } else if (e.key === 'Enter') {
                  e.preventDefault();
                  if (writeRawToActivePane(`${first.command}\r`)) {
                    setOpen(false);
                    showToast(t('history.cmdExecutedToast'), 'info');
                  } else showToast(t('draft.noRunningPane'), 'error');
                }
              }}
              placeholder={t('history.searchPlaceholder')}
              className="min-w-0 flex-1 bg-transparent text-[12px] text-primary placeholder:text-muted outline-none"
            />
          </div>
        ) : activeTab === 'snapshots' && projectRoot ? (
          <div className="mb-3 flex items-center gap-2">
            <input
              type="text"
              value={labelDraft}
              onChange={(e) => setLabelDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.nativeEvent.isComposing) void handleSaveSnapshot();
              }}
              placeholder={t('history.saveSnapshotPlaceholder')}
              className="skin-input min-w-0 flex-1 px-2.5 py-1.5 text-[12px] text-primary placeholder:text-muted outline-none"
            />
            <button
              type="button"
              onClick={() => void handleSaveSnapshot()}
              className="skin-btn-primary shrink-0 cursor-pointer px-3 py-1.5 text-[11px] font-medium"
            >
              {t('history.saveSnapshotBtn')}
            </button>
          </div>
        ) : activeTab === 'layouts' ? (
          <div className="mb-3 flex items-center gap-2">
            <input
              type="text"
              value={layoutNameDraft}
              onChange={(e) => setLayoutNameDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.nativeEvent.isComposing) void handleSaveLayout();
              }}
              placeholder={t('history.saveLayoutPlaceholder')}
              className="skin-input min-w-0 flex-1 px-2.5 py-1.5 text-[12px] text-primary placeholder:text-muted outline-none"
            />
            {projectRoot ? (
              <button
                type="button"
                onClick={() => setGlobalScope((v) => !v)}
                className="glass-pill shrink-0 cursor-pointer rounded-skin-sm px-2.5 py-1.5 text-[11px] text-secondary hover:text-primary"
              >
                {t(globalScope ? 'history.scopeGlobal' : 'history.scopeProject')}
              </button>
            ) : null}
            <button
              type="button"
              disabled={!layoutNameDraft.trim()}
              onClick={() => void handleSaveLayout()}
              className="skin-btn-primary shrink-0 cursor-pointer px-3 py-1.5 text-[11px] font-medium disabled:opacity-45"
            >
              {t('history.saveLayoutBtn')}
            </button>
          </div>
        ) : null}

        {activeTab === 'sessions' ? (
          <AiSessionsPane
            packId={packId}
            hasProject={Boolean(projectRoot)}
            scope={scope}
            cliFilter={cliFilter}
            sessions={aiSessions}
            selectedId={selectedSessionId}
            detail={selectedSessionDetail}
            loading={loading}
            detailLoading={detailLoading}
            onChangeScope={setScope}
            onChangeCli={setCliFilter}
            onSelectSession={(id) => void selectSession(id)}
            onTogglePin={(id) => void togglePinSession(id)}
            onCloseModal={() => setOpen(false)}
          />
        ) : activeTab === 'commands' ? (
          <CommandHistoryPane
            packId={packId}
            commands={commands}
            failedOnly={failedOnly}
            loading={loading}
            onToggleFailedOnly={setFailedOnly}
            onDelete={(id) => void deleteCommand(id)}
            onCloseModal={() => setOpen(false)}
          />
        ) : activeTab === 'drafts' ? (
          <DraftHistoryPane
            packId={packId}
            drafts={drafts}
            loading={loading}
            onDelete={(id) => void deleteDraft(id)}
            onCloseModal={() => setOpen(false)}
          />
        ) : (
          <div className="min-h-[200px] flex-1 overflow-y-auto pr-0.5">
            {loading ? (
              <div className="py-10 text-center text-[12px] text-muted">{t('peek.loading')}</div>
            ) : activeTab === 'snapshots' ? (
              <SnapshotList
                packId={packId}
                hasProject={Boolean(projectRoot)}
                snapshots={snapshots}
                onRestore={handleRestoreSnapshot}
                onTogglePin={(id) => void togglePin(id)}
                onDelete={(id) => void deleteSnapshot(id)}
              />
            ) : (
              <LayoutTemplateList
                packId={packId}
                layouts={layouts}
                onApply={handleApplyLayout}
                onDelete={(id) => void deleteLayout(id)}
              />
            )}
          </div>
        )}
      </div>
    </div>
  );
}
