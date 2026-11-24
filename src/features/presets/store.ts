import { create } from 'zustand';

import type { CliPreset, DetectResult } from '@/core/contracts/generated';
import { presetsDetect, presetsList, presetsSave } from '@/core/ipc';

interface PresetState {
  presets: CliPreset[];
  detectMap: Record<string, DetectResult>;
  isDetecting: boolean;
  loaded: boolean;
  loadPresets: (forceRefresh?: boolean) => Promise<void>;
  rescanPresets: () => Promise<void>;
  savePresets: (next: CliPreset[]) => Promise<void>;
  getPresetById: (id: string | null | undefined, customPresets?: CliPreset[]) => CliPreset | null;
}

export const usePresetStore = create<PresetState>((set, get) => ({
  presets: [],
  detectMap: {},
  isDetecting: false,
  loaded: false,
  loadPresets: async (forceRefresh = false) => {
    set({ isDetecting: true });
    try {
      const [presets, detectMap] = await Promise.all([presetsList(), presetsDetect(forceRefresh)]);
      set({ presets, detectMap, isDetecting: false, loaded: true });
    } catch {
      set({ isDetecting: false, loaded: true });
    }
  },
  rescanPresets: async () => {
    await get().loadPresets(true);
  },
  savePresets: async (next) => {
    await presetsSave(next);
    set({ presets: next });
  },
  getPresetById: (id, customPresets = []) => {
    if (!id) return null;
    return customPresets.find((p) => p.id === id) ?? get().presets.find((p) => p.id === id) ?? null;
  },
}));
