import type { SavedClipboardImage } from '@/core/contracts/generated';
import { invokeCommand } from './client';

export async function clipboardSaveImage(projectRoot: string): Promise<SavedClipboardImage | null> {
  return invokeCommand<SavedClipboardImage | null>('clipboard_save_image', { projectRoot });
}
