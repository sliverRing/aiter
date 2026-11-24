import type { AppSettings } from '@/core/contracts/generated';
import { invokeCommand } from './client';

export async function settingsGet(): Promise<AppSettings> {
  return invokeCommand<AppSettings>('settings_get');
}

export async function settingsSave(settings: AppSettings): Promise<void> {
  await invokeCommand<void>('settings_save', { settings });
}
