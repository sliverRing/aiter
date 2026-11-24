import { type MouseEvent as ReactMouseEvent, useEffect, useMemo, useRef, useState } from 'react';

import type { DirEntryNode, GitFileStatus } from '@/core/contracts/generated';
import { formatAppError, useI18n } from '@/core/i18n';
import { clipboardWriteText, gitDiscardFile, normalizeIpcError } from '@/core/ipc';
import { SkinIcon } from '@/design-system/icons';
import { useResizeDrag, useVirtualRows } from '@/design-system/primitives';
import { usePeekStore } from '@/features/peek';
import { useTerminalStore } from '@/features/terminal';
import { useWorkspaceStore } from '@/features/workspace';
import { useSkinStore } from '@/skins';
import { GitChangesList } from './GitChangesList';
import { type ContextMenuAction, type ContextMenuState, TreeContextMenu } from './TreeContextMenu';
import { TreeRow } from './TreeRow';
import { computeDirGitStatusMap } from './gitTreeHelpers';
import { flattenTreeRows, useTreeStore } from './store';

export function FileSidebar() {
  const { t } = useI18n();
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const trackResize = useResizeDrag();
  const [menu, setMenu] = useState<ContextMenuState | null>(null);
  const [createInput, setCreateInput] = useState('');
  const packId = useSkinStore((s) => s.activeSkin.icons.packId);

  const projectRoot = useWorkspaceStore((s) => s.projectRoot) ?? '';
  const projectName = useWorkspaceStore((s) => s.projectConfig?.name ?? '');
  const configBranch = useWorkspaceStore((s) => s.projectConfig?.gitBranch ?? null);
  const sidebarWidth = useWorkspaceStore((s) => s.sidebarWidth);
  const sidebarCollapsed = useWorkspaceStore((s) => s.sidebarCollapsed);
  const setSidebarWidth = useWorkspaceStore((s) => s.setSidebarWidth);
  const requestConfirm = useWorkspaceStore((s) => s.requestConfirm);

  const activeView = useTreeStore((s) => s.activeView);
  const setActiveView = useTreeStore((s) => s.setActiveView);
  const childrenByDir = useTreeStore((s) => s.childrenByDir);
  const expandedDirs = useTreeStore((s) => s.expandedDirs);
  const showIgnored = useTreeStore((s) => s.showIgnored);
  const filterQuery = useTreeStore((s) => s.filterQuery);
  const selectedPath = useTreeStore((s) => s.selectedPath);
  const inlineAction = useTreeStore((s) => s.inlineAction);
  const isGitRepo = useTreeStore((s) => s.isGitRepo);
  const gitBranchState = useTreeStore((s) => s.gitBranch);
  const gitEntries = useTreeStore((s) => s.gitEntries);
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

  const injectPathToActivePane = useTerminalStore((s) => s.injectPathToActivePane);
  const showToast = useTerminalStore((s) => s.showToast);

  const flatRows = useMemo(
    () => flattenTreeRows(childrenByDir, expandedDirs, filterQuery),
    [childrenByDir, expandedDirs, filterQuery],
  );
  const dirGitStatus = useMemo(() => computeDirGitStatusMap(gitEntries), [gitEntries]);
  const changeCount = Object.keys(gitEntries).length;
  const gitBranch = gitBranchState ?? configBranch;
  const range = useVirtualRows(scrollRef, flatRows.length, 28);
  const visibleSlice = flatRows.slice(range.startIndex, range.endIndex);

  useEffect(() => {
    if (!projectRoot) return;
    const onFocus = () => void refreshGitStatus();
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [projectRoot, refreshGitStatus]);

  if (sidebarCollapsed) return null;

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
    void usePeekStore.getState().openFile(node.relPath, { mode: 'code' });
  };

  const confirmDiscardFile = (relPath: string, status?: GitFileStatus) => {
    const resolvedStatus = status ?? gitEntries[relPath] ?? 'modified';
    const isUntracked = resolvedStatus === 'untracked' || resolvedStatus === 'added';
    requestConfirm({
      title: t('peek.discardConfirmTitle'),
      body: isUntracked
        ? t('peek.discardUntrackedBody', { path: relPath })
        : t('peek.discardTrackedBody', { path: relPath }),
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
    const absPath = `${projectRoot}/${node.relPath}`;

    if (action === 'open-peek') {
      void usePeekStore.getState().openFile(node.relPath, { mode: 'code' });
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
      void clipboardWriteText(node.relPath).then(() =>
        showToast(t('toast.pathCopied', { path: node.relPath }), 'info'),
      );
    } else if (action === 'copy-abs') {
      void clipboardWriteText(absPath).then(() =>
        showToast(t('toast.pathCopied', { path: absPath }), 'info'),
      );
    } else if (action === 'send-terminal') {
      if (injectPathToActivePane(node.relPath, absPath)) {
        showToast(t('toast.pathInjected', { path: node.relPath }), 'info');
      }
    } else if (action === 'reveal') {
      void revealEntry(node.relPath).catch((err: unknown) =>
        showToast(formatAppError(normalizeIpcError(err), t), 'error'),
      );
    } else if (action === 'trash') {
      void trashEntry(node.relPath).then(
        () => showToast(t('toast.trashed', { name: node.name }), 'info'),
        (err: unknown) => showToast(formatAppError(normalizeIpcError(err), t), 'error'),
      );
    }
  };

  const startResize = (e: ReactMouseEvent<HTMLElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const startX = e.clientX;
    const initialW = sidebarWidth;
    let latestW = initialW;
    trackResize(
      'col-resize',
      (moveEvt) => {
        latestW = initialW + (moveEvt.clientX - startX);
        setSidebarWidth(latestW, false);
      },
      () => setSidebarWidth(latestW, true),
    );
  };

  const displayProjectName =
    projectName || projectRoot.split('/').filter(Boolean).pop() || t('sidebar.explorerTitle');

  return (
    <div style={{ width: `${sidebarWidth}px` }} className="relative flex h-full shrink-0">
      <aside className="panel-island flex h-full w-full flex-col overflow-hidden rounded-skin-md bg-sidebar select-none">
        <div className="flex h-pane-header shrink-0 items-center justify-between px-2.5">
          <div
            title={projectRoot || displayProjectName}
            className="flex min-w-0 items-center gap-1.5 pr-2 font-display text-[11.5px] font-semibold text-primary"
          >
            <SkinIcon
              name="project-folder"
              size={14}
              packId={packId}
              className="shrink-0 text-accent-alt"
            />
            <span className="truncate">{displayProjectName}</span>
          </div>
          <div className="flex shrink-0 items-center gap-1">
            <button
              type="button"
              aria-label={t('sidebar.newFileAria')}
              title={t('sidebar.newFileAria')}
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
              title={t('sidebar.newFolderAria')}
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
              aria-label={t('sidebar.toggleIgnoredAria')}
              title={t('sidebar.toggleIgnoredAria')}
              onClick={() => void toggleShowIgnored()}
              className={[
                'cursor-pointer rounded-[4px] p-1 hover:bg-hover',
                showIgnored ? 'text-accent-alt' : 'text-muted hover:text-primary',
              ].join(' ')}
            >
              <SkinIcon name="search" size={14} packId={packId} />
            </button>
            <button
              type="button"
              aria-label={t('sidebar.refreshAria')}
              title={t('sidebar.refreshAria')}
              onClick={() => {
                void refreshAllExpanded();
                void refreshGitStatus();
              }}
              className="cursor-pointer rounded-[4px] p-1 text-muted hover:bg-hover hover:text-primary"
            >
              <SkinIcon name="resume-session" size={14} packId={packId} />
            </button>
          </div>
        </div>

        {isGitRepo ? (
          <div className="grid shrink-0 grid-cols-2 gap-1 px-2 pb-1.5">
            <button
              type="button"
              onClick={() => setActiveView('tree')}
              className={[
                'flex h-[24px] cursor-pointer items-center justify-center gap-1.5 rounded-skin-sm px-2 text-[11px] font-medium transition-colors',
                activeView === 'tree'
                  ? 'bg-active text-primary'
                  : 'bg-terminal/45 text-muted hover:bg-hover hover:text-primary',
              ].join(' ')}
            >
              <SkinIcon name="tree-view" size={14} packId={packId} />
              <span className="truncate">{t('sidebar.explorerTitle')}</span>
            </button>
            <button
              type="button"
              onClick={() => setActiveView('changes')}
              className={[
                'flex h-[24px] cursor-pointer items-center justify-center gap-1.5 rounded-skin-sm px-2 text-[11px] font-medium transition-colors',
                activeView === 'changes'
                  ? 'bg-active text-primary'
                  : 'bg-terminal/45 text-muted hover:bg-hover hover:text-primary',
              ].join(' ')}
            >
              <SkinIcon name="git-changes" size={14} packId={packId} />
              <span className="truncate">{t('sidebar.changesTab')}</span>
              {changeCount > 0 ? (
                <span className="rounded-full bg-surface/90 px-1.5 text-[10px] font-mono text-accent-alt tabular-nums-strict">
                  {changeCount}
                </span>
              ) : null}
            </button>
          </div>
        ) : null}

        <div className="shrink-0 px-2 pb-1.5">
          <div className="flex h-[26px] items-center gap-1.5 rounded-skin-sm bg-terminal/70 px-2.5 transition-colors focus-within:bg-terminal">
            <SkinIcon name="search" size={14} packId={packId} className="shrink-0 text-muted" />
            <input
              type="text"
              value={filterQuery}
              onChange={(e) => setFilterQuery(e.target.value)}
              placeholder={t('sidebar.filterPlaceholder')}
              className="w-full min-w-0 bg-transparent text-[11px] text-primary placeholder:text-muted outline-none"
            />
          </div>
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
                if (e.key === 'Enter') {
                  void createEntry(
                    inlineAction.parentDir,
                    createInput,
                    inlineAction.entryKind,
                  ).catch((err: unknown) =>
                    showToast(formatAppError(normalizeIpcError(err), t), 'error'),
                  );
                } else if (e.key === 'Escape') {
                  startInlineAction(null);
                }
              }}
              onBlur={() => startInlineAction(null)}
              className="h-[24px] w-full rounded-[4px] border border-strong bg-app px-2 text-[11px] text-primary outline-none"
            />
          </div>
        ) : null}

        <div ref={scrollRef} className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden pb-1.5">
          {activeView === 'changes' && isGitRepo ? (
            <GitChangesList
              projectRoot={projectRoot}
              entries={gitEntries}
              pulseMap={recentPulseByPath}
              filterQuery={filterQuery}
              selectedPath={selectedPath}
              onSelectChange={(relPath) => {
                setSelectedPath(relPath);
                void usePeekStore.getState().openFile(relPath, { mode: 'diff' });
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

        {gitBranch ? (
          <div className="shrink-0 border-t border-subtle px-2 py-1.5">
            <button
              type="button"
              title={t('sidebar.copyBranchTitle', { branch: gitBranch })}
              aria-label={t('sidebar.copyBranchTitle', { branch: gitBranch })}
              onClick={() =>
                void clipboardWriteText(gitBranch).then(
                  () => showToast(t('toast.branchCopied', { branch: gitBranch }), 'info'),
                  () => showToast(t('toast.clipboardFailed'), 'error'),
                )
              }
              className="group flex h-[24px] w-full cursor-pointer items-center gap-1.5 rounded-skin-sm px-1.5 text-left text-[11px] text-secondary transition-colors hover:bg-hover hover:text-primary"
            >
              <SkinIcon
                name="git-changes"
                size={14}
                packId={packId}
                className="shrink-0 text-muted transition-colors group-hover:text-accent-alt"
              />
              <span className="min-w-0 flex-1 truncate font-mono text-[11px]">{gitBranch}</span>
            </button>
          </div>
        ) : null}
      </aside>

      {/* Right edge resize drag handle positioned inside the inter-panel gutter */}
      <hr
        aria-orientation="vertical"
        tabIndex={0}
        onMouseDown={startResize}
        className="-right-[8px] absolute top-0 z-10 m-0 flex h-full w-[8px] cursor-col-resize items-center justify-center border-0 bg-transparent after:h-10 after:w-[2px] after:rounded-full after:bg-accent-alt after:opacity-0 after:transition-opacity after:content-[''] hover:after:opacity-80"
      />

      <TreeContextMenu
        menu={menu}
        hasGitChange={Boolean(menu && gitEntries[menu.node.relPath])}
        onClose={() => setMenu(null)}
        onAction={handleContextAction}
      />
    </div>
  );
}
