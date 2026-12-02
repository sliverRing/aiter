import { useEffect, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';

import { useI18n } from '@/core/i18n';
import { SkinIcon } from '@/design-system/icons';
import { useSkinStore } from '@/skins';
import { type TimedDialoguePrompt, useOmniStore } from './store';

export interface PaneDialogueStripProps {
  paneId: string;
  isFocused: boolean;
  knownPaneIds: string[];
}

function useCountdownSeconds(
  receivedAtMs: number,
  timeoutMs: number,
  onExpire: () => void,
): number {
  const [remainingSec, setRemainingSec] = useState(() =>
    Math.max(0, Math.ceil((receivedAtMs + timeoutMs - Date.now()) / 1000)),
  );

  useEffect(() => {
    const compute = () => Math.max(0, Math.ceil((receivedAtMs + timeoutMs - Date.now()) / 1000));
    const initial = compute();
    setRemainingSec(initial);
    if (initial <= 0) {
      onExpire();
      return undefined;
    }
    const timer = setInterval(() => {
      const next = compute();
      setRemainingSec(next);
      if (next <= 0) {
        clearInterval(timer);
        onExpire();
      }
    }, 1000);
    return () => clearInterval(timer);
  }, [receivedAtMs, timeoutMs, onExpire]);

  return remainingSec;
}

function matchesPanePrompt(
  prompt: TimedDialoguePrompt,
  paneId: string,
  isFocused: boolean,
  knownPaneIds: string[],
): boolean {
  if (prompt.paneId === paneId) return true;
  if (!isFocused) return false;
  return !prompt.paneId || !knownPaneIds.includes(prompt.paneId);
}

export function PaneDialogueStrip({ paneId, isFocused, knownPaneIds }: PaneDialogueStripProps) {
  const { t } = useI18n();
  const packId = useSkinStore((s) => s.activeSkin.icons.packId);
  const { pendingDialogues, removeDialogue, submitDialogue } = useOmniStore(
    useShallow((s) => ({
      pendingDialogues: s.pendingDialogues,
      removeDialogue: s.removeDialogue,
      submitDialogue: s.submitDialogue,
    })),
  );

  const matching = pendingDialogues.filter((d) =>
    matchesPanePrompt(d, paneId, isFocused, knownPaneIds),
  );
  const prompt = matching[0] ?? null;

  if (!prompt) {
    return null;
  }

  return (
    <ActiveDialogueCard
      key={prompt.requestId}
      prompt={prompt}
      queuedCount={matching.length - 1}
      packId={packId}
      t={t}
      onExpire={() => removeDialogue(prompt.requestId)}
      onSubmit={(payload) => void submitDialogue(payload)}
    />
  );
}

interface ActiveDialogueCardProps {
  prompt: TimedDialoguePrompt;
  queuedCount: number;
  packId: ReturnType<typeof useSkinStore.getState>['activeSkin']['icons']['packId'];
  t: ReturnType<typeof useI18n>['t'];
  onExpire: () => void;
  onSubmit: (payload: {
    requestId: string;
    approved: boolean;
    selectedOptionId: string | null;
    text: string | null;
    grantForSession: boolean;
    grantScope: string | null;
  }) => void;
}

function ActiveDialogueCard({
  prompt,
  queuedCount,
  packId,
  t,
  onExpire,
  onSubmit,
}: ActiveDialogueCardProps) {
  const [textValue, setTextValue] = useState('');
  const [grantForSession, setGrantForSession] = useState(false);
  const remainingSec = useCountdownSeconds(prompt.receivedAtMs, prompt.timeoutMs, onExpire);

  const sendReject = () => {
    onSubmit({
      requestId: prompt.requestId,
      approved: false,
      selectedOptionId: prompt.kind === 'confirm' ? 'deny' : null,
      text: textValue.trim() || null,
      grantForSession: false,
      grantScope: null,
    });
  };

  const sendOption = (optionId: string) => {
    onSubmit({
      requestId: prompt.requestId,
      approved: true,
      selectedOptionId: optionId,
      text: textValue.trim() || null,
      grantForSession: prompt.isL2Gate ? grantForSession : false,
      grantScope: null,
    });
  };

  const sendCustomText = () => {
    const trimmed = textValue.trim();
    if (!trimmed) return;
    onSubmit({
      requestId: prompt.requestId,
      approved: true,
      selectedOptionId: null,
      text: trimmed,
      grantForSession: false,
      grantScope: null,
    });
  };

  const sendConfirmAllow = () => {
    onSubmit({
      requestId: prompt.requestId,
      approved: true,
      selectedOptionId: 'allow',
      text: textValue.trim() || null,
      grantForSession: prompt.isL2Gate ? grantForSession : false,
      grantScope: null,
    });
  };

  return (
    <div className="pointer-events-none absolute inset-x-3 bottom-3 z-20 flex justify-center">
      <div
        role="dialog"
        aria-label={prompt.title}
        data-omni-dialogue={prompt.requestId}
        onMouseDown={(e) => e.stopPropagation()}
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => e.stopPropagation()}
        className={[
          'pointer-events-auto glass-surface w-full max-w-[480px] rounded-skin-lg p-3.5 text-[12px]',
          prompt.isL2Gate ? 'border-status-deleted/45' : '',
        ].join(' ')}
      >
        <div className="flex items-start justify-between gap-2">
          <div className="flex min-w-0 items-center gap-1.5">
            {prompt.isL2Gate ? (
              <span className="inline-flex shrink-0 items-center gap-1 rounded-skin-sm bg-status-deleted/12 px-1.5 py-0.5 text-[10.5px] font-medium text-status-deleted">
                <SkinIcon name="peer-shield" size={14} packId={packId} />
                <span>{t('omni.l2Badge')}</span>
              </span>
            ) : null}
            <h4 className="truncate text-[12.5px] font-semibold text-primary">{prompt.title}</h4>
            {queuedCount > 0 ? (
              <span className="shrink-0 rounded-skin-sm border border-subtle px-1.5 py-0.25 font-mono text-[10px] text-muted">
                +{queuedCount}
              </span>
            ) : null}
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            <span className="font-mono text-[10.5px] text-muted tabular-nums-strict">
              {remainingSec}s
            </span>
            <button
              type="button"
              aria-label={t('omni.cancel')}
              onClick={sendReject}
              className="cursor-pointer rounded-skin-sm p-0.5 text-muted transition-colors hover:bg-hover hover:text-primary"
            >
              <SkinIcon name="close" size={14} packId={packId} />
            </button>
          </div>
        </div>

        {prompt.body ? (
          <p className="mt-1.5 whitespace-pre-wrap text-[11.5px] leading-relaxed text-secondary">
            {prompt.body}
          </p>
        ) : null}

        {prompt.kind === 'choice' ? (
          <div className="mt-2.5 flex flex-col gap-1.5">
            {prompt.options.map((opt, idx) => {
              const isDefault = prompt.defaultOptionId === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => sendOption(opt.id)}
                  className={[
                    'flex w-full cursor-pointer items-center justify-between gap-2 rounded-skin-md border px-2.5 py-1.5 text-left transition-colors',
                    opt.destructive
                      ? 'border-status-deleted/35 bg-status-deleted/10 text-status-deleted hover:bg-status-deleted/18'
                      : isDefault
                        ? 'border-accent/55 bg-accent/12 text-primary hover:bg-accent/20'
                        : 'border-subtle bg-elevated/55 text-primary hover:border-strong hover:bg-hover',
                  ].join(' ')}
                >
                  <span className="flex min-w-0 items-center gap-2">
                    <span className="inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-[4px] border border-subtle font-mono text-[10px] text-muted tabular-nums-strict">
                      {idx + 1}
                    </span>
                    <span className="truncate font-medium">{opt.label}</span>
                  </span>
                  {opt.description ? (
                    <span className="shrink-0 truncate text-[11px] text-muted">
                      {opt.description}
                    </span>
                  ) : null}
                </button>
              );
            })}
            <div className="mt-1 flex items-center gap-1.5">
              <input
                type="text"
                value={textValue}
                onChange={(e) => setTextValue(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') sendCustomText();
                  else if (e.key === 'Escape') sendReject();
                }}
                placeholder={t('omni.freeTextPlaceholder')}
                className="skin-input min-w-0 flex-1 px-2.5 py-1.5 text-[11.5px] text-primary placeholder:text-muted focus:outline-none"
              />
              <button
                type="button"
                disabled={!textValue.trim()}
                onClick={sendCustomText}
                className="skin-btn-primary shrink-0 cursor-pointer px-3 py-1.5 text-[11.5px] font-medium disabled:cursor-not-allowed disabled:opacity-45"
              >
                {t('omni.submit')}
              </button>
            </div>
          </div>
        ) : prompt.kind === 'text_input' ? (
          <div className="mt-2.5 flex flex-col gap-2">
            <input
              type="text"
              value={textValue}
              onChange={(e) => setTextValue(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') sendCustomText();
                else if (e.key === 'Escape') sendReject();
              }}
              placeholder={t('omni.replyPlaceholder')}
              className="skin-input w-full px-2.5 py-1.5 text-[12px] text-primary placeholder:text-muted focus:outline-none"
            />
            <div className="flex items-center justify-end gap-1.5">
              <button
                type="button"
                onClick={sendReject}
                className="skin-btn-secondary cursor-pointer px-2.5 py-1 text-[11.5px]"
              >
                {t('omni.cancel')}
              </button>
              <button
                type="button"
                disabled={!textValue.trim()}
                onClick={sendCustomText}
                className="skin-btn-primary cursor-pointer px-3 py-1 text-[11.5px] font-medium disabled:cursor-not-allowed disabled:opacity-45"
              >
                {t('omni.submit')}
              </button>
            </div>
          </div>
        ) : (
          <div className="mt-2.5 flex flex-col gap-2">
            {!prompt.isL2Gate ? (
              <input
                type="text"
                value={textValue}
                onChange={(e) => setTextValue(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') sendCustomText();
                  else if (e.key === 'Escape') sendReject();
                }}
                placeholder={t('omni.freeTextPlaceholder')}
                className="skin-input w-full px-2.5 py-1.5 text-[11.5px] text-primary placeholder:text-muted focus:outline-none"
              />
            ) : null}
            <div className="flex flex-wrap items-center justify-between gap-2">
              {prompt.isL2Gate ? (
                <label className="inline-flex cursor-pointer items-center gap-1.5 text-[11px] text-secondary select-none">
                  <input
                    type="checkbox"
                    checked={grantForSession}
                    onChange={(e) => setGrantForSession(e.target.checked)}
                    className="h-3.5 w-3.5 rounded border-subtle accent-accent"
                  />
                  <span>{t('omni.rememberSession')}</span>
                </label>
              ) : (
                <span />
              )}
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={sendReject}
                  className="skin-btn-secondary cursor-pointer px-2.5 py-1 text-[11.5px]"
                >
                  {t('omni.deny')}
                </button>
                <button
                  type="button"
                  onClick={textValue.trim() ? sendCustomText : sendConfirmAllow}
                  className="skin-btn-primary cursor-pointer px-3 py-1 text-[11.5px] font-medium"
                >
                  {textValue.trim() ? t('omni.submit') : t('omni.approve')}
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
