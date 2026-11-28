import { useEffect, useRef, useState } from 'react';

import { formatAppError, useI18n } from '@/core/i18n';
import {
  gitStatus,
  gitSync,
  normalizeIpcError,
  platformQuickTerminalToggle,
  windowOpenDbWorkbench,
  windowOpenScratch,
  windowOpenSshWorkbench,
} from '@/core/ipc';
import { getShortcutKeycaps } from '@/core/shortcuts/registry';
import { useToastStore } from '@/core/toast';
import { expandSnippetBody } from '@/core/utils';
import { type SemanticIconId, SkinIcon } from '@/design-system/icons';
import { Keycap, ModalShell, usePresence } from '@/design-system/primitives';
import { useDatabaseStore } from '@/features/database';
import { useHistoryStore } from '@/features/history';
import { usePeekStore } from '@/features/peek';
import { usePresetStore } from '@/features/presets';
import { useRemoteStore } from '@/features/remote';
import { useSearchStore } from '@/features/search';
import {
  captureCurrentShortcutContext,
  executeAction,
  requestCloseCurrentWorkspace,
} from '@/features/shell';
import { isNonFastForwardPushError, useTreeStore } from '@/features/sidebar';
import { useDraftStore, useTerminalStore } from '@/features/terminal';
import { useWorkspaceStore } from '@/features/workspace';
import { useSkinStore } from '@/skins';
import { buildPeerLinkPaletteItems } from './palettePeerItems';

interface PaletteItem {
  id: string;
  category: string;
  label: string;
  search: string;
  icon: SemanticIconId;
  keycaps?: string[] | undefined;
  run: () => void;
}

export function CommandPaletteModal() {
  const { t, toggleLocale } = useI18n();
  const activeSkin = useSkinStore((s) => s.activeSkin);
  const packId = activeSkin.icons.packId;
  const toggleGlass = useSkinStore((s) => s.toggleGlass);
  const toggleFx = useSkinStore((s) => s.toggleFx);
  const stepTerminalFontSize = useSkinStore((s) => s.stepTerminalFontSize);
  const resetTerminalFontSize = useSkinStore((s) => s.resetTerminalFontSize);

  const workspaceKind = useWorkspaceStore((s) => s.workspaceKind);
  const projectRoot = useWorkspaceStore((s) => s.projectRoot);
  const projectConfig = useWorkspaceStore((s) => s.projectConfig);
  const visible = useWorkspaceStore((s) => s.commandPaletteVisible);
  const setVisible = useWorkspaceStore((s) => s.setCommandPaletteVisible);
  const setQuickOpenVisible = useWorkspaceStore((s) => s.setQuickOpenVisible);
  const setSkinSwitcherOpen = useWorkspaceStore((s) => s.setSkinSwitcherOpen);
  const openSettings = useWorkspaceStore((s) => s.openSettings);
  const toggleSidebar = useWorkspaceStore((s) => s.toggleSidebar);
  const browseAndOpenProject = useWorkspaceStore((s) => s.browseAndOpenProject);
  const requestConfirm = useWorkspaceStore((s) => s.requestConfirm);

  const tabs = useTerminalStore((s) => s.tabs);
  const activeTabId = useTerminalStore((s) => s.activeTabId);
  const panes = useTerminalStore((s) => s.panes);
  const createTab = useTerminalStore((s) => s.createTab);
  const splitPane = useTerminalStore((s) => s.splitPane);
  const toggleZoomPane = useTerminalStore((s) => s.toggleZoomPane);
  const showToast = useToastStore((s) => s.showToast);
  const launchPanePreset = useTerminalStore((s) => s.launchPanePreset);
  const clearActivePane = useTerminalStore((s) => s.clearActivePane);
  const setPaneSearchOpen = useTerminalStore((s) => s.setPaneSearchOpen);
  const jumpNextAttention = useTerminalStore((s) => s.jumpNextAttention);

  const presets = usePresetStore((s) => s.presets);
  const detectMap = usePresetStore((s) => s.detectMap);
  const rescanPresets = usePresetStore((s) => s.rescanPresets);
  const snippets = useDraftStore((s) => s.snippets);
  const openDraft = useDraftStore((s) => s.openDraft);
  const hosts = useRemoteStore((s) => s.hosts);
  const dockerContainers = useRemoteStore((s) => s.dockerContainers);
  const loadHosts = useRemoteStore((s) => s.loadHosts);
  const loadDocker = useRemoteStore((s) => s.loadDocker);
  const setRemoteManagerOpen = useRemoteStore((s) => s.setManagerOpen);
  const openSftpWindow = useRemoteStore((s) => s.openSftpWindow);
  const openSshSession = useTerminalStore((s) => s.openSshSession);
  const openDockerSession = useTerminalStore((s) => s.openDockerSession);

  const [query, setQuery] = useState('');
  const [activeIdx, setActiveIdx] = useState(0);
  const listRef = useRef<HTMLDivElement | null>(null);
  const peekOpen = usePeekStore((s) => s.isOpen);
  const isGitRepo = useTreeStore((s) => s.isGitRepo);

  useEffect(() => {
    if (!visible) setQuery('');
    else {
      setActiveIdx(0);
      void loadHosts(workspaceKind === 'local-project' ? projectRoot : '*');
      void loadDocker();
    }
  }, [visible, loadHosts, loadDocker, projectRoot, workspaceKind]);

  useEffect(() => {
    if (!visible || activeIdx < 0) return;
    listRef.current
      ?.querySelector<HTMLElement>('[data-active="true"]')
      ?.scrollIntoView({ block: 'nearest' });
  }, [visible, activeIdx]);

  const hasProject = Boolean(projectRoot);
  const hasWorkspace =
    hasProject ||
    workspaceKind === 'scratch-home' ||
    workspaceKind === 'database-workbench' ||
    workspaceKind === 'ssh-workbench';
  const { mounted, phase } = usePresence(visible && hasWorkspace, 150);

  if (!mounted || !hasWorkspace) return null;

  const activeTab = tabs.find((tab) => tab.id === activeTabId) ?? null;
  const focusedPane = activeTab ? panes[activeTab.focusedPaneId] : undefined;
  const customPresets = projectConfig?.customPresets ?? [];
  const allPresets = [...presets, ...customPresets].filter((p) => p.enabled);

  const close = () => setVisible(false);
  const wrap = (fn: () => void) => () => {
    close();
    fn();
  };

  const items: PaletteItem[] = [
    {
      id: 'new-db-workbench',
      category: t('palette.catWorkspace'),
      label: t('palette.cmdNewDbWorkbench'),
      search: 'database workbench standalone sql tableplus datagrip',
      icon: 'database',
      run: wrap(() => {
        void windowOpenDbWorkbench();
      }),
    },
    {
      id: 'new-ssh-workbench',
      category: t('palette.catWorkspace'),
      label: t('welcome.openSshWorkbench'),
      search: 'ssh sftp workbench remote server bastion terminal window',
      icon: 'remote-server',
      run: wrap(() => {
        void windowOpenSshWorkbench();
      }),
    },
    ...buildPeerLinkPaletteItems(t, wrap),
    {
      id: 'draft-box',
      category: t('palette.catTerminal'),
      label: t('palette.cmdDraftBox'),
      search: 'draft box broadcast prompt snippet',
      icon: 'draft-box',
      keycaps: getShortcutKeycaps('terminal.draftBox'),
      run: wrap(() => openDraft()),
    },
    ...(hasWorkspace
      ? [
          {
            id: 'quick-open',
            category: t('palette.catWorkspace'),
            label: t('palette.cmdQuickOpen'),
            search: 'quick open file database table ssh search inject',
            icon: 'search' as SemanticIconId,
            keycaps: getShortcutKeycaps('workspace.quickOpen'),
            run: wrap(() => setQuickOpenVisible(true)),
          },
        ]
      : []),
    {
      id: 'new-tab',
      category: t('palette.catTerminal'),
      label: t('palette.cmdNewTab'),
      search: 'new tab terminal',
      icon: 'plus',
      keycaps: getShortcutKeycaps('terminal.newTab'),
      run: wrap(() => createTab(null)),
    },
    {
      id: 'reopen-closed',
      category: t('palette.catTerminal'),
      label: t('palette.cmdReopenClosed'),
      search: 'reopen undo closed tab pane restore',
      icon: 'resume-session',
      keycaps: getShortcutKeycaps('terminal.reopenClosed'),
      run: wrap(() => {
        void executeAction('terminal.reopenClosed');
      }),
    },
    {
      id: 'history-center',
      category: t('palette.catWorkspace'),
      label: t('palette.cmdHistoryCenter'),
      search: 'history snapshot time machine ai session resume',
      icon: 'resume-session',
      keycaps: getShortcutKeycaps('workspace.historyCenter'),
      run: wrap(() => useHistoryStore.getState().setOpen(true, 'sessions')),
    },
    {
      id: 'command-history',
      category: t('palette.catTerminal'),
      label: t('palette.cmdCommandHistory'),
      search: 'command history atuin shell search failed',
      icon: 'cli-shell',
      run: wrap(() => useHistoryStore.getState().setOpen(true, 'commands')),
    },
    {
      id: 'draft-history',
      category: t('palette.catTerminal'),
      label: t('palette.cmdDraftHistory'),
      search: 'draft prompt history recall',
      icon: 'draft-box',
      run: wrap(() => useHistoryStore.getState().setOpen(true, 'drafts')),
    },
    {
      id: 'snapshots-templates',
      category: t('palette.catWorkspace'),
      label: t('palette.cmdSnapshotsTemplates'),
      search: 'snapshot template layout workspace save restore',
      icon: 'resume-session',
      run: wrap(() => useHistoryStore.getState().setOpen(true, 'snapshots')),
    },
    {
      id: 'close-workspace',
      category: t('palette.catWorkspace'),
      label: t('palette.cmdCloseWorkspace'),
      search: 'close project workspace return welcome exit',
      icon: 'close',
      run: wrap(() => {
        void requestCloseCurrentWorkspace();
      }),
    },
    {
      id: 'split-right',
      category: t('palette.catTerminal'),
      label: t('palette.cmdSplitRight'),
      search: 'split right horizontal',
      icon: 'split-horizontal',
      keycaps: getShortcutKeycaps('terminal.splitRight'),
      run: wrap(() => activeTab && splitPane(activeTab.focusedPaneId, 'horizontal')),
    },
    {
      id: 'split-down',
      category: t('palette.catTerminal'),
      label: t('palette.cmdSplitDown'),
      search: 'split down vertical',
      icon: 'split-vertical',
      keycaps: getShortcutKeycaps('terminal.splitDown'),
      run: wrap(() => activeTab && splitPane(activeTab.focusedPaneId, 'vertical')),
    },
    {
      id: 'toggle-zoom-pane',
      category: t('palette.catTerminal'),
      label: t('palette.cmdToggleZoom'),
      search: 'zoom maximize restore pane split',
      icon: 'pane-zoom',
      keycaps: getShortcutKeycaps('terminal.toggleZoom'),
      run: wrap(() => activeTab && toggleZoomPane(activeTab.focusedPaneId)),
    },
    {
      id: 'zoom-in',
      category: t('palette.catTerminal'),
      label: t('palette.cmdZoomIn'),
      search: 'font size zoom in larger terminal',
      icon: 'plus',
      keycaps: getShortcutKeycaps('terminal.zoomIn'),
      run: wrap(() => {
        const size = stepTerminalFontSize(1);
        showToast(t('toast.fontZoomed', { size }), 'info');
      }),
    },
    {
      id: 'zoom-out',
      category: t('palette.catTerminal'),
      label: t('palette.cmdZoomOut'),
      search: 'font size zoom out smaller terminal',
      icon: 'chevron-down',
      keycaps: getShortcutKeycaps('terminal.zoomOut'),
      run: wrap(() => {
        const size = stepTerminalFontSize(-1);
        showToast(t('toast.fontZoomed', { size }), 'info');
      }),
    },
    {
      id: 'zoom-reset',
      category: t('palette.catTerminal'),
      label: t('palette.cmdZoomReset'),
      search: 'font size reset zoom default terminal',
      icon: 'resume-session',
      keycaps: getShortcutKeycaps('terminal.zoomReset'),
      run: wrap(() => {
        const size = resetTerminalFontSize();
        showToast(t('toast.fontZoomed', { size }), 'info');
      }),
    },
    {
      id: 'prev-command',
      category: t('palette.catTerminal'),
      label: t('palette.cmdPrevCommand'),
      search: 'previous command block osc 133 jump',
      icon: 'chevron-right',
      keycaps: getShortcutKeycaps('terminal.prevCommand'),
      run: wrap(() => window.dispatchEvent(new Event('aiter:terminal-prev-command'))),
    },
    {
      id: 'next-command',
      category: t('palette.catTerminal'),
      label: t('palette.cmdNextCommand'),
      search: 'next command block osc 133 jump',
      icon: 'chevron-right',
      keycaps: getShortcutKeycaps('terminal.nextCommand'),
      run: wrap(() => window.dispatchEvent(new Event('aiter:terminal-next-command'))),
    },
    {
      id: 'copy-last-output',
      category: t('palette.catTerminal'),
      label: t('palette.cmdCopyLastOutput'),
      search: 'copy last command output clipboard osc 133',
      icon: 'copy-path',
      keycaps: getShortcutKeycaps('terminal.copyLastOutput'),
      run: wrap(() => window.dispatchEvent(new Event('aiter:terminal-copy-last-output'))),
    },
    {
      id: 'find-pane',
      category: t('palette.catTerminal'),
      label: t('palette.cmdSearchPane'),
      search: 'find search terminal buffer',
      icon: 'search',
      keycaps: getShortcutKeycaps('terminal.find'),
      run: wrap(() => activeTab && setPaneSearchOpen(activeTab.focusedPaneId, true)),
    },
    {
      id: 'jump-next-attention',
      category: t('palette.catTerminal'),
      label: t('shortcuts.jumpNextAttention'),
      search: 'attention approval blocked jump next pending',
      icon: 'cli-codex',
      keycaps: getShortcutKeycaps('terminal.jumpNextAttention'),
      run: wrap(() => jumpNextAttention()),
    },
    {
      id: 'clear-pane',
      category: t('palette.catTerminal'),
      label: t('palette.cmdClearScreen'),
      search: 'clear reset screen scrollback',
      icon: 'trash',
      keycaps: getShortcutKeycaps('terminal.clearScreen'),
      run: wrap(() => clearActivePane()),
    },
    ...(hasWorkspace
      ? [
          {
            id: 'toggle-sidebar',
            category: t('palette.catWorkspace'),
            label: t('palette.cmdToggleSidebar'),
            search: 'sidebar toggle explorer tree',
            icon: 'sidebar-toggle' as SemanticIconId,
            keycaps: getShortcutKeycaps('workspace.toggleSidebar'),
            run: wrap(() => toggleSidebar()),
          },
        ]
      : []),
    ...(hasProject
      ? [
          {
            id: 'project-search',
            category: t('palette.catWorkspace'),
            label: t('palette.cmdProjectSearch'),
            search: 'search replace content ripgrep find project files',
            icon: 'search' as SemanticIconId,
            keycaps: getShortcutKeycaps('workspace.projectSearch'),
            run: wrap(() => {
              if (useWorkspaceStore.getState().sidebarCollapsed) toggleSidebar();
              useTreeStore.getState().setActiveView('search');
              useSearchStore.getState().requestFocus();
            }),
          },
          ...(isGitRepo && workspaceKind !== 'remote-sftp'
            ? [
                {
                  id: 'toggle-git-changes',
                  category: t('palette.catWorkspace'),
                  label: t('palette.cmdToggleChanges'),
                  search: 'git changes diff sidebar explorer view',
                  icon: 'git-changes' as SemanticIconId,
                  run: wrap(() => {
                    if (useWorkspaceStore.getState().sidebarCollapsed) toggleSidebar();
                    const tree = useTreeStore.getState();
                    tree.setActiveView(tree.activeView === 'changes' ? 'tree' : 'changes');
                  }),
                },
              ]
            : []),
        ]
      : []),
    ...(hasWorkspace && peekOpen
      ? [
          {
            id: 'peek-toggle-pin',
            category: t('palette.catWorkspace'),
            label: t('palette.cmdPeekTogglePin'),
            search: 'glass peek pin dock overlay',
            icon: 'pin' as SemanticIconId,
            keycaps: getShortcutKeycaps('peek.togglePin'),
            run: wrap(() => {
              const peek = usePeekStore.getState();
              if (peek.isOpen) peek.togglePinned();
            }),
          },
          {
            id: 'peek-toggle-expand',
            category: t('palette.catWorkspace'),
            label: t('palette.cmdPeekToggleExpand'),
            search: 'glass peek expand full width workspace',
            icon: 'pane-zoom' as SemanticIconId,
            keycaps: getShortcutKeycaps('peek.toggleExpand'),
            run: wrap(() => {
              const peek = usePeekStore.getState();
              if (peek.isOpen) peek.toggleExpanded();
            }),
          },
          ...(hasProject && isGitRepo && workspaceKind !== 'remote-sftp'
            ? [
                {
                  id: 'peek-toggle-mode',
                  category: t('palette.catWorkspace'),
                  label: t('palette.cmdPeekToggleMode'),
                  search: 'glass peek code diff view switch',
                  icon: 'view-diff' as SemanticIconId,
                  run: wrap(() => {
                    const peek = usePeekStore.getState();
                    if (peek.isOpen)
                      void peek.setViewMode(peek.viewMode === 'diff' ? 'code' : 'diff');
                  }),
                },
              ]
            : []),
          ...(hasProject && workspaceKind !== 'remote-sftp'
            ? [
                {
                  id: 'format-file',
                  category: t('palette.catWorkspace'),
                  label: t('palette.cmdFormatFile'),
                  search: 'format code biome prettier rustfmt gofmt ruff',
                  icon: 'view-code' as SemanticIconId,
                  run: wrap(() => {
                    const peek = usePeekStore.getState();
                    if (peek.isOpen) void peek.formatActiveFile();
                  }),
                },
              ]
            : []),
          {
            id: 'toggle-word-wrap',
            category: t('palette.catWorkspace'),
            label: t('palette.cmdToggleWordWrap'),
            search: 'word wrap line wrap editor',
            icon: 'view-code' as SemanticIconId,
            run: wrap(() => {
              const peek = usePeekStore.getState();
              if (peek.isOpen) peek.toggleWordWrap();
            }),
          },
          ...(hasProject && workspaceKind !== 'remote-sftp'
            ? [
                {
                  id: 'peek-detach',
                  category: t('palette.catWorkspace'),
                  label: t('palette.cmdPeekDetach'),
                  search: 'glass peek detach popout window secondary monitor',
                  icon: 'detach-window' as SemanticIconId,
                  run: wrap(() => {
                    const peek = usePeekStore.getState();
                    if (peek.isOpen) void peek.detachToWindow();
                  }),
                },
              ]
            : []),
        ]
      : []),
    ...(hasProject && isGitRepo
      ? (['pull', 'push', 'fetch'] as const).map((action) => ({
          id: `git-${action}`,
          category: t('palette.catWorkspace'),
          label: t(
            action === 'pull'
              ? 'palette.cmdGitPull'
              : action === 'push'
                ? 'palette.cmdGitPush'
                : 'palette.cmdGitFetch',
          ),
          search: `git ${action} sync remote`,
          icon: 'git-changes' as SemanticIconId,
          run: wrap(() => {
            if (!projectRoot) return;
            void gitSync(projectRoot, action).then(
              (res) => {
                showToast(
                  t('git.syncSuccessToast', { summary: res.summary || action.toUpperCase() }),
                  'info',
                );
                void useTreeStore.getState().refreshGitStatus();
              },
              (err: unknown) => {
                const ipcErr = normalizeIpcError(err);
                if (action === 'push' && isNonFastForwardPushError(ipcErr.message)) {
                  requestConfirm({
                    title: t('git.forcePushConfirmTitle'),
                    body: t('git.forcePushConfirmBody'),
                    confirmLabel: t('git.forcePushAction'),
                    onConfirm: () => {
                      void gitSync(projectRoot, 'pushForceWithLease').then(
                        (res) => {
                          showToast(
                            t('git.syncSuccessToast', { summary: res.summary || 'PUSH' }),
                            'info',
                          );
                          void useTreeStore.getState().refreshGitStatus();
                        },
                        (forceErr: unknown) =>
                          showToast(formatAppError(normalizeIpcError(forceErr), t), 'error'),
                      );
                    },
                  });
                } else {
                  showToast(formatAppError(ipcErr, t), 'error');
                }
              },
            );
          }),
        }))
      : []),
    {
      id: 'open-project',
      category: t('palette.catWorkspace'),
      label: t('palette.cmdOpenProject'),
      search: 'open project folder window',
      icon: 'project-folder',
      keycaps: getShortcutKeycaps('workspace.openProject'),
      run: wrap(() => void browseAndOpenProject('new-window')),
    },
    {
      id: 'new-scratch-window',
      category: t('palette.catWorkspace'),
      label: t('palette.cmdNewScratch'),
      search: 'new scratch general home terminal window',
      icon: 'cli-shell',
      keycaps: getShortcutKeycaps('workspace.newScratch'),
      run: wrap(() => void windowOpenScratch()),
    },
    {
      id: 'toggle-quick-terminal',
      category: t('palette.catWorkspace'),
      label: t('palette.cmdToggleQuickTerminal'),
      search: 'quick terminal floating hud global hotkey',
      icon: 'cli-shell',
      run: wrap(() => void platformQuickTerminalToggle()),
    },
    {
      id: 'open-skin-switcher',
      category: t('palette.catAppearance'),
      label: t('palette.cmdSkinSwitcher'),
      search: 'skin theme switch gallery famicom pixel neon crt paper',
      icon: 'skin-switcher',
      keycaps: getShortcutKeycaps('shell.skinSwitcher'),
      run: wrap(() => setSkinSwitcherOpen(true)),
    },
    {
      id: 'toggle-glass',
      category: t('palette.catAppearance'),
      label: t('palette.cmdToggleGlass'),
      search: 'glass vibrancy solid theme',
      icon: 'skin-switcher',
      keycaps: getShortcutKeycaps('shell.toggleGlass'),
      run: wrap(() => void toggleGlass()),
    },
    {
      id: 'toggle-fx',
      category: t('palette.catAppearance'),
      label: t('palette.cmdToggleFx'),
      search: 'fx animation scanlines glow',
      icon: 'status-running',
      run: wrap(() => void toggleFx()),
    },
    {
      id: 'toggle-locale',
      category: t('palette.catAppearance'),
      label: t('palette.cmdToggleLocale'),
      search: 'language locale chinese english',
      icon: 'settings',
      keycaps: getShortcutKeycaps('shell.toggleLocale'),
      run: wrap(() => {
        toggleLocale();
        useSkinStore.getState().saveCurrentSettings();
      }),
    },
    {
      id: 'rescan-env',
      category: t('palette.catAppearance'),
      label: t('palette.cmdRescanEnv'),
      search: 'rescan detect cli path env',
      icon: 'resume-session',
      run: wrap(() => void rescanPresets()),
    },
    {
      id: 'open-shortcuts-modal',
      category: t('palette.catWorkspace'),
      label: t('palette.cmdShortcutsModal'),
      search: 'shortcuts keybindings hotkeys cheat sheet keyboard',
      icon: 'keyboard-shortcuts',
      keycaps: getShortcutKeycaps('workspace.shortcutsModal'),
      run: () => {
        const ctx = captureCurrentShortcutContext();
        close();
        useWorkspaceStore.getState().openShortcutsModal(ctx);
      },
    },
    {
      id: 'open-settings',
      category: t('palette.catWorkspace'),
      label: t('palette.cmdOpenSettings'),
      search: 'settings preferences theme font language',
      icon: 'settings',
      keycaps: getShortcutKeycaps('workspace.settings'),
      run: wrap(() => openSettings()),
    },
    {
      id: 'ssh-manager',
      category: t('palette.catWorkspace'),
      label: t('palette.cmdSshManager'),
      search: 'ssh sftp tunnel docker remote server host',
      icon: 'remote-server',
      keycaps: getShortcutKeycaps('workspace.sshManager'),
      run: wrap(() => setRemoteManagerOpen(true, 'hosts')),
    },
    ...(hasProject
      ? [
          {
            id: 'db-panel',
            category: t('db.title'),
            label: t('palette.cmdDbPanel'),
            search: 'database schema sql sqlite postgres mysql redis',
            icon: 'database' as SemanticIconId,
            keycaps: getShortcutKeycaps('workspace.databasePanel'),
            run: wrap(() => {
              if (useWorkspaceStore.getState().sidebarCollapsed) toggleSidebar();
              useTreeStore.getState().setActiveView('database');
            }),
          },
        ]
      : []),
    {
      id: 'db-new-connection',
      category: t('db.title'),
      label: t('palette.cmdDbNewConnection'),
      search: 'database new connection postgres mysql sqlite redis uri import',
      icon: 'database',
      run: wrap(() => useDatabaseStore.getState().openConnectionModal(null, null)),
    },
    {
      id: 'db-diff',
      category: t('db.title'),
      label: t('palette.cmdDbDiff'),
      search: 'database schema diff migration compare',
      icon: 'view-diff',
      run: wrap(() => useDatabaseStore.getState().setDiffModalOpen(true)),
    },
    {
      id: 'db-transfer',
      category: t('db.title'),
      label: t('palette.cmdDbTransfer'),
      search: 'database export import csv jsonl sql dump',
      icon: 'save',
      run: wrap(() => useDatabaseStore.getState().openTransferModal(null)),
    },
    {
      id: 'db-mcp',
      category: t('db.title'),
      label: t('palette.cmdDbMcp'),
      search: 'database mcp aiter-mcp ai cli readonly bridge',
      icon: 'tunnel-link',
      run: wrap(() => useDatabaseStore.getState().setMcpModalOpen(true)),
    },
    ...hosts
      .filter((host) => host.role !== 'git-identity')
      .flatMap((host) => [
        ...(host.role === 'server' || host.role === 'bastion'
          ? [
              {
                id: `ssh-connect-${host.id}`,
                category: 'SSH',
                label: t('palette.cmdSshConnect', { name: host.name }),
                search: `ssh connect ${host.name} ${host.host} ${host.username}`,
                icon: 'remote-server' as SemanticIconId,
                run: wrap(() => {
                  openSshSession(host, 'tab');
                }),
              },
            ]
          : []),
        ...(host.role === 'server' || host.role === 'sftp-only'
          ? [
              {
                id: `sftp-open-${host.id}`,
                category: 'SFTP',
                label: t('palette.cmdSftpOpen', { name: host.name }),
                search: `sftp remote files ${host.name} ${host.host}`,
                icon: 'folder-open' as SemanticIconId,
                run: wrap(() => {
                  if (workspaceKind === 'ssh-workbench') {
                    const ws = useWorkspaceStore.getState();
                    if (ws.sidebarCollapsed) ws.toggleSidebar();
                    const rem = useRemoteStore.getState();
                    rem.setWorkbenchTab('sftp');
                    rem.setWorkbenchSftpLockedHostId(host.id);
                    void rem
                      .bindWorkbenchSftpHost(host.id, host.defaultRemoteDir)
                      .then((b) =>
                        useTreeStore.getState().initProject(b.virtualRoot, { remote: true }),
                      )
                      .catch((err: unknown) =>
                        showToast(formatAppError(normalizeIpcError(err), t), 'error'),
                      );
                    return;
                  }
                  void openSftpWindow(host.id, host.defaultRemoteDir).catch((err: unknown) =>
                    showToast(formatAppError(normalizeIpcError(err), t), 'error'),
                  );
                }),
              },
            ]
          : []),
      ]),
    ...dockerContainers.map((ctr) => ({
      id: `docker-exec-${ctr.id}`,
      category: 'Docker',
      label: t('palette.cmdDockerExec', { name: ctr.name }),
      search: `docker exec container shell ${ctr.name} ${ctr.image} ${ctr.shortId}`,
      icon: 'docker-container' as SemanticIconId,
      run: wrap(() => openDockerSession(ctr, 'tab')),
    })),
    ...allPresets.map((preset) => ({
      id: `preset-${preset.id}`,
      category: t('palette.catPreset'),
      label: t('palette.launchPresetLabel', { name: preset.name }),
      search: `preset cli launch ${preset.id} ${preset.name} ${preset.shortLabel}`,
      icon: preset.icon,
      run: wrap(() => {
        const detect = detectMap[preset.id];
        if (focusedPane && focusedPane.mode !== 'terminal') {
          launchPanePreset(focusedPane.id, preset, false, detect);
        } else {
          createTab(preset, detect);
        }
      }),
    })),
    ...snippets.map((snippet) => ({
      id: `snippet-${snippet.id}`,
      category: t('palette.catSnippet'),
      label: t('palette.insertSnippetLabel', { trigger: snippet.trigger, title: snippet.title }),
      search: `snippet /${snippet.trigger} ${snippet.title}`,
      icon: 'snippet' as SemanticIconId,
      run: wrap(() => {
        if (!projectRoot) {
          openDraft(
            expandSnippetBody(snippet.body, {
              branch: 'HEAD',
              changedFiles: [],
              relPath: '',
            }),
          );
          return;
        }
        void gitStatus(projectRoot).then(
          (snap) =>
            openDraft(
              expandSnippetBody(snippet.body, {
                branch: snap.branch ?? projectConfig?.gitBranch ?? 'HEAD',
                changedFiles: Object.keys(snap.entries).slice(0, 30),
                relPath: '',
              }),
            ),
          () =>
            openDraft(
              expandSnippetBody(snippet.body, {
                branch: projectConfig?.gitBranch ?? 'HEAD',
                changedFiles: [],
                relPath: '',
              }),
            ),
        );
      }),
    })),
  ];

  const q = query.trim().toLowerCase();
  const filtered = q
    ? items.filter(
        (item) =>
          item.label.toLowerCase().includes(q) ||
          item.category.toLowerCase().includes(q) ||
          item.search.toLowerCase().includes(q),
      )
    : items;

  const executeIdx = (idx: number) => {
    const picked = filtered[idx];
    if (picked) picked.run();
  };

  return (
    <ModalShell
      open
      onClose={close}
      variant="palette"
      hideHeader
      phase={phase}
      maxWidthClassName="max-w-[560px]"
      ariaLabel={t('palette.placeholder')}
    >
      <div className="flex items-center gap-2 border-b border-subtle px-3 py-2.5">
        <SkinIcon
          name="command-palette"
          size={16}
          packId={packId}
          className="shrink-0 text-accent-alt"
        />
        <input
          type="text"
          // biome-ignore lint/a11y/noAutofocus: command palette focuses immediately on Cmd+K
          autoFocus
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setActiveIdx(0);
          }}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing || e.keyCode === 229) return;
            if (e.key === 'ArrowDown') {
              e.preventDefault();
              setActiveIdx((i) => (filtered.length > 0 ? (i + 1) % filtered.length : 0));
            } else if (e.key === 'ArrowUp') {
              e.preventDefault();
              setActiveIdx((i) =>
                filtered.length > 0 ? (i - 1 + filtered.length) % filtered.length : 0,
              );
            } else if (e.key === 'Enter') {
              e.preventDefault();
              executeIdx(activeIdx);
            }
          }}
          placeholder={t('palette.placeholder')}
          className="w-full min-w-0 bg-transparent text-[13px] text-primary placeholder:text-muted outline-none"
        />
        <Keycap keys={['Esc']} />
      </div>

      <div ref={listRef} className="max-h-[340px] space-y-0.5 overflow-y-auto p-1.5">
        {filtered.length === 0 ? (
          <div className="px-4 py-6 text-center text-[12px] text-muted">{t('palette.empty')}</div>
        ) : (
          filtered.map((item, idx) => (
            <button
              key={item.id}
              type="button"
              data-active={idx === activeIdx ? 'true' : 'false'}
              onMouseEnter={() => setActiveIdx(idx)}
              onClick={() => item.run()}
              className="skin-list-item flex h-[34px] w-full cursor-pointer items-center justify-between gap-2 rounded-skin-sm px-2.5 text-left text-[12px] text-secondary"
            >
              <div className="flex min-w-0 items-center gap-2">
                <SkinIcon name={item.icon} size={14} packId={packId} className="shrink-0" />
                <span className="truncate font-medium text-primary">{item.label}</span>
                <span className="skin-row-badge shrink-0 rounded-skin-sm bg-surface/70 px-1.5 py-0.5 text-[10px] text-muted">
                  {item.category}
                </span>
              </div>
              {item.keycaps ? <Keycap keys={item.keycaps} /> : null}
            </button>
          ))
        )}
      </div>
    </ModalShell>
  );
}
