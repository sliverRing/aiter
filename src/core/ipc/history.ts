import type {
  AiSessionDetail,
  AiSessionSummary,
  CommandHistoryEntry,
  DraftHistoryEntry,
  HistoryScope,
  HotExitState,
  NamedLayoutTemplate,
  ProjectLastLayout,
  SavedWindowEntry,
  SessionCliKind,
  WindowRestorePlan,
  WorkspaceSnapshotRecord,
} from '@/core/contracts/generated';
import { invokeCommand } from './client';

export async function historyWindowsSave(
  windows: SavedWindowEntry[],
  cleanQuit: boolean,
): Promise<void> {
  await invokeCommand<void>('history_windows_save', { windows, cleanQuit });
}

export async function historyWindowsRestorePlan(): Promise<WindowRestorePlan> {
  return invokeCommand<WindowRestorePlan>('history_windows_restore_plan');
}

export async function historyHeartbeatAck(): Promise<void> {
  await invokeCommand<void>('history_heartbeat_ack');
}

export async function historySnapshotsList(
  projectRoot: string,
): Promise<WorkspaceSnapshotRecord[]> {
  return invokeCommand<WorkspaceSnapshotRecord[]>('history_snapshots_list', { projectRoot });
}

export async function historySnapshotSave(
  projectRoot: string,
  layout: ProjectLastLayout,
  label: string | null = null,
  pinned = false,
): Promise<WorkspaceSnapshotRecord> {
  return invokeCommand<WorkspaceSnapshotRecord>('history_snapshot_save', {
    projectRoot,
    label,
    pinned,
    layout,
  });
}

export async function historySnapshotTogglePin(
  snapshotId: string,
): Promise<WorkspaceSnapshotRecord> {
  return invokeCommand<WorkspaceSnapshotRecord>('history_snapshot_toggle_pin', { snapshotId });
}

export async function historySnapshotDelete(snapshotId: string): Promise<void> {
  await invokeCommand<void>('history_snapshot_delete', { snapshotId });
}

export async function historyLayoutsList(
  projectRoot: string | null = null,
): Promise<NamedLayoutTemplate[]> {
  return invokeCommand<NamedLayoutTemplate[]>('history_layouts_list', { projectRoot });
}

export async function historyLayoutSave(
  name: string,
  layout: ProjectLastLayout,
  projectRoot: string | null = null,
): Promise<NamedLayoutTemplate> {
  return invokeCommand<NamedLayoutTemplate>('history_layout_save', {
    name,
    projectRoot,
    layout,
  });
}

export async function historyLayoutDelete(templateId: string): Promise<void> {
  await invokeCommand<void>('history_layout_delete', { templateId });
}

export async function historyAiSessionsScan(
  scope: HistoryScope,
  projectRoot: string | null = null,
  cliType: SessionCliKind | null = null,
  query = '',
  limit = 50,
): Promise<AiSessionSummary[]> {
  return invokeCommand<AiSessionSummary[]>('history_ai_sessions_scan', {
    scope,
    projectRoot,
    cliType,
    query,
    limit,
  });
}

export async function historyAiSessionRead(id: string): Promise<AiSessionDetail> {
  return invokeCommand<AiSessionDetail>('history_ai_session_read', { id });
}

export async function historyAiSessionTogglePin(id: string): Promise<AiSessionSummary> {
  return invokeCommand<AiSessionSummary>('history_ai_session_toggle_pin', { id });
}

export async function historyAiSessionBindLatest(
  cliType: SessionCliKind,
  cwd: string,
): Promise<AiSessionSummary | null> {
  return invokeCommand<AiSessionSummary | null>('history_ai_session_bind_latest', {
    cliType,
    cwd,
  });
}

export async function historyCommandRecord(
  projectRoot: string | null,
  cwd: string | null,
  command: string,
  exitCode: number | null,
  durationMs: number | null,
): Promise<void> {
  await invokeCommand<void>('history_command_record', {
    projectRoot,
    cwd,
    command,
    exitCode,
    durationMs,
  });
}

export async function historyCommandsSearch(
  query = '',
  projectRoot: string | null = null,
  failedOnly = false,
  limit = 50,
): Promise<CommandHistoryEntry[]> {
  return invokeCommand<CommandHistoryEntry[]>('history_commands_search', {
    query,
    projectRoot,
    failedOnly,
    limit,
  });
}

export async function historyCommandDelete(id: string): Promise<void> {
  await invokeCommand<void>('history_command_delete', { id });
}

export async function historyDraftRecord(
  projectRoot: string | null,
  promptText: string,
  targetMode: string,
): Promise<void> {
  await invokeCommand<void>('history_draft_record', {
    projectRoot,
    promptText,
    targetMode,
  });
}

export async function historyDraftsSearch(
  query = '',
  projectRoot: string | null = null,
  limit = 30,
): Promise<DraftHistoryEntry[]> {
  return invokeCommand<DraftHistoryEntry[]>('history_drafts_search', {
    query,
    projectRoot,
    limit,
  });
}

export async function historyDraftDelete(id: string): Promise<void> {
  await invokeCommand<void>('history_draft_delete', { id });
}

export async function historyHotExitSave(
  projectRoot: string,
  hotExit: HotExitState,
): Promise<void> {
  await invokeCommand<void>('history_hot_exit_save', { projectRoot, hotExit });
}

export async function historyHotExitLoad(projectRoot: string): Promise<HotExitState | null> {
  return invokeCommand<HotExitState | null>('history_hot_exit_load', { projectRoot });
}

export async function historyHotExitClear(projectRoot: string): Promise<void> {
  await invokeCommand<void>('history_hot_exit_clear', { projectRoot });
}
