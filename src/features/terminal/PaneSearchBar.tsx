import type { ISearchOptions, SearchAddon } from '@xterm/addon-search';
import type { Terminal } from '@xterm/xterm';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { useI18n } from '@/core/i18n';
import { isImeComposing } from '@/core/shortcuts/ime';
import { SkinIcon } from '@/design-system/icons';
import { buildXtermSearchDecorations, useSkinStore } from '@/skins';

const MAX_SEED_SELECTION_LEN = 200;

export function resolveInitialSearchQuery(selection: string | null | undefined): string {
  if (!selection) return '';
  const trimmed = selection.trim();
  if (!trimmed || /[\r\n]/.test(trimmed) || trimmed.length > MAX_SEED_SELECTION_LEN) {
    return '';
  }
  return trimmed;
}

export function resolveSearchEnterDirection(shiftKey: boolean): -1 | 1 {
  return shiftKey ? 1 : -1;
}

export interface PaneSearchBarProps {
  term: Terminal | null;
  searchAddon: SearchAddon | null;
  focusNonce?: number | undefined;
  onClose: () => void;
}

export function PaneSearchBar({ term, searchAddon, focusNonce = 0, onClose }: PaneSearchBarProps) {
  const { t } = useI18n();
  const activeSkin = useSkinStore((s) => s.activeSkin);
  const packId = activeSkin.icons.packId;
  const decorations = useMemo(() => buildXtermSearchDecorations(activeSkin), [activeSkin]);

  const inputRef = useRef<HTMLInputElement | null>(null);
  const [query, setQuery] = useState(() => resolveInitialSearchQuery(term?.getSelection()));
  const [caseSensitive, setCaseSensitive] = useState(false);
  const [wholeWord, setWholeWord] = useState(false);
  const [regexMode, setRegexMode] = useState(false);
  const [counts, setCounts] = useState<{ index: number; total: number }>({
    index: -1,
    total: 0,
  });

  const regexError = useMemo(() => {
    if (!regexMode || !query) return false;
    try {
      new RegExp(query);
      return false;
    } catch {
      return true;
    }
  }, [regexMode, query]);

  const searchOptions = useMemo<ISearchOptions>(
    () => ({
      caseSensitive,
      wholeWord,
      regex: regexMode,
      decorations,
    }),
    [caseSensitive, wholeWord, regexMode, decorations],
  );

  // biome-ignore lint/correctness/useExhaustiveDependencies: focusNonce intentionally re-focuses and seeds selection on repeated Cmd+F
  useEffect(() => {
    const seeded = resolveInitialSearchQuery(term?.getSelection());
    if (seeded) {
      setQuery(seeded);
    }
    inputRef.current?.focus();
    inputRef.current?.select();
  }, [focusNonce]);

  useEffect(() => {
    return () => {
      searchAddon?.clearDecorations();
    };
  }, [searchAddon]);

  useEffect(() => {
    if (!searchAddon) return;
    const disp = searchAddon.onDidChangeResults((ev) => {
      setCounts({ index: ev.resultIndex, total: ev.resultCount });
    });
    return () => {
      disp.dispose();
    };
  }, [searchAddon]);

  useEffect(() => {
    if (!searchAddon) return;
    if (!query || regexError) {
      searchAddon.clearDecorations();
      setCounts({ index: -1, total: 0 });
      return;
    }
    const found = searchAddon.findPrevious(query, { ...searchOptions, incremental: true });
    if (!found) {
      setCounts({ index: -1, total: 0 });
    }
  }, [searchAddon, query, regexError, searchOptions]);

  const stepMatch = useCallback(
    (direction: -1 | 1) => {
      if (!searchAddon || !query || regexError) return;
      if (direction < 0) {
        searchAddon.findPrevious(query, searchOptions);
      } else {
        searchAddon.findNext(query, searchOptions);
      }
    },
    [searchAddon, query, regexError, searchOptions],
  );

  const handleClose = () => {
    searchAddon?.clearDecorations();
    term?.clearSelection();
    onClose();
    term?.focus();
  };

  const countText = regexError
    ? t('terminal.searchInvalidRegex')
    : counts.total === 0
      ? t('terminal.searchEmpty')
      : t('terminal.searchCount', {
          current: counts.index >= 0 ? counts.index + 1 : 1,
          total: counts.total,
        });

  const toggleBtnClass = (active: boolean) =>
    [
      'cursor-pointer rounded-[4px] border px-1.5 py-0.5 font-mono text-[10px] transition-colors',
      active
        ? 'border-strong bg-active text-primary'
        : 'border-transparent text-muted hover:bg-hover hover:text-primary',
    ].join(' ');

  return (
    <div
      data-pane-search="true"
      className="glass-surface modal-enter absolute top-2 right-3 z-25 flex max-w-[calc(100%-24px)] flex-wrap items-center gap-1 rounded-skin-md px-2 py-1 text-[11px]"
    >
      <SkinIcon name="search" size={14} packId={packId} className="shrink-0 text-accent-alt" />
      <input
        ref={inputRef}
        type="text"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        onKeyDown={(e) => {
          if (isImeComposing(e)) return;
          if (e.key === 'Escape') {
            e.preventDefault();
            e.stopPropagation();
            handleClose();
          } else if (e.key === 'Enter') {
            e.preventDefault();
            stepMatch(resolveSearchEnterDirection(e.shiftKey));
          }
        }}
        placeholder={t('terminal.searchPlaceholder')}
        className="w-[140px] min-w-[88px] max-w-full flex-1 bg-transparent text-[11px] text-primary placeholder:text-muted outline-none"
      />
      <button
        type="button"
        aria-pressed={caseSensitive}
        aria-label={t('terminal.searchCaseAria')}
        data-tooltip={t('terminal.searchCaseAria')}
        onClick={() => setCaseSensitive((v) => !v)}
        className={toggleBtnClass(caseSensitive)}
      >
        Aa
      </button>
      <button
        type="button"
        aria-pressed={wholeWord}
        aria-label={t('terminal.searchWholeWordAria')}
        data-tooltip={t('terminal.searchWholeWordAria')}
        onClick={() => setWholeWord((v) => !v)}
        className={toggleBtnClass(wholeWord)}
      >
        ab
      </button>
      <button
        type="button"
        aria-pressed={regexMode}
        aria-label={t('terminal.searchRegexAria')}
        data-tooltip={t('terminal.searchRegexAria')}
        onClick={() => setRegexMode((v) => !v)}
        className={toggleBtnClass(regexMode)}
      >
        .*
      </button>
      <span
        className={[
          'min-w-[44px] text-right font-mono text-[10px] tabular-nums-strict',
          regexError ? 'text-status-deleted' : 'text-muted',
        ].join(' ')}
      >
        {countText}
      </span>
      <button
        type="button"
        aria-label={t('terminal.searchPrevAria')}
        data-tooltip={t('terminal.searchPrevAria')}
        onClick={() => stepMatch(-1)}
        className="cursor-pointer rounded-[4px] p-0.5 text-secondary hover:bg-hover hover:text-primary"
      >
        <SkinIcon name="chevron-right" size={14} packId={packId} className="-rotate-90" />
      </button>
      <button
        type="button"
        aria-label={t('terminal.searchNextAria')}
        data-tooltip={t('terminal.searchNextAria')}
        onClick={() => stepMatch(1)}
        className="cursor-pointer rounded-[4px] p-0.5 text-secondary hover:bg-hover hover:text-primary"
      >
        <SkinIcon name="chevron-right" size={14} packId={packId} className="rotate-90" />
      </button>
      <button
        type="button"
        aria-label={t('terminal.searchCloseAria')}
        data-tooltip={t('terminal.searchCloseAria')}
        onClick={handleClose}
        className="cursor-pointer rounded-[4px] p-0.5 text-muted hover:bg-hover hover:text-primary"
      >
        <SkinIcon name="close" size={14} packId={packId} />
      </button>
    </div>
  );
}
