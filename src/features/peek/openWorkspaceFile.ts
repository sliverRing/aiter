import { useTerminalStore } from '@/features/terminal';
import { useWorkspaceStore } from '@/features/workspace';
import { type FileOpenOptions, findFileTab } from './openFileTab';
import { usePeekStore } from './store';
import { setActiveWorkbenchSurface } from './useActiveWorkbenchTab';
import { panesByFocus, useWorkbenchPanesStore } from './workbenchPanesStore';

/** Open from the workspace. A pane's own controls address that pane directly. */
export async function openWorkspaceFile(relPath: string, opts: FileOpenOptions = {}) {
  const ws = useWorkspaceStore.getState();
  const terminal = useTerminalStore.getState();
  const workbench = useWorkbenchPanesStore.getState();
  const peek = usePeekStore.getState();
  const root = opts.projectRoot ?? ws.projectRoot ?? peek.projectRoot;
  if (!root) return;
  const options = { ...opts, projectRoot: root };
  const view = terminal.tabs.find((tab) => tab.id === terminal.activeTabId);
  const canUseLayout =
    (ws.workspaceKind !== 'database-workbench' || ws.dbTerminalOpen) &&
    (ws.workspaceKind !== 'welcome' || ws.projectRoot !== null);
  const panes =
    view && canUseLayout
      ? panesByFocus(view, workbench.panes).filter((pane) => pane.tabs.some((tab) => !tab.dbMeta))
      : [];
  const revision = opts.revision?.hash ?? null;
  const existing = panes.find((pane) =>
    findFileTab(pane.tabs, pane.projectRoot, root, relPath, revision, undefined, opts.baseRef),
  );
  const inPeek = findFileTab(
    peek.tabs,
    peek.projectRoot,
    root,
    relPath,
    revision,
    undefined,
    opts.baseRef,
  );
  const target = existing ?? panes[0];
  if (!target) {
    setActiveWorkbenchSurface('peek');
    return peek.openFile(relPath, options);
  }
  if (!existing && inPeek) {
    const taken = peek.takeSingleTabForSplit(inPeek.id);
    if (taken) workbench.adoptFileTab(target.paneId, taken.tab);
  }
  if (peek.isOpen && peek.presentation !== 'pinned') {
    usePeekStore.setState({ isOpen: false });
  }
  terminal.focusPane(target.paneId);
  workbench.markPaneFocused(target.paneId);
  setActiveWorkbenchSurface('workbench');
  return workbench.openFileInPane(target.paneId, relPath, options);
}
