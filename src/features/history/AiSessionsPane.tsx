import { useState } from 'react';

import type {
  ActiveAiSessionLocation,
  AiSessionDeleteResult,
  AiSessionDetail,
  AiSessionSummary,
  CliIconId,
  HistoryScope,
  SessionCliKind,
  SkinDefinition,
} from '@/core/contracts/generated';
import { formatAppError, useI18n } from '@/core/i18n';
import { historyAiSessionFocusActive, normalizeIpcError } from '@/core/ipc';
import { useToastStore } from '@/core/toast';
import { isSameOrSubPath, normalizeLocalFsPath, resolveHomeFallback } from '@/core/utils';
import { CliBrandEmblem, SkinIcon } from '@/design-system/icons';
import { SegmentedControl } from '@/design-system/primitives';
import { usePresetStore } from '@/features/presets';
import {
  findOpenPaneByAiSession,
  findPresetForSessionCli,
  useTerminalStore,
  writeCrossWindowExactLaunch,
} from '@/features/terminal';
import { useWorkspaceStore } from '@/features/workspace';
import {
  HistoryEmptyState,
  HistoryErrorState,
  HistoryListSkeleton,
  SessionDetailSkeleton,
} from './HistoryStateViews';

type PackId = SkinDefinition['icons']['packId'];

const CLI_ICON_MAP: Record<SessionCliKind, CliIconId> = {
  claude: 'cli-claude',
  codex: 'cli-codex',
  antigravity: 'cli-antigravity',
  opencode: 'cli-opencode',
};

function formatShortTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString(undefined, {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export interface AiSessionsPaneProps {
  packId: PackId;
  hasProject: boolean;
  isWelcomeMode: boolean;
  scope: HistoryScope;
  cliFilter: SessionCliKind | null;
  sessions: AiSessionSummary[];
  activeSessions?: ActiveAiSessionLocation[] | undefined;
  deletingSessionId?: string | null | undefined;
  selectedId: string | null;
  detail: AiSessionDetail | null;
  loading: boolean;
  error: string | null;
  detailLoading: boolean;
  detailError: string | null;
  onChangeScope: (scope: HistoryScope) => void;
  onChangeCli: (cli: SessionCliKind | null) => void;
  onSelectSession: (id: string) => void;
  onTogglePin: (id: string) => void;
  onRefreshActive?: (() => void) | undefined;
  onDeleteSession?: ((id: string) => Promise<AiSessionDeleteResult>) | undefined;
  onRetryList: () => void;
  onRetryDetail: () => void;
  onCloseModal: () => void;
}

export function AiSessionsPane({
  packId,
  hasProject,
  isWelcomeMode,
  scope,
  cliFilter,
  sessions,
  activeSessions = [],
  deletingSessionId = null,
  selectedId,
  detail,
  loading,
  error,
  detailLoading,
  detailError,
  onChangeScope,
  onChangeCli,
  onSelectSession,
  onTogglePin,
  onRefreshActive,
  onDeleteSession,
  onRetryList,
  onRetryDetail,
  onCloseModal,
}: AiSessionsPaneProps) {
  const { t } = useI18n();
  const [expandedInjected, setExpandedInjected] = useState<Record<string, boolean>>({});
  const presets = usePresetStore((s) => s.presets);
  const detectMap = usePresetStore((s) => s.detectMap);
  const workspaceKind = useWorkspaceStore((s) => s.workspaceKind);
  const windowLabel = useWorkspaceStore((s) => s.windowLabel);
  const dbTerminalOpen = useWorkspaceStore((s) => s.dbTerminalOpen);
  const setDbTerminalOpen = useWorkspaceStore((s) => s.setDbTerminalOpen);
  const homeDir = useWorkspaceStore((s) => s.homeDir);
  const projectRoot = useWorkspaceStore((s) => s.projectRoot);
  const openProjectWindow = useWorkspaceStore((s) => s.openProjectWindow);
  const requestConfirm = useWorkspaceStore((s) => s.requestConfirm);
  const tabs = useTerminalStore((s) => s.tabs);
  const panes = useTerminalStore((s) => s.panes);
  const focusTabPane = useTerminalStore((s) => s.focusTabPane);
  const launchExactAiSession = useTerminalStore((s) => s.launchExactAiSession);
  const initForScratch = useTerminalStore((s) => s.initForScratch);
  const terminalTabCount = useTerminalStore((s) => s.tabs.length);
  const setPendingExactLaunch = useTerminalStore((s) => s.setPendingExactLaunch);
  const sendBracketedTextToActivePane = useTerminalStore((s) => s.sendBracketedTextToActivePane);
  const showToast = useToastStore((s) => s.showToast);

  const launchInCurrentWindow = (
    summary: AiSessionSummary,
    opts: { split?: boolean; fork?: boolean },
    targetCwd: string | null,
  ) => {
    const preset = findPresetForSessionCli(presets, summary.cliType);
    if (!preset) {
      showToast(t('history.presetMissingToast', { cli: summary.cliType }), 'error');
      return;
    }
    const launched = launchExactAiSession(preset, summary.sessionId, targetCwd, {
      ...opts,
      title: summary.title,
      detectResult: detectMap[preset.id],
    });
    if (launched) {
      onCloseModal();
      showToast(
        t(opts.fork ? 'history.sessionForkedToast' : 'history.sessionResumedToast', {
          title: summary.title,
        }),
        'info',
      );
    }
  };

  const openCrossWindowOrReplace = (
    summary: AiSessionSummary,
    opts: { split?: boolean; fork?: boolean },
    targetCwd: string,
    mode: 'replace' | 'new-window',
  ) => {
    const payload = {
      cliType: summary.cliType,
      sessionId: summary.sessionId,
      cwd: targetCwd,
      title: summary.title,
      fork: Boolean(opts.fork),
    };
    if (mode === 'replace') {
      setPendingExactLaunch(payload);
    }
    onCloseModal();
    void openProjectWindow(targetCwd, mode)
      .then((res) => {
        if (res.windowLabel === windowLabel) {
          if (mode === 'new-window') {
            launchInCurrentWindow(summary, opts, targetCwd);
          }
          return;
        }
        if (mode === 'replace') {
          setPendingExactLaunch(null);
        }
        writeCrossWindowExactLaunch(res.windowLabel, payload);
      })
      .catch((err: unknown) => {
        if (mode === 'replace') {
          setPendingExactLaunch(null);
        }
        showToast(formatAppError(normalizeIpcError(err)), 'error');
      });
  };

  const findActiveLocation = (summary: AiSessionSummary) => {
    const localMatch = findOpenPaneByAiSession(tabs, panes, summary.sessionId, summary.cliType);
    if (localMatch) {
      return {
        isLocal: true,
        windowLabel,
        tabId: localMatch.tabId,
        paneId: localMatch.paneId,
        running: localMatch.running,
      };
    }
    const remote = activeSessions.find(
      (entry) =>
        entry.sessionId === summary.sessionId &&
        (entry.cliType === null || entry.cliType === summary.cliType),
    );
    if (!remote) return null;
    return {
      isLocal: remote.windowLabel === windowLabel,
      windowLabel: remote.windowLabel,
      tabId: remote.tabId,
      paneId: remote.paneId,
      running: remote.running,
    };
  };

  const jumpToActiveSession = async (loc: NonNullable<ReturnType<typeof findActiveLocation>>) => {
    if (loc.isLocal) {
      if (workspaceKind === 'database-workbench' && !dbTerminalOpen) {
        setDbTerminalOpen(true);
      }
      if (focusTabPane(loc.tabId, loc.paneId)) {
        onCloseModal();
        showToast(t('history.jumpedToActiveToast'), 'info');
        return;
      }
      onRefreshActive?.();
      return;
    }
    try {
      const focused = await historyAiSessionFocusActive(loc.windowLabel, loc.tabId, loc.paneId);
      if (focused) {
        onCloseModal();
        showToast(t('history.jumpedToActiveToast'), 'info');
      } else {
        onRefreshActive?.();
      }
    } catch (err: unknown) {
      onRefreshActive?.();
      showToast(formatAppError(normalizeIpcError(err)), 'error');
    }
  };

  const confirmDeleteSession = (summary: AiSessionSummary) => {
    if (!onDeleteSession || deletingSessionId === summary.id) return;
    if (findActiveLocation(summary)) {
      showToast(t('history.deleteActiveBlockedHint'), 'error');
      return;
    }
    requestConfirm({
      title: t('history.deleteSessionConfirmTitle'),
      body: t(
        summary.cliType === 'opencode'
          ? 'history.deleteOpencodeConfirmBody'
          : 'history.deleteSessionConfirmBody',
        { title: summary.title },
      ),
      confirmLabel: t('history.deleteSessionConfirmBtn'),
      onConfirm: async () => {
        try {
          const res = await onDeleteSession(summary.id);
          const toastKey =
            res.outcome === 'trashedSource'
              ? 'history.sessionDeletedTrashToast'
              : res.outcome === 'deletedViaCli'
                ? 'history.sessionDeletedToast'
                : 'history.sessionHiddenToast';
          showToast(t(toastKey, { title: summary.title }), 'info');
        } catch (err: unknown) {
          onRefreshActive?.();
          showToast(formatAppError(normalizeIpcError(err)), 'error');
        }
      },
    });
  };

  const launchSession = (summary: AiSessionSummary, opts: { split?: boolean; fork?: boolean }) => {
    if (!opts.fork) {
      const activeLoc = findActiveLocation(summary);
      if (activeLoc) {
        void jumpToActiveSession(activeLoc);
        return;
      }
    }
    const isWinProject = /^[A-Za-z]:[\\/]/.test(projectRoot ?? '');
    const normalizedCwd = normalizeLocalFsPath(summary.cwd, isWinProject || undefined);
    if (isWelcomeMode) {
      if (!normalizedCwd) {
        showToast(t('history.missingProjectCwdToast'), 'error');
        return;
      }
      openCrossWindowOrReplace(summary, opts, normalizedCwd, 'replace');
      return;
    }
    const isNonLocalWorkspace =
      workspaceKind === 'ssh-workbench' ||
      workspaceKind === 'database-workbench' ||
      workspaceKind === 'remote-sftp';
    if (
      normalizedCwd &&
      (isNonLocalWorkspace || (projectRoot && !isSameOrSubPath(summary.cwd, projectRoot)))
    ) {
      openCrossWindowOrReplace(summary, opts, normalizedCwd, 'new-window');
      return;
    }
    if (workspaceKind === 'database-workbench' && !dbTerminalOpen) {
      setDbTerminalOpen(true);
      if (terminalTabCount === 0) {
        initForScratch(presets, resolveHomeFallback(homeDir));
      }
    }
    launchInCurrentWindow(summary, opts, normalizedCwd || projectRoot);
  };

  const feedExcerpt = (content: string) => {
    if (sendBracketedTextToActivePane(content)) {
      onCloseModal();
      showToast(t('history.excerptInjectedToast'), 'info');
    } else {
      showToast(t('draft.noRunningPane'), 'error');
    }
  };

  const scopeOptions: Array<{ id: HistoryScope; label: string }> = hasProject
    ? [
        { id: 'project', label: t('history.scopeProject') },
        { id: 'worktrees', label: t('history.scopeWorktrees') },
        { id: 'global', label: t('history.scopeAllProjects') },
      ]
    : [];

  const cliOptions: Array<{ id: SessionCliKind | null; label: string }> = [
    { id: null, label: t('history.cliAll') },
    { id: 'claude', label: 'Claude' },
    { id: 'codex', label: 'Codex' },
    { id: 'antigravity', label: 'Antigravity' },
    { id: 'opencode', label: 'OpenCode' },
  ];

  const activeSummary = detail?.summary ?? sessions.find((s) => s.id === selectedId) ?? null;
  const activeSummaryLoc = activeSummary ? findActiveLocation(activeSummary) : null;
  const canFork =
    activeSummary?.cliType === 'claude' ||
    activeSummary?.cliType === 'codex' ||
    activeSummary?.cliType === 'opencode';

  const resolveInjectedTitle = (label: string | null | undefined) => {
    if (label === 'agents_md') return t('history.injectedAgentsMd');
    if (label === 'environment_context') return t('history.injectedEnvContext');
    if (label === 'system_instructions') return t('history.injectedSystem');
    if (label === 'local_command') return t('history.injectedLocalCmd');
    return t('history.injectedContextLabel');
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center">
          {hasProject ? (
            <SegmentedControl
              size="md"
              value={scope}
              onChange={onChangeScope}
              ariaLabel={t('history.scopeAllProjects')}
              options={scopeOptions}
            />
          ) : (
            <span className="glass-pill inline-flex h-[30px] items-center rounded-skin-sm bg-active px-3 text-[12px] font-medium text-primary">
              {t('history.scopeAllProjects')}
            </span>
          )}
        </div>
        <SegmentedControl
          size="md"
          value={cliFilter ?? '__all__'}
          onChange={(val) => onChangeCli(val === '__all__' ? null : (val as SessionCliKind))}
          ariaLabel={t('settings.tabCli')}
          options={cliOptions.map((opt) => ({
            id: opt.id ?? '__all__',
            label: opt.label,
          }))}
        />
      </div>

      <div className="grid min-h-0 flex-1 grid-cols-1 gap-3 md:grid-cols-12">
        <div className="flex min-h-0 flex-col space-y-1 overflow-y-auto pr-1 md:col-span-5">
          {loading && sessions.length === 0 ? (
            <HistoryListSkeleton rows={6} />
          ) : error && sessions.length === 0 ? (
            <HistoryErrorState packId={packId} message={error} onRetry={onRetryList} />
          ) : sessions.length === 0 ? (
            <HistoryEmptyState
              packId={packId}
              icon="resume-session"
              title={t('history.emptySessions')}
            />
          ) : (
            <div className={loading ? 'space-y-1 opacity-65 transition-opacity' : 'space-y-1'}>
              {sessions.map((item) => {
                const active = item.id === activeSummary?.id;
                const itemActiveLoc = findActiveLocation(item);
                return (
                  <button
                    key={item.id}
                    type="button"
                    data-active={active ? 'true' : 'false'}
                    onClick={() => onSelectSession(item.id)}
                    className={[
                      'skin-list-item flex w-full cursor-pointer items-start gap-2 rounded-skin-sm border px-2.5 py-2 text-left',
                      active ? 'border-strong bg-active' : 'border-subtle',
                    ].join(' ')}
                  >
                    <CliBrandEmblem icon={CLI_ICON_MAP[item.cliType]} size="sm" />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <span className="truncate font-display text-[12px] font-medium text-primary">
                          {item.title}
                        </span>
                        {itemActiveLoc ? (
                          <span className="inline-flex shrink-0 items-center gap-1 rounded-[4px] border border-status-running/35 bg-status-running/15 px-1.5 py-0.5 text-[10px] font-medium text-status-running">
                            <span className="h-1.5 w-1.5 rounded-full bg-status-running" />
                            {t('history.activeBadge')}
                          </span>
                        ) : null}
                        {item.pinned ? (
                          <SkinIcon
                            name="pin"
                            size={14}
                            packId={packId}
                            className="shrink-0 text-accent-alt"
                          />
                        ) : null}
                      </div>
                      <div className="mt-0.5 flex items-center gap-1.5 text-[10px] text-muted">
                        <span>{formatShortTime(item.updatedAt)}</span>
                        <span>·</span>
                        <span>{t('history.messagesCount', { count: item.messageCount })}</span>
                        {item.gitBranch ? (
                          <>
                            <span>·</span>
                            <span className="truncate text-secondary">{item.gitBranch}</span>
                          </>
                        ) : null}
                      </div>
                      <div className="mt-0.5 truncate font-mono text-[10px] text-muted">
                        {item.cwd}
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        <div className="flex min-h-0 flex-col rounded-skin-sm border border-subtle bg-terminal/65 md:col-span-7">
          {!activeSummary ? (
            <div className="my-auto px-6 text-center text-[12px] text-muted">
              {t('history.selectSessionHint')}
            </div>
          ) : (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-subtle px-3 py-2">
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <span className="truncate font-display text-[12px] font-semibold text-primary">
                      {activeSummary.title}
                    </span>
                    {activeSummaryLoc ? (
                      <span className="inline-flex shrink-0 items-center gap-1 rounded-[4px] border border-status-running/35 bg-status-running/15 px-1.5 py-0.5 text-[10px] font-medium text-status-running">
                        <span className="h-1.5 w-1.5 rounded-full bg-status-running" />
                        {t('history.activeBadge')}
                      </span>
                    ) : null}
                    {activeSummary.archived ? (
                      <span className="shrink-0 rounded-[4px] bg-active px-1.5 py-0.5 text-[10px] text-accent-alt">
                        {t('history.archivedBadge')}
                      </span>
                    ) : null}
                  </div>
                  <div className="truncate font-mono text-[10px] text-muted">
                    {activeSummary.sessionId}
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-1">
                  <button
                    type="button"
                    aria-label={t(
                      activeSummary.pinned ? 'history.unpinArchiveAria' : 'history.pinArchiveAria',
                    )}
                    data-tooltip={t(
                      activeSummary.pinned ? 'history.unpinArchiveAria' : 'history.pinArchiveAria',
                    )}
                    onClick={() => onTogglePin(activeSummary.id)}
                    className={[
                      'cursor-pointer rounded-skin-sm p-1 transition-colors',
                      activeSummary.pinned
                        ? 'bg-active text-accent-alt'
                        : 'text-muted hover:bg-hover hover:text-primary',
                    ].join(' ')}
                  >
                    <SkinIcon
                      name={activeSummary.pinned ? 'pin' : 'pin-default'}
                      size={14}
                      packId={packId}
                    />
                  </button>
                  <button
                    type="button"
                    aria-label={t('history.deleteSessionAria')}
                    aria-disabled={Boolean(activeSummaryLoc)}
                    data-tooltip={t(
                      activeSummaryLoc
                        ? 'history.deleteActiveBlockedHint'
                        : 'history.deleteSessionAria',
                    )}
                    disabled={deletingSessionId === activeSummary.id}
                    onClick={() => confirmDeleteSession(activeSummary)}
                    className={[
                      'cursor-pointer rounded-skin-sm p-1 transition-colors',
                      activeSummaryLoc
                        ? 'text-muted opacity-45 hover:bg-hover'
                        : 'text-muted hover:bg-hover hover:text-status-deleted',
                    ].join(' ')}
                  >
                    <SkinIcon name="trash" size={14} packId={packId} />
                  </button>
                  {activeSummaryLoc ? (
                    <button
                      type="button"
                      onClick={() => void jumpToActiveSession(activeSummaryLoc)}
                      className="skin-btn-primary cursor-pointer px-2.5 py-1 text-[11px] font-medium"
                    >
                      {t('history.jumpToActiveBtn')}
                    </button>
                  ) : (
                    <>
                      <button
                        type="button"
                        onClick={() => launchSession(activeSummary, {})}
                        className="skin-btn-primary cursor-pointer px-2.5 py-1 text-[11px] font-medium"
                      >
                        {t(isWelcomeMode ? 'history.openAndResumeBtn' : 'history.resumeExactBtn')}
                      </button>
                      {!isWelcomeMode ? (
                        <button
                          type="button"
                          onClick={() => launchSession(activeSummary, { split: true })}
                          className="skin-btn-secondary cursor-pointer px-2 py-1 text-[11px]"
                        >
                          {t('history.resumeSplitBtn')}
                        </button>
                      ) : null}
                    </>
                  )}
                  {canFork ? (
                    <button
                      type="button"
                      onClick={() => launchSession(activeSummary, { fork: true })}
                      className="skin-btn-secondary cursor-pointer px-2 py-1 text-[11px]"
                    >
                      {t('history.forkBtn')}
                    </button>
                  ) : null}
                </div>
              </div>

              <div className="flex min-h-0 flex-1 flex-col space-y-2 overflow-y-auto p-3">
                {detailLoading ? (
                  <SessionDetailSkeleton />
                ) : detailError ? (
                  <HistoryErrorState
                    packId={packId}
                    message={detailError}
                    onRetry={onRetryDetail}
                  />
                ) : !detail || detail.messages.length === 0 ? (
                  <HistoryEmptyState
                    packId={packId}
                    icon="resume-session"
                    title={t('history.emptyTranscript')}
                  />
                ) : (
                  detail.messages.map((msg, idx) => {
                    const rowKey = `${activeSummary.id}:${idx}`;
                    const isExpanded = Boolean(expandedInjected[rowKey]);
                    if (msg.isInjected) {
                      return (
                        <div
                          key={`${idx}-injected-${msg.timestamp ?? ''}`}
                          className="rounded-skin-sm border border-subtle/80 bg-sidebar/35 text-[11px]"
                        >
                          <button
                            type="button"
                            onClick={() =>
                              setExpandedInjected((prev) => ({ ...prev, [rowKey]: !isExpanded }))
                            }
                            className="flex w-full cursor-pointer items-center justify-between gap-2 px-2.5 py-1.5 text-left text-muted transition-colors hover:text-primary"
                          >
                            <span className="flex min-w-0 items-center gap-1.5">
                              <SkinIcon
                                name={isExpanded ? 'chevron-down' : 'chevron-right'}
                                size={14}
                                packId={packId}
                                className="shrink-0"
                              />
                              <span className="truncate font-medium text-secondary">
                                {resolveInjectedTitle(msg.injectedLabel)}
                              </span>
                              <span className="shrink-0 font-mono text-[10px] text-muted tabular-nums-strict">
                                {t('history.charsCount', { count: msg.content.length })}
                              </span>
                            </span>
                            <span className="shrink-0 text-[10px] text-accent-alt">
                              {t(isExpanded ? 'history.collapseBtn' : 'history.expandBtn')}
                            </span>
                          </button>
                          {isExpanded ? (
                            <pre className="border-t border-subtle/60 px-3 py-2 font-mono text-[11px] leading-relaxed whitespace-pre-wrap break-words text-secondary">
                              {msg.content}
                            </pre>
                          ) : null}
                        </div>
                      );
                    }
                    return (
                      <div
                        key={`${idx}-${msg.role}-${msg.timestamp ?? ''}`}
                        className={[
                          'group/msg rounded-skin-sm border px-3 py-2 text-[12px]',
                          msg.role === 'user'
                            ? 'border-strong bg-active/45'
                            : 'border-subtle bg-sidebar/55',
                        ].join(' ')}
                      >
                        <div className="mb-1 flex items-center justify-between gap-2 text-[10px] text-muted">
                          <span className="font-mono font-semibold uppercase text-secondary">
                            {msg.role}
                          </span>
                          {!isWelcomeMode ? (
                            <button
                              type="button"
                              onClick={() => feedExcerpt(msg.content)}
                              className="cursor-pointer rounded-[4px] px-1.5 py-0.5 text-accent-alt opacity-0 transition-opacity group-hover/msg:opacity-100 hover:bg-hover"
                            >
                              {t('history.excerptInjectBtn')}
                            </button>
                          ) : null}
                        </div>
                        <pre className="font-sans text-[12px] leading-relaxed whitespace-pre-wrap break-words text-primary">
                          {msg.content}
                        </pre>
                      </div>
                    );
                  })
                )}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
