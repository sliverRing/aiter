import type { CliPreset, DetectResult } from '@/core/contracts/generated';
import { invokeCommand } from './client';

export async function presetsList(): Promise<CliPreset[]> {
  return invokeCommand<CliPreset[]>('presets_list');
}

export async function presetsSave(presets: CliPreset[]): Promise<void> {
  await invokeCommand<void>('presets_save', { presets });
}

export async function presetsDetect(forceRefresh = false): Promise<Record<string, DetectResult>> {
  return invokeCommand<Record<string, DetectResult>>('presets_detect', { forceRefresh });
}
