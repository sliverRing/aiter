import type {
  AiSessionDetail,
  AiSessionSummary,
  CliIconId,
  CliPreset,
  HistoryScope,
  SessionCliKind,
  SkinDefinition,
} from '@/core/contracts/generated';
import { useI18n } from '@/core/i18n';
import { CliBrandEmblem, SkinIcon } from '@/design-system/icons';
import { usePresetStore } from '@/features/presets';
import { useTerminalStore } from '@/features/terminal';
import { useWorkspaceStore } from '@/features/workspace';

type PackId = SkinDefinition['icons']['packId'];

const CLI_ICON_MAP: Record<SessionCliKind, CliIconId> = {
  claude: 'cli-claude',
  codex: 'cli-codex',
  gemini: 'cli-custom',
};

function findMatchingPreset(presets: CliPreset[], kind: SessionCliKind): CliPreset | null {
  const byId = presets.find((p) => p.id.toLowerCase() === kind);
  if (byId) return byId;
  const byCmd = presets.find((p) => p.command.trim().split('/').pop()?.toLowerCase() === kind);
  return byCmd ?? null;
}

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
  scope: HistoryScope;
  cliFilter: SessionCliKind | null;
  sessions: AiSessionSummary[];
  selectedId: string | null;
  detail: AiSessionDetail | null;
  loading: boolean;
  detailLoading: boolean;
  onChangeScope: (scope: HistoryScope) => void;
  onChangeCli: (cli: SessionCliKind | null) => void;
  onSelectSession: (id: string) => void;
  onTogglePin: (id: string) => void;
  onCloseModal: () => void;
}

export function AiSessionsPane({
  packId,
  hasProject,
  scope,
  cliFilter,
  sessions,
  selectedId,
  detail,
  loading,
  detailLoading,
  onChangeScope,
  onChangeCli,
  onSelectSession,
  onTogglePin,
  onCloseModal,
}: AiSessionsPaneProps) {
  const { t } = useI18n();
  const presets = usePresetStore((s) => s.presets);
  const detectMap = usePresetStore((s) => s.detectMap);
  const projectRoot = useWorkspaceStore((s) => s.projectRoot);
  const launchExactAiSession = useTerminalStore((s) => s.launchExactAiSession);
  const sendBracketedTextToActivePane = useTerminalStore((s) => s.sendBracketedTextToActivePane);
  const showToast = useTerminalStore((s) => s.showToast);

  const launchSession = (summary: AiSessionSummary, opts: { split?: boolean; fork?: boolean }) => {
    const preset = findMatchingPreset(presets, summary.cliType);
    if (!preset) {
      showToast(t('history.presetMissingToast', { cli: summary.cliType }), 'error');
      return;
    }
    const launched = launchExactAiSession(preset, summary.sessionId, summary.cwd || projectRoot, {
      ...opts,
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
        { id: 'global', label: t('history.scopeGlobal') },
      ]
    : [{ id: 'global', label: t('history.scopeGlobal') }];

  const cliOptions: Array<{ id: SessionCliKind | null; label: string }> = [
    { id: null, label: t('history.cliAll') },
    { id: 'claude', label: 'Claude' },
    { id: 'codex', label: 'Codex' },
    { id: 'gemini', label: 'Gemini' },
  ];

  const activeSummary = detail?.summary ?? sessions.find((s) => s.id === selectedId) ?? null;
  const canFork = activeSummary?.cliType === 'claude' || activeSummary?.cliType === 'codex';

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1">
          {scopeOptions.map((opt) => (
            <button
              key={opt.id}
              type="button"
              onClick={() => onChangeScope(opt.id)}
              className={[
                'glass-pill cursor-pointer rounded-skin-sm px-2 py-0.5 text-[11px] transition-colors',
                scope === opt.id || (!hasProject && opt.id === 'global')
                  ? 'bg-active font-medium text-primary'
                  : 'text-secondary hover:text-primary',
              ].join(' ')}
            >
              {opt.label}
            </button>
          ))}
        </div>
        <div className="flex flex-wrap items-center gap-1">
          {cliOptions.map((opt) => (
            <button
              key={opt.id ?? 'all'}
              type="button"
              onClick={() => onChangeCli(opt.id)}
              className={[
                'glass-pill cursor-pointer rounded-skin-sm px-2 py-0.5 text-[11px] transition-colors',
                cliFilter === opt.id
                  ? 'bg-active font-medium text-accent-alt'
                  : 'text-secondary hover:text-primary',
              ].join(' ')}
            >
              {opt.label}
            </button>
          ))}
        </div>
      </div>

      <div className="grid min-h-0 flex-1 grid-cols-1 gap-3 md:grid-cols-12">
        <div className="min-h-0 space-y-1 overflow-y-auto pr-1 md:col-span-5">
          {loading && sessions.length === 0 ? (
            <div className="py-10 text-center text-[12px] text-muted">{t('peek.loading')}</div>
          ) : sessions.length === 0 ? (
            <div className="py-10 text-center text-[12px] text-muted">
              {t('history.emptySessions')}
            </div>
          ) : (
            sessions.map((item) => {
              const active = item.id === activeSummary?.id;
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
            })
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
                    onClick={() => launchSession(activeSummary, {})}
                    className="skin-btn-primary cursor-pointer px-2.5 py-1 text-[11px] font-medium"
                  >
                    {t('history.resumeExactBtn')}
                  </button>
                  <button
                    type="button"
                    onClick={() => launchSession(activeSummary, { split: true })}
                    className="skin-btn-secondary cursor-pointer px-2 py-1 text-[11px]"
                  >
                    {t('history.resumeSplitBtn')}
                  </button>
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

              <div className="min-h-0 flex-1 space-y-2 overflow-y-auto p-3">
                {detailLoading ? (
                  <div className="py-10 text-center text-[12px] text-muted">
                    {t('peek.loading')}
                  </div>
                ) : !detail || detail.messages.length === 0 ? (
                  <div className="py-10 text-center text-[12px] text-muted">
                    {t('history.emptyTranscript')}
                  </div>
                ) : (
                  detail.messages.map((msg, idx) => (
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
                        <button
                          type="button"
                          onClick={() => feedExcerpt(msg.content)}
                          className="cursor-pointer rounded-[4px] px-1.5 py-0.5 text-accent-alt opacity-0 transition-opacity group-hover/msg:opacity-100 hover:bg-hover"
                        >
                          {t('history.excerptInjectBtn')}
                        </button>
                      </div>
                      <pre className="font-sans text-[12px] leading-relaxed whitespace-pre-wrap break-words text-primary">
                        {msg.content}
                      </pre>
                    </div>
                  ))
                )}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
