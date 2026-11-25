import { useCallback, useEffect, useState } from 'react';

import { useI18n } from '@/core/i18n';
import { useToastStore } from '@/core/toast';
import { SkinIcon } from '@/design-system/icons';
import { usePresence } from '@/design-system/primitives';
import { useTerminalStore } from '@/features/terminal';
import { useWorkspaceStore } from '@/features/workspace';
import { useSkinStore } from '@/skins';
import { AiSessionsPane } from './AiSessionsPane';
import { CommandHistoryPane, DraftHistoryPane } from './OmniHistoryPanes';
import { type HistoryCenterTab, useHistoryStore } from './store';

const TAB_DEFS: Array<{
  id: HistoryCenterTab;
  labelKey: 'history.tabSessions' | 'history.tabCommands' | 'history.tabDrafts';
}> = [
  { id: 'sessions', labelKey: 'history.tabSessions' },
  { id: 'commands', labelKey: 'history.tabCommands' },
  { id: 'drafts', labelKey: 'history.tabDrafts' },
];

export function HistoryCenterModal() {
  const { t } = useI18n();
  const packId = useSkinStore((s) => s.activeSkin.icons.packId);
  const projectRoot = useWorkspaceStore((s) => s.projectRoot);
  const workspaceKind = useWorkspaceStore((s) => s.workspaceKind);
  const isWelcomeMode = projectRoot === null && workspaceKind === 'welcome';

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
  const detailError = useHistoryStore((s) => s.detailError);
  const commands = useHistoryStore((s) => s.commands);
  const drafts = useHistoryStore((s) => s.drafts);
  const loading = useHistoryStore((s) => s.loading);
  const error = useHistoryStore((s) => s.error);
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

  const writeRawToActivePane = useTerminalStore((s) => s.writeRawToActivePane);
  const showToast = useToastStore((s) => s.showToast);

  const { mounted, phase } = usePresence(open, 150);
  const [searchQuery, setSearchQuery] = useState('');

  useEffect(() => {
    if (open) {
      setSearchQuery(initialQuery);
    } else {
      setSearchQuery('');
    }
  }, [open, initialQuery]);

  const effectiveScope = projectRoot ? (scope === 'global' ? 'project' : scope) : 'global';

  const triggerReload = useCallback(() => {
    if (activeTab === 'sessions') {
      void loadSessions(projectRoot, searchQuery, effectiveScope, cliFilter);
    } else if (activeTab === 'commands') {
      void loadCommands(projectRoot, searchQuery, failedOnly);
    } else {
      void loadDrafts(projectRoot, searchQuery);
    }
  }, [
    activeTab,
    cliFilter,
    effectiveScope,
    failedOnly,
    loadCommands,
    loadDrafts,
    loadSessions,
    projectRoot,
    searchQuery,
  ]);

  useEffect(() => {
    if (!open) return;
    const timer = setTimeout(triggerReload, 120);
    return () => clearTimeout(timer);
  }, [open, triggerReload]);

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

  if (!mounted) return null;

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
          {loading ? (
            <SkinIcon
              name="resume-session"
              size={14}
              packId={packId}
              className="shrink-0 animate-spin text-accent-alt"
            />
          ) : null}
        </div>

        {activeTab === 'sessions' ? (
          <AiSessionsPane
            packId={packId}
            hasProject={Boolean(projectRoot)}
            isWelcomeMode={isWelcomeMode}
            scope={effectiveScope}
            cliFilter={cliFilter}
            sessions={aiSessions}
            selectedId={selectedSessionId}
            detail={selectedSessionDetail}
            loading={loading}
            error={error}
            detailLoading={detailLoading}
            detailError={detailError}
            onChangeScope={setScope}
            onChangeCli={setCliFilter}
            onSelectSession={(id) => void selectSession(id)}
            onTogglePin={(id) => void togglePinSession(id)}
            onRetryList={triggerReload}
            onRetryDetail={() => void selectSession(selectedSessionId)}
            onCloseModal={() => setOpen(false)}
          />
        ) : activeTab === 'commands' ? (
          <CommandHistoryPane
            packId={packId}
            commands={commands}
            failedOnly={failedOnly}
            loading={loading}
            error={error}
            onRetry={triggerReload}
            onToggleFailedOnly={setFailedOnly}
            onDelete={(id) => void deleteCommand(id)}
            onCloseModal={() => setOpen(false)}
          />
        ) : (
          <DraftHistoryPane
            packId={packId}
            drafts={drafts}
            loading={loading}
            error={error}
            onRetry={triggerReload}
            onDelete={(id) => void deleteDraft(id)}
            onCloseModal={() => setOpen(false)}
          />
        )}
      </div>
    </div>
  );
}
