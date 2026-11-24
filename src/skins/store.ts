import { create } from 'zustand';

import type { AppSettings, SkinDefinition } from '@/core/contracts/generated';
import { useI18nStore } from '@/core/i18n';
import { getCurrentWindowLabel, settingsSave } from '@/core/ipc';
import { applySkin } from './engine';
import { obsidianProSkin } from './presets/obsidian-pro';
import { findSkinById } from './presets/registry';

interface SkinState {
  activeSkin: SkinDefinition;
  committedSkin: SkinDefinition;
  isPreviewing: boolean;
  glassEnabled: boolean;
  fxEnabled: boolean;
  monoFont: string | null;
  hydrateFromSettings: (settings: AppSettings) => Promise<void>;
  setSkin: (skin: SkinDefinition) => Promise<void>;
  setSkinById: (skinId: string) => Promise<void>;
  previewSkinById: (skinId: string) => Promise<void>;
  commitPreview: () => void;
  cancelPreview: () => Promise<void>;
  toggleGlass: () => Promise<void>;
  toggleFx: () => Promise<void>;
  setMonoFont: (font: string | null) => Promise<void>;
  saveCurrentSettings: () => void;
}

function buildSettingsSnapshot(state: SkinState): AppSettings {
  const skinToPersist = state.isPreviewing ? state.committedSkin : state.activeSkin;
  return {
    skinId: skinToPersist.meta.id,
    locale: useI18nStore.getState().preference,
    glassEnabled: state.glassEnabled,
    fxEnabled: state.fxEnabled,
    monoFont: state.monoFont,
  };
}

function persistSnapshot(state: SkinState): void {
  void settingsSave(buildSettingsSnapshot(state)).catch(() => {});
}

export const useSkinStore = create<SkinState>((set, get) => ({
  activeSkin: obsidianProSkin,
  committedSkin: obsidianProSkin,
  isPreviewing: false,
  glassEnabled: true,
  fxEnabled: true,
  monoFont: null,

  hydrateFromSettings: async (settings) => {
    const skin = findSkinById(settings.skinId);
    const monoFont = settings.monoFont?.trim() ? settings.monoFont.trim() : null;
    set({
      activeSkin: skin,
      committedSkin: skin,
      isPreviewing: false,
      glassEnabled: settings.glassEnabled,
      fxEnabled: settings.fxEnabled,
      monoFont,
    });
    await applySkin(
      skin,
      settings.glassEnabled,
      settings.fxEnabled,
      getCurrentWindowLabel(),
      monoFont,
    );
  },

  setSkin: async (skin) => {
    const { glassEnabled, fxEnabled, monoFont } = get();
    set({ activeSkin: skin, committedSkin: skin, isPreviewing: false });
    persistSnapshot(get());
    await applySkin(skin, glassEnabled, fxEnabled, getCurrentWindowLabel(), monoFont);
  },

  setSkinById: async (skinId) => {
    await get().setSkin(findSkinById(skinId));
  },

  previewSkinById: async (skinId) => {
    const skin = findSkinById(skinId);
    const { glassEnabled, fxEnabled, monoFont } = get();
    set({ activeSkin: skin, isPreviewing: true });
    await applySkin(skin, glassEnabled, fxEnabled, getCurrentWindowLabel(), monoFont);
  },

  commitPreview: () => {
    const { activeSkin } = get();
    set({ committedSkin: activeSkin, isPreviewing: false });
    persistSnapshot(get());
  },

  cancelPreview: async () => {
    const { committedSkin, activeSkin, glassEnabled, fxEnabled, monoFont } = get();
    const changed = activeSkin.meta.id !== committedSkin.meta.id;
    set({ activeSkin: committedSkin, isPreviewing: false });
    if (changed) {
      await applySkin(committedSkin, glassEnabled, fxEnabled, getCurrentWindowLabel(), monoFont);
    }
  },

  toggleGlass: async () => {
    const { activeSkin, glassEnabled, fxEnabled, monoFont } = get();
    const next = !glassEnabled;
    set({ glassEnabled: next });
    persistSnapshot(get());
    await applySkin(activeSkin, next, fxEnabled, getCurrentWindowLabel(), monoFont);
  },

  toggleFx: async () => {
    const { activeSkin, glassEnabled, fxEnabled, monoFont } = get();
    const next = !fxEnabled;
    set({ fxEnabled: next });
    persistSnapshot(get());
    await applySkin(activeSkin, glassEnabled, next, getCurrentWindowLabel(), monoFont);
  },

  setMonoFont: async (rawFont) => {
    const monoFont = rawFont?.trim() ? rawFont.trim() : null;
    const { activeSkin, glassEnabled, fxEnabled } = get();
    set({ monoFont });
    persistSnapshot(get());
    await applySkin(activeSkin, glassEnabled, fxEnabled, getCurrentWindowLabel(), monoFont);
  },

  saveCurrentSettings: () => {
    persistSnapshot(get());
  },
}));
