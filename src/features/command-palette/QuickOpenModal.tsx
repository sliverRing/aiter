import { useEffect, useState } from 'react';

import type { FuzzyFileMatch } from '@/core/contracts/generated';
import { useI18n } from '@/core/i18n';
import { fsFuzzySearch } from '@/core/ipc';
import { FileTypeIcon, SkinIcon } from '@/design-system/icons';
import { Keycap, usePresence } from '@/design-system/primitives';
import { usePeekStore } from '@/features/peek';
import { useTerminalStore } from '@/features/terminal';
import { useWorkspaceStore } from '@/features/workspace';
import { useSkinStore } from '@/skins';

export function QuickOpenModal() {
  const { t } = useI18n();
  const packId = useSkinStore((s) => s.activeSkin.icons.packId);
  const projectRoot = useWorkspaceStore((s) => s.projectRoot);
  const visible = useWorkspaceStore((s) => s.quickOpenVisible);
  const setQuickOpenVisible = useWorkspaceStore((s) => s.setQuickOpenVisible);

  const injectPathToActivePane = useTerminalStore((s) => s.injectPathToActivePane);
  const showToast = useTerminalStore((s) => s.showToast);

  const [query, setQuery] = useState('');
  const [matches, setMatches] = useState<FuzzyFileMatch[]>([]);
  const [activeIdx, setActiveIdx] = useState(0);

  useEffect(() => {
    if (!visible || !projectRoot) return;
    let cancelled = false;
    void fsFuzzySearch(projectRoot, query, 40).then((items) => {
      if (!cancelled) {
        setMatches(items);
        setActiveIdx(0);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [visible, projectRoot, query]);

  useEffect(() => {
    if (!visible) setQuery('');
  }, [visible]);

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

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      setQuickOpenVisible(false);
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActiveIdx((i) => Math.min(matches.length - 1, i + 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActiveIdx((i) => Math.max(0, i - 1));
    } else if (e.key === 'Tab' || (e.key === 'Enter' && (e.metaKey || e.ctrlKey))) {
      e.preventDefault();
      blindInject(matches[activeIdx]);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      openInPeek(matches[activeIdx]);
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

        <div className="max-h-[300px] overflow-y-auto py-1">
          {matches.length === 0 ? (
            <div className="px-4 py-6 text-center text-[12px] text-muted">
              {t('quickOpen.empty')}
            </div>
          ) : (
            matches.map((match, idx) => (
              <button
                key={match.relPath}
                type="button"
                onMouseEnter={() => setActiveIdx(idx)}
                onClick={(e) => (e.metaKey || e.ctrlKey ? blindInject(match) : openInPeek(match))}
                className={[
                  'flex h-[32px] w-full cursor-pointer items-center justify-between gap-2 px-3 text-left text-[12px]',
                  idx === activeIdx ? 'bg-active text-primary' : 'text-secondary hover:bg-hover',
                ].join(' ')}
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

        <div className="flex items-center justify-between border-t border-subtle px-3 py-1.5 text-[11px] text-muted">
          <div className="flex items-center gap-3">
            <span className="inline-flex items-center gap-1">
              <Keycap keys={['Enter']} /> {t('quickOpen.hintPeek')}
            </span>
            <span className="inline-flex items-center gap-1">
              <Keycap keys={['Cmd', 'Enter']} /> / <Keycap keys={['Tab']} />{' '}
              {t('quickOpen.hintInject')}
            </span>
          </div>
          <span className="inline-flex items-center gap-1">
            <Keycap keys={['Esc']} /> {t('quickOpen.hintClose')}
          </span>
        </div>
      </div>
    </div>
  );
}
