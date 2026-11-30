import { create } from 'zustand';

import type { CliPreset, DetectResult, PresetInstallRecipes } from '@/core/contracts/generated';
import { formatAppError, translate } from '@/core/i18n';
import {
  envListPathRegistrations,
  normalizeIpcError,
  pickExecutableFile,
  presetsDetect,
  presetsInstallRecipes,
  presetsList,
  presetsResetBuiltins,
  presetsSave,
} from '@/core/ipc';
import { detectHostPlatform } from '@/core/shortcuts/registry';
import { showToast } from '@/core/toast';

interface InstallModalTarget {
  paneId: string | null;
  preset: CliPreset;
}

interface PresetState {
  presets: CliPreset[];
  detectMap: Record<string, DetectResult>;
  installRecipes: Record<string, PresetInstallRecipes>;
  registeredPathDirs: string[];
  locatePresetBinary: (preset: CliPreset) => Promise<boolean>;
  pathRegisterTargetDir: string | null;
  installModalTarget: InstallModalTarget | null;
  isDetecting: boolean;
  loaded: boolean;
  error: string | null;
  loadPresets: (forceRefresh?: boolean) => Promise<void>;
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

let pendingLoad: Promise<void> | null = null;

export const usePresetStore = create<PresetState>((set, get) => ({
  presets: [],
  detectMap: {},
  installRecipes: {},
  registeredPathDirs: [],
  pathRegisterTargetDir: null,
  installModalTarget: null,
  isDetecting: false,
  loaded: false,
  error: null,
  loadPresets: async (forceRefresh = false) => {
    if (pendingLoad && !forceRefresh) return pendingLoad;
    const previous = pendingLoad;
    set({ isDetecting: true, error: null });
    const load = (async () => {
      await previous;
      try {
        const [presets, detectMap, registeredPathDirs] = await Promise.all([
          presetsList(),
          presetsDetect(forceRefresh),
          detectHostPlatform() === 'windows' ? envListPathRegistrations().catch(() => []) : [],
        ]);
        const recipeList = await presetsInstallRecipes().catch(() => []);
        const installRecipes: Record<string, PresetInstallRecipes> = {};
        for (const item of recipeList ?? []) {
          installRecipes[item.presetId] = item;
        }
        set({
          presets,
          detectMap,
          installRecipes,
          registeredPathDirs,
          loaded: true,
          error: null,
        });
      } catch (err: unknown) {
        const msg = formatAppError(normalizeIpcError(err), translate());
        set({ loaded: true, error: msg });
        showToast(msg, 'error');
      }
    })();
    pendingLoad = load;
    await load;
    if (pendingLoad === load) {
      pendingLoad = null;
      set({ isDetecting: false });
    }
  },
  rescanPresets: async () => {
    await get().loadPresets(true);
  },
  savePresets: async (next) => {
    await presetsSave(next);
    set({ presets: next });
  },
  locatePresetBinary: async (preset) => {
    const t = translate();
    const extensions =
      detectHostPlatform() === 'windows' ? ['exe', 'com', 'cmd', 'bat'] : undefined;
    try {
      const selected = await pickExecutableFile(
        t('launcher.locateBinTitle'),
        undefined,
        extensions,
      );
      if (!selected) return false;
      if (extensions && !extensions.some((ext) => selected.toLowerCase().endsWith(`.${ext}`))) {
        showToast(t('launcher.invalidWindowsExecutable'), 'error');
        return false;
      }
      await get().savePresets(
        get().presets.map((p) =>
          p.id === preset.id ? { ...p, command: selected, detectBin: selected } : p,
        ),
      );
      await get().rescanPresets();
      if (get().error) return false;
      if (!get().detectMap[preset.id]?.installed) {
        showToast(t('installModal.notDetectedToast', { name: preset.name }), 'error');
        return false;
      }
      showToast(t('launcher.binUpdatedToast', { name: preset.name }), 'info');
      return true;
    } catch (err: unknown) {
      showToast(formatAppError(normalizeIpcError(err), t), 'error');
      return false;
    }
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
    void get().rescanPresets();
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
