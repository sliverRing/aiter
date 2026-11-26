// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, vi } from 'vitest';

const ipcMocks = vi.hoisted(() => ({
  pickBackgroundMediaFile: vi.fn<() => Promise<string | null>>(),
  settingsInspectBackgroundMedia: vi.fn(async (path: string) => ({
    path,
    fileName: 'cyber-loop.mp4',
    kind: 'video' as const,
    mimeType: 'video/mp4',
    sizeBytes: 12_582_912n,
  })),
  settingsReadBackgroundBytes: vi.fn(async () => new Uint8Array([1, 2, 3, 4]).buffer),
  settingsSave: vi.fn(async () => {}),
}));

vi.mock('@/core/ipc', () => ({
  getCurrentWindowLabel: () => 'main',
  windowSetVibrancy: vi.fn(async () => {}),
  normalizeIpcError: (err: unknown) => ({
    code: 'INTERNAL_ERROR',
    message: err instanceof Error ? err.message : String(err),
    params: null,
  }),
  pickBackgroundMediaFile: ipcMocks.pickBackgroundMediaFile,
  settingsInspectBackgroundMedia: ipcMocks.settingsInspectBackgroundMedia,
  settingsReadBackgroundBytes: ipcMocks.settingsReadBackgroundBytes,
  settingsSave: ipcMocks.settingsSave,
}));

import { CustomBackgroundStage } from '@/design-system/primitives';
import { useSkinStore } from '@/skins';
import { BackgroundSettingsSection } from './BackgroundSettingsSection';

describe('BackgroundSettingsSection & CustomBackgroundStage', () => {
  it('toggles smooth accordion, picks media, switches coverage/fit, and updates blur/opacity sliders', async () => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    ipcMocks.pickBackgroundMediaFile.mockResolvedValue('/tmp/cyber-loop.mp4');

    useSkinStore.setState({
      backgroundEnabled: false,
      backgroundPath: null,
      backgroundKind: 'image',
      backgroundCoverage: 'full',
      backgroundFit: 'cover',
      backgroundBlurPx: 0,
      backgroundOpacity: 0.28,
    });

    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);

    try {
      await act(async () => {
        root.render(
          <div>
            <CustomBackgroundStage slot="shell" />
            <CustomBackgroundStage slot="workspace" />
            <BackgroundSettingsSection />
          </div>,
        );
      });

      const accordion = host.querySelector<HTMLElement>('.accordion-grid');
      expect(accordion?.getAttribute('data-open')).toBe('false');

      // 1. Toggle switch ON
      const toggleSwitch = host.querySelector<HTMLButtonElement>('[role="switch"]');
      expect(toggleSwitch).not.toBeNull();
      await act(async () => {
        toggleSwitch?.click();
      });
      expect(accordion?.getAttribute('data-open')).toBe('true');

      // 2. Pick media file (video <= 40 MB)
      const pickBtn = host.querySelector<HTMLButtonElement>('[data-bg-pick-btn="true"]');
      expect(pickBtn).not.toBeNull();
      await act(async () => {
        pickBtn?.click();
      });
      expect(useSkinStore.getState().backgroundPath).toBe('/tmp/cyber-loop.mp4');
      expect(useSkinStore.getState().backgroundKind).toBe('video');
      expect(document.documentElement.getAttribute('data-custom-bg')).toBe('full');
      expect(host.querySelector('[data-custom-bg-slot="shell"]')).not.toBeNull();
      expect(host.querySelector('[data-custom-bg-slot="workspace"]')).toBeNull();

      // 3. Switch coverage to Workspace only
      const wsBtn = Array.from(host.querySelectorAll<HTMLButtonElement>('button')).find(
        (b) => b.textContent?.trim() === 'Workspace' || b.textContent?.trim() === '工作区',
      );
      expect(wsBtn).toBeDefined();
      await act(async () => {
        wsBtn?.click();
      });
      expect(useSkinStore.getState().backgroundCoverage).toBe('workspace');
      expect(document.documentElement.getAttribute('data-custom-bg')).toBe('workspace');
      expect(host.querySelector('[data-custom-bg-slot="shell"]')).toBeNull();
      expect(host.querySelector('[data-custom-bg-slot="workspace"]')).not.toBeNull();

      // 4. Switch stretch mode to Contain
      const containBtn = Array.from(host.querySelectorAll<HTMLButtonElement>('button')).find(
        (b) => b.textContent?.trim() === 'Contain' || b.textContent?.trim() === '等比完整',
      );
      expect(containBtn).toBeDefined();
      await act(async () => {
        containBtn?.click();
      });
      expect(useSkinStore.getState().backgroundFit).toBe('contain');

      // 5 & 6. Sliders for Blur and Opacity exist and respond
      const sliders = host.querySelectorAll<HTMLInputElement>('input[type="range"]');
      expect(sliders.length).toBe(2);
      await act(async () => {
        useSkinStore.getState().setBackgroundBlurPx(12);
        useSkinStore.getState().setBackgroundOpacity(0.55);
      });
      expect(host.textContent).toContain('12px');
      expect(host.textContent).toContain('55%');
    } finally {
      await act(async () => {
        root.unmount();
      });
      host.remove();
    }
  });
});
