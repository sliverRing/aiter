import { useEffect, useMemo, useRef, useState } from 'react';

import type { AiSessionSummary, DbEnvTag, FuzzyFileMatch } from '@/core/contracts/generated';
import { formatAppError, useI18n } from '@/core/i18n';
import {
  dbQueryHistorySearch,
  fsFuzzySearch,
  historyAiSessionsScan,
  normalizeIpcError,
} from '@/core/ipc';
import { getShortcutKeycaps } from '@/core/shortcuts/registry';
import { useToastStore } from '@/core/toast';
import { DbTableIcon, FileTypeIcon, SkinIcon } from '@/design-system/icons';
import { Keycap, ModalShell, usePresence } from '@/design-system/primitives';
import { useDatabaseStore } from '@/features/database';
import { useHistoryStore } from '@/features/history';
import {
  extractDocumentSymbols,
  openWorkspaceFile,
  useActiveWorkbenchTab,
  usePeekStore,
} from '@/features/peek';
import { usePeerLinkStore } from '@/features/peer-link';
import { resolveHostDisplayTarget, useRemoteStore } from '@/features/remote';
import { useSearchStore } from '@/features/search';
import { useTreeStore } from '@/features/sidebar';
import { useTerminalStore } from '@/features/terminal';
import { useWorkspaceStore } from '@/features/workspace';
import { useSkinStore } from '@/skins';

export function QuickOpenModal() {
  const { t } = useI18n();
  const packId = useSkinStore((s) => s.activeSkin.icons.packId);
  const workspaceKind = useWorkspaceStore((s) => s.workspaceKind);
  const projectRoot = useWorkspaceStore((s) => s.projectRoot);
  const visible = useWorkspaceStore((s) => s.quickOpenVisible);
  const setQuickOpenVisible = useWorkspaceStore((s) => s.setQuickOpenVisible);
  const activeTab = useActiveWorkbenchTab();
  const activeFile = activeTab && !activeTab.kind.startsWith('db-') ? activeTab : null;

  const hosts = useRemoteStore((s) => s.hosts);
  const dockerContainers = useRemoteStore((s) => s.dockerContainers);
  const loadHosts = useRemoteStore((s) => s.loadHosts);
  const loadDocker = useRemoteStore((s) => s.loadDocker);
  const openSftpWindow = useRemoteStore((s) => s.openSftpWindow);
  const openSshSession = useTerminalStore((s) => s.openSshSession);
  const openDockerSession = useTerminalStore((s) => s.openDockerSession);
  const injectPathToActivePane = useTerminalStore((s) => s.injectPathToActivePane);
  const showToast = useToastStore((s) => s.showToast);

  const [query, setQuery] = useState('');
  const [matches, setMatches] = useState<FuzzyFileMatch[]>([]);
  const [historyMatches, setHistoryMatches] = useState<AiSessionSummary[]>([]);
  const [dbFavQueries, setDbFavQueries] = useState<
    Array<{ id: string; connectionId: string; connectionName: string; sqlText: string }>
  >([]);
  const [activeIdx, setActiveIdx] = useState(0);
  const listRef = useRef<HTMLDivElement | null>(null);

  const dbConnections = useDatabaseStore((s) => s.connections);
  const dbSchemas = useDatabaseStore((s) => s.schemas);
  const openDbTab = usePeekStore((s) => s.openDbTab);

  const hasWorkspace =
    Boolean(projectRoot) ||
    workspaceKind === 'scratch-home' ||
    workspaceKind === 'database-workbench' ||
    workspaceKind === 'ssh-workbench';
  const trimmedQuery = query.trimStart();
  const isCommandHandoff = trimmedQuery.startsWith('>');
  const isPeerLinkHandoff = trimmedQuery.toLowerCase().startsWith('link:');
  const isHistoryMode = trimmedQuery.toLowerCase().startsWith('h:');
  const isSearchMode = trimmedQuery.toLowerCase().startsWith('f:');
  const explicitSshPrefix = trimmedQuery.toLowerCase().startsWith('ssh:');
  const isLineMode = trimmedQuery.startsWith(':');
  const isSymbolMode = trimmedQuery.startsWith('@');
  const isDbDefault =
    workspaceKind === 'database-workbench' &&
    !isCommandHandoff &&
    !isHistoryMode &&
    !isSearchMode &&
    !explicitSshPrefix &&
    !isLineMode &&
    !isSymbolMode;
  const isDbMode = trimmedQuery.startsWith('#') || isDbDefault;
  const isSshMode =
    explicitSshPrefix ||
    (!projectRoot &&
      !isDbMode &&
      !isHistoryMode &&
      !isCommandHandoff &&
      !isLineMode &&
      !isSymbolMode);
  const dbQuery = trimmedQuery.startsWith('#')
    ? trimmedQuery.slice(1).trim().toLowerCase()
    : isDbDefault
      ? trimmedQuery.toLowerCase()
      : '';
  const historyQuery = isHistoryMode ? trimmedQuery.slice(2).trim() : '';
  const searchQuery = isSearchMode ? trimmedQuery.slice(2).trim() : '';
  const sshQuery = explicitSshPrefix
    ? trimmedQuery.slice(4).trim().toLowerCase()
    : isSshMode
      ? trimmedQuery.toLowerCase()
      : '';
  const symbolQuery = isSymbolMode ? trimmedQuery.slice(1).trim().toLowerCase() : '';
  const rawLineNum = isLineMode ? Number.parseInt(trimmedQuery.slice(1).trim(), 10) : Number.NaN;
  const targetLineNum = Number.isFinite(rawLineNum) && rawLineNum > 0 ? rawLineNum : null;
  const activeFilePath = activeFile?.relPath;
  const symbolSource = visible && isSymbolMode ? activeFile?.draftContent : undefined;

  const allSymbols = useMemo(
    () =>
      activeFilePath && symbolSource ? extractDocumentSymbols(symbolSource, activeFilePath) : [],
    [activeFilePath, symbolSource],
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
    if (!visible || !isPeerLinkHandoff) return;
    setQuickOpenVisible(false);
    usePeerLinkStore.getState().setModalOpen(true);
  }, [visible, isPeerLinkHandoff, setQuickOpenVisible]);

  const sshItems = useMemo(() => {
    if (!isSshMode) return [];
    const hostEntries = hosts
      .filter(
        (h) =>
          h.role !== 'git-identity' &&
          (!sshQuery ||
            h.name.toLowerCase().includes(sshQuery) ||
            h.host.toLowerCase().includes(sshQuery) ||
            h.username.toLowerCase().includes(sshQuery)),
      )
      .map((host) => ({ kind: 'ssh' as const, host }));
    const dockerEntries = dockerContainers
      .filter(
        (c) =>
          !sshQuery ||
          c.name.toLowerCase().includes(sshQuery) ||
          c.image.toLowerCase().includes(sshQuery),
      )
      .map((container) => ({ kind: 'docker' as const, container }));
    return [...hostEntries, ...dockerEntries].slice(0, 30);
  }, [isSshMode, sshQuery, hosts, dockerContainers]);

  useEffect(() => {
    if (!visible || !hasWorkspace || isCommandHandoff) return;
    if (isSshMode) {
      void loadHosts(workspaceKind === 'local-project' ? projectRoot : '*');
      void loadDocker();
    }
    if (isDbMode) {
      void useDatabaseStore.getState().loadConnections();
      void dbQueryHistorySearch(dbQuery, null, true, 10).then(
        (items) => setDbFavQueries(items),
        () => {},
      );
    }
  }, [
    visible,
    hasWorkspace,
    isCommandHandoff,
    isSshMode,
    isDbMode,
    dbQuery,
    workspaceKind,
    projectRoot,
    loadHosts,
    loadDocker,
  ]);

  const dbItems = useMemo(() => {
    if (!isDbMode) return [];
    const list: Array<{
      id: string;
      kind: 'table' | 'connection' | 'favorite';
      label: string;
      detail: string;
      connectionId: string;
      schemaName?: string | null;
      tableName?: string | null;
      sqlText?: string;
      envTag?: DbEnvTag;
      isRedis?: boolean;
    }> = [];
    for (const conn of dbConnections) {
      const tree = dbSchemas[conn.id];
      if (tree) {
        for (const sc of tree.schemas) {
          for (const tbl of [...sc.tables, ...sc.views]) {
            if (
              !dbQuery ||
              tbl.name.toLowerCase().includes(dbQuery) ||
              conn.name.toLowerCase().includes(dbQuery)
            ) {
              list.push({
                id: `tbl:${conn.id}:${sc.schemaName}:${tbl.name}`,
                kind: 'table',
                label: tbl.name,
                detail: `${conn.name} · ${sc.schemaName}`,
                connectionId: conn.id,
                schemaName: sc.schemaName,
                tableName: tbl.name,
                envTag: conn.envTag,
              });
            }
          }
        }
      }
      if (!dbQuery || conn.name.toLowerCase().includes(dbQuery)) {
        list.push({
          id: `conn:${conn.id}`,
          kind: 'connection',
          label: conn.name,
          detail: `${conn.engine.toUpperCase()} (${conn.envTag.toUpperCase()})`,
          connectionId: conn.id,
          envTag: conn.envTag,
          isRedis: conn.engine === 'redis',
        });
      }
    }
    for (const fav of dbFavQueries) {
      list.push({
        id: `fav:${fav.id}`,
        kind: 'favorite',
        label: fav.sqlText.slice(0, 60),
        detail: `${fav.connectionName} · ★`,
        connectionId: fav.connectionId,
        sqlText: fav.sqlText,
      });
    }
    return list.slice(0, 35);
  }, [isDbMode, dbQuery, dbConnections, dbSchemas, dbFavQueries]);

  useEffect(() => {
    if (!visible || !hasWorkspace || isCommandHandoff) return;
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
    } else if (
      isLineMode ||
      isSymbolMode ||
      isSearchMode ||
      isSshMode ||
      isDbMode ||
      !projectRoot
    ) {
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
    hasWorkspace,
    projectRoot,
    query,
    isCommandHandoff,
    isHistoryMode,
    isLineMode,
    isSymbolMode,
    isSearchMode,
    isSshMode,
    isDbMode,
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

  const { mounted, phase } = usePresence(visible && hasWorkspace, 150);

  if (!mounted || !hasWorkspace) return null;

  const blindInject = (match: FuzzyFileMatch | undefined) => {
    if (!match || !projectRoot) return;
    const absPath = `${projectRoot}/${match.relPath}`;
    if (injectPathToActivePane(match.relPath, absPath)) {
      showToast(t('toast.pathInjected', { path: match.relPath }), 'info');
    }
    setQuickOpenVisible(false);
  };

  const openMatch = (match: FuzzyFileMatch | undefined) => {
    if (!match || !projectRoot) return;
    void openWorkspaceFile(match.relPath, { projectRoot });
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
    if (!projectRoot) return;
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
    if (!activeFile || !line) return;
    void openWorkspaceFile(activeFile.relPath, {
      projectRoot: activeFile.projectRoot ?? projectRoot ?? undefined,
      mode: 'code',
      line,
      revision: activeFile.commitHash
        ? {
            hash: activeFile.commitHash,
            shortHash: activeFile.commitShortHash ?? activeFile.commitHash,
          }
        : undefined,
      sftpEnvTag: activeFile.sftpEnvTag,
      sftpHostLabel: activeFile.sftpHostLabel,
    });
    setQuickOpenVisible(false);
  };

  const activateSshItem = (idx: number, openSftp: boolean) => {
    const item = sshItems[idx];
    if (!item) return;
    setQuickOpenVisible(false);
    if (item.kind === 'ssh') {
      if (openSftp || item.host.role === 'sftp-only') {
        if (workspaceKind === 'ssh-workbench') {
          const ws = useWorkspaceStore.getState();
          if (ws.sidebarCollapsed) ws.toggleSidebar();
          const rem = useRemoteStore.getState();
          rem.setWorkbenchTab('sftp');
          rem.setWorkbenchSftpLockedHostId(item.host.id);
          void rem
            .bindWorkbenchSftpHost(item.host.id, item.host.defaultRemoteDir)
            .then((b) => useTreeStore.getState().initProject(b.virtualRoot, { remote: true }))
            .catch((err: unknown) => showToast(formatAppError(normalizeIpcError(err), t), 'error'));
        } else {
          void openSftpWindow(item.host.id, item.host.defaultRemoteDir).catch((err: unknown) =>
            showToast(formatAppError(normalizeIpcError(err), t), 'error'),
          );
        }
      } else {
        openSshSession(item.host, 'tab');
      }
      return;
    }
    openDockerSession(item.container, 'tab');
  };

  const isPlainFileMode =
    !isHistoryMode && !isSearchMode && !isLineMode && !isSymbolMode && !isSshMode && !isDbMode;
  const totalItems = isHistoryMode
    ? 1 + historyMatches.length
    : isSearchMode
      ? projectRoot
        ? 1
        : 0
      : isDbMode
        ? dbItems.length
        : isSshMode
          ? sshItems.length
          : isLineMode
            ? activeFilePath
              ? 1
              : 0
            : isSymbolMode
              ? filteredSymbols.length
              : matches.length;

  const activateDbItem = (idx: number) => {
    const item = dbItems[idx];
    if (!item) return;
    setQuickOpenVisible(false);
    if (item.kind === 'table' && item.tableName) {
      openDbTab({
        kind: 'db-table',
        title: item.tableName,
        connectionId: item.connectionId,
        schemaName: item.schemaName,
        tableName: item.tableName,
        envTag: item.envTag,
      });
    } else if (item.kind === 'favorite') {
      openDbTab({
        kind: 'db-console',
        title: `SQL · ${item.detail}`,
        connectionId: item.connectionId,
        draftSql: item.sqlText,
        forceNew: true,
      });
    } else {
      openDbTab({
        kind: item.isRedis ? 'db-redis' : 'db-console',
        title: item.isRedis ? `Redis · ${item.label}` : `SQL · ${item.label}`,
        connectionId: item.connectionId,
        envTag: item.envTag,
        forceNew: !item.isRedis,
      });
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    if (e.key === 'ArrowDown') {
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
      } else if (isDbMode) {
        activateDbItem(activeIdx);
      } else if (isSshMode) {
        activateSshItem(activeIdx, e.metaKey || e.ctrlKey || e.shiftKey);
      } else if (isLineMode) {
        jumpToLine(targetLineNum);
      } else if (isSymbolMode) {
        const chosenSym = filteredSymbols[activeIdx];
        if (chosenSym) jumpToLine(chosenSym.line);
      } else {
        openMatch(matches[activeIdx]);
      }
    }
  };

  return (
    <ModalShell
      open
      onClose={() => setQuickOpenVisible(false)}
      variant="palette"
      hideHeader
      phase={phase}
      maxWidthClassName="max-w-[540px]"
      ariaLabel={t('quickOpen.placeholder')}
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
        ) : isDbMode ? (
          dbItems.length === 0 ? (
            <div className="px-4 py-6 text-center text-[12px] text-muted">
              {t('quickOpen.dbEmpty')}
            </div>
          ) : (
            dbItems.map((entry, idx) => (
              <button
                key={entry.id}
                type="button"
                data-active={idx === activeIdx ? 'true' : 'false'}
                onMouseEnter={() => setActiveIdx(idx)}
                onClick={() => activateDbItem(idx)}
                className="skin-list-item flex h-[32px] w-full cursor-pointer items-center justify-between gap-2 rounded-skin-sm px-2.5 text-left text-[12px] text-secondary"
              >
                <div className="flex min-w-0 items-center gap-2">
                  {entry.kind === 'table' ? (
                    <DbTableIcon tableName={entry.label} size={14} />
                  ) : (
                    <SkinIcon
                      name={
                        entry.isRedis
                          ? 'db-key'
                          : entry.kind === 'favorite'
                            ? 'db-console'
                            : 'database'
                      }
                      size={14}
                      packId={packId}
                      className="shrink-0 text-accent-alt"
                    />
                  )}
                  <span className="truncate font-medium text-primary">{entry.label}</span>
                  <span className="truncate font-mono text-[11px] text-muted">{entry.detail}</span>
                </div>
              </button>
            ))
          )
        ) : isSshMode ? (
          sshItems.length === 0 ? (
            <div className="px-4 py-6 text-center text-[12px] text-muted">
              {t('quickOpen.sshEmpty')}
            </div>
          ) : (
            sshItems.map((entry, idx) => (
              <button
                key={entry.kind === 'ssh' ? entry.host.id : `docker:${entry.container.id}`}
                type="button"
                data-active={idx === activeIdx ? 'true' : 'false'}
                onMouseEnter={() => setActiveIdx(idx)}
                onClick={(e) => activateSshItem(idx, e.metaKey || e.ctrlKey || e.shiftKey)}
                className="skin-list-item flex h-[32px] w-full cursor-pointer items-center justify-between gap-2 rounded-skin-sm px-2.5 text-left text-[12px] text-secondary"
              >
                <div className="flex min-w-0 items-center gap-2">
                  <SkinIcon
                    name={entry.kind === 'ssh' ? 'remote-server' : 'docker-container'}
                    size={14}
                    packId={packId}
                    className="shrink-0 text-accent-alt"
                  />
                  <span className="truncate font-medium text-primary">
                    {entry.kind === 'ssh' ? entry.host.name : entry.container.name}
                  </span>
                  <span className="truncate font-mono text-[11px] text-muted">
                    {entry.kind === 'ssh'
                      ? resolveHostDisplayTarget(entry.host)
                      : entry.container.image}
                  </span>
                  {entry.kind === 'ssh' && entry.host.envTag ? (
                    <span
                      className={
                        entry.host.envTag === 'prod'
                          ? 'rounded-[4px] bg-status-deleted/15 px-1 text-[10px] font-semibold text-status-deleted'
                          : 'rounded-[4px] bg-hover px-1 text-[10px] text-muted'
                      }
                    >
                      {entry.host.envTag.toUpperCase()}
                    </span>
                  ) : null}
                </div>
                {entry.kind === 'ssh' && idx === activeIdx ? (
                  <span className="inline-flex shrink-0 items-center gap-1.5 text-[10px] text-muted">
                    <span className="inline-flex items-center gap-1">
                      <Keycap keys={['Enter']} />
                      <span>SSH</span>
                    </span>
                    <span className="inline-flex items-center gap-1">
                      <Keycap keys={getShortcutKeycaps('terminal.draftSend')} />
                      <span>SFTP</span>
                    </span>
                  </span>
                ) : null}
              </button>
            ))
          )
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
          !activeFilePath ? (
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
                  ? t('quickOpen.gotoLineRow', { line: targetLineNum, path: activeFilePath })
                  : t('quickOpen.gotoLineHint', { path: activeFilePath })}
              </span>
              {targetLineNum ? <Keycap keys={['Enter']} /> : null}
            </button>
          )
        ) : isSymbolMode ? (
          !activeFilePath ? (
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
          <div className="px-4 py-6 text-center text-[12px] text-muted">{t('quickOpen.empty')}</div>
        ) : (
          matches.map((match, idx) => (
            <button
              key={match.relPath}
              type="button"
              data-active={idx === activeIdx ? 'true' : 'false'}
              onMouseEnter={() => setActiveIdx(idx)}
              onClick={(e) => (e.metaKey || e.ctrlKey ? blindInject(match) : openMatch(match))}
              className="skin-list-item flex h-[32px] w-full cursor-pointer items-center justify-between gap-2 rounded-skin-sm px-2.5 text-left text-[12px] text-secondary"
            >
              <div className="flex min-w-0 items-center gap-2">
                <FileTypeIcon fileName={match.fileName} size={14} />
                <span className="truncate font-medium text-primary">{match.fileName}</span>
                {match.dirPath ? (
                  <span className="truncate font-mono text-[11px] text-muted">{match.dirPath}</span>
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
    </ModalShell>
  );
}
