import { useEffect, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';

import type { OmniDialogueReplyRequest } from '@/core/contracts/generated';
import { useI18n } from '@/core/i18n';
import { getOmniDialogueOptionKeycaps } from '@/core/shortcuts/registry';
import { SkinIcon } from '@/design-system/icons';
import { Checkbox, encodeTooltipKeys } from '@/design-system/primitives';
import { useSkinStore } from '@/skins';
import { type TimedDialoguePrompt, useOmniStore } from './store';
import { countdownToneClass, useCountdownSeconds } from './useCountdownSeconds';

export interface PaneDialogueStripProps {
  paneId: string;
  isFocused: boolean;
  knownPaneIds: string[];
  getPaneLabel?: ((paneId: string) => string | undefined) | undefined;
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

export function PaneDialogueStrip({
  paneId,
  isFocused,
  knownPaneIds,
  getPaneLabel,
}: PaneDialogueStripProps) {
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

  const sourcePaneLabel =
    prompt.paneId && prompt.paneId !== paneId ? getPaneLabel?.(prompt.paneId)?.trim() : undefined;

  return (
    <ActiveDialogueCard
      key={prompt.requestId}
      prompt={prompt}
      isFocused={isFocused}
      queuedCount={matching.length - 1}
      sourcePaneLabel={sourcePaneLabel || undefined}
      packId={packId}
      t={t}
      onExpire={() => removeDialogue(prompt.requestId)}
      onSubmit={(payload) => void submitDialogue(payload)}
    />
  );
}

interface ActiveDialogueCardProps {
  prompt: TimedDialoguePrompt;
  isFocused: boolean;
  queuedCount: number;
  sourcePaneLabel?: string | undefined;
  packId: ReturnType<typeof useSkinStore.getState>['activeSkin']['icons']['packId'];
  t: ReturnType<typeof useI18n>['t'];
  onExpire: () => void;
  onSubmit: (payload: OmniDialogueReplyRequest) => void;
}

const OPTION_DIGIT_CODES = ['Digit1', 'Digit2', 'Digit3', 'Digit4'] as const;

function ActiveDialogueCard({
  prompt,
  isFocused,
  queuedCount,
  sourcePaneLabel,
  packId,
  t,
  onExpire,
  onSubmit,
}: ActiveDialogueCardProps) {
  const [textValue, setTextValue] = useState('');
  const [selectedIds, setSelectedIds] = useState<string[]>(() =>
    prompt.defaultOptionId ? [prompt.defaultOptionId] : [],
  );
  const [grantForSession, setGrantForSession] = useState(false);
  const remainingSec = useCountdownSeconds(prompt.receivedAtMs, prompt.timeoutMs, onExpire);

  const sendReject = () => {
    onSubmit({
      requestId: prompt.requestId,
      approved: false,
      selectedOptionId: prompt.kind === 'confirm' ? 'deny' : null,
      selectedOptionIds: [],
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
      selectedOptionIds: [optionId],
      text: textValue.trim() || null,
      grantForSession: prompt.isL2Gate ? grantForSession : false,
      grantScope: null,
    });
  };

  const toggleMultiOption = (optionId: string) => {
    setSelectedIds((prev) =>
      prev.includes(optionId) ? prev.filter((id) => id !== optionId) : [...prev, optionId],
    );
  };

  const sendMultiSubmit = () => {
    const trimmed = textValue.trim();
    if (selectedIds.length === 0 && !trimmed) return;
    onSubmit({
      requestId: prompt.requestId,
      approved: true,
      selectedOptionId: selectedIds[0] ?? null,
      selectedOptionIds: selectedIds,
      text: trimmed || null,
      grantForSession: false,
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
      selectedOptionIds: [],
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
      selectedOptionIds: ['allow'],
      text: textValue.trim() || null,
      grantForSession: prompt.isL2Gate ? grantForSession : false,
      grantScope: null,
    });
  };

  useEffect(() => {
    if (!isFocused || typeof window === 'undefined') return undefined;
    const trimmedText = textValue.trim() || null;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing || e.keyCode === 229) return;
      if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
      const target = e.target as HTMLElement | null;
      const isXtermHelper = target?.classList.contains('xterm-helper-textarea') ?? false;
      if (
        !isXtermHelper &&
        (target?.tagName === 'INPUT' ||
          target?.tagName === 'TEXTAREA' ||
          target?.tagName === 'SELECT' ||
          target?.isContentEditable)
      ) {
        return;
      }
      if (document.querySelector('[role="dialog"]:not([data-omni-dialogue])')) return;
      const idx = OPTION_DIGIT_CODES.indexOf(e.code as (typeof OPTION_DIGIT_CODES)[number]);
      if (idx < 0) return;
      const blockPropagation = () => {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
      };
      if (e.repeat) {
        blockPropagation();
        return;
      }
      if (prompt.kind === 'choice') {
        const opt = prompt.options[idx];
        if (opt) {
          blockPropagation();
          onSubmit({
            requestId: prompt.requestId,
            approved: true,
            selectedOptionId: opt.id,
            selectedOptionIds: [opt.id],
            text: trimmedText,
            grantForSession: prompt.isL2Gate ? grantForSession : false,
            grantScope: null,
          });
        }
      } else if (prompt.kind === 'multi') {
        const opt = prompt.options[idx];
        if (opt) {
          blockPropagation();
          setSelectedIds((prev) =>
            prev.includes(opt.id) ? prev.filter((id) => id !== opt.id) : [...prev, opt.id],
          );
        }
      } else if (prompt.kind === 'confirm') {
        if (idx === 0) {
          blockPropagation();
          onSubmit({
            requestId: prompt.requestId,
            approved: true,
            selectedOptionId: 'allow',
            selectedOptionIds: ['allow'],
            text: trimmedText,
            grantForSession: prompt.isL2Gate ? grantForSession : false,
            grantScope: null,
          });
        } else if (idx === 1) {
          blockPropagation();
          onSubmit({
            requestId: prompt.requestId,
            approved: false,
            selectedOptionId: 'deny',
            selectedOptionIds: [],
            text: trimmedText,
            grantForSession: false,
            grantScope: null,
          });
        }
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [isFocused, prompt, grantForSession, textValue, onSubmit]);

  return (
    <div className="pointer-events-none absolute inset-3 z-30 flex items-end justify-center">
      <div
        role="dialog"
        aria-label={prompt.title}
        data-omni-dialogue={prompt.requestId}
        data-l2={prompt.isL2Gate ? 'true' : undefined}
        onMouseDown={(e) => e.stopPropagation()}
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          const isOptDigit =
            e.altKey &&
            !e.ctrlKey &&
            !e.metaKey &&
            !e.shiftKey &&
            OPTION_DIGIT_CODES.includes(e.code as (typeof OPTION_DIGIT_CODES)[number]);
          const tEl = e.target as HTMLElement | null;
          const inInput =
            tEl?.tagName === 'INPUT' ||
            tEl?.tagName === 'TEXTAREA' ||
            Boolean(tEl?.isContentEditable);
          if (!(isOptDigit && !inInput)) {
            e.stopPropagation();
          }
        }}
        className={[
          'pointer-events-auto glass-surface omni-floating-card max-h-full w-full max-w-[500px] overflow-y-auto rounded-skin-lg p-4 text-[12px]',
          prompt.isL2Gate ? 'border-status-deleted/45' : '',
        ].join(' ')}
      >
        <div className="flex items-start justify-between gap-3">
          <div className="flex min-w-0 items-start gap-2">
            {prompt.isL2Gate ? (
              <span className="mt-0.5 inline-flex shrink-0 items-center gap-1 rounded-skin-sm border border-status-deleted/30 bg-status-deleted/12 px-1.5 py-0.5 text-[10.5px] font-medium text-status-deleted">
                <SkinIcon name="peer-shield" size={14} packId={packId} />
                <span>{t('omni.l2Badge')}</span>
              </span>
            ) : null}
            {sourcePaneLabel ? (
              <span className="mt-0.5 max-w-[140px] shrink-0 truncate rounded-skin-sm border border-subtle px-1.5 py-0.5 text-[10px] leading-none text-secondary">
                {sourcePaneLabel}
              </span>
            ) : null}
            <h4 className="break-words text-[13px] font-semibold leading-snug text-primary">
              {prompt.title}
            </h4>
            {queuedCount > 0 ? (
              <span className="mt-0.5 shrink-0 rounded-skin-sm border border-subtle px-1.5 py-0.5 font-mono text-[10px] leading-none text-muted tabular-nums-strict">
                {`+${queuedCount}`}
              </span>
            ) : null}
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            <span
              className={[
                'inline-flex items-center rounded-skin-sm border px-1.5 py-0.5 font-mono text-[10.5px] leading-none tabular-nums-strict transition-colors',
                countdownToneClass(remainingSec),
              ].join(' ')}
            >
              {remainingSec}s
            </span>
            <button
              type="button"
              aria-label={t('omni.cancel')}
              onClick={sendReject}
              className="cursor-pointer rounded-skin-sm p-1 text-muted transition-colors hover:bg-hover hover:text-primary"
            >
              <SkinIcon name="close" size={14} packId={packId} />
            </button>
          </div>
        </div>

        {prompt.body ? (
          <p className="mt-2 whitespace-pre-wrap text-[12px] leading-[1.55] text-secondary">
            {prompt.body}
          </p>
        ) : null}

        {prompt.kind === 'choice' || prompt.kind === 'multi' ? (
          <div className="mt-3.5 flex flex-col gap-2">
            {prompt.options.map((opt, idx) => {
              const isMulti = prompt.kind === 'multi';
              const isSelected = isMulti
                ? selectedIds.includes(opt.id)
                : prompt.defaultOptionId === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  aria-pressed={isMulti ? isSelected : undefined}
                  onClick={() => (isMulti ? toggleMultiOption(opt.id) : sendOption(opt.id))}
                  className={[
                    'group flex w-full cursor-pointer items-start gap-2.5 rounded-skin-md border px-3 py-2.5 text-left transition-all active:scale-[0.995]',
                    opt.destructive
                      ? 'border-status-deleted/35 bg-status-deleted/10 text-status-deleted hover:bg-status-deleted/18'
                      : isSelected
                        ? 'border-accent/55 bg-accent/12 text-primary hover:bg-accent/20'
                        : 'border-subtle bg-surface/75 text-primary hover:border-strong hover:bg-hover',
                  ].join(' ')}
                >
                  {isMulti ? (
                    <span
                      className={[
                        'mt-[2px] inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-[4px] border transition-colors',
                        isSelected
                          ? 'border-[var(--btn-primary-bg)] bg-[var(--btn-primary-bg)] text-[var(--btn-primary-text)]'
                          : 'border-strong bg-terminal font-mono text-[10px] text-muted tabular-nums-strict group-hover:border-accent/60',
                      ].join(' ')}
                    >
                      {isSelected ? (
                        <svg
                          width="10"
                          height="10"
                          viewBox="0 0 12 12"
                          fill="none"
                          aria-hidden="true"
                        >
                          <path
                            d="M2.5 6.2 5 8.7 9.5 3.5"
                            stroke="currentColor"
                            strokeWidth="1.8"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                          />
                        </svg>
                      ) : (
                        idx + 1
                      )}
                    </span>
                  ) : (
                    <span
                      data-tooltip={idx < 4 ? opt.label : undefined}
                      data-tooltip-keys={
                        idx < 4 ? encodeTooltipKeys(getOmniDialogueOptionKeycaps(idx)) : undefined
                      }
                      className={[
                        'mt-[1px] inline-flex h-[18px] min-w-[18px] shrink-0 items-center justify-center rounded-[5px] border px-1 font-mono text-[10px] tabular-nums-strict transition-colors',
                        isSelected
                          ? 'border-accent/55 bg-accent/15 text-accent-alt'
                          : 'border-subtle bg-surface/80 text-muted group-hover:border-strong group-hover:text-secondary',
                      ].join(' ')}
                    >
                      {idx + 1}
                    </span>
                  )}
                  <span className="flex min-w-0 flex-1 flex-col gap-1">
                    <span className="break-words text-[12.5px] font-medium leading-snug">
                      {opt.label}
                    </span>
                    {opt.description ? (
                      <span className="break-words text-[11.5px] leading-[1.5] text-muted">
                        {opt.description}
                      </span>
                    ) : null}
                  </span>
                </button>
              );
            })}
            {prompt.allowFreeText || prompt.kind === 'multi' ? (
              <div className="mt-1 flex items-center gap-2 border-t border-subtle/60 pt-3">
                {prompt.allowFreeText ? (
                  <input
                    type="text"
                    value={textValue}
                    onChange={(e) => setTextValue(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                      if (e.key === 'Enter') {
                        if (prompt.kind === 'multi') sendMultiSubmit();
                        else sendCustomText();
                      } else if (e.key === 'Escape') {
                        sendReject();
                      }
                    }}
                    placeholder={t('omni.freeTextPlaceholder')}
                    className="skin-input h-[30px] min-w-0 flex-1 px-2.5 text-[11.5px] text-primary placeholder:text-muted focus:outline-none"
                  />
                ) : (
                  <span className="flex-1" />
                )}
                <button
                  type="button"
                  disabled={
                    prompt.kind === 'multi'
                      ? selectedIds.length === 0 && !textValue.trim()
                      : !textValue.trim()
                  }
                  onClick={prompt.kind === 'multi' ? sendMultiSubmit : sendCustomText}
                  className="skin-btn-primary inline-flex h-[30px] shrink-0 cursor-pointer items-center px-3 text-[11.5px] font-medium disabled:cursor-not-allowed disabled:opacity-45"
                >
                  {prompt.kind === 'multi' && selectedIds.length > 0
                    ? `${t('omni.submit')} (${selectedIds.length})`
                    : t('omni.submit')}
                </button>
              </div>
            ) : null}
          </div>
        ) : prompt.kind === 'text_input' ? (
          <div className="mt-3 flex flex-col gap-2.5 border-t border-subtle/60 pt-3">
            <input
              type="text"
              value={textValue}
              onChange={(e) => setTextValue(e.target.value)}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                if (e.key === 'Enter') sendCustomText();
                else if (e.key === 'Escape') sendReject();
              }}
              placeholder={t('omni.replyPlaceholder')}
              className="skin-input h-[30px] w-full px-2.5 text-[12px] text-primary placeholder:text-muted focus:outline-none"
            />
            <div className="flex items-center justify-end gap-1.5">
              <button
                type="button"
                onClick={sendReject}
                className="skin-btn-secondary inline-flex h-[28px] cursor-pointer items-center px-2.5 text-[11.5px]"
              >
                {t('omni.cancel')}
              </button>
              <button
                type="button"
                disabled={!textValue.trim()}
                onClick={sendCustomText}
                className="skin-btn-primary inline-flex h-[28px] cursor-pointer items-center px-3 text-[11.5px] font-medium disabled:cursor-not-allowed disabled:opacity-45"
              >
                {t('omni.submit')}
              </button>
            </div>
          </div>
        ) : (
          <div className="mt-3 flex flex-col gap-2.5 border-t border-subtle/60 pt-3">
            {!prompt.isL2Gate && prompt.allowFreeText ? (
              <input
                type="text"
                value={textValue}
                onChange={(e) => setTextValue(e.target.value)}
                onKeyDown={(e) => {
                  if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                  if (e.key === 'Enter') sendCustomText();
                  else if (e.key === 'Escape') sendReject();
                }}
                placeholder={t('omni.freeTextPlaceholder')}
                className="skin-input h-[30px] w-full px-2.5 text-[11.5px] text-primary placeholder:text-muted focus:outline-none"
              />
            ) : null}
            <div className="flex flex-wrap items-center justify-between gap-2">
              {prompt.isL2Gate ? (
                <div className="inline-flex items-center gap-2 text-[11.5px] text-secondary select-none">
                  <Checkbox
                    checked={grantForSession}
                    onCheckedChange={setGrantForSession}
                    label={t('omni.rememberSession')}
                  />
                  <button
                    type="button"
                    onClick={() => setGrantForSession((v) => !v)}
                    className="cursor-pointer text-left hover:text-primary"
                  >
                    {t('omni.rememberSession')}
                  </button>
                </div>
              ) : (
                <span />
              )}
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={sendReject}
                  className="skin-btn-secondary inline-flex h-[28px] cursor-pointer items-center px-2.5 text-[11.5px]"
                >
                  {prompt.options[1]?.label ?? t('omni.deny')}
                </button>
                <button
                  type="button"
                  onClick={textValue.trim() ? sendCustomText : sendConfirmAllow}
                  className="skin-btn-primary inline-flex h-[28px] cursor-pointer items-center px-3 text-[11.5px] font-medium"
                >
                  {textValue.trim()
                    ? t('omni.submit')
                    : (prompt.options[0]?.label ?? t('omni.approve'))}
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
