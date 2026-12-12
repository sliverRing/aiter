import type {
  OmniDialogueReplyRequest,
  OmniLspQueryReplyRequest,
  OmniReviewReplyRequest,
  OmniWindowMirrorSyncRequest,
  OmniWorkspaceSnapshot,
} from '@/core/contracts/generated';
import { invokeCommand } from './client';

export async function omniMirrorSync(req: OmniWindowMirrorSyncRequest): Promise<void> {
  return invokeCommand<void>('omni_mirror_sync', { req });
}

export async function omniRejectSpawn(paneId: string): Promise<void> {
  return invokeCommand<void>('omni_reject_spawn', { paneId });
}

export async function omniWorkspaceSnapshot(
  windowLabel?: string | null,
  includeAllWindows?: boolean,
): Promise<OmniWorkspaceSnapshot> {
  return invokeCommand<OmniWorkspaceSnapshot>('omni_workspace_snapshot', {
    windowLabel: windowLabel ?? null,
    includeAllWindows: includeAllWindows ?? true,
  });
}

export async function omniDialogueReply(reply: OmniDialogueReplyRequest): Promise<void> {
  return invokeCommand<void>('omni_dialogue_reply', { reply });
}

export async function omniReviewReply(reply: OmniReviewReplyRequest): Promise<void> {
  return invokeCommand<void>('omni_review_reply', { reply });
}

export async function omniLspReply(reply: OmniLspQueryReplyRequest): Promise<void> {
  return invokeCommand<void>('omni_lsp_reply', { reply });
}
