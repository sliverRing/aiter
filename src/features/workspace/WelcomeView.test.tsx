import { renderToString } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/core/ipc', () => ({
  getCurrentWindowLabel: () => 'main',
  pickProjectFolder: vi.fn(() => Promise.resolve(null)),
  projectGetConfig: vi.fn(() => Promise.resolve(null)),
  projectListRecent: vi.fn(() => Promise.resolve([])),
  projectRemoveRecent: vi.fn(() => Promise.resolve()),
  projectSaveConfig: vi.fn(() => Promise.resolve()),
  windowOpenProject: vi.fn(() =>
    Promise.resolve({ windowLabel: 'main', created: false, projectRoot: '/repo/aiter' }),
  ),
  windowRegisterProject: vi.fn(() => Promise.resolve(null)),
  windowMarkDbWorkbench: vi.fn(() => Promise.resolve()),
  windowMarkScratch: vi.fn(() => Promise.resolve()),
  windowSetTitle: vi.fn(() => Promise.resolve()),
  windowSetVibrancy: vi.fn(() => Promise.resolve()),
  settingsSave: vi.fn(() => Promise.resolve()),
}));

vi.mock('zustand', async () => {
  const React = await import('react');
  const actual = await vi.importActual<typeof import('zustand')>('zustand');
  const { createStore } =
    await vi.importActual<typeof import('zustand/vanilla')>('zustand/vanilla');
  const buildStore = <T,>(initializer: import('zustand/vanilla').StateCreator<T>) => {
    const api = createStore<T>(initializer);
    const useBound = <U = T>(selector: (state: T) => U = (s) => s as unknown as U) =>
      React.useSyncExternalStore(
        api.subscribe,
        () => selector(api.getState()),
        () => selector(api.getState()),
      );
    return Object.assign(useBound, api);
  };
  return {
    ...actual,
    create: <T,>(initializer?: import('zustand/vanilla').StateCreator<T>) =>
      initializer ? buildStore(initializer) : buildStore,
  };
});

import type { ProjectSummary } from '@/core/contracts/generated';
import { useI18nStore } from '@/core/i18n';
import { findSkinById, useSkinStore } from '@/skins';
import { useWorkspaceStore } from './store';
import { WelcomeView } from './WelcomeView';

const RECENT_PROJECTS: ProjectSummary[] = [
  {
    path: '/Volumes/disk/projects/aiter',
    name: 'aiter',
    lastOpenedAt: '2026-11-24T00:00:00Z',
    gitBranch: 'main',
    exists: true,
  },
  {
    path: '/Volumes/disk/projects/beetle',
    name: 'beetle',
    lastOpenedAt: '2026-11-23T00:00:00Z',
    gitBranch: '0.1.0-esp-real-time-voice',
    exists: true,
  },
];

describe('WelcomeView layout and styling', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useI18nStore.getState().setPreference('zh-CN');
    useSkinStore.setState((s) => ({
      ...s,
      activeSkin: findSkinById('warm-paper') ?? s.activeSkin,
    }));
    useWorkspaceStore.setState({
      workspaceKind: 'welcome',
      homeDir: '/Users/tester',
      recentProjects: RECENT_PROJECTS,
      settingsOpen: false,
      skinSwitcherOpen: false,
    });
  });

  it('renders side-by-side CTA buttons, background-free recent list, and 32px folder icons', () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const html = renderToString(<WelcomeView />);

    expect(errorSpy).not.toHaveBeenCalled();

    const ctaGridMatch = html.match(
      /<div class="grid grid-cols-1 gap-3 sm:grid-cols-2">[\s\S]*?<\/div>/,
    );
    expect(ctaGridMatch).not.toBeNull();
    const ctaGridHtml = ctaGridMatch?.[0] ?? '';
    expect(ctaGridHtml).toContain('welcome-cta-flat');
    expect(ctaGridHtml).toContain('welcome-cta-secondary');
    expect(ctaGridHtml).toContain('打开项目文件夹');
    expect(ctaGridHtml).toContain('数据库工作台');
    expect(ctaGridHtml).toContain('打开通用终端 (~)');
    expect(ctaGridHtml).toContain('SSH 远程工作台');

    const recentSectionMatch = html.match(/<section[\s\S]*?<\/section>/);
    expect(recentSectionMatch).not.toBeNull();
    const recentSectionHtml = recentSectionMatch?.[0] ?? '';
    expect(recentSectionHtml).not.toContain('skin-card-section');
    expect(recentSectionHtml).toContain('最近打开');
    expect(recentSectionHtml).toContain('width="32" height="32"');
    expect(recentSectionHtml).toContain('border border-subtle bg-hover');
    expect(recentSectionHtml).not.toContain('bg-sidebar');

    errorSpy.mockRestore();
  });
});
