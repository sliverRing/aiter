import type {
  ActiveAiSessionLocation,
  AiSessionBindRequest,
  AiSessionDeleteResult,
  AiSessionDetail,
  AiSessionSummary,
  CommandHistoryEntry,
  DraftHistoryEntry,
  HistoryScope,
  HotExitState,
  SessionCliKind,
  WindowRestorePlan,
} from '@/core/contracts/generated';
import { invokeCommand } from './client';

export async function historyWindowsRestorePlan(): Promise<WindowRestorePlan> {
  return invokeCommand<WindowRestorePlan>('history_windows_restore_plan');
}

export async function historyHeartbeatAck(): Promise<void> {
  await invokeCommand<void>('history_heartbeat_ack');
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

export async function historyAiSessionsActive(): Promise<ActiveAiSessionLocation[]> {
  return invokeCommand<ActiveAiSessionLocation[]>('history_ai_sessions_active');
}

export async function historyAiSessionFocusActive(
  windowLabel: string,
  tabId: string,
  paneId: string,
): Promise<boolean> {
  return invokeCommand<boolean>('history_ai_session_focus_active', {
    windowLabel,
    tabId,
    paneId,
  });
}

export async function historyAiSessionDelete(id: string): Promise<AiSessionDeleteResult> {
  return invokeCommand<AiSessionDeleteResult>('history_ai_session_delete', { id });
}

export async function historyAiSessionBindLatest(
  req: AiSessionBindRequest,
): Promise<AiSessionSummary | null> {
  return invokeCommand<AiSessionSummary | null>('history_ai_session_bind_latest', {
    req,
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
