import type { OmniDialogueAttachment, SavedClipboardImage } from '@/core/contracts/generated';
import { invokeCommand } from './client';

export async function clipboardSaveImage(projectRoot: string): Promise<SavedClipboardImage | null> {
  return invokeCommand<SavedClipboardImage | null>('clipboard_save_image', { projectRoot });
}

export async function clipboardDialogueAttachments(
  projectRoot: string,
): Promise<OmniDialogueAttachment[]> {
  return invokeCommand<OmniDialogueAttachment[]>('clipboard_dialogue_attachments', { projectRoot });
}
