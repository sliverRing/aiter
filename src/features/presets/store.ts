import { create } from 'zustand';

import type { CliPreset, DetectResult, PresetInstallRecipes } from '@/core/contracts/generated';
import { formatAppError, translate } from '@/core/i18n';
import {
  normalizeIpcError,
  presetsDetect,
  presetsInstallRecipes,
  presetsList,
  presetsResetBuiltins,
  presetsSave,
} from '@/core/ipc';
import { showToast } from '@/core/toast';

interface InstallModalTarget {
  paneId: string | null;
  preset: CliPreset;
}

interface PresetState {
  presets: CliPreset[];
  detectMap: Record<string, DetectResult>;
  installRecipes: Record<string, PresetInstallRecipes>;
  pathRegisterTargetDir: string | null;
  installModalTarget: InstallModalTarget | null;
  isDetecting: boolean;
  loaded: boolean;
  error: string | null;
  loadPresets: (forceRefresh?: boolean) => Promise<void>;
  loadInstallRecipes: () => Promise<void>;
  rescanPresets: () => Promise<void>;
  savePresets: (next: CliPreset[]) => Promise<void>;
  resetBuiltinPresets: () => Promise<void>;
  openPathRegisterModal: (targetDir: string) => void;
  closePathRegisterModal: () => void;
  openInstallModal: (paneId: string | null, preset: CliPreset) => void;
  closeInstallModal: () => void;
  isPresetModalOpen: () => boolean;
  getPresetById: (
    id: string | null | undefined,
    customPresets?: readonly CliPreset[] | null,
  ) => CliPreset | null;
}

export const usePresetStore = create<PresetState>((set, get) => ({
  presets: [],
  detectMap: {},
  installRecipes: {},
  pathRegisterTargetDir: null,
  installModalTarget: null,
  isDetecting: false,
  loaded: false,
  error: null,
  loadPresets: async (forceRefresh = false) => {
    set({ isDetecting: true, error: null });
    try {
      const [presets, detectMap, recipeList] = await Promise.all([
        presetsList(),
        presetsDetect(forceRefresh),
        presetsInstallRecipes().catch(() => []),
      ]);
      const installRecipes: Record<string, PresetInstallRecipes> = {};
      for (const item of recipeList ?? []) {
        installRecipes[item.presetId] = item;
      }
      set({ presets, detectMap, installRecipes, isDetecting: false, loaded: true, error: null });
    } catch (err: unknown) {
      const msg = formatAppError(normalizeIpcError(err), translate());
      set({ isDetecting: false, loaded: true, error: msg });
      showToast(msg, 'error');
    }
  },
  loadInstallRecipes: async () => {
    try {
      const list = await presetsInstallRecipes();
      const map: Record<string, PresetInstallRecipes> = {};
      for (const item of list) {
        map[item.presetId] = item;
      }
      set({ installRecipes: map, error: null });
    } catch (err: unknown) {
      const msg = formatAppError(normalizeIpcError(err), translate());
      set({ error: msg });
      showToast(msg, 'error');
    }
  },
  rescanPresets: async () => {
    await get().loadPresets(true);
  },
  savePresets: async (next) => {
    await presetsSave(next);
    set({ presets: next });
  },
  resetBuiltinPresets: async () => {
    const next = await presetsResetBuiltins();
    set({ presets: next });
    await get().loadPresets(true);
  },
  openPathRegisterModal: (targetDir) => {
    const trimmed = targetDir.trim();
    if (!trimmed) return;
    set({ pathRegisterTargetDir: trimmed, installModalTarget: null });
  },
  closePathRegisterModal: () => set({ pathRegisterTargetDir: null }),
  openInstallModal: (paneId, preset) => {
    set({ installModalTarget: { paneId, preset }, pathRegisterTargetDir: null });
    void get().loadInstallRecipes();
  },
  closeInstallModal: () => set({ installModalTarget: null }),
  isPresetModalOpen: () => {
    const state = get();
    return state.pathRegisterTargetDir !== null || state.installModalTarget !== null;
  },
  getPresetById: (id, customPresets) => {
    if (!id) return null;
    return (
      (customPresets ?? []).find((p) => p.id === id) ??
      get().presets.find((p) => p.id === id) ??
      null
    );
  },
}));
