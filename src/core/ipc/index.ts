export { clipboardSaveImage } from './clipboard';
export { IpcClientError, normalizeIpcError } from './client';
export { pickExportTextPath, pickExecutableFile, pickProjectFolder } from './dialog';
export {
  envApplyPathRegister,
  envGetSummary,
  envPlanPathRegister,
  envUndoPathRegister,
} from './env';
export {
  onFsChanged,
  onGitStatusChanged,
  onLayoutCommand,
  onMenuOpenProject,
  onOpenProjectPath,
  onPeekDetachedClosed,
  onPeekInject,
  onPeekOpenFile,
  onPtyExit,
  onPtyOscCwd,
  onPtyStatus,
  onQuickTerminalShown,
  onSettingsChanged,
} from './events';
export type { MenuOpenProjectMode, UnlistenFn } from './events';
export {
  fsCreateEntry,
  fsFuzzySearch,
  fsReadDir,
  fsReadFile,
  fsRenameEntry,
  fsRevealInOs,
  fsTrashEntry,
  fsWriteFile,
} from './fs';
export { gitDiffFile, gitDiscardFile, gitStatus } from './git';
export {
  historyAiSessionBindLatest,
  historyAiSessionRead,
  historyAiSessionTogglePin,
  historyAiSessionsScan,
  historyCommandDelete,
  historyCommandRecord,
  historyCommandsSearch,
  historyDraftDelete,
  historyDraftRecord,
  historyDraftsSearch,
  historyHeartbeatAck,
  historyHotExitClear,
  historyHotExitLoad,
  historyHotExitSave,
  historyLayoutDelete,
  historyLayoutSave,
  historyLayoutsList,
  historySnapshotDelete,
  historySnapshotSave,
  historySnapshotTogglePin,
  historySnapshotsList,
  historyWindowsRestorePlan,
  historyWindowsSave,
} from './history';
export {
  platformGetStatus,
  platformInstallCli,
  platformInstallFinderAction,
  platformQuickTerminalHide,
  platformQuickTerminalPromote,
  platformQuickTerminalToggle,
  platformUninstallCli,
  platformUninstallFinderAction,
  windowGetBootContext,
  windowMarkScratch,
  windowOpenScratch,
  windowSetTitle,
} from './platform';
export {
  presetsDetect,
  presetsInstallRecipes,
  presetsList,
  presetsResetBuiltins,
  presetsSave,
} from './preset';
export {
  projectGetConfig,
  projectListRecent,
  projectRemoveRecent,
  projectSaveConfig,
  windowCloseCheckReturnWelcome,
  windowCloseCleanup,
  windowOpenProject,
  windowRegisterProject,
} from './project';
export {
  ptyExportText,
  ptyKill,
  ptyReadTail,
  ptyResize,
  ptySpawn,
  ptyWrite,
  ptyWriteBatch,
} from './pty';
export { settingsGet, settingsSave } from './settings';
export { snippetsList, snippetsSave } from './snippet';
export {
  clipboardReadText,
  clipboardWriteText,
  destroyCurrentWindow,
  getCurrentWindowLabel,
  onWindowCloseRequested,
  onWindowFileDrop,
  openExternalUrl,
  windowDetachPeek,
  windowEmitPeekClosed,
  windowEmitPeekInject,
  windowNotify,
  windowSetVibrancy,
} from './window';
