export { getWorkbenchBridge, registerWorkbenchBridge } from './workbenchBridge';
export type { WorkbenchBridge } from './workbenchBridge';
export {
  buildAdversarialReviewPrompt,
  buildHandoffBriefPrompt,
  pickRivalAiPane,
} from './crossAgentHandoff';
export { DraftBoxModal } from './DraftBoxModal';
export { PaneFrame } from './PaneFrame';
export { PaneSplitButtons, type PaneSplitChecks } from './PaneSplitButtons';
export { QuickLauncher } from './QuickLauncher';
export { QuickTerminalView } from './QuickTerminalView';
export { SplitTreeView } from './SplitTreeView';
export { useDraftStore } from './draftStore';
export {
  aggregateTabStatus,
  buildLastLayout,
  canClosePaneInWorkspace,
  canCloseTabInWorkspace,
  captureLayoutSyncWithGhostTails,
  captureLayoutWithGhostTails,
  createDockerLaunchSpec,
  createSshLaunchSpec,
  isRemoteSshPane,
  listAttentionPanes,
  nextDefaultViewTitle,
  resolveSessionCliKind,
} from './storeHelpers';
export type { ClosedItem, PaneLaunchSpec, PaneModel, TerminalTab } from './storeHelpers';
export { collectLeafPaneIds, containsPane } from './splitTree';
export type { SplitNode } from './splitTree';
export { useTerminalStore } from './store';
export type { PendingExactSessionLaunch } from './store';
export { createPromptTitleTracker, summarizePromptForTitle } from './promptTitleTracker';
export { evaluateSshSplitRightGuard } from './sshSplitGuard';
export type { SshSplitGuardTerminalSlice } from './sshSplitGuard';
export { focusPaneDomSync, registerPaneFocusTarget } from './xtermHelpers';
export { XtermPane } from './XtermPane';
