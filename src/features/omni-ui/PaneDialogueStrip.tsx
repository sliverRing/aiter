import { useCallback, useEffect, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';

import type { OmniDialogueReplyRequest } from '@/core/contracts/generated';
import { useI18n } from '@/core/i18n';
import { getOmniDialogueOptionKeycaps } from '@/core/shortcuts/registry';
import { SkinIcon } from '@/design-system/icons';
import { Checkbox, encodeTooltipKeys } from '@/design-system/primitives';
import { useSkinStore } from '@/skins';
import { DialogueAttachment } from './DialogueAttachment';
import { addDialogueFiles, attachDialogueFiles } from './dialogueAttachments';
import { type TimedDialoguePrompt, useOmniStore } from './store';
import { countdownToneClass, useCountdownSeconds } from './useCountdownSeconds';

export interface PaneDialogueStripProps {
  paneId: string;
  isFocused: boolean;
  knownPaneIds: string[];
  getAttachmentRoot?: ((paneId: string) => string | null) | undefined;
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
  getAttachmentRoot,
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
      attachmentRoot={getAttachmentRoot ? getAttachmentRoot(prompt.paneId || paneId) : ''}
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
  attachmentRoot: string | null;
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
  attachmentRoot,
  isFocused,
  queuedCount,
  sourcePaneLabel,
  packId,
  t,
  onExpire,
  onSubmit,
}: ActiveDialogueCardProps) {
  const editDialogue = useOmniStore((s) => s.editDialogue);
  const { requestId, kind, draft } = prompt;
  const textValue = draft?.text ?? '';
  const selectedIds =
    draft?.selectedIds ?? (prompt.defaultOptionId ? [prompt.defaultOptionId] : []);
  const [grantForSession, setGrantForSession] = useState(false);
  const remainingSec = useCountdownSeconds(prompt.receivedAtMs, prompt.timeoutMs, onExpire);
  const hasInput = !prompt.isL2Gate && (prompt.allowFreeText || kind === 'text_input');
  const canAttach = hasInput && attachmentRoot !== null;
  const attachments = draft?.attachments ?? [];
  const hasContent = Boolean(textValue.trim() || attachments.length);
  const canSend = hasContent || (kind === 'multi' && selectedIds.length > 0);
  const busy = Boolean(prompt.submitting || draft?.attaching);

  const submit = useCallback(
    (action: 'allow' | 'deny' | 'reply' | 'cancel' | 'choice', optionId?: string) => {
      const cancelled = action === 'cancel';
      if (prompt.submitting || (!cancelled && draft?.attaching)) return;
      const chosen =
        action === 'allow'
          ? (prompt.options[0]?.id ?? 'allow')
          : action === 'deny'
            ? (prompt.options[1]?.id ?? 'deny')
            : optionId;
      const ids = chosen
        ? [chosen]
        : action === 'reply' && kind === 'multi'
          ? (draft?.selectedIds ?? (prompt.defaultOptionId ? [prompt.defaultOptionId] : []))
          : [];
      const approved =
        action === 'allow' || action === 'choice' || (action === 'reply' && kind !== 'confirm');
      onSubmit({
        requestId,
        approved,
        cancelled,
        selectedOptionId: ids[0] ?? null,
        selectedOptionIds: ids,
        text: !cancelled && textValue.trim() ? textValue : null,
        attachments: cancelled ? [] : (draft?.attachments ?? []),
        grantForSession: approved && prompt.isL2Gate && grantForSession,
        grantScope: null,
      });
    },
    [prompt, draft, kind, requestId, textValue, grantForSession, onSubmit],
  );

  const toggleMultiOption = useCallback(
    (optionId: string) => {
      const prev = draft?.selectedIds ?? (prompt.defaultOptionId ? [prompt.defaultOptionId] : []);
      editDialogue(requestId, {
        selectedIds: prev.includes(optionId)
          ? prev.filter((id) => id !== optionId)
          : [...prev, optionId],
      });
    },
    [draft, prompt.defaultOptionId, requestId, editDialogue],
  );

  useEffect(() => {
    if (!isFocused || typeof window === 'undefined') return undefined;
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
      if (prompt.kind === 'confirm' && idx < 2) {
        blockPropagation();
        submit(idx === 0 ? 'allow' : 'deny');
      } else if (prompt.kind === 'multi' || prompt.kind === 'choice') {
        const opt = prompt.options[idx];
        if (!opt) return;
        blockPropagation();
        if (prompt.kind === 'multi') toggleMultiOption(opt.id);
        else submit('choice', opt.id);
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [isFocused, prompt, submit, toggleMultiOption]);

  return (
    <div className="pointer-events-none absolute inset-3 z-30 flex items-end justify-center">
      <div
        role="dialog"
        aria-label={prompt.title}
        data-omni-dialogue={requestId}
        aria-busy={busy}
        data-attachment-root={canAttach ? attachmentRoot : undefined}
        onDragOver={(e) => {
          e.preventDefault();
          e.stopPropagation();
        }}
        onDrop={(e) => {
          e.preventDefault();
          e.stopPropagation();
          if (!canAttach || busy) return;
          const raw = e.dataTransfer.getData('application/x-aiter-path');
          if (!raw) return;
          try {
            const item: unknown = JSON.parse(raw);
            if (
              item &&
              typeof item === 'object' &&
              'absPath' in item &&
              typeof item.absPath === 'string'
            ) {
              addDialogueFiles(requestId, attachmentRoot, [item.absPath]);
            }
          } catch {
            /* Ignore foreign drops. */
          }
        }}
        data-l2={prompt.isL2Gate ? 'true' : undefined}
        onMouseDown={(e) => e.stopPropagation()}
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          if (e.key === 'Escape' && !e.nativeEvent.isComposing && e.keyCode !== 229) {
            e.preventDefault();
            submit('cancel');
          }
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
              onClick={() => submit('cancel')}
              disabled={prompt.submitting}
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

        <fieldset disabled={busy} className="min-w-0">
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
                    onClick={() => (isMulti ? toggleMultiOption(opt.id) : submit('choice', opt.id))}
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
            </div>
          ) : null}
          {hasInput ? (
            <div className="mt-3 flex flex-col gap-2">
              <textarea
                rows={2}
                spellCheck={false}
                value={textValue}
                onChange={(e) => editDialogue(requestId, { text: e.currentTarget.value })}
                onKeyDown={(e) => {
                  if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault();
                    if (canSend && !e.repeat) submit('reply');
                  }
                }}
                onPaste={(e) => {
                  e.stopPropagation();
                  if (!canAttach) return;
                  if (
                    e.clipboardData.files.length ||
                    e.clipboardData.types.some(
                      (type) =>
                        type === 'Files' ||
                        type.startsWith('image/') ||
                        (type === 'text/uri-list' && !e.clipboardData.getData('text/plain')),
                    )
                  ) {
                    e.preventDefault();
                    void attachDialogueFiles(requestId, attachmentRoot, true);
                  }
                }}
                placeholder={t(
                  kind === 'text_input' ? 'omni.replyPlaceholder' : 'omni.freeTextPlaceholder',
                )}
                className="skin-input min-h-[54px] max-h-48 w-full resize-y px-2.5 py-2 text-[12px] text-primary placeholder:text-muted focus:outline-none [field-sizing:content]"
              />
              {attachments.map((file, index) => (
                <DialogueAttachment
                  key={file.path}
                  file={file}
                  root={attachmentRoot ?? ''}
                  onChange={(next) =>
                    editDialogue(requestId, {
                      attachments: next
                        ? attachments.map((item, i) => (i === index ? next : item))
                        : attachments.filter((_, i) => i !== index),
                    })
                  }
                />
              ))}
            </div>
          ) : null}
          {hasInput || kind === 'multi' || kind === 'confirm' ? (
            <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
              {canAttach ? (
                <div className="flex flex-wrap items-center gap-1">
                  <button
                    type="button"
                    className="inline-flex h-[28px] cursor-pointer items-center gap-1 rounded-skin-sm px-1.5 text-secondary hover:bg-hover hover:text-primary"
                    onClick={() => void attachDialogueFiles(requestId, attachmentRoot, false)}
                  >
                    <SkinIcon name="plus" size={14} packId={packId} />
                    {t('omni.attach')}
                  </button>
                  <button
                    type="button"
                    className="h-[28px] cursor-pointer rounded-skin-sm px-1.5 text-secondary hover:bg-hover hover:text-primary"
                    onClick={() => void attachDialogueFiles(requestId, attachmentRoot, true)}
                  >
                    {t('omni.pasteFiles')}
                  </button>
                </div>
              ) : null}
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
              ) : null}
              <div className="ml-auto flex flex-wrap items-center gap-1.5">
                {kind === 'confirm' ? (
                  <>
                    {hasContent ? (
                      <button
                        type="button"
                        className="skin-btn-secondary h-[28px] cursor-pointer px-2.5"
                        onClick={() => submit('reply')}
                      >
                        {t('omni.commentOnly')}
                      </button>
                    ) : null}
                    <button
                      type="button"
                      className="skin-btn-secondary h-[28px] cursor-pointer px-2.5"
                      onClick={() => submit('deny')}
                    >
                      {prompt.options[1]?.label ?? t('omni.deny')}
                    </button>
                    <button
                      type="button"
                      className="skin-btn-primary h-[28px] cursor-pointer px-3"
                      onClick={() => submit('allow')}
                    >
                      {prompt.options[0]?.label ?? t('omni.approve')}
                    </button>
                  </>
                ) : (
                  <>
                    {kind === 'text_input' ? (
                      <button
                        type="button"
                        className="skin-btn-secondary h-[28px] cursor-pointer px-2.5"
                        onClick={() => submit('cancel')}
                      >
                        {t('omni.cancel')}
                      </button>
                    ) : null}
                    <button
                      type="button"
                      className="skin-btn-primary h-[28px] cursor-pointer px-3 disabled:cursor-not-allowed disabled:opacity-45"
                      disabled={!canSend}
                      onClick={() => submit('reply')}
                    >
                      {kind === 'multi' && selectedIds.length > 0
                        ? `${t('omni.submit')} (${selectedIds.length})`
                        : t('omni.submit')}
                    </button>
                  </>
                )}
              </div>
            </div>
          ) : null}
        </fieldset>
      </div>
    </div>
  );
}
