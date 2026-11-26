import { create } from 'zustand';

import type {
  AppSettings,
  BackgroundCoverage,
  BackgroundFit,
  BackgroundMediaKind,
  SkinDefinition,
  StartupBehavior,
  TerminalCursorStyle,
} from '@/core/contracts/generated';
import { useI18nStore } from '@/core/i18n';
import { getCurrentWindowLabel, settingsSave } from '@/core/ipc';
import { applySkin, syncCustomBackgroundDom } from './engine';
import { obsidianProSkin } from './presets/obsidian-pro';
import { findSkinById } from './presets/registry';

export const DEFAULT_TERMINAL_FONT_SIZE = 13;
export const DEFAULT_TERMINAL_LINE_HEIGHT = 1.25;
export const DEFAULT_TERMINAL_SCROLLBACK = 10_000;
export const DEFAULT_QUICK_TERMINAL_HOTKEY = 'Alt+Space';
export const DEFAULT_QUICK_TERMINAL_WIDTH = 860;
export const DEFAULT_QUICK_TERMINAL_HEIGHT = 460;
export const DEFAULT_LSP_IDLE_TIMEOUT_SECS = 300;

interface SkinState {
  activeSkin: SkinDefinition;
  committedSkin: SkinDefinition;
  isPreviewing: boolean;
  glassEnabled: boolean;
  fxEnabled: boolean;
  monoFont: string | null;
  terminalFontSize: number;
  terminalLineHeight: number;
  terminalScrollback: number;
  terminalCursorStyle: TerminalCursorStyle;
  terminalCursorBlink: boolean;
  copyOnSelect: boolean;
  inheritPaneCwd: boolean;
  startupBehavior: StartupBehavior;
  trayEnabled: boolean;
  quickTerminalEnabled: boolean;
  quickTerminalHotkey: string;
  quickTerminalHideOnBlur: boolean;
  quickTerminalWidth: number;
  quickTerminalHeight: number;
  formatOnSave: boolean;
  editorVimMode: boolean;
  lspEnabled: boolean;
  lspIdleTimeoutSecs: number;
  allowScrollbackClear: boolean;
  macOptionIsMeta: boolean;
  terminalMinContrast: number;
  backgroundEnabled: boolean;
  backgroundPath: string | null;
  backgroundKind: BackgroundMediaKind;
  backgroundCoverage: BackgroundCoverage;
  backgroundFit: BackgroundFit;
  backgroundBlurPx: number;
  backgroundOpacity: number;
  hydrateFromSettings: (settings: AppSettings) => Promise<void>;
  setSkin: (skin: SkinDefinition) => Promise<void>;
  setSkinById: (skinId: string) => Promise<void>;
  previewSkinById: (skinId: string) => Promise<void>;
  commitPreview: () => void;
  cancelPreview: () => Promise<void>;
  toggleGlass: () => Promise<void>;
  toggleFx: () => Promise<void>;
  setMonoFont: (font: string | null) => Promise<void>;
  setTerminalFontSize: (size: number) => void;
  stepTerminalFontSize: (delta: number) => number;
  resetTerminalFontSize: () => number;
  setTerminalLineHeight: (lineHeight: number) => void;
  setTerminalScrollback: (scrollback: number) => void;
  setTerminalCursorStyle: (style: TerminalCursorStyle) => void;
  setTerminalCursorBlink: (blink: boolean) => void;
  setCopyOnSelect: (enabled: boolean) => void;
  setInheritPaneCwd: (enabled: boolean) => void;
  setStartupBehavior: (behavior: StartupBehavior) => void;
  setTrayEnabled: (enabled: boolean) => Promise<void>;
  setQuickTerminalEnabled: (enabled: boolean) => Promise<void>;
  setQuickTerminalHotkey: (hotkey: string) => Promise<void>;
  setQuickTerminalHideOnBlur: (hide: boolean) => void;
  setQuickTerminalSize: (width: number, height: number) => void;
  setFormatOnSave: (enabled: boolean) => void;
  setEditorVimMode: (enabled: boolean) => void;
  setLspEnabled: (enabled: boolean) => void;
  setLspIdleTimeoutSecs: (secs: number) => void;
  setAllowScrollbackClear: (allow: boolean) => void;
  setMacOptionIsMeta: (enabled: boolean) => void;
  setTerminalMinContrast: (ratio: number) => void;
  setBackgroundEnabled: (enabled: boolean) => void;
  setBackgroundMedia: (path: string, kind: BackgroundMediaKind) => void;
  clearBackgroundMedia: () => void;
  setBackgroundCoverage: (coverage: BackgroundCoverage) => void;
  setBackgroundFit: (fit: BackgroundFit) => void;
  setBackgroundBlurPx: (blurPx: number) => void;
  setBackgroundOpacity: (opacity: number) => void;
  saveCurrentSettings: () => void;
}

function clampFontSize(size: number): number {
  return Math.min(28, Math.max(10, Math.round(size)));
}

function clampLineHeight(lh: number): number {
  if (!Number.isFinite(lh)) return DEFAULT_TERMINAL_LINE_HEIGHT;
  return Math.round(Math.min(2, Math.max(1, lh)) * 100) / 100;
}

function clampScrollback(lines: number): number {
  if (!Number.isFinite(lines)) return DEFAULT_TERMINAL_SCROLLBACK;
  return Math.min(50_000, Math.max(1_000, Math.round(lines)));
}

function clampQuickWidth(width: number): number {
  if (!Number.isFinite(width)) return DEFAULT_QUICK_TERMINAL_WIDTH;
  return Math.min(1600, Math.max(520, Math.round(width)));
}

function clampQuickHeight(height: number): number {
  if (!Number.isFinite(height)) return DEFAULT_QUICK_TERMINAL_HEIGHT;
  return Math.min(1000, Math.max(260, Math.round(height)));
}

function clampLspIdleTimeout(secs: number): number {
  if (!Number.isFinite(secs)) return DEFAULT_LSP_IDLE_TIMEOUT_SECS;
  return Math.min(3600, Math.max(60, Math.round(secs)));
}

function clampMinContrast(ratio: number): number {
  if (!Number.isFinite(ratio)) return 1;
  return Math.round(Math.min(7, Math.max(1, ratio)) * 10) / 10;
}

function clampBgBlur(px: number): number {
  if (!Number.isFinite(px)) return 0;
  return Math.round(Math.min(40, Math.max(0, px)));
}

function clampBgOpacity(opacity: number): number {
  if (!Number.isFinite(opacity)) return 0.28;
  return Math.round(Math.min(1, Math.max(0.05, opacity)) * 100) / 100;
}

function buildSettingsSnapshot(state: SkinState): AppSettings {
  const skinToPersist = state.isPreviewing ? state.committedSkin : state.activeSkin;
  return {
    skinId: skinToPersist.meta.id,
    locale: useI18nStore.getState().preference,
    glassEnabled: state.glassEnabled,
    fxEnabled: state.fxEnabled,
    monoFont: state.monoFont,
    terminalFontSize: state.terminalFontSize,
    terminalLineHeight: state.terminalLineHeight,
    terminalScrollback: state.terminalScrollback,
    terminalCursorStyle: state.terminalCursorStyle,
    terminalCursorBlink: state.terminalCursorBlink,
    copyOnSelect: state.copyOnSelect,
    inheritPaneCwd: state.inheritPaneCwd,
    startupBehavior: state.startupBehavior,
    trayEnabled: state.trayEnabled,
    quickTerminalEnabled: state.quickTerminalEnabled,
    quickTerminalHotkey: state.quickTerminalHotkey,
    quickTerminalHideOnBlur: state.quickTerminalHideOnBlur,
    quickTerminalWidth: state.quickTerminalWidth,
    quickTerminalHeight: state.quickTerminalHeight,
    formatOnSave: state.formatOnSave,
    editorVimMode: state.editorVimMode,
    lspEnabled: state.lspEnabled,
    lspIdleTimeoutSecs: state.lspIdleTimeoutSecs,
    allowScrollbackClear: state.allowScrollbackClear,
    macOptionIsMeta: state.macOptionIsMeta,
    terminalMinContrast: state.terminalMinContrast,
    backgroundEnabled: state.backgroundEnabled,
    backgroundPath: state.backgroundPath,
    backgroundKind: state.backgroundKind,
    backgroundCoverage: state.backgroundCoverage,
    backgroundFit: state.backgroundFit,
    backgroundBlurPx: state.backgroundBlurPx,
    backgroundOpacity: state.backgroundOpacity,
  };
}

let sliderPersistTimer: ReturnType<typeof setTimeout> | null = null;

function persistSnapshot(state: SkinState): Promise<void> {
  if (sliderPersistTimer !== null) {
    clearTimeout(sliderPersistTimer);
    sliderPersistTimer = null;
  }
  return settingsSave(buildSettingsSnapshot(state)).catch(() => {});
}

function persistSnapshotDebounced(getState: () => SkinState): void {
  if (sliderPersistTimer !== null) clearTimeout(sliderPersistTimer);
  sliderPersistTimer = setTimeout(() => {
    sliderPersistTimer = null;
    void settingsSave(buildSettingsSnapshot(getState())).catch(() => {});
  }, 180);
}

function persistSnapshotStrict(state: SkinState): Promise<void> {
  return settingsSave(buildSettingsSnapshot(state));
}

export const useSkinStore = create<SkinState>((set, get) => ({
  activeSkin: obsidianProSkin,
  committedSkin: obsidianProSkin,
  isPreviewing: false,
  glassEnabled: true,
  fxEnabled: true,
  monoFont: null,
  terminalFontSize: DEFAULT_TERMINAL_FONT_SIZE,
  terminalLineHeight: DEFAULT_TERMINAL_LINE_HEIGHT,
  terminalScrollback: DEFAULT_TERMINAL_SCROLLBACK,
  terminalCursorStyle: 'block',
  terminalCursorBlink: true,
  copyOnSelect: false,
  inheritPaneCwd: true,
  startupBehavior: 'restore-last',
  trayEnabled: true,
  quickTerminalEnabled: true,
  quickTerminalHotkey: DEFAULT_QUICK_TERMINAL_HOTKEY,
  quickTerminalHideOnBlur: true,
  quickTerminalWidth: DEFAULT_QUICK_TERMINAL_WIDTH,
  quickTerminalHeight: DEFAULT_QUICK_TERMINAL_HEIGHT,
  formatOnSave: false,
  editorVimMode: false,
  lspEnabled: true,
  lspIdleTimeoutSecs: DEFAULT_LSP_IDLE_TIMEOUT_SECS,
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

  hydrateFromSettings: async (settings) => {
    const skin = findSkinById(settings.skinId);
    const prev = get();
    const keepPreview = prev.isPreviewing && prev.committedSkin.meta.id === skin.meta.id;
    const effectiveActiveSkin = keepPreview ? prev.activeSkin : skin;
    const monoFont = settings.monoFont?.trim() ? settings.monoFont.trim() : null;
    const hotkey = settings.quickTerminalHotkey?.trim()
      ? settings.quickTerminalHotkey.trim()
      : DEFAULT_QUICK_TERMINAL_HOTKEY;
    const bgEnabled = settings.backgroundEnabled ?? false;
    const bgPath = settings.backgroundPath?.trim() ? settings.backgroundPath.trim() : null;
    const bgCoverage = settings.backgroundCoverage ?? 'full';
    set({
      activeSkin: effectiveActiveSkin,
      committedSkin: skin,
      isPreviewing: keepPreview,
      glassEnabled: settings.glassEnabled,
      fxEnabled: settings.fxEnabled,
      monoFont,
      terminalFontSize: clampFontSize(settings.terminalFontSize ?? DEFAULT_TERMINAL_FONT_SIZE),
      terminalLineHeight: clampLineHeight(
        settings.terminalLineHeight ?? DEFAULT_TERMINAL_LINE_HEIGHT,
      ),
      terminalScrollback: clampScrollback(
        settings.terminalScrollback ?? DEFAULT_TERMINAL_SCROLLBACK,
      ),
      terminalCursorStyle: settings.terminalCursorStyle ?? 'block',
      terminalCursorBlink: settings.terminalCursorBlink ?? true,
      copyOnSelect: settings.copyOnSelect ?? false,
      inheritPaneCwd: settings.inheritPaneCwd ?? true,
      startupBehavior: settings.startupBehavior ?? 'restore-last',
      trayEnabled: settings.trayEnabled ?? true,
      quickTerminalEnabled: settings.quickTerminalEnabled ?? true,
      quickTerminalHotkey: hotkey,
      quickTerminalHideOnBlur: settings.quickTerminalHideOnBlur ?? true,
      quickTerminalWidth: clampQuickWidth(
        settings.quickTerminalWidth ?? DEFAULT_QUICK_TERMINAL_WIDTH,
      ),
      quickTerminalHeight: clampQuickHeight(
        settings.quickTerminalHeight ?? DEFAULT_QUICK_TERMINAL_HEIGHT,
      ),
      formatOnSave: settings.formatOnSave ?? false,
      editorVimMode: settings.editorVimMode ?? false,
      lspEnabled: settings.lspEnabled ?? true,
      lspIdleTimeoutSecs: clampLspIdleTimeout(
        settings.lspIdleTimeoutSecs ?? DEFAULT_LSP_IDLE_TIMEOUT_SECS,
      ),
      allowScrollbackClear: settings.allowScrollbackClear ?? false,
      macOptionIsMeta: settings.macOptionIsMeta ?? true,
      terminalMinContrast: clampMinContrast(settings.terminalMinContrast ?? 1),
      backgroundEnabled: bgEnabled,
      backgroundPath: bgPath,
      backgroundKind: settings.backgroundKind ?? 'image',
      backgroundCoverage: bgCoverage,
      backgroundFit: settings.backgroundFit ?? 'cover',
      backgroundBlurPx: clampBgBlur(settings.backgroundBlurPx ?? 0),
      backgroundOpacity: clampBgOpacity(settings.backgroundOpacity ?? 0.28),
    });
    syncCustomBackgroundDom(bgEnabled, Boolean(bgPath), bgCoverage);
    await applySkin(
      effectiveActiveSkin,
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

  setTerminalFontSize: (size) => {
    set({ terminalFontSize: clampFontSize(size) });
    persistSnapshot(get());
  },

  stepTerminalFontSize: (delta) => {
    const next = clampFontSize(get().terminalFontSize + delta);
    set({ terminalFontSize: next });
    persistSnapshot(get());
    return next;
  },

  resetTerminalFontSize: () => {
    set({ terminalFontSize: DEFAULT_TERMINAL_FONT_SIZE });
    persistSnapshot(get());
    return DEFAULT_TERMINAL_FONT_SIZE;
  },

  setTerminalLineHeight: (lineHeight) => {
    set({ terminalLineHeight: clampLineHeight(lineHeight) });
    persistSnapshot(get());
  },

  setTerminalScrollback: (scrollback) => {
    set({ terminalScrollback: clampScrollback(scrollback) });
    persistSnapshot(get());
  },

  setTerminalCursorStyle: (terminalCursorStyle) => {
    set({ terminalCursorStyle });
    persistSnapshot(get());
  },

  setTerminalCursorBlink: (terminalCursorBlink) => {
    set({ terminalCursorBlink });
    persistSnapshot(get());
  },

  setCopyOnSelect: (copyOnSelect) => {
    set({ copyOnSelect });
    persistSnapshot(get());
  },

  setInheritPaneCwd: (inheritPaneCwd) => {
    set({ inheritPaneCwd });
    void persistSnapshot(get());
  },

  setStartupBehavior: (startupBehavior) => {
    set({ startupBehavior });
    void persistSnapshot(get());
  },

  setTrayEnabled: (trayEnabled) => {
    set({ trayEnabled });
    return persistSnapshotStrict(get());
  },

  setQuickTerminalEnabled: async (quickTerminalEnabled) => {
    set({ quickTerminalEnabled });
    await persistSnapshotStrict(get());
  },

  setQuickTerminalHotkey: async (rawHotkey) => {
    const normalized = rawHotkey.trim() || DEFAULT_QUICK_TERMINAL_HOTKEY;
    set({ quickTerminalHotkey: normalized });
    await persistSnapshotStrict(get());
  },

  setQuickTerminalHideOnBlur: (quickTerminalHideOnBlur) => {
    set({ quickTerminalHideOnBlur });
    void persistSnapshot(get());
  },

  setQuickTerminalSize: (width, height) => {
    set({
      quickTerminalWidth: clampQuickWidth(width),
      quickTerminalHeight: clampQuickHeight(height),
    });
    void persistSnapshot(get());
  },

  setFormatOnSave: (formatOnSave) => {
    set({ formatOnSave });
    void persistSnapshot(get());
  },

  setEditorVimMode: (editorVimMode) => {
    set({ editorVimMode });
    void persistSnapshot(get());
  },

  setLspEnabled: (lspEnabled) => {
    set({ lspEnabled });
    void persistSnapshot(get());
  },

  setLspIdleTimeoutSecs: (secs) => {
    set({ lspIdleTimeoutSecs: clampLspIdleTimeout(secs) });
    void persistSnapshot(get());
  },

  setAllowScrollbackClear: (allowScrollbackClear) => {
    set({ allowScrollbackClear });
    void persistSnapshot(get());
  },

  setMacOptionIsMeta: (macOptionIsMeta) => {
    set({ macOptionIsMeta });
    void persistSnapshot(get());
  },

  setTerminalMinContrast: (ratio) => {
    set({ terminalMinContrast: clampMinContrast(ratio) });
    void persistSnapshot(get());
  },

  setBackgroundEnabled: (backgroundEnabled) => {
    set({ backgroundEnabled });
    const s = get();
    syncCustomBackgroundDom(s.backgroundEnabled, Boolean(s.backgroundPath), s.backgroundCoverage);
    void persistSnapshot(s);
  },

  setBackgroundMedia: (rawPath, backgroundKind) => {
    const backgroundPath = rawPath.trim() || null;
    set({ backgroundPath, backgroundKind, backgroundEnabled: Boolean(backgroundPath) });
    const s = get();
    syncCustomBackgroundDom(s.backgroundEnabled, Boolean(s.backgroundPath), s.backgroundCoverage);
    void persistSnapshot(s);
  },

  clearBackgroundMedia: () => {
    set({ backgroundPath: null });
    const s = get();
    syncCustomBackgroundDom(s.backgroundEnabled, false, s.backgroundCoverage);
    void persistSnapshot(s);
  },

  setBackgroundCoverage: (backgroundCoverage) => {
    set({ backgroundCoverage });
    const s = get();
    syncCustomBackgroundDom(s.backgroundEnabled, Boolean(s.backgroundPath), s.backgroundCoverage);
    void persistSnapshot(s);
  },

  setBackgroundFit: (backgroundFit) => {
    set({ backgroundFit });
    void persistSnapshot(get());
  },

  setBackgroundBlurPx: (px) => {
    set({ backgroundBlurPx: clampBgBlur(px) });
    persistSnapshotDebounced(get);
  },

  setBackgroundOpacity: (opacity) => {
    set({ backgroundOpacity: clampBgOpacity(opacity) });
    persistSnapshotDebounced(get);
  },

  saveCurrentSettings: () => {
    void persistSnapshot(get());
  },
}));
