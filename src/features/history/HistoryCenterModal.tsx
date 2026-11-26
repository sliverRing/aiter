import { useCallback, useEffect, useState } from 'react';

import { useI18n } from '@/core/i18n';
import { isImeComposing } from '@/core/shortcuts/ime';
import { useToastStore } from '@/core/toast';
import { SkinIcon } from '@/design-system/icons';
import { ModalShell, SegmentedControl, usePresence } from '@/design-system/primitives';
import { useTerminalStore } from '@/features/terminal';
import { useWorkspaceStore } from '@/features/workspace';
import { useSkinStore } from '@/skins';
import { AiSessionsPane } from './AiSessionsPane';
import { CommandHistoryPane, DraftHistoryPane } from './OmniHistoryPanes';
import { SnapshotsTemplatesPane } from './SnapshotsTemplatesPane';
import { type HistoryCenterTab, useHistoryStore } from './store';

const TAB_DEFS: Array<{
  id: HistoryCenterTab;
  labelKey:
    | 'history.tabSessions'
    | 'history.tabCommands'
    | 'history.tabDrafts'
    | 'history.tabSnapshots';
}> = [
  { id: 'sessions', labelKey: 'history.tabSessions' },
  { id: 'commands', labelKey: 'history.tabCommands' },
  { id: 'drafts', labelKey: 'history.tabDrafts' },
  { id: 'snapshots', labelKey: 'history.tabSnapshots' },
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
  const snapshots = useHistoryStore((s) => s.snapshots);
  const templates = useHistoryStore((s) => s.templates);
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
  const loadSnapshotsAndTemplates = useHistoryStore((s) => s.loadSnapshotsAndTemplates);
  const saveSnapshot = useHistoryStore((s) => s.saveSnapshot);
  const togglePinSnapshot = useHistoryStore((s) => s.togglePinSnapshot);
  const deleteSnapshot = useHistoryStore((s) => s.deleteSnapshot);
  const saveTemplate = useHistoryStore((s) => s.saveTemplate);
  const deleteTemplate = useHistoryStore((s) => s.deleteTemplate);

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
    } else if (activeTab === 'drafts') {
      void loadDrafts(projectRoot, searchQuery);
    } else {
      void loadSnapshotsAndTemplates(projectRoot);
    }
  }, [
    activeTab,
    cliFilter,
    effectiveScope,
    failedOnly,
    loadCommands,
    loadDrafts,
    loadSessions,
    loadSnapshotsAndTemplates,
    projectRoot,
    searchQuery,
  ]);

  useEffect(() => {
    if (!open) return;
    const timer = setTimeout(triggerReload, 120);
    return () => clearTimeout(timer);
  }, [open, triggerReload]);

  if (!mounted) return null;

  return (
    <ModalShell
      open
      onClose={() => setOpen(false)}
      phase={phase}
      maxWidthClassName="max-w-[920px]"
      sheetClassName="h-[78vh]"
      headerIcon={
        <SkinIcon name="resume-session" size={16} packId={packId} className="text-accent-alt" />
      }
      title={t('history.modalTitle')}
      headerExtra={
        <SegmentedControl
          value={activeTab}
          onChange={setActiveTab}
          ariaLabel={t('history.modalTitle')}
          options={TAB_DEFS.map((tab) => ({ id: tab.id, label: t(tab.labelKey) }))}
        />
      }
    >
      <div className="flex min-h-0 flex-1 flex-col p-4">
        <div className="mb-3 flex items-center gap-2 rounded-skin-sm border border-subtle bg-terminal px-2.5 py-1.5">
          <SkinIcon name="search" size={14} packId={packId} className="shrink-0 text-muted" />
          <input
            type="text"
            // biome-ignore lint/a11y/noAutofocus: modal search focuses immediately for instant FTS5 query
            autoFocus
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            onKeyDown={(e) => {
              if (activeTab !== 'commands' || isImeComposing(e)) return;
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

        <div
          key={activeTab}
          className="panel-content-enter flex min-h-0 flex-1 flex-col overflow-hidden"
        >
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
          ) : activeTab === 'drafts' ? (
            <DraftHistoryPane
              packId={packId}
              drafts={drafts}
              loading={loading}
              error={error}
              onRetry={triggerReload}
              onDelete={(id) => void deleteDraft(id)}
              onCloseModal={() => setOpen(false)}
            />
          ) : (
            <SnapshotsTemplatesPane
              packId={packId}
              projectRoot={projectRoot}
              snapshots={snapshots}
              templates={templates}
              query={searchQuery}
              loading={loading}
              error={error}
              onRetry={triggerReload}
              onSaveSnapshot={(layout, label) =>
                projectRoot ? saveSnapshot(projectRoot, layout, label) : Promise.resolve()
              }
              onTogglePinSnapshot={togglePinSnapshot}
              onDeleteSnapshot={deleteSnapshot}
              onSaveTemplate={(name, layout) => saveTemplate(name, layout, projectRoot)}
              onDeleteTemplate={deleteTemplate}
              onCloseModal={() => setOpen(false)}
            />
          )}
        </div>
      </div>
    </ModalShell>
  );
}
