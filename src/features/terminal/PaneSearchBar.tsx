import type { Terminal } from '@xterm/xterm';
import { useEffect, useRef, useState } from 'react';

import { useI18n } from '@/core/i18n';
import { SkinIcon } from '@/design-system/icons';
import { useSkinStore } from '@/skins';

interface BufferMatch {
  row: number;
  col: number;
  len: number;
}

function collectBufferMatches(term: Terminal, rawQuery: string): BufferMatch[] {
  const query = rawQuery.trim().toLowerCase();
  if (!query) return [];
  const buffer = term.buffer.active;
  const totalRows = buffer.baseY + term.rows;
  const results: BufferMatch[] = [];
  for (let row = 0; row <= totalRows; row += 1) {
    const line = buffer.getLine(row);
    if (!line) continue;
    const text = line.translateToString(true);
    const lower = text.toLowerCase();
    let start = 0;
    while (start <= lower.length - query.length) {
      const hit = lower.indexOf(query, start);
      if (hit === -1) break;
      results.push({ row, col: hit, len: query.length });
      start = hit + Math.max(1, query.length);
    }
  }
  return results;
}

export interface PaneSearchBarProps {
  term: Terminal | null;
  onClose: () => void;
}

export function PaneSearchBar({ term, onClose }: PaneSearchBarProps) {
  const { t } = useI18n();
  const packId = useSkinStore((s) => s.activeSkin.icons.packId);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [query, setQuery] = useState('');
  const [matches, setMatches] = useState<BufferMatch[]>([]);
  const [activeIdx, setActiveIdx] = useState(0);

  useEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
  }, []);

  useEffect(() => {
    if (!term || !query.trim()) {
      setMatches([]);
      setActiveIdx(0);
      term?.clearSelection();
      return;
    }
    const found = collectBufferMatches(term, query);
    setMatches(found);
    setActiveIdx(found.length > 0 ? found.length - 1 : 0);
  }, [term, query]);

  useEffect(() => {
    const match = matches[activeIdx];
    if (!term || !match) return;
    term.select(match.col, match.row, match.len);
    term.scrollToLine(Math.max(0, match.row - 3));
  }, [term, matches, activeIdx]);

  const stepMatch = (delta: -1 | 1) => {
    if (matches.length === 0) return;
    setActiveIdx((prev) => (prev + delta + matches.length) % matches.length);
  };

  const handleClose = () => {
    onClose();
    term?.focus();
  };

  return (
    <div className="glass-surface modal-enter absolute top-2 right-3 z-25 flex items-center gap-1.5 rounded-skin-md px-2 py-1 text-[11px]">
      <SkinIcon name="search" size={14} packId={packId} className="shrink-0 text-accent-alt" />
      <input
        ref={inputRef}
        type="text"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.preventDefault();
            handleClose();
          } else if (e.key === 'Enter') {
            e.preventDefault();
            stepMatch(e.shiftKey ? -1 : 1);
          }
        }}
        placeholder={t('terminal.searchPlaceholder')}
        className="w-[170px] bg-transparent text-[11px] text-primary placeholder:text-muted outline-none"
      />
      <span className="min-w-[42px] text-right font-mono text-[10px] text-muted tabular-nums-strict">
        {matches.length === 0
          ? t('terminal.searchEmpty')
          : t('terminal.searchCount', { current: activeIdx + 1, total: matches.length })}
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
