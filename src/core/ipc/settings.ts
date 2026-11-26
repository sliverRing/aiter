import type { AppSettings, BackgroundMediaMeta } from '@/core/contracts/generated';
import { invokeCommand } from './client';

export async function settingsGet(): Promise<AppSettings> {
  return invokeCommand<AppSettings>('settings_get');
}

export async function settingsSave(settings: AppSettings): Promise<void> {
  await invokeCommand<void>('settings_save', { settings });
}

export async function settingsInspectBackgroundMedia(path: string): Promise<BackgroundMediaMeta> {
  return invokeCommand<BackgroundMediaMeta>('settings_inspect_background_media', { path });
}

export async function settingsReadBackgroundBytes(path: string): Promise<ArrayBuffer> {
  return invokeCommand<ArrayBuffer>('settings_read_background_bytes', { path });
}
