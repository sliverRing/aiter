// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

let fullscreenMock = false;

vi.mock('@/core/ipc', () => ({
  getCurrentWindowLabel: () => 'main',
  isCurrentWindowFullscreen: vi.fn(async () => fullscreenMock),
  onWindowResized: vi.fn(async () => () => {}),
  windowSetVibrancy: vi.fn(async () => {}),
  windowMarkScratch: vi.fn(async () => {}),
  windowSetTitle: vi.fn(async () => {}),
  settingsSave: vi.fn(async () => {}),
  openExternalUrl: vi.fn(async () => {}),
  platformGetStatus: vi.fn(async () => null),
  presetsDetect: vi.fn(async () => ({})),
  presetsList: vi.fn(async () => []),
  presetsInstallRecipes: vi.fn(async () => []),
  normalizeIpcError: (err: unknown) => ({
    code: 'INTERNAL_ERROR',
    message: err instanceof Error ? err.message : String(err),
    params: null,
  }),
}));

import { SettingsModal } from '@/features/settings';
import { useWorkspaceStore } from '@/features/workspace';
import { ShortcutsModal } from './ShortcutsModal';
import { Titlebar } from './Titlebar';

describe('ShortcutsModal, Titlebar button replacement, and SettingsModal tab cleanup', () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    fullscreenMock = false;
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    Object.defineProperty(window.navigator, 'platform', {
      value: 'MacIntel',
      configurable: true,
    });
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    useWorkspaceStore.setState({
      workspaceKind: 'local-project',
      projectRoot: '/repo/aiter',
      settingsOpen: false,
      settingsTab: 'general',
      shortcutsModalOpen: false,
      shortcutsInitialContext: null,
    });
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    host.remove();
    document.body.innerHTML = '';
  });

  it('replaces Titlebar skin-switcher with shortcuts button, removes Settings shortcuts tab, and filters by scene + key chord', async () => {
    await act(async () => {
      root.render(
        <div>
          <Titlebar />
          <SettingsModal />
          <ShortcutsModal />
        </div>,
      );
    });

    const shortcutsBtn = host.querySelector<HTMLButtonElement>(
      'button[aria-label="快捷键速查"], button[aria-label="Keyboard Shortcuts"]',
    );
    const skinBtn = host.querySelector<HTMLButtonElement>(
      'button[aria-label="切换皮肤"], button[aria-label="Switch Skin"]',
    );
    expect(shortcutsBtn).toBeNull();
    expect(skinBtn).toBeNull();

    // Windowed macOS reserves traffic-light space; fullscreen collapses it cleanly
    const trafficSpacer = host.querySelector<HTMLDivElement>('[data-traffic-spacer="true"]');
    expect(trafficSpacer?.style.width).toBe('var(--dim-traffic-lights-safe-w, 76px)');
    fullscreenMock = true;
    await act(async () => {
      window.dispatchEvent(new Event('resize'));
      await Promise.resolve();
    });
    expect(trafficSpacer?.style.width).toBe('2px');

    // Settings modal no longer renders a Shortcuts tab
    await act(async () => {
      useWorkspaceStore.getState().openSettings('general');
    });
    const settingsNavButtons = Array.from(
      document.body.querySelectorAll<HTMLButtonElement>('aside button'),
    ).map((b) => b.textContent?.trim());
    expect(settingsNavButtons).toEqual(['General', 'Appearance', 'CLI & Snippets', 'Advanced']);

    // Open ShortcutsModal pre-contextualized to Database Workbench
    await act(async () => {
      useWorkspaceStore.getState().openShortcutsModal('database');
    });
    const sceneBadge = document.body.querySelector('[data-detected-scene="database"]');
    expect(sceneBadge).not.toBeNull();
    expect(document.body.querySelector('[data-shortcut-entry="ctx.dbGridMove"]')).not.toBeNull();

    // Live key-chord reverse lookup
    const recordBtn = document.body.querySelector<HTMLButtonElement>(
      '[data-record-shortcut-btn="true"]',
    );
    expect(recordBtn).not.toBeNull();
    await act(async () => {
      recordBtn?.click();
    });
    await act(async () => {
      window.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'd',
          code: 'KeyD',
          metaKey: true,
          bubbles: true,
          cancelable: true,
        }),
      );
    });
    expect(
      document.body.querySelector('[data-shortcut-action="terminal.splitRight"]'),
    ).not.toBeNull();
  });
});
