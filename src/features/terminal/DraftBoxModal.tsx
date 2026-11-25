import { type ClipboardEvent, useCallback, useEffect, useRef, useState } from 'react';

import type {
  DraftHistoryEntry,
  GitStatusSnapshot,
  PromptSnippet,
} from '@/core/contracts/generated';
import { useI18n } from '@/core/i18n';
import { formatAppError } from '@/core/i18n';
import {
  clipboardSaveImage,
  gitStatus,
  historyDraftRecord,
  historyDraftsSearch,
  normalizeIpcError,
} from '@/core/ipc';
import { getShortcutKeycaps } from '@/core/shortcuts/registry';
import { useToastStore } from '@/core/toast';
import { expandSnippetBody, formatImagePasteRef } from '@/core/utils';
import { SkinIcon } from '@/design-system/icons';
import { Keycap, usePresence } from '@/design-system/primitives';
import { useHistoryStore } from '@/features/history';
import { useTreeStore } from '@/features/sidebar';
import { useWorkspaceStore } from '@/features/workspace';
import { useSkinStore } from '@/skins';
import { SnippetPopover } from './SnippetPopover';
import { useDraftStore } from './draftStore';
import { collectLeafPaneIds } from './splitTree';
import { useTerminalStore } from './store';

interface SlashMatch {
  slashIndex: number;
  cursor: number;
  query: string;
}

function detectSlashMatch(text: string, cursor: number): SlashMatch | null {
  const before = text.slice(0, cursor);
  const match = before.match(/(?:^|[\s\n])\/([A-Za-z0-9_-]*)$/);
  if (!match || match.index === undefined) return null;
  const slashIndex = before.lastIndexOf('/');
  return slashIndex >= 0 ? { slashIndex, cursor, query: match[1] ?? '' } : null;
}

export function DraftBoxModal() {
  const { t } = useI18n();
  const packId = useSkinStore((s) => s.activeSkin.icons.packId);
  const projectRoot = useWorkspaceStore((s) => s.projectRoot);
  const workspaceKind = useWorkspaceStore((s) => s.workspaceKind);
  const homeDir = useWorkspaceStore((s) => s.homeDir);
  const projectBranch = useWorkspaceStore((s) => s.projectConfig?.gitBranch ?? null);
  const isWorkspaceActive = projectRoot !== null || workspaceKind === 'scratch-home';
  const clipRoot = projectRoot ?? (homeDir || '/');
  const selectedPath = useTreeStore((s) => s.selectedPath ?? '');

  const open = useDraftStore((s) => s.open);
  const text = useDraftStore((s) => s.text);
  const targetMode = useDraftStore((s) => s.targetMode);
  const snippets = useDraftStore((s) => s.snippets);
  const pendingInsert = useDraftStore((s) => s.pendingInsert);
  const closeDraft = useDraftStore((s) => s.closeDraft);
  const setText = useDraftStore((s) => s.setText);
  const setTargetMode = useDraftStore((s) => s.setTargetMode);
  const saveSnippets = useDraftStore((s) => s.saveSnippets);
  const consumePendingInsert = useDraftStore((s) => s.consumePendingInsert);
  const clearDraftText = useDraftStore((s) => s.clearDraftText);

  const tabs = useTerminalStore((s) => s.tabs);
  const activeTabId = useTerminalStore((s) => s.activeTabId);
  const panes = useTerminalStore((s) => s.panes);
  const sendOne = useTerminalStore((s) => s.sendBracketedTextToActivePane);
  const sendBatch = useTerminalStore((s) => s.broadcastBracketedTextToActiveTab);
  const showToast = useToastStore((s) => s.showToast);

  const areaRef = useRef<HTMLTextAreaElement | null>(null);
  const [gitSnap, setGitSnap] = useState<GitStatusSnapshot | null>(null);
  const [slashMatch, setSlashMatch] = useState<SlashMatch | null>(null);
  const [snippetIdx, setSnippetIdx] = useState(0);
  const [recentDrafts, setRecentDrafts] = useState<DraftHistoryEntry[]>([]);
  const [historyIdx, setHistoryIdx] = useState<number>(-1);
  const [includeRemoteSsh, setIncludeRemoteSsh] = useState(false);

  const countActiveTabBroadcastTargets = useTerminalStore((s) => s.countActiveTabBroadcastTargets);
  const activeTab = tabs.find((tab) => tab.id === activeTabId) ?? null;
  const leafIds = activeTab ? collectLeafPaneIds(activeTab.root) : [];
  const focusedPane = activeTab ? panes[activeTab.focusedPaneId] : undefined;
  const focusedIndex = Math.max(1, leafIds.indexOf(activeTab?.focusedPaneId ?? '') + 1);
  const { localRunning, remoteSshRunning } = countActiveTabBroadcastTargets();
  const runningCount = includeRemoteSsh ? localRunning + remoteSshRunning : localRunning;

  const insertAtCursor = useCallback(
    (snippetText: string, replaceFrom?: number, replaceTo?: number) => {
      const el = areaRef.current;
      const curText = useDraftStore.getState().text;
      const start = replaceFrom ?? el?.selectionStart ?? curText.length;
      const end = replaceTo ?? el?.selectionEnd ?? start;
      const next = `${curText.slice(0, start)}${snippetText}${curText.slice(end)}`;
      setText(next);
      setSlashMatch(null);
      requestAnimationFrame(() => {
        const target = areaRef.current;
        if (!target) return;
        const nextPos = start + snippetText.length;
        target.focus();
        target.setSelectionRange(nextPos, nextPos);
      });
    },
    [setText],
  );

  useEffect(() => {
    if (!open || !projectRoot) {
      setGitSnap(null);
      return;
    }
    let cancelled = false;
    void gitStatus(projectRoot).then(
      (snap) => {
        if (!cancelled) setGitSnap(snap);
      },
      () => {},
    );
    return () => {
      cancelled = true;
    };
  }, [open, projectRoot]);

  useEffect(() => {
    if (!open) {
      setHistoryIdx(-1);
      setIncludeRemoteSsh(false);
      return;
    }
    let cancelled = false;
    void historyDraftsSearch('', projectRoot, 20).then(
      (entries) => {
        if (!cancelled) setRecentDrafts(entries);
      },
      () => {},
    );
    return () => {
      cancelled = true;
    };
  }, [open, projectRoot]);

  useEffect(() => {
    if (!open || !pendingInsert) return;
    insertAtCursor(pendingInsert);
    consumePendingInsert();
  }, [open, pendingInsert, insertAtCursor, consumePendingInsert]);

  const { mounted, phase } = usePresence(open && isWorkspaceActive, 150);

  if (!mounted || !isWorkspaceActive) return null;

  const q = slashMatch?.query.toLowerCase() ?? '';
  const filteredSnippets = slashMatch
    ? snippets.filter(
        (s) => s.trigger.toLowerCase().includes(q) || s.title.toLowerCase().includes(q),
      )
    : [];

  const applySnippet = (snippet: PromptSnippet) => {
    const expanded = expandSnippetBody(snippet.body, {
      branch: gitSnap?.branch ?? projectBranch ?? 'HEAD',
      changedFiles: Object.keys(gitSnap?.entries ?? {}).slice(0, 30),
      relPath: selectedPath,
    });
    if (slashMatch) insertAtCursor(expanded, slashMatch.slashIndex, slashMatch.cursor);
    else insertAtCursor(expanded);
  };

  const handleSubmit = () => {
    if (!text.trim()) return;
    if (targetMode === 'broadcast') {
      const sent = sendBatch(text, includeRemoteSsh);
      if (sent > 0) {
        void historyDraftRecord(projectRoot, text, 'broadcast').catch(() => {});
        clearDraftText();
        closeDraft();
        if (!includeRemoteSsh && remoteSshRunning > 0) {
          showToast(
            t('draft.broadcastSkippedRemoteToast', { count: sent, skipped: remoteSshRunning }),
            'info',
          );
        } else {
          showToast(t('draft.sentBatch', { count: sent }), 'info');
        }
      } else showToast(t('draft.noRunningPane'), 'error');
      return;
    }
    if (sendOne(text)) {
      void historyDraftRecord(projectRoot, text, 'active').catch(() => {});
      clearDraftText();
      closeDraft();
      showToast(t('draft.sentOne'), 'info');
    } else showToast(t('draft.noRunningPane'), 'error');
  };

  const handlePaste = (e: ClipboardEvent<HTMLTextAreaElement>) => {
    const plain = e.clipboardData?.getData('text/plain') ?? '';
    if (plain.length > 0) return;
    e.preventDefault();
    void clipboardSaveImage(clipRoot).then(
      (saved) => {
        if (!saved) return;
        const spec = focusedPane?.launchSpec;
        const refText = formatImagePasteRef(
          spec?.imagePasteMode ?? 'template',
          spec?.fileRefTemplate ?? '@{{relPath}} ',
          saved.absPath,
        );
        insertAtCursor(refText);
        showToast(t('toast.imagePasted', { name: saved.fileName }), 'info');
      },
      (err: unknown) => showToast(formatAppError(normalizeIpcError(err), t), 'error'),
    );
  };

  return (
    <div
      data-phase={phase}
      className="overlay-backdrop fixed inset-0 z-40 flex items-center justify-center bg-app/55 px-4 backdrop-blur-xs"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) closeDraft();
      }}
    >
      <div
        data-phase={phase}
        className="overlay-sheet glass-surface skin-modal w-full max-w-[660px] rounded-skin-md p-3.5"
      >
        <div className="mb-2.5 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 font-display text-[12px] font-semibold text-primary">
            <SkinIcon name="draft-box" size={16} packId={packId} className="text-accent-alt" />
            <span>{t('draft.title')}</span>
          </div>
          <div className="flex items-center gap-1 rounded-skin-sm bg-terminal p-0.5 text-[11px]">
            <button
              type="button"
              onClick={() => setTargetMode('active')}
              className={[
                'cursor-pointer rounded-[5px] px-2.5 py-1 transition-colors',
                targetMode === 'active'
                  ? 'bg-active font-medium text-primary'
                  : 'text-secondary hover:text-primary',
              ].join(' ')}
            >
              {t('draft.targetActive', {
                index: focusedIndex,
                name: focusedPane?.title ?? t('titlebar.defaultTabTitle'),
              })}
            </button>
            <button
              type="button"
              onClick={() => setTargetMode('broadcast')}
              className={[
                'inline-flex cursor-pointer items-center gap-1 rounded-[5px] px-2.5 py-1 transition-colors',
                targetMode === 'broadcast'
                  ? 'bg-active font-medium text-accent-alt'
                  : 'text-secondary hover:text-primary',
              ].join(' ')}
            >
              <SkinIcon name="broadcast" size={14} packId={packId} />
              <span>{t('draft.targetBroadcast', { count: runningCount })}</span>
            </button>
          </div>
          <button
            type="button"
            aria-label={t('common.close')}
            data-tooltip={t('common.close')}
            data-tooltip-keys="Esc"
            onClick={closeDraft}
            className="inline-flex shrink-0 cursor-pointer items-center justify-center rounded-skin-sm p-1 text-muted hover:bg-hover hover:text-primary"
          >
            <SkinIcon name="close" size={14} packId={packId} />
          </button>
        </div>

        {targetMode === 'broadcast' && remoteSshRunning > 0 ? (
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2 rounded-skin-sm border border-subtle bg-status-modified/10 px-2.5 py-1.5 text-[11px] text-primary">
            <span className="text-secondary">
              {t('draft.sshSkipNotice', { count: remoteSshRunning })}
            </span>
            <label className="inline-flex cursor-pointer items-center gap-1.5 font-medium text-primary select-none">
              <input
                type="checkbox"
                checked={includeRemoteSsh}
                onChange={(e) => setIncludeRemoteSsh(e.target.checked)}
                className="cursor-pointer accent-accent"
              />
              <span>{t('draft.includeRemoteSshLabel')}</span>
            </label>
          </div>
        ) : null}

        <textarea
          ref={areaRef}
          // biome-ignore lint/a11y/noAutofocus: Cmd+E draft modal focuses textarea immediately
          autoFocus
          rows={6}
          value={text}
          onPaste={handlePaste}
          onChange={(e) => {
            const val = e.target.value;
            setText(val);
            const nextSlash = detectSlashMatch(val, e.target.selectionStart ?? val.length);
            setSlashMatch(nextSlash);
            setSnippetIdx(0);
          }}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return;
            if (e.key === 'Escape') {
              e.preventDefault();
              if (slashMatch) setSlashMatch(null);
              else closeDraft();
            } else if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
              e.preventDefault();
              handleSubmit();
            } else if (slashMatch && filteredSnippets.length > 0) {
              if (e.key === 'ArrowDown') {
                e.preventDefault();
                setSnippetIdx((i) => Math.min(filteredSnippets.length - 1, i + 1));
              } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                setSnippetIdx((i) => Math.max(0, i - 1));
              } else if ((e.key === 'Tab' || e.key === 'Enter') && !e.shiftKey) {
                e.preventDefault();
                const picked = filteredSnippets[snippetIdx] ?? filteredSnippets[0];
                if (picked) applySnippet(picked);
              }
            } else if (
              e.key === 'ArrowUp' &&
              recentDrafts.length > 0 &&
              (text.length === 0 || (historyIdx >= 0 && areaRef.current?.selectionStart === 0))
            ) {
              e.preventDefault();
              const nextIdx = Math.min(recentDrafts.length - 1, historyIdx + 1);
              const picked = recentDrafts[nextIdx];
              if (picked) {
                setHistoryIdx(nextIdx);
                setText(picked.promptText);
              }
            } else if (e.key === 'ArrowDown' && historyIdx >= 0) {
              const atEnd = areaRef.current && areaRef.current.selectionStart === text.length;
              if (atEnd || historyIdx === 0) {
                e.preventDefault();
                const nextIdx = historyIdx - 1;
                setHistoryIdx(nextIdx);
                setText(nextIdx >= 0 ? (recentDrafts[nextIdx]?.promptText ?? '') : '');
              }
            }
          }}
          placeholder={t('draft.placeholder')}
          className="skin-input w-full resize-y px-3 py-2.5 text-[13px] leading-relaxed text-primary placeholder:text-muted outline-none"
        />

        {slashMatch ? (
          <SnippetPopover
            snippets={filteredSnippets}
            activeIdx={snippetIdx}
            onHoverIdx={setSnippetIdx}
            onSelect={applySnippet}
            onSaveNew={async (item) => saveSnippets([...snippets, item])}
          />
        ) : null}

        <div className="mt-2.5 flex items-center justify-between gap-2 text-[11px] text-muted">
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => {
                insertAtCursor('/');
                const cur = useDraftStore.getState().text;
                setSlashMatch(detectSlashMatch(cur, cur.length));
              }}
              className="inline-flex cursor-pointer items-center gap-1 rounded-[4px] px-1.5 py-0.5 text-secondary hover:bg-hover hover:text-primary"
            >
              <SkinIcon name="snippet" size={14} packId={packId} />
              <span>{t('draft.snippetsHint')}</span>
            </button>
            <button
              type="button"
              onClick={() => {
                closeDraft();
                useHistoryStore.getState().setOpen(true, 'drafts');
              }}
              className="inline-flex cursor-pointer items-center gap-1 rounded-[4px] px-1.5 py-0.5 text-secondary hover:bg-hover hover:text-primary"
            >
              <SkinIcon name="resume-session" size={14} packId={packId} />
              <span>{t('draft.historyBtn')}</span>
            </button>
          </div>
          <button
            type="button"
            disabled={!text.trim()}
            onClick={handleSubmit}
            className="skin-btn-primary inline-flex cursor-pointer items-center gap-2 px-3 py-1.5 text-[12px] font-medium disabled:cursor-not-allowed disabled:opacity-45"
          >
            <SkinIcon name="send-to-terminal" size={14} packId={packId} />
            <span>
              {targetMode === 'broadcast' ? t('draft.broadcastButton') : t('draft.sendButton')}
            </span>
            <Keycap keys={getShortcutKeycaps('terminal.draftSend')} />
          </button>
        </div>
      </div>
    </div>
  );
}
