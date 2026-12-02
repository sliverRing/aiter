import { beforeEach, describe, expect, it, vi } from 'vitest';

const ipcMocks = vi.hoisted(() => ({
  settingsSave: vi.fn(() => Promise.resolve()),
  windowSetVibrancy: vi.fn(() => Promise.resolve()),
}));

vi.mock('@/core/ipc', () => ({
  getCurrentWindowLabel: () => 'main',
  settingsSave: ipcMocks.settingsSave,
  windowSetVibrancy: ipcMocks.windowSetVibrancy,
}));

import type { AppSettings } from '@/core/contracts/generated';
import { obsidianProSkin } from './presets/obsidian-pro';
import { BUILTIN_SKINS } from './presets/registry';
import { DEFAULT_QUICK_TERMINAL_HOTKEY, DEFAULT_TERMINAL_FONT_SIZE, useSkinStore } from './store';

const BASE_SETTINGS: AppSettings = {
  skinId: obsidianProSkin.meta.id,
  locale: 'zh-CN',
  glassEnabled: true,
  fxEnabled: true,
  monoFont: null,
  terminalFontSize: 13,
  terminalLineHeight: 1.25,
  terminalScrollback: 10_000,
  terminalCursorStyle: 'block',
  terminalCursorBlink: true,
  copyOnSelect: false,
  trayEnabled: true,
  quickTerminalEnabled: true,
  quickTerminalHotkey: DEFAULT_QUICK_TERMINAL_HOTKEY,
  quickTerminalHideOnBlur: true,
  quickTerminalWidth: 860,
  quickTerminalHeight: 460,
  formatOnSave: false,
  editorVimMode: false,
  lspEnabled: true,
  lspIdleTimeoutSecs: 300,
  allowScrollbackClear: false,
  macOptionIsMeta: true,
  terminalMinContrast: 1,
  backgroundEnabled: false,
  backgroundPath: null,
  backgroundKind: 'image',
  backgroundCoverage: 'full',
  backgroundFit: 'cover',
  backgroundBlurPx: 0,
  backgroundOpacity: 0.28,
  omniAutoMountEnabled: true,
};

describe('useSkinStore preview echo protection and terminal clamps', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    await useSkinStore.getState().hydrateFromSettings(BASE_SETTINGS);
  });

  it('preserves active preview when hydrateFromSettings echoes same committedSkin', async () => {
    const previewTarget = BUILTIN_SKINS[1];
    expect(previewTarget).toBeDefined();
    if (!previewTarget) return;

    await useSkinStore.getState().previewSkinById(previewTarget.meta.id);
    expect(useSkinStore.getState().isPreviewing).toBe(true);
    expect(useSkinStore.getState().activeSkin.meta.id).toBe(previewTarget.meta.id);

    await useSkinStore.getState().hydrateFromSettings({ ...BASE_SETTINGS, glassEnabled: false });
    expect(useSkinStore.getState().isPreviewing).toBe(true);
    expect(useSkinStore.getState().activeSkin.meta.id).toBe(previewTarget.meta.id);
    expect(useSkinStore.getState().glassEnabled).toBe(false);

    await useSkinStore.getState().cancelPreview();
    expect(useSkinStore.getState().isPreviewing).toBe(false);
    expect(useSkinStore.getState().activeSkin.meta.id).toBe(BASE_SETTINGS.skinId);

    await useSkinStore.getState().previewSkinById(previewTarget.meta.id);
    useSkinStore.getState().commitPreview();
    expect(useSkinStore.getState().isPreviewing).toBe(false);
    expect(useSkinStore.getState().committedSkin.meta.id).toBe(previewTarget.meta.id);
    expect(ipcMocks.settingsSave).toHaveBeenCalled();
  });

  it('clamps font size, line height, and scrollback bounds', () => {
    expect(useSkinStore.getState().stepTerminalFontSize(99)).toBe(28);
    expect(useSkinStore.getState().stepTerminalFontSize(-99)).toBe(10);
    expect(useSkinStore.getState().resetTerminalFontSize()).toBe(DEFAULT_TERMINAL_FONT_SIZE);

    useSkinStore.getState().setTerminalLineHeight(5);
    expect(useSkinStore.getState().terminalLineHeight).toBe(2);
    useSkinStore.getState().setTerminalLineHeight(0.4);
    expect(useSkinStore.getState().terminalLineHeight).toBe(1);

    useSkinStore.getState().setTerminalScrollback(999_999);
    expect(useSkinStore.getState().terminalScrollback).toBe(50_000);
    useSkinStore.getState().setTerminalScrollback(50);
    expect(useSkinStore.getState().terminalScrollback).toBe(1_000);

    useSkinStore.getState().setTerminalMinContrast(0.2);
    expect(useSkinStore.getState().terminalMinContrast).toBe(1);
    useSkinStore.getState().setTerminalMinContrast(9.5);
    expect(useSkinStore.getState().terminalMinContrast).toBe(7);

    useSkinStore.getState().setMacOptionIsMeta(false);
    expect(useSkinStore.getState().macOptionIsMeta).toBe(false);
  });

  it('forces glassEnabled to false on non-macOS hosts even when saved settings request glass', async () => {
    const origNav = globalThis.navigator;
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: { platform: 'Win32', userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' },
    });
    try {
      await useSkinStore.getState().hydrateFromSettings({ ...BASE_SETTINGS, glassEnabled: true });
      expect(useSkinStore.getState().glassEnabled).toBe(false);
    } finally {
      Object.defineProperty(globalThis, 'navigator', {
        configurable: true,
        value: origNav,
      });
    }
  });
});
