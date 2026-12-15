import { useEffect, useRef } from 'react';

import type { ContentSearchMatch } from '@/core/contracts/generated';
import { useI18n } from '@/core/i18n';
import { useToastStore } from '@/core/toast';
import { FileTypeIcon, SkinIcon } from '@/design-system/icons';
import { openWorkspaceFile, usePeekStore, useWorkbenchPanesStore } from '@/features/peek';
import { useTerminalStore } from '@/features/terminal';
import { useWorkspaceStore } from '@/features/workspace';
import { useSkinStore } from '@/skins';
import { useSearchStore } from './store';

function HighlightedMatchLine({ match }: { match: ContentSearchMatch }) {
  const chars = Array.from(match.lineText);
  const start = Math.max(0, match.column - 1);
  const end = Math.min(chars.length, start + match.matchLength);
  const before = chars.slice(0, start).join('');
  const hit = chars.slice(start, end).join('');
  const after = chars.slice(end).join('');

  return (
    <span className="min-w-0 flex-1 truncate font-mono text-[10.5px] text-secondary">
      {before}
      <mark className="rounded-[2px] bg-active px-0.5 font-semibold text-primary">{hit}</mark>
      {after}
    </span>
  );
}

export interface SearchSidebarPaneProps {
  onMutated?: (() => void) | undefined;
}

export function SearchSidebarPane({ onMutated }: SearchSidebarPaneProps = {}) {
  const { t } = useI18n();
  const packId = useSkinStore((s) => s.activeSkin.icons.packId);
  const projectRoot = useWorkspaceStore((s) => s.projectRoot) ?? '';
  const requestConfirm = useWorkspaceStore((s) => s.requestConfirm);
  const showToast = useToastStore((s) => s.showToast);
  const injectLineRefToTarget = useTerminalStore((s) => s.injectLineRefToTarget);

  const query = useSearchStore((s) => s.query);
  const replacement = useSearchStore((s) => s.replacement);
  const isRegex = useSearchStore((s) => s.isRegex);
  const caseSensitive = useSearchStore((s) => s.caseSensitive);
  const wholeWord = useSearchStore((s) => s.wholeWord);
  const includeGlob = useSearchStore((s) => s.includeGlob);
  const excludeGlob = useSearchStore((s) => s.excludeGlob);
  const showReplace = useSearchStore((s) => s.showReplace);
  const showFilters = useSearchStore((s) => s.showFilters);
  const loading = useSearchStore((s) => s.loading);
  const replacing = useSearchStore((s) => s.replacing);
  const error = useSearchStore((s) => s.error);
  const result = useSearchStore((s) => s.result);
  const collapsedFiles = useSearchStore((s) => s.collapsedFiles);
  const focusNonce = useSearchStore((s) => s.focusNonce);

  const setQuery = useSearchStore((s) => s.setQuery);
  const setReplacement = useSearchStore((s) => s.setReplacement);
  const toggleOption = useSearchStore((s) => s.toggleOption);
  const setIncludeGlob = useSearchStore((s) => s.setIncludeGlob);
  const setExcludeGlob = useSearchStore((s) => s.setExcludeGlob);
  const setShowReplace = useSearchStore((s) => s.setShowReplace);
  const setShowFilters = useSearchStore((s) => s.setShowFilters);
  const toggleFileCollapsed = useSearchStore((s) => s.toggleFileCollapsed);
  const runSearch = useSearchStore((s) => s.runSearch);
  const previewReplace = useSearchStore((s) => s.previewReplace);
  const applyReplace = useSearchStore((s) => s.applyReplace);

  const queryInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (focusNonce > 0) {
      queryInputRef.current?.focus();
      queryInputRef.current?.select();
    }
  }, [focusNonce]);

  useEffect(() => {
    if (!projectRoot) return;
    if (!query.trim()) {
      void runSearch(projectRoot, {
        query,
        isRegex,
        caseSensitive,
        wholeWord,
        includeGlob,
        excludeGlob,
      });
      return;
    }
    const timer = setTimeout(() => {
      void runSearch(projectRoot, {
        query,
        isRegex,
        caseSensitive,
        wholeWord,
        includeGlob,
        excludeGlob,
      });
    }, 220);
    return () => clearTimeout(timer);
  }, [projectRoot, query, isRegex, caseSensitive, wholeWord, includeGlob, excludeGlob, runSearch]);

  const handleConfirmReplace = async (relPaths?: string[]) => {
    if (!projectRoot || !query.trim() || replacing) return;
    const preview = await previewReplace(projectRoot, relPaths);
    if (!preview) return;
    if (preview.totalReplacements === 0) {
      showToast(t('search.noReplaceTargets'), 'info');
      return;
    }
    requestConfirm({
      title: t('search.replaceConfirmTitle'),
      body: t('search.replaceConfirmBody', {
        count: preview.totalReplacements,
        files: preview.totalFiles,
      }),
      confirmLabel: t('search.replaceAction'),
      onConfirm: () => {
        void applyReplace(projectRoot, relPaths).then((applied) => {
          if (!applied) return;
          const modifiedPaths = applied.files.map((f) => f.relPath);
          void usePeekStore.getState().handleFsChanged(modifiedPaths, [], projectRoot);
          void useWorkbenchPanesStore.getState().handleFsChanged(modifiedPaths, [], projectRoot);
          onMutated?.();
          void runSearch(projectRoot);
          showToast(
            t('search.replaceSuccessToast', {
              count: applied.totalReplacements,
              files: applied.totalFiles,
            }),
            'info',
          );
        });
      },
    });
  };

  const sendLineToTerminal = async (relPath: string, lineNumber: number) => {
    if (!projectRoot) return;
    const absPath = `${projectRoot}/${relPath}`;
    const count = await injectLineRefToTarget('active', relPath, absPath, lineNumber, lineNumber);
    showToast(
      count > 0
        ? t('search.sentLineToast', { path: `${relPath}:${lineNumber}` })
        : t('draft.noRunningPane'),
      count > 0 ? 'info' : 'error',
    );
  };

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="shrink-0 space-y-1.5 px-2 pb-1.5">
        <div className="flex items-center gap-1">
          <button
            type="button"
            aria-label={t('search.toggleReplaceAria')}
            data-tooltip={t('search.toggleReplaceAria')}
            onClick={() => setShowReplace(!showReplace)}
            className="flex h-[26px] w-[18px] shrink-0 cursor-pointer items-center justify-center rounded-skin-sm text-muted hover:bg-hover hover:text-primary"
          >
            <SkinIcon
              name={showReplace ? 'chevron-down' : 'chevron-right'}
              size={14}
              packId={packId}
            />
          </button>
          <div className="skin-input flex h-[26px] min-w-0 flex-1 items-center gap-1 px-2">
            <input
              ref={queryInputRef}
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                if (e.key === 'Enter' && projectRoot) {
                  e.preventDefault();
                  void runSearch(projectRoot);
                } else if (e.key === 'Escape') {
                  e.preventDefault();
                  e.stopPropagation();
                  if (query) setQuery('');
                  else e.currentTarget.blur();
                }
              }}
              placeholder={t('search.queryPlaceholder')}
              className="w-full min-w-0 bg-transparent text-[11px] text-primary placeholder:text-muted outline-none"
            />
            {query ? (
              <button
                type="button"
                aria-label={t('terminal.searchCloseAria')}
                onClick={() => setQuery('')}
                className="cursor-pointer rounded-[3px] p-0.5 text-muted hover:bg-hover hover:text-primary"
              >
                <SkinIcon name="close" size={14} packId={packId} />
              </button>
            ) : null}
          </div>
        </div>

        <div className="flex items-center justify-between gap-1 pl-[22px]">
          <div className="flex items-center gap-1">
            {(
              [
                ['caseSensitive', 'Aa', t('search.caseSensitiveTooltip')],
                ['wholeWord', 'ab', t('search.wholeWordTooltip')],
                ['isRegex', '.*', t('search.regexTooltip')],
              ] as const
            ).map(([key, label, tip]) => {
              const active =
                key === 'caseSensitive' ? caseSensitive : key === 'wholeWord' ? wholeWord : isRegex;
              return (
                <button
                  key={key}
                  type="button"
                  aria-pressed={active}
                  data-tooltip={tip}
                  onClick={() => toggleOption(key)}
                  className={[
                    'cursor-pointer rounded-skin-sm px-1.5 py-0.5 font-mono text-[10.5px] font-medium transition-colors',
                    active
                      ? 'bg-active text-accent-alt'
                      : 'text-muted hover:bg-hover hover:text-primary',
                  ].join(' ')}
                >
                  {label}
                </button>
              );
            })}
          </div>
          <button
            type="button"
            aria-pressed={showFilters}
            data-tooltip={t('search.toggleFiltersTooltip')}
            onClick={() => setShowFilters(!showFilters)}
            className={[
              'cursor-pointer rounded-skin-sm px-1.5 py-0.5 text-[10.5px] transition-colors',
              showFilters || includeGlob.trim() || excludeGlob.trim()
                ? 'bg-active text-accent-alt'
                : 'text-muted hover:bg-hover hover:text-primary',
            ].join(' ')}
          >
            {t('search.filtersButton')}
          </button>
        </div>

        {showReplace ? (
          <div className="flex items-center gap-1 pl-[22px]">
            <input
              type="text"
              value={replacement}
              onChange={(e) => setReplacement(e.target.value)}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                  e.preventDefault();
                  void handleConfirmReplace();
                }
              }}
              placeholder={t('search.replacePlaceholder')}
              className="skin-input h-[25px] min-w-0 flex-1 px-2 text-[11px] text-primary placeholder:text-muted outline-none"
            />
            <button
              type="button"
              disabled={!query.trim() || replacing}
              onClick={() => void handleConfirmReplace()}
              className="skin-btn-secondary shrink-0 cursor-pointer px-2 py-1 text-[10.5px] font-medium disabled:opacity-45"
            >
              {t('search.replaceAllButton')}
            </button>
          </div>
        ) : null}

        {showFilters ? (
          <div className="space-y-1 pl-[22px]">
            <input
              type="text"
              value={includeGlob}
              onChange={(e) => setIncludeGlob(e.target.value)}
              placeholder={t('search.includeGlobPlaceholder')}
              className="skin-input h-[24px] w-full px-2 font-mono text-[10.5px] text-primary placeholder:text-muted outline-none"
            />
            <input
              type="text"
              value={excludeGlob}
              onChange={(e) => setExcludeGlob(e.target.value)}
              placeholder={t('search.excludeGlobPlaceholder')}
              className="skin-input h-[24px] w-full px-2 font-mono text-[10.5px] text-primary placeholder:text-muted outline-none"
            />
          </div>
        ) : null}
      </div>

      {result && !error ? (
        <div className="flex shrink-0 items-center justify-between gap-2 border-y border-subtle px-2.5 py-1 text-[10.5px] text-muted">
          <span className="truncate">
            {t('search.summaryLine', {
              matches: result.totalMatches,
              files: result.totalFiles,
            })}
            {result.truncated ? ` · ${t('search.truncatedBadge')}` : ''}
          </span>
          {result.skippedLargeFiles > 0 ? (
            <span className="shrink-0 font-mono text-[10px]">
              {t('search.skippedLarge', { count: result.skippedLargeFiles })}
            </span>
          ) : null}
        </div>
      ) : null}

      <div className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden py-1">
        {loading ? (
          <div aria-busy="true" className="px-3 py-6 text-center text-[11px] text-muted">
            {t('search.searchingState')}
          </div>
        ) : error ? (
          <div className="space-y-2 px-3 py-5 text-center">
            <p className="text-[11px] text-status-deleted">{error}</p>
            <button
              type="button"
              onClick={() => projectRoot && void runSearch(projectRoot)}
              className="skin-btn-secondary cursor-pointer px-2.5 py-1 text-[11px]"
            >
              {t('search.retryButton')}
            </button>
          </div>
        ) : !query.trim() ? (
          <div className="px-3 py-6 text-center text-[11px] text-muted">{t('search.idleHint')}</div>
        ) : result && result.groups.length === 0 ? (
          <div className="px-3 py-6 text-center text-[11px] text-muted">
            {t('search.emptyResult')}
          </div>
        ) : (
          result?.groups.map((group) => {
            const collapsed = Boolean(collapsedFiles[group.relPath]);
            const fileName = group.relPath.split('/').pop() ?? group.relPath;
            return (
              <div key={group.relPath} className="mb-1">
                <div className="group/file relative flex items-center gap-1 px-2 py-1 hover:bg-hover">
                  <button
                    type="button"
                    onClick={() => toggleFileCollapsed(group.relPath)}
                    className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 text-left"
                  >
                    <SkinIcon
                      name={collapsed ? 'chevron-right' : 'chevron-down'}
                      size={14}
                      packId={packId}
                      className="shrink-0 text-muted"
                    />
                    <FileTypeIcon fileName={fileName} size={14} />
                    <span className="truncate text-[11.5px] font-medium text-primary">
                      {group.relPath}
                    </span>
                  </button>
                  <span className="shrink-0 rounded-full bg-surface/80 px-1.5 font-mono text-[10px] text-muted tabular-nums-strict">
                    {group.matches.length}
                  </span>
                  {showReplace ? (
                    <button
                      type="button"
                      data-tooltip={t('search.replaceFileTooltip')}
                      onClick={() => void handleConfirmReplace([group.relPath])}
                      className="skin-floating-actions pointer-events-none absolute top-1/2 right-1.5 z-10 inline-flex -translate-y-1/2 cursor-pointer rounded-skin-sm px-1.5 py-0.5 text-[10px] font-medium text-accent-alt opacity-0 transition-opacity duration-120 hover:bg-active group-focus-within/file:pointer-events-auto group-focus-within/file:opacity-100 group-hover/file:pointer-events-auto group-hover/file:opacity-100"
                    >
                      {t('search.replaceAction')}
                    </button>
                  ) : null}
                </div>

                {!collapsed ? (
                  <div className="space-y-0.5 pl-4 pr-1">
                    {group.matches.map((match) => (
                      <div
                        key={`${group.relPath}:${match.lineNumber}:${match.column}`}
                        className="group/hit relative flex items-center gap-1 rounded-skin-sm px-1.5 py-0.5 hover:bg-hover"
                      >
                        <button
                          type="button"
                          onClick={() =>
                            void openWorkspaceFile(group.relPath, {
                              projectRoot,
                              mode: 'code',
                              line: match.lineNumber,
                            })
                          }
                          className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 text-left"
                        >
                          <span className="w-[34px] shrink-0 text-right font-mono text-[10px] text-muted tabular-nums-strict">
                            {match.lineNumber}
                          </span>
                          <HighlightedMatchLine match={match} />
                        </button>
                        <button
                          type="button"
                          aria-label={t('search.sendLineAria')}
                          data-tooltip={t('search.sendLineAria')}
                          onClick={() => sendLineToTerminal(group.relPath, match.lineNumber)}
                          className="skin-floating-actions pointer-events-none absolute top-1/2 right-1 z-10 inline-flex -translate-y-1/2 cursor-pointer rounded-[3px] p-0.5 text-muted opacity-0 transition-opacity duration-120 hover:bg-active hover:text-accent-alt group-focus-within/hit:pointer-events-auto group-focus-within/hit:opacity-100 group-hover/hit:pointer-events-auto group-hover/hit:opacity-100"
                        >
                          <SkinIcon name="send-to-terminal" size={14} packId={packId} />
                        </button>
                      </div>
                    ))}
                  </div>
                ) : null}
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}
