import { useEffect, useMemo, useRef, useState } from 'react';

import type { AiSessionSummary, FuzzyFileMatch } from '@/core/contracts/generated';
import { useI18n } from '@/core/i18n';
import { fsFuzzySearch, historyAiSessionsScan } from '@/core/ipc';
import { useToastStore } from '@/core/toast';
import { FileTypeIcon, SkinIcon } from '@/design-system/icons';
import { Keycap, usePresence } from '@/design-system/primitives';
import { useHistoryStore } from '@/features/history';
import { extractDocumentSymbols, usePeekStore } from '@/features/peek';
import { useSearchStore } from '@/features/search';
import { useTreeStore } from '@/features/sidebar';
import { useTerminalStore } from '@/features/terminal';
import { useWorkspaceStore } from '@/features/workspace';
import { useSkinStore } from '@/skins';

export function QuickOpenModal() {
  const { t } = useI18n();
  const packId = useSkinStore((s) => s.activeSkin.icons.packId);
  const projectRoot = useWorkspaceStore((s) => s.projectRoot);
  const visible = useWorkspaceStore((s) => s.quickOpenVisible);
  const setQuickOpenVisible = useWorkspaceStore((s) => s.setQuickOpenVisible);
  const peekIsOpen = usePeekStore((s) => s.isOpen);
  const peekRelPath = usePeekStore((s) => s.relPath);
  const peekDraftContent = usePeekStore((s) => s.draftContent);

  const injectPathToActivePane = useTerminalStore((s) => s.injectPathToActivePane);
  const showToast = useToastStore((s) => s.showToast);

  const [query, setQuery] = useState('');
  const [matches, setMatches] = useState<FuzzyFileMatch[]>([]);
  const [historyMatches, setHistoryMatches] = useState<AiSessionSummary[]>([]);
  const [activeIdx, setActiveIdx] = useState(0);
  const listRef = useRef<HTMLDivElement | null>(null);

  const trimmedQuery = query.trimStart();
  const isCommandHandoff = trimmedQuery.startsWith('>');
  const isHistoryMode = trimmedQuery.toLowerCase().startsWith('h:');
  const isSearchMode = trimmedQuery.toLowerCase().startsWith('f:');
  const isLineMode = trimmedQuery.startsWith(':');
  const isSymbolMode = trimmedQuery.startsWith('@');
  const historyQuery = isHistoryMode ? trimmedQuery.slice(2).trim() : '';
  const searchQuery = isSearchMode ? trimmedQuery.slice(2).trim() : '';
  const symbolQuery = isSymbolMode ? trimmedQuery.slice(1).trim().toLowerCase() : '';
  const rawLineNum = isLineMode ? Number.parseInt(trimmedQuery.slice(1).trim(), 10) : Number.NaN;
  const targetLineNum = Number.isFinite(rawLineNum) && rawLineNum > 0 ? rawLineNum : null;
  const activePeekPath = peekIsOpen && peekRelPath ? peekRelPath : null;

  const allSymbols = useMemo(
    () => (activePeekPath ? extractDocumentSymbols(peekDraftContent, activePeekPath) : []),
    [activePeekPath, peekDraftContent],
  );
  const filteredSymbols = useMemo(() => {
    if (!isSymbolMode) return [];
    if (!symbolQuery) return allSymbols.slice(0, 40);
    return allSymbols
      .filter(
        (sym) =>
          sym.name.toLowerCase().includes(symbolQuery) ||
          (sym.detail?.toLowerCase().includes(symbolQuery) ?? false),
      )
      .slice(0, 40);
  }, [isSymbolMode, symbolQuery, allSymbols]);

  useEffect(() => {
    if (!visible || !isCommandHandoff) return;
    setQuickOpenVisible(false);
    useWorkspaceStore.getState().setCommandPaletteVisible(true);
  }, [visible, isCommandHandoff, setQuickOpenVisible]);

  useEffect(() => {
    if (!visible || !projectRoot || isCommandHandoff) return;
    let cancelled = false;
    if (isHistoryMode) {
      setMatches([]);
      void historyAiSessionsScan('worktrees', projectRoot, null, historyQuery, 10).then(
        (items) => {
          if (!cancelled) {
            setHistoryMatches(items);
            setActiveIdx(0);
          }
        },
        () => {},
      );
    } else if (isLineMode || isSymbolMode || isSearchMode) {
      setMatches([]);
      setHistoryMatches([]);
      setActiveIdx(0);
    } else {
      setHistoryMatches([]);
      void fsFuzzySearch(projectRoot, query, 40).then((items) => {
        if (!cancelled) {
          setMatches(items);
          setActiveIdx(0);
        }
      });
    }
    return () => {
      cancelled = true;
    };
  }, [
    visible,
    projectRoot,
    query,
    isCommandHandoff,
    isHistoryMode,
    isLineMode,
    isSymbolMode,
    isSearchMode,
    historyQuery,
  ]);

  useEffect(() => {
    if (!visible) setQuery('');
  }, [visible]);

  useEffect(() => {
    if (!visible || activeIdx < 0) return;
    listRef.current
      ?.querySelector<HTMLElement>('[data-active="true"]')
      ?.scrollIntoView({ block: 'nearest' });
  }, [visible, activeIdx]);

  const { mounted, phase } = usePresence(visible && Boolean(projectRoot), 150);

  if (!mounted || !projectRoot) return null;

  const blindInject = (match: FuzzyFileMatch | undefined) => {
    if (!match) return;
    const absPath = `${projectRoot}/${match.relPath}`;
    if (injectPathToActivePane(match.relPath, absPath)) {
      showToast(t('toast.pathInjected', { path: match.relPath }), 'info');
    }
    setQuickOpenVisible(false);
  };

  const openInPeek = (match: FuzzyFileMatch | undefined) => {
    if (!match) return;
    void usePeekStore.getState().openFile(match.relPath, { mode: 'code' });
    setQuickOpenVisible(false);
  };

  const openHistoryRow = (item?: AiSessionSummary) => {
    setQuickOpenVisible(false);
    const hist = useHistoryStore.getState();
    hist.setOpen(true, 'sessions', historyQuery);
    if (item) {
      void hist.selectSession(item.id);
    }
  };

  const openSearchPane = () => {
    setQuickOpenVisible(false);
    const ws = useWorkspaceStore.getState();
    if (ws.sidebarCollapsed) ws.toggleSidebar();
    useTreeStore.getState().setActiveView('search');
    const searchStore = useSearchStore.getState();
    searchStore.setQuery(searchQuery);
    if (searchQuery) {
      void searchStore.runSearch(projectRoot);
    }
    searchStore.requestFocus();
  };

  const jumpToLine = (line: number | null) => {
    if (!activePeekPath || !line) return;
    void usePeekStore.getState().openFile(activePeekPath, { mode: 'code', line });
    setQuickOpenVisible(false);
  };

  const isPlainFileMode = !isHistoryMode && !isSearchMode && !isLineMode && !isSymbolMode;
  const totalItems = isHistoryMode
    ? 1 + historyMatches.length
    : isSearchMode
      ? 1
      : isLineMode
        ? activePeekPath
          ? 1
          : 0
        : isSymbolMode
          ? filteredSymbols.length
          : matches.length;

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      setQuickOpenVisible(false);
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActiveIdx((i) => (totalItems > 0 ? (i + 1) % totalItems : 0));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActiveIdx((i) => (totalItems > 0 ? (i - 1 + totalItems) % totalItems : 0));
    } else if (
      isPlainFileMode &&
      (e.key === 'Tab' || (e.key === 'Enter' && (e.metaKey || e.ctrlKey)))
    ) {
      e.preventDefault();
      blindInject(matches[activeIdx]);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (isHistoryMode) {
        openHistoryRow(activeIdx === 0 ? undefined : historyMatches[activeIdx - 1]);
      } else if (isSearchMode) {
        openSearchPane();
      } else if (isLineMode) {
        jumpToLine(targetLineNum);
      } else if (isSymbolMode) {
        const chosenSym = filteredSymbols[activeIdx];
        if (chosenSym) jumpToLine(chosenSym.line);
      } else {
        openInPeek(matches[activeIdx]);
      }
    }
  };

  return (
    <div
      data-phase={phase}
      className="overlay-backdrop fixed inset-0 z-40 flex items-start justify-center bg-app/55 pt-[76px] backdrop-blur-xs"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) setQuickOpenVisible(false);
      }}
    >
      <div
        data-phase={phase}
        className="overlay-sheet glass-surface skin-modal w-full max-w-[540px] overflow-hidden rounded-skin-md"
      >
        <div className="flex items-center gap-2 border-b border-subtle px-3 py-2.5">
          <SkinIcon name="search" size={16} packId={packId} className="shrink-0 text-accent-alt" />
          <input
            type="text"
            // biome-ignore lint/a11y/noAutofocus: command modal must focus immediately on Cmd+P
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder={t('quickOpen.placeholder')}
            className="w-full min-w-0 bg-transparent text-[13px] text-primary placeholder:text-muted outline-none"
          />
          <Keycap keys={['Esc']} />
        </div>

        <div ref={listRef} className="max-h-[300px] space-y-0.5 overflow-y-auto p-1.5">
          {isHistoryMode ? (
            <>
              <button
                type="button"
                data-active={activeIdx === 0 ? 'true' : 'false'}
                onMouseEnter={() => setActiveIdx(0)}
                onClick={() => openHistoryRow()}
                className="skin-list-item flex h-[32px] w-full cursor-pointer items-center justify-between gap-2 rounded-skin-sm px-2.5 text-left text-[12px] text-accent-alt"
              >
                <span className="truncate font-medium">
                  {t('quickOpen.historySearchRow', { query: historyQuery || '*' })}
                </span>
                {activeIdx === 0 ? <Keycap keys={['Enter']} /> : null}
              </button>
              {historyMatches.map((item, idx) => {
                const rowIdx = idx + 1;
                return (
                  <button
                    key={item.id}
                    type="button"
                    data-active={rowIdx === activeIdx ? 'true' : 'false'}
                    onMouseEnter={() => setActiveIdx(rowIdx)}
                    onClick={() => openHistoryRow(item)}
                    className="skin-list-item flex h-[32px] w-full cursor-pointer items-center justify-between gap-2 rounded-skin-sm px-2.5 text-left text-[12px] text-secondary"
                  >
                    <div className="flex min-w-0 items-center gap-2">
                      <span className="shrink-0 rounded-[4px] bg-hover px-1.5 py-0.5 font-mono text-[10px] uppercase text-secondary">
                        {item.cliType}
                      </span>
                      <span className="truncate font-medium text-primary">{item.title}</span>
                      <span className="truncate font-mono text-[10px] text-muted">{item.cwd}</span>
                    </div>
                  </button>
                );
              })}
            </>
          ) : isSearchMode ? (
            <button
              type="button"
              data-active="true"
              onClick={openSearchPane}
              className="skin-list-item flex h-[32px] w-full cursor-pointer items-center justify-between gap-2 rounded-skin-sm px-2.5 text-left text-[12px] text-accent-alt"
            >
              <span className="truncate font-medium">
                {t('quickOpen.projectSearchRow', { query: searchQuery || '*' })}
              </span>
              <Keycap keys={['Enter']} />
            </button>
          ) : isLineMode ? (
            !activePeekPath ? (
              <div className="px-4 py-6 text-center text-[12px] text-muted">
                {t('quickOpen.noOpenFileForPrefix')}
              </div>
            ) : (
              <button
                type="button"
                data-active="true"
                disabled={!targetLineNum}
                onClick={() => jumpToLine(targetLineNum)}
                className="skin-list-item flex h-[32px] w-full cursor-pointer items-center justify-between gap-2 rounded-skin-sm px-2.5 text-left text-[12px] text-primary disabled:opacity-50"
              >
                <span className="truncate font-medium">
                  {targetLineNum
                    ? t('quickOpen.gotoLineRow', { line: targetLineNum, path: activePeekPath })
                    : t('quickOpen.gotoLineHint', { path: activePeekPath })}
                </span>
                {targetLineNum ? <Keycap keys={['Enter']} /> : null}
              </button>
            )
          ) : isSymbolMode ? (
            !activePeekPath ? (
              <div className="px-4 py-6 text-center text-[12px] text-muted">
                {t('quickOpen.noOpenFileForPrefix')}
              </div>
            ) : filteredSymbols.length === 0 ? (
              <div className="px-4 py-6 text-center text-[12px] text-muted">
                {t('quickOpen.emptySymbols')}
              </div>
            ) : (
              filteredSymbols.map((sym, idx) => (
                <button
                  key={`${sym.line}:${sym.kind}:${sym.name}`}
                  type="button"
                  data-active={idx === activeIdx ? 'true' : 'false'}
                  onMouseEnter={() => setActiveIdx(idx)}
                  onClick={() => jumpToLine(sym.line)}
                  className="skin-list-item flex h-[32px] w-full cursor-pointer items-center justify-between gap-2 rounded-skin-sm px-2.5 text-left text-[12px] text-secondary"
                >
                  <div className="flex min-w-0 items-center gap-2">
                    <span className="shrink-0 rounded-[4px] bg-hover px-1.5 py-0.5 font-mono text-[10px] text-accent-alt">
                      {sym.detail ?? sym.kind}
                    </span>
                    <span className="truncate font-medium text-primary">{sym.name}</span>
                  </div>
                  <span className="shrink-0 font-mono text-[11px] text-muted tabular-nums-strict">
                    :{sym.line}
                  </span>
                </button>
              ))
            )
          ) : matches.length === 0 ? (
            <div className="px-4 py-6 text-center text-[12px] text-muted">
              {t('quickOpen.empty')}
            </div>
          ) : (
            matches.map((match, idx) => (
              <button
                key={match.relPath}
                type="button"
                data-active={idx === activeIdx ? 'true' : 'false'}
                onMouseEnter={() => setActiveIdx(idx)}
                onClick={(e) => (e.metaKey || e.ctrlKey ? blindInject(match) : openInPeek(match))}
                className="skin-list-item flex h-[32px] w-full cursor-pointer items-center justify-between gap-2 rounded-skin-sm px-2.5 text-left text-[12px] text-secondary"
              >
                <div className="flex min-w-0 items-center gap-2">
                  <FileTypeIcon fileName={match.fileName} size={14} />
                  <span className="truncate font-medium text-primary">{match.fileName}</span>
                  {match.dirPath ? (
                    <span className="truncate font-mono text-[11px] text-muted">
                      {match.dirPath}
                    </span>
                  ) : null}
                </div>
                {idx === activeIdx ? <Keycap keys={['Tab']} /> : null}
              </button>
            ))
          )}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-subtle px-3 py-1.5 text-[11px] text-muted">
          <div className="flex items-center gap-4">
            <span className="inline-flex items-center gap-1.5">
              <Keycap keys={['Enter']} /> {t('quickOpen.hintPeek')}
            </span>
            <span className="inline-flex items-center gap-1.5">
              <Keycap keys={['Tab']} /> {t('quickOpen.hintInject')}
            </span>
          </div>
          <span className="font-mono text-[10px]">{t('quickOpen.prefixHints')}</span>
        </div>
      </div>
    </div>
  );
}
