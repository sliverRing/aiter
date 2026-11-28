import { type MouseEvent as ReactMouseEvent, useEffect, useMemo, useRef, useState } from 'react';

import type { DirEntryNode, GitFileStatus, SshEnvTag } from '@/core/contracts/generated';
import { resolveLocalDbEngine } from '@/core/fileRegistry';
import { formatAppError, useI18n } from '@/core/i18n';
import {
  clipboardWriteText,
  gitDiscardFile,
  normalizeIpcError,
  pickLocalDownloadPath,
  pickLocalUploadFiles,
  sftpDownload,
  sftpUpload,
} from '@/core/ipc';
import {
  isRemoteFsRoot,
  parseSftpVirtualRoot,
  resolveEffectivePathForRoot,
} from '@/core/sftpVirtualRoot';
import { useToastStore } from '@/core/toast';
import { SkinIcon } from '@/design-system/icons';
import { useResizeDrag, useVirtualRows } from '@/design-system/primitives';
import { DatabaseSidebarPane, useDatabaseStore } from '@/features/database';
import { useActiveWorkbenchTab, usePeekStore } from '@/features/peek';
import { SearchSidebarPane } from '@/features/search';
import { useTerminalStore } from '@/features/terminal';
import { useWorkspaceStore } from '@/features/workspace';
import { useSkinStore } from '@/skins';
import { GitBranchPopover } from './GitBranchPopover';
import { GitChangesList } from './GitChangesList';
import { SidebarViewTabs } from './SidebarViewTabs';
import { type ContextMenuAction, type ContextMenuState, TreeContextMenu } from './TreeContextMenu';
import { TreeRow } from './TreeRow';
import { computeDirGitStatusMap } from './gitTreeHelpers';
import { type SidebarViewMode, flattenTreeRows, useTreeStore } from './store';

const SIDEBAR_VIEW_ORDER: Record<SidebarViewMode, number> = {
  tree: 0,
  changes: 1,
  search: 2,
  database: 3,
};

export interface FileSidebarProps {
  embeddedSftpOnly?: boolean | undefined;
  sftpEnvTag?: SshEnvTag | null | undefined;
  sftpHostName?: string | null | undefined;
}

export function FileSidebar({
  embeddedSftpOnly = false,
  sftpEnvTag = null,
  sftpHostName = null,
}: FileSidebarProps = {}) {
  const { t } = useI18n();
  const [scrollEl, setScrollEl] = useState<HTMLDivElement | null>(null);
  const trackResize = useResizeDrag();
  const [menu, setMenu] = useState<ContextMenuState | null>(null);
  const [createInput, setCreateInput] = useState('');
  const [branchPopoverOpen, setBranchPopoverOpen] = useState(false);
  const branchBtnRef = useRef<HTMLButtonElement | null>(null);
  const activeSkinId = useSkinStore((s) => s.activeSkin.meta.id);
  const packId = useSkinStore((s) => s.activeSkin.icons.packId);

  const workspaceKind = useWorkspaceStore((s) => s.workspaceKind);
  const workspaceProjectRoot = useWorkspaceStore((s) => s.projectRoot) ?? '';
  const treeProjectRoot = useTreeStore((s) => s.projectRoot) ?? '';
  const projectRoot = embeddedSftpOnly ? treeProjectRoot : workspaceProjectRoot;
  const projectName = useWorkspaceStore((s) => s.projectConfig?.name ?? '');
  const remoteHostName = useWorkspaceStore((s) => s.remoteHostName);
  const remoteEnvTag = useWorkspaceStore((s) => s.remoteEnvTag);
  const followTerminalCwd = useWorkspaceStore((s) => s.followTerminalCwd);
  const toggleFollowTerminalCwd = useWorkspaceStore((s) => s.toggleFollowTerminalCwd);
  const configBranch = useWorkspaceStore((s) => s.projectConfig?.gitBranch ?? null);
  const isRemoteSftp = embeddedSftpOnly || isRemoteFsRoot(workspaceKind, projectRoot);
  const sftpHostId = parseSftpVirtualRoot(projectRoot)?.hostId ?? null;
  const resolvedSftpEnvTag = embeddedSftpOnly ? sftpEnvTag : remoteEnvTag;
  const resolvedSftpHostLabel = embeddedSftpOnly ? sftpHostName : remoteHostName;
  const sidebarWidth = useWorkspaceStore((s) => s.sidebarWidth);
  const sidebarCollapsed = useWorkspaceStore((s) => s.sidebarCollapsed);
  const sidebarResizing = useWorkspaceStore((s) => s.sidebarResizing);
  const setSidebarWidth = useWorkspaceStore((s) => s.setSidebarWidth);
  const setSidebarResizing = useWorkspaceStore((s) => s.setSidebarResizing);
  const requestConfirm = useWorkspaceStore((s) => s.requestConfirm);

  const activeView = useTreeStore((s) => s.activeView);
  const setActiveView = useTreeStore((s) => s.setActiveView);
  const prevViewRef = useRef<SidebarViewMode>(activeView);
  const viewMotionClass =
    prevViewRef.current === activeView
      ? 'panel-content-enter'
      : SIDEBAR_VIEW_ORDER[activeView] > SIDEBAR_VIEW_ORDER[prevViewRef.current]
        ? 'stage-slide-right'
        : 'stage-slide-left';
  useEffect(() => {
    prevViewRef.current = activeView;
  }, [activeView]);
  const childrenByDir = useTreeStore((s) => s.childrenByDir);
  const expandedDirs = useTreeStore((s) => s.expandedDirs);
  const showIgnored = useTreeStore((s) => s.showIgnored);
  const filterQuery = useTreeStore((s) => s.filterQuery);
  const selectedPath = useTreeStore((s) => s.selectedPath);
  const inlineAction = useTreeStore((s) => s.inlineAction);
  const isGitRepo = useTreeStore((s) => s.isGitRepo);
  const gitBranchState = useTreeStore((s) => s.gitBranch);
  const gitEntries = useTreeStore((s) => s.gitEntries);
  const gitStagedEntries = useTreeStore((s) => s.gitStagedEntries);
  const gitUnstagedEntries = useTreeStore((s) => s.gitUnstagedEntries);
  const gitAhead = useTreeStore((s) => s.gitAhead);
  const gitBehind = useTreeStore((s) => s.gitBehind);
  const gitUpstream = useTreeStore((s) => s.gitUpstream);
  const recentPulseByPath = useTreeStore((s) => s.recentPulseByPath);
  const toggleDir = useTreeStore((s) => s.toggleDir);
  const toggleShowIgnored = useTreeStore((s) => s.toggleShowIgnored);
  const setFilterQuery = useTreeStore((s) => s.setFilterQuery);
  const setSelectedPath = useTreeStore((s) => s.setSelectedPath);
  const startInlineAction = useTreeStore((s) => s.startInlineAction);
  const refreshAllExpanded = useTreeStore((s) => s.refreshAllExpanded);
  const refreshGitStatus = useTreeStore((s) => s.refreshGitStatus);
  const createEntry = useTreeStore((s) => s.createEntry);
  const renameEntry = useTreeStore((s) => s.renameEntry);
  const trashEntry = useTreeStore((s) => s.trashEntry);
  const revealEntry = useTreeStore((s) => s.revealEntry);
  const revealPathInTree = useTreeStore((s) => s.revealPathInTree);

  const activeWorkbenchTab = useActiveWorkbenchTab();
  const activeTabSyncKey = activeWorkbenchTab
    ? `${activeWorkbenchTab.id}:${activeWorkbenchTab.kind}:${activeWorkbenchTab.relPath}`
    : '';
  const pendingScrollPathRef = useRef<string | null>(null);

  const injectPathToActivePane = useTerminalStore((s) => s.injectPathToActivePane);
  const cdActivePaneToDir = useTerminalStore((s) => s.cdActivePaneToDir);
  const showToast = useToastStore((s) => s.showToast);

  const flatRows = useMemo(
    () => flattenTreeRows(childrenByDir, expandedDirs, filterQuery),
    [childrenByDir, expandedDirs, filterQuery],
  );
  const dirGitStatus = useMemo(() => computeDirGitStatusMap(gitEntries), [gitEntries]);
  const changeCount = Object.keys(gitEntries).length;
  const gitBranch = gitBranchState ?? configBranch;
  const range = useVirtualRows(
    scrollEl,
    flatRows.length,
    28,
    `${activeSkinId}:${activeView}:${sidebarCollapsed ? '0' : '1'}`,
  );
  const visibleSlice = flatRows.slice(range.startIndex, range.endIndex);

  useEffect(() => {
    if (!projectRoot || isRemoteSftp) return;
    if (activeView === 'changes') {
      void refreshGitStatus();
    }
  }, [activeView, isRemoteSftp, projectRoot, refreshGitStatus]);

  useEffect(() => {
    if (!projectRoot) return;
    const onFocus = () => void refreshGitStatus();
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [projectRoot, refreshGitStatus]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: sync tree selection & sidebar view only when active workbench tab changes
  useEffect(() => {
    if (!activeWorkbenchTab || !projectRoot) return;
    const curView = useTreeStore.getState().activeView;
    if (activeWorkbenchTab.kind.startsWith('db-')) {
      if (curView !== 'database' && curView !== 'search') {
        setActiveView('database');
      }
      return;
    }
    const targetRelPath = activeWorkbenchTab.relPath;
    if (!targetRelPath) return;
    pendingScrollPathRef.current = targetRelPath;
    void revealPathInTree(targetRelPath);
    if (curView === 'database') {
      setActiveView('tree');
    } else if (curView === 'changes' && !useTreeStore.getState().gitEntries[targetRelPath]) {
      setActiveView('tree');
    }
  }, [activeTabSyncKey, projectRoot, revealPathInTree, setActiveView]);

  useEffect(() => {
    const target = pendingScrollPathRef.current;
    if (!target || !scrollEl) return;
    if (activeView === 'tree') {
      const idx = flatRows.findIndex((r) => r.node.relPath === target);
      if (idx < 0) return;
      pendingScrollPathRef.current = null;
      const rowTop = idx * 28;
      const rowBottom = rowTop + 28;
      if (
        scrollEl.clientHeight > 0 &&
        (rowTop < scrollEl.scrollTop || rowBottom > scrollEl.scrollTop + scrollEl.clientHeight) &&
        typeof scrollEl.scrollTo === 'function'
      ) {
        scrollEl.scrollTo({
          top: Math.max(0, rowTop - scrollEl.clientHeight / 2 + 14),
          behavior: 'smooth',
        });
      }
    } else if (activeView === 'changes') {
      const el = scrollEl.querySelector<HTMLElement>('[data-selected="true"]');
      if (el) {
        pendingScrollPathRef.current = null;
        if (typeof el.scrollIntoView === 'function') {
          el.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
        }
      }
    }
  }, [flatRows, scrollEl, activeView]);

  const selectedDir = (() => {
    if (!selectedPath) return '';
    const parent = selectedPath.includes('/')
      ? selectedPath.slice(0, selectedPath.lastIndexOf('/'))
      : '';
    return expandedDirs[selectedPath] !== undefined ? selectedPath : parent;
  })();

  const handleSelectRow = (node: DirEntryNode) => {
    setSelectedPath(node.relPath);
    if (node.isDir) {
      void toggleDir(node.relPath);
      return;
    }
    const localDbEngine = !isRemoteSftp ? resolveLocalDbEngine(node.name) : null;
    if (localDbEngine) {
      const absPath = `${projectRoot}/${node.relPath}`;
      const engine = localDbEngine;
      const dbStore = useDatabaseStore.getState();
      const existing = dbStore.connections.find((c) => c.filePath === absPath);
      void (async () => {
        try {
          const conn =
            existing ??
            (await dbStore.saveConnection({
              config: {
                id: '',
                name: node.name,
                engine,
                envTag: 'dev',
                host: null,
                port: null,
                database: null,
                username: null,
                filePath: absPath,
                sslMode: 'disable',
                caCertPath: null,
                sshHostId: null,
                secretRefId: null,
                tlsSecretRefId: null,
                readOnly: false,
                mcpReadonlyAllowed: false,
                pinnedProjectRoots: [projectRoot],
                workbenchVisible: false,
                redisDb: null,
                extraParams: {},
              },
              password: null,
              clearPassword: false,
              tlsPassphrase: null,
              clearTlsPassphrase: false,
              discoveredSourceId: null,
            }));
          const tree = await dbStore.connectAndInspect(conn.id);
          const firstTbl = tree?.schemas[0]?.tables[0];
          usePeekStore.getState().openDbTab(
            firstTbl
              ? {
                  kind: 'db-table',
                  title: firstTbl.name,
                  connectionId: conn.id,
                  schemaName: firstTbl.schema,
                  tableName: firstTbl.name,
                  envTag: conn.envTag,
                }
              : {
                  kind: 'db-console',
                  title: `SQL · ${conn.name}`,
                  connectionId: conn.id,
                  envTag: conn.envTag,
                },
          );
        } catch (err: unknown) {
          showToast(formatAppError(normalizeIpcError(err), t), 'error');
        }
      })();
      return;
    }
    void usePeekStore.getState().openFile(node.relPath, {
      mode: 'code',
      projectRoot: projectRoot || undefined,
      sftpEnvTag: isRemoteSftp ? resolvedSftpEnvTag : undefined,
      sftpHostLabel: isRemoteSftp ? resolvedSftpHostLabel : undefined,
    });
  };

  const handleUploadFiles = async () => {
    const paths = await pickLocalUploadFiles(t('sftp.uploadBtn'));
    if (paths.length === 0) return;
    for (const localPath of paths) {
      try {
        const res = await sftpUpload(localPath, selectedDir, sftpHostId);
        showToast(t('sftp.uploadSuccessToast', { path: res.remotePath }), 'info');
      } catch (err: unknown) {
        showToast(formatAppError(normalizeIpcError(err), t), 'error');
      }
    }
    await refreshAllExpanded();
  };

  const confirmDiscardFile = (relPath: string, status?: GitFileStatus) => {
    const resolvedStatus = status ?? gitEntries[relPath] ?? 'modified';
    const isUntracked = resolvedStatus === 'untracked' || resolvedStatus === 'added';
    requestConfirm({
      title: t('peek.discardConfirmTitle'),
      body: isUntracked
        ? t('peek.discardUntrackedBody', { path: relPath })
        : t('peek.discardTrackedBody', { path: relPath }),
      confirmLabel: t('confirm.discardAction'),
      onConfirm: () => {
        void gitDiscardFile(projectRoot, relPath).then(
          () => {
            showToast(t('peek.discardSuccess', { path: relPath }), 'info');
            void refreshGitStatus();
            void refreshAllExpanded();
            void usePeekStore.getState().handleFileDiscarded(relPath);
          },
          (err: unknown) => showToast(formatAppError(normalizeIpcError(err), t), 'error'),
        );
      },
    });
  };

  const handleContextAction = (action: ContextMenuAction, node: DirEntryNode) => {
    const parent = node.isDir
      ? node.relPath
      : node.relPath.includes('/')
        ? node.relPath.slice(0, node.relPath.lastIndexOf('/'))
        : '';
    const absPath = resolveEffectivePathForRoot(projectRoot, node.relPath);
    const displayRel = isRemoteSftp ? absPath : node.relPath;

    if (action === 'open-peek') {
      void usePeekStore.getState().openFile(node.relPath, {
        mode: 'code',
        projectRoot: projectRoot || undefined,
        sftpEnvTag: isRemoteSftp ? resolvedSftpEnvTag : undefined,
        sftpHostLabel: isRemoteSftp ? resolvedSftpHostLabel : undefined,
      });
    } else if (action === 'view-diff') {
      void usePeekStore.getState().openFile(node.relPath, { mode: 'diff' });
    } else if (action === 'discard') {
      confirmDiscardFile(node.relPath);
    } else if (action === 'new-file') {
      setCreateInput('');
      startInlineAction({ kind: 'create', entryKind: 'file', parentDir: parent });
    } else if (action === 'new-folder') {
      setCreateInput('');
      startInlineAction({ kind: 'create', entryKind: 'dir', parentDir: parent });
    } else if (action === 'rename') {
      startInlineAction({ kind: 'rename', node, parentDir: parent });
    } else if (action === 'copy-rel') {
      void clipboardWriteText(displayRel).then(() =>
        showToast(t('toast.pathCopied', { path: displayRel }), 'info'),
      );
    } else if (action === 'copy-abs') {
      void clipboardWriteText(absPath).then(() =>
        showToast(t('toast.pathCopied', { path: absPath }), 'info'),
      );
    } else if (action === 'cd-terminal') {
      if (!cdActivePaneToDir(absPath)) {
        showToast(t('draft.noRunningPane'), 'error');
      }
    } else if (action === 'send-terminal') {
      if (injectPathToActivePane(displayRel, absPath)) {
        showToast(t('toast.pathInjected', { path: displayRel }), 'info');
      }
    } else if (action === 'sftp-download') {
      void pickLocalDownloadPath(node.name, t('sftp.downloadAction')).then((dest) => {
        if (!dest) return;
        void sftpDownload(node.relPath, dest, sftpHostId).then(
          (res) => showToast(t('sftp.downloadSuccessToast', { path: res.localPath }), 'info'),
          (err: unknown) => showToast(formatAppError(normalizeIpcError(err), t), 'error'),
        );
      });
    } else if (action === 'reveal') {
      void revealEntry(node.relPath).catch((err: unknown) =>
        showToast(formatAppError(normalizeIpcError(err), t), 'error'),
      );
    } else if (action === 'trash') {
      if (isRemoteSftp) {
        requestConfirm({
          title: t('sftp.deleteConfirmTitle'),
          body: t('sftp.deleteConfirmBody'),
          requireConfirmText: node.relPath,
          confirmLabel: t('sidebar.menu.trash'),
          onConfirm: () => {
            void trashEntry(node.relPath).then(
              () => showToast(t('toast.trashed', { name: node.name }), 'info'),
              (err: unknown) => showToast(formatAppError(normalizeIpcError(err), t), 'error'),
            );
          },
        });
        return;
      }
      requestConfirm({
        title: node.isDir ? t('sidebar.trashDirConfirmTitle') : t('sidebar.trashFileConfirmTitle'),
        body: node.isDir
          ? t('sidebar.trashDirConfirmBody', { name: node.name })
          : t('sidebar.trashFileConfirmBody', { name: node.name }),
        confirmLabel: t('sidebar.menu.trash'),
        onConfirm: () => {
          void trashEntry(node.relPath).then(
            () => showToast(t('toast.trashed', { name: node.name }), 'info'),
            (err: unknown) => showToast(formatAppError(normalizeIpcError(err), t), 'error'),
          );
        },
      });
    }
  };

  const startResize = (e: ReactMouseEvent<HTMLElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const startX = e.clientX;
    const initialW = sidebarWidth;
    let latestW = initialW;
    setSidebarResizing(true);
    trackResize(
      'col-resize',
      (moveEvt) => {
        latestW = initialW + (moveEvt.clientX - startX);
        setSidebarWidth(latestW, false);
      },
      () => {
        setSidebarResizing(false);
        setSidebarWidth(latestW, true);
      },
    );
  };

  const isDbWorkbench = workspaceKind === 'database-workbench';
  const displayProjectName = isRemoteSftp
    ? `${remoteHostName || 'SFTP'} · ${projectRoot}`
    : isDbWorkbench
      ? t('db.workbenchTitle')
      : projectName || projectRoot.split('/').filter(Boolean).pop() || t('sidebar.explorerTitle');

  if (embeddedSftpOnly) {
    return (
      <div className="flex h-full w-full flex-col overflow-hidden select-none">
        <div className="flex shrink-0 items-center gap-1 px-2 pt-1.5 pb-1">
          <div className="skin-input flex h-[25px] min-w-0 flex-1 items-center gap-1.5 px-2">
            <SkinIcon name="search" size={14} packId={packId} className="shrink-0 text-muted" />
            <input
              type="text"
              value={filterQuery}
              onChange={(e) => setFilterQuery(e.target.value)}
              placeholder={t('sidebar.filterPlaceholder')}
              className="w-full min-w-0 bg-transparent text-[11px] text-primary placeholder:text-muted outline-none"
            />
          </div>
          <button
            type="button"
            aria-label={t('sidebar.newFileAria')}
            data-tooltip={t('sidebar.newFileAria')}
            onClick={() => {
              setCreateInput('');
              startInlineAction({ kind: 'create', entryKind: 'file', parentDir: selectedDir });
            }}
            className="cursor-pointer rounded-[4px] p-1 text-muted hover:bg-hover hover:text-primary"
          >
            <SkinIcon name="file-new" size={14} packId={packId} />
          </button>
          <button
            type="button"
            aria-label={t('sidebar.newFolderAria')}
            data-tooltip={t('sidebar.newFolderAria')}
            onClick={() => {
              setCreateInput('');
              startInlineAction({ kind: 'create', entryKind: 'dir', parentDir: selectedDir });
            }}
            className="cursor-pointer rounded-[4px] p-1 text-muted hover:bg-hover hover:text-primary"
          >
            <SkinIcon name="folder-new" size={14} packId={packId} />
          </button>
          <button
            type="button"
            aria-label={t('sidebar.refreshAria')}
            data-tooltip={t('sidebar.refreshAria')}
            onClick={() => void refreshAllExpanded()}
            className="cursor-pointer rounded-[4px] p-1 text-muted hover:bg-hover hover:text-primary"
          >
            <SkinIcon name="resume-session" size={14} packId={packId} />
          </button>
        </div>

        {inlineAction?.kind === 'create' ? (
          <div className="shrink-0 px-2 pb-1.5">
            <input
              type="text"
              // biome-ignore lint/a11y/noAutofocus: inline creator focuses immediately on toolbar click
              autoFocus
              value={createInput}
              placeholder={
                inlineAction.entryKind === 'file'
                  ? t('sidebar.createFilePlaceholder')
                  : t('sidebar.createFolderPlaceholder')
              }
              onChange={(e) => setCreateInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                if (e.key === 'Enter') {
                  e.preventDefault();
                  if (!createInput.trim()) {
                    startInlineAction(null);
                    return;
                  }
                  void createEntry(
                    inlineAction.parentDir,
                    createInput,
                    inlineAction.entryKind,
                  ).catch((err: unknown) =>
                    showToast(formatAppError(normalizeIpcError(err), t), 'error'),
                  );
                } else if (e.key === 'Escape') {
                  e.preventDefault();
                  startInlineAction(null);
                }
              }}
              onBlur={() => startInlineAction(null)}
              className="skin-input h-[24px] w-full border-strong px-2 text-[11px] text-primary outline-none"
            />
          </div>
        ) : null}

        <div ref={setScrollEl} className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden pb-1.5">
          {flatRows.length === 0 ? (
            <div className="px-3 py-6 text-center text-[11px] text-muted">
              {filterQuery.trim()
                ? t('sidebar.emptyFilter', { query: filterQuery.trim() })
                : t('sidebar.emptyDir')}
            </div>
          ) : (
            <div style={{ height: `${range.totalHeight}px` }} className="relative w-full">
              <div style={{ transform: `translateY(${range.offsetTop}px)` }}>
                {visibleSlice.map((row) => (
                  <TreeRow
                    key={row.node.relPath}
                    row={row}
                    projectRoot={projectRoot}
                    selected={selectedPath === row.node.relPath}
                    isRenaming={
                      inlineAction?.kind === 'rename' &&
                      inlineAction.node.relPath === row.node.relPath
                    }
                    pulsing={(recentPulseByPath[row.node.relPath] ?? 0) > Date.now()}
                    onSelect={handleSelectRow}
                    onContextMenu={(e, node) => {
                      e.preventDefault();
                      setSelectedPath(node.relPath);
                      setMenu({ x: e.clientX, y: e.clientY, node });
                    }}
                    onSubmitRename={(newName) => {
                      if (inlineAction?.kind === 'rename') {
                        void renameEntry(
                          inlineAction.node.relPath,
                          inlineAction.parentDir,
                          newName,
                        ).catch((err: unknown) =>
                          showToast(formatAppError(normalizeIpcError(err), t), 'error'),
                        );
                      }
                    }}
                    onCancelRename={() => startInlineAction(null)}
                  />
                ))}
              </div>
            </div>
          )}
        </div>

        <TreeContextMenu
          menu={menu}
          hasGitChange={false}
          isRemoteSftp
          onClose={() => setMenu(null)}
          onAction={handleContextAction}
        />
      </div>
    );
  }

  return (
    <div
      data-collapsed={sidebarCollapsed ? 'true' : 'false'}
      data-resizing={sidebarResizing ? 'true' : 'false'}
      aria-hidden={sidebarCollapsed}
      style={{ width: sidebarCollapsed ? '0px' : `${sidebarWidth}px` }}
      className="sidebar-shell relative flex h-full shrink-0"
    >
      <div className="h-full w-full overflow-hidden">
        <aside
          data-focus-scope="sidebar"
          style={{ minWidth: `${sidebarWidth}px` }}
          className="panel-island flex h-full w-full flex-col overflow-hidden rounded-skin-md bg-sidebar select-none"
        >
          <div className="flex h-pane-header shrink-0 items-center justify-between px-2.5">
            <div
              data-tooltip={projectRoot || displayProjectName}
              className="flex min-w-0 items-center gap-1.5 pr-2 font-display text-[11.5px] font-semibold text-primary"
            >
              <SkinIcon
                name={
                  isRemoteSftp ? 'remote-server' : isDbWorkbench ? 'database' : 'project-folder'
                }
                size={14}
                packId={packId}
                className="shrink-0 text-accent-alt"
              />
              <span className="truncate">{displayProjectName}</span>
              {isRemoteSftp && remoteEnvTag ? (
                <span
                  className={[
                    'shrink-0 rounded-[4px] px-1 py-0.5 font-mono text-[9px] font-semibold',
                    remoteEnvTag === 'prod'
                      ? 'bg-status-deleted/15 text-status-deleted'
                      : 'bg-status-modified/15 text-status-modified',
                  ].join(' ')}
                >
                  {remoteEnvTag.toUpperCase()}
                </span>
              ) : null}
            </div>
            <div className="flex shrink-0 items-center gap-1">
              {isRemoteSftp ? (
                <>
                  <button
                    type="button"
                    aria-label={t('sftp.followCwdLabel')}
                    data-tooltip={t('sftp.followCwdLabel')}
                    onClick={toggleFollowTerminalCwd}
                    className={[
                      'cursor-pointer rounded-[4px] p-1 hover:bg-hover',
                      followTerminalCwd
                        ? 'bg-active text-accent-alt'
                        : 'text-muted hover:text-primary',
                    ].join(' ')}
                  >
                    <SkinIcon name="pin" size={14} packId={packId} />
                  </button>
                  <button
                    type="button"
                    aria-label={t('sftp.uploadBtn')}
                    data-tooltip={t('sftp.uploadBtn')}
                    onClick={() => void handleUploadFiles()}
                    className="cursor-pointer rounded-[4px] p-1 text-muted hover:bg-hover hover:text-primary"
                  >
                    <SkinIcon name="plus" size={14} packId={packId} />
                  </button>
                </>
              ) : null}
              {projectRoot ? (
                <>
                  <button
                    type="button"
                    aria-label={t('sidebar.newFileAria')}
                    data-tooltip={t('sidebar.newFileAria')}
                    onClick={() => {
                      setCreateInput('');
                      startInlineAction({
                        kind: 'create',
                        entryKind: 'file',
                        parentDir: selectedDir,
                      });
                    }}
                    className="cursor-pointer rounded-[4px] p-1 text-muted hover:bg-hover hover:text-primary"
                  >
                    <SkinIcon name="file-new" size={14} packId={packId} />
                  </button>
                  <button
                    type="button"
                    aria-label={t('sidebar.newFolderAria')}
                    data-tooltip={t('sidebar.newFolderAria')}
                    onClick={() => {
                      setCreateInput('');
                      startInlineAction({
                        kind: 'create',
                        entryKind: 'dir',
                        parentDir: selectedDir,
                      });
                    }}
                    className="cursor-pointer rounded-[4px] p-1 text-muted hover:bg-hover hover:text-primary"
                  >
                    <SkinIcon name="folder-new" size={14} packId={packId} />
                  </button>
                  <button
                    type="button"
                    aria-label={t('sidebar.toggleIgnoredAria')}
                    data-tooltip={
                      showIgnored
                        ? t('sidebar.hideIgnoredTooltip')
                        : t('sidebar.showIgnoredTooltip')
                    }
                    onClick={() => void toggleShowIgnored()}
                    className={[
                      'cursor-pointer rounded-[4px] p-1 hover:bg-hover',
                      !showIgnored
                        ? 'bg-active text-accent-alt'
                        : 'text-secondary hover:text-primary',
                    ].join(' ')}
                  >
                    <SkinIcon name={showIgnored ? 'eye' : 'eye-off'} size={14} packId={packId} />
                  </button>
                  <button
                    type="button"
                    aria-label={t('sidebar.refreshAria')}
                    data-tooltip={t('sidebar.refreshAria')}
                    onClick={() => {
                      void refreshAllExpanded();
                      void refreshGitStatus();
                    }}
                    className="cursor-pointer rounded-[4px] p-1 text-muted hover:bg-hover hover:text-primary"
                  >
                    <SkinIcon name="resume-session" size={14} packId={packId} />
                  </button>
                </>
              ) : null}
            </div>
          </div>

          {projectRoot ? (
            <SidebarViewTabs
              activeView={isRemoteSftp && activeView === 'database' ? 'tree' : activeView}
              isGitRepo={isGitRepo}
              showDatabase={!isRemoteSftp}
              changeCount={changeCount}
              packId={packId}
              t={t}
              onChangeView={setActiveView}
            />
          ) : null}

          {projectRoot ? (
            <div
              className={[
                'accordion-grid shrink-0',
                activeView === 'search' || activeView === 'database' ? 'pointer-events-none' : '',
              ].join(' ')}
              data-open={activeView !== 'search' && activeView !== 'database' ? 'true' : 'false'}
              aria-hidden={activeView === 'search' || activeView === 'database'}
            >
              <div>
                <div className="px-2 pb-1.5">
                  <div className="skin-input flex h-[26px] items-center gap-1.5 px-2.5">
                    <SkinIcon
                      name="search"
                      size={14}
                      packId={packId}
                      className="shrink-0 text-muted"
                    />
                    <input
                      type="text"
                      tabIndex={activeView === 'search' || activeView === 'database' ? -1 : 0}
                      value={filterQuery}
                      onChange={(e) => setFilterQuery(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                        if (e.key === 'Escape') {
                          e.preventDefault();
                          e.stopPropagation();
                          if (filterQuery) setFilterQuery('');
                          e.currentTarget.blur();
                        }
                      }}
                      placeholder={t('sidebar.filterPlaceholder')}
                      className="w-full min-w-0 bg-transparent text-[11px] text-primary placeholder:text-muted outline-none"
                    />
                    {filterQuery ? (
                      <button
                        type="button"
                        aria-label={t('terminal.searchCloseAria')}
                        data-tooltip={t('terminal.searchCloseAria')}
                        onClick={() => setFilterQuery('')}
                        className="cursor-pointer rounded-[3px] p-0.5 text-muted transition-colors hover:bg-hover hover:text-primary"
                      >
                        <SkinIcon name="close" size={14} packId={packId} />
                      </button>
                    ) : null}
                  </div>
                </div>
              </div>
            </div>
          ) : null}

          {activeView !== 'search' &&
          activeView !== 'database' &&
          inlineAction?.kind === 'create' ? (
            <div className="panel-content-enter shrink-0 px-2 pb-1.5">
              <input
                type="text"
                // biome-ignore lint/a11y/noAutofocus: inline creator focuses immediately on toolbar click
                autoFocus
                value={createInput}
                placeholder={
                  inlineAction.entryKind === 'file'
                    ? t('sidebar.createFilePlaceholder')
                    : t('sidebar.createFolderPlaceholder')
                }
                onChange={(e) => setCreateInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    if (!createInput.trim()) {
                      startInlineAction(null);
                      return;
                    }
                    void createEntry(
                      inlineAction.parentDir,
                      createInput,
                      inlineAction.entryKind,
                    ).catch((err: unknown) =>
                      showToast(formatAppError(normalizeIpcError(err), t), 'error'),
                    );
                  } else if (e.key === 'Escape') {
                    e.preventDefault();
                    e.stopPropagation();
                    startInlineAction(null);
                  }
                }}
                onBlur={() => startInlineAction(null)}
                className="skin-input h-[24px] w-full border-strong px-2 text-[11px] text-primary outline-none"
              />
            </div>
          ) : null}

          {!projectRoot || (!isRemoteSftp && activeView === 'database') ? (
            <div key="database" className={`${viewMotionClass} min-h-0 flex-1 overflow-hidden`}>
              <DatabaseSidebarPane />
            </div>
          ) : activeView === 'search' ? (
            <div key="search" className={`${viewMotionClass} min-h-0 flex-1 overflow-hidden`}>
              <SearchSidebarPane onMutated={() => void refreshGitStatus()} />
            </div>
          ) : (
            <div
              ref={setScrollEl}
              className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden pb-1.5"
            >
              <div key={activeView} className={`${viewMotionClass} min-h-full`}>
                {activeView === 'changes' && isGitRepo ? (
                  <GitChangesList
                    projectRoot={projectRoot}
                    entries={gitEntries}
                    stagedEntries={gitStagedEntries}
                    unstagedEntries={gitUnstagedEntries}
                    ahead={gitAhead}
                    behind={gitBehind}
                    upstream={gitUpstream}
                    pulseMap={recentPulseByPath}
                    filterQuery={filterQuery}
                    selectedPath={selectedPath}
                    onSelectChange={(relPath, scope) => {
                      setSelectedPath(relPath);
                      void usePeekStore
                        .getState()
                        .openFile(relPath, { mode: 'diff', diffScope: scope });
                    }}
                    onOpenCode={(relPath) => {
                      setSelectedPath(relPath);
                      void usePeekStore.getState().openFile(relPath, { mode: 'code' });
                    }}
                    onSendToTerminal={(relPath) => {
                      const absPath = `${projectRoot}/${relPath}`;
                      if (injectPathToActivePane(relPath, absPath)) {
                        showToast(t('toast.pathInjected', { path: relPath }), 'info');
                      }
                    }}
                    onDiscard={(relPath, status) => confirmDiscardFile(relPath, status)}
                    onMutated={() => {
                      void refreshGitStatus();
                      void refreshAllExpanded();
                    }}
                  />
                ) : flatRows.length === 0 ? (
                  <div className="px-3 py-6 text-center text-[11px] text-muted">
                    {filterQuery.trim()
                      ? t('sidebar.emptyFilter', { query: filterQuery.trim() })
                      : t('sidebar.emptyDir')}
                  </div>
                ) : (
                  <div style={{ height: `${range.totalHeight}px` }} className="relative w-full">
                    <div style={{ transform: `translateY(${range.offsetTop}px)` }}>
                      {visibleSlice.map((row) => {
                        const gitSt = row.node.isDir
                          ? dirGitStatus[row.node.relPath]
                          : gitEntries[row.node.relPath];
                        const pulsing = (recentPulseByPath[row.node.relPath] ?? 0) > Date.now();
                        return (
                          <TreeRow
                            key={row.node.relPath}
                            row={row}
                            projectRoot={projectRoot}
                            selected={selectedPath === row.node.relPath}
                            isRenaming={
                              inlineAction?.kind === 'rename' &&
                              inlineAction.node.relPath === row.node.relPath
                            }
                            gitStatus={gitSt}
                            pulsing={pulsing}
                            onSelect={handleSelectRow}
                            onContextMenu={(e, node) => {
                              e.preventDefault();
                              setSelectedPath(node.relPath);
                              setMenu({ x: e.clientX, y: e.clientY, node });
                            }}
                            onSubmitRename={(newName) => {
                              if (inlineAction?.kind === 'rename') {
                                void renameEntry(
                                  inlineAction.node.relPath,
                                  inlineAction.parentDir,
                                  newName,
                                ).catch((err: unknown) =>
                                  showToast(formatAppError(normalizeIpcError(err), t), 'error'),
                                );
                              }
                            }}
                            onCancelRename={() => startInlineAction(null)}
                          />
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>
            </div>
          )}

          {gitBranch ? (
            <div className="relative shrink-0 border-t border-subtle px-2 py-1.5">
              {branchPopoverOpen && isGitRepo ? (
                <GitBranchPopover
                  projectRoot={projectRoot}
                  currentBranch={gitBranch}
                  anchorRef={branchBtnRef}
                  onClose={() => setBranchPopoverOpen(false)}
                  onBranchChanged={() => {
                    void refreshGitStatus();
                    void refreshAllExpanded();
                  }}
                />
              ) : null}
              <div className="flex h-[24px] items-center gap-1">
                <button
                  ref={branchBtnRef}
                  type="button"
                  data-tooltip={t('git.branchPopoverTitle')}
                  data-tooltip-side="top"
                  onClick={() => isGitRepo && setBranchPopoverOpen((v) => !v)}
                  className="group flex h-full min-w-0 flex-1 cursor-pointer items-center gap-1.5 rounded-skin-sm px-1.5 text-left text-[11px] text-secondary transition-colors hover:bg-hover hover:text-primary"
                >
                  <SkinIcon
                    name="git-changes"
                    size={14}
                    packId={packId}
                    className="shrink-0 text-muted transition-colors group-hover:text-accent-alt"
                  />
                  <span className="min-w-0 flex-1 truncate font-mono text-[11px]">{gitBranch}</span>
                  {gitAhead > 0 ? (
                    <span className="shrink-0 font-mono text-[10px] text-accent-alt tabular-nums-strict">
                      ↑{gitAhead}
                    </span>
                  ) : null}
                  {gitBehind > 0 ? (
                    <span className="shrink-0 font-mono text-[10px] text-status-modified tabular-nums-strict">
                      ↓{gitBehind}
                    </span>
                  ) : null}
                </button>
                <button
                  type="button"
                  aria-label={t('sidebar.copyBranchTitle', { branch: gitBranch })}
                  data-tooltip={t('sidebar.copyBranchTitle', { branch: gitBranch })}
                  data-tooltip-side="top"
                  onClick={() =>
                    void clipboardWriteText(gitBranch).then(
                      () => showToast(t('toast.branchCopied', { branch: gitBranch }), 'info'),
                      () => showToast(t('toast.clipboardFailed'), 'error'),
                    )
                  }
                  className="cursor-pointer rounded-[4px] p-1 text-muted hover:bg-hover hover:text-primary"
                >
                  <SkinIcon name="copy-path" size={14} packId={packId} />
                </button>
              </div>
            </div>
          ) : null}
        </aside>
      </div>

      {/* Right edge resize drag handle positioned inside the inter-panel gutter */}
      {!sidebarCollapsed ? (
        <hr
          aria-orientation="vertical"
          tabIndex={0}
          onMouseDown={startResize}
          className="-right-[8px] absolute top-0 z-10 m-0 flex h-full w-[8px] cursor-col-resize items-center justify-center border-0 bg-transparent after:h-10 after:w-[2px] after:rounded-full after:bg-accent-alt after:opacity-0 after:transition-opacity after:content-[''] hover:after:opacity-80"
        />
      ) : null}

      <TreeContextMenu
        menu={menu}
        hasGitChange={Boolean(menu && gitEntries[menu.node.relPath])}
        isRemoteSftp={isRemoteSftp}
        onClose={() => setMenu(null)}
        onAction={handleContextAction}
      />
    </div>
  );
}
