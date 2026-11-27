// @vitest-environment happy-dom
import { act } from 'react';
import { type Root, createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/core/ipc', () => ({
  getCurrentWindowLabel: () => 'main',
  windowSetVibrancy: vi.fn(async () => {}),
  settingsSave: vi.fn(async () => {}),
  clipboardWriteText: vi.fn(async () => {}),
  normalizeIpcError: (err: unknown) => ({
    code: 'INTERNAL_ERROR',
    message: err instanceof Error ? err.message : String(err),
    params: null,
  }),
  fsReadFile: vi.fn(async () => ({
    relPath: 'src/main.ts',
    content:
      'export async function boot(flag = true): Promise<number> {\n  return flag ? 42 : 0;\n}\n',
    sizeBytes: 86,
    truncated: false,
    isBinary: false,
    encoding: 'utf-8',
  })),
  fsReadFileChunk: vi.fn(),
  fsWriteFile: vi.fn(async () => {}),
  fsFormatFile: vi.fn(),
  gitDiffFile: vi.fn(async () => ({
    relPath: 'src/main.ts',
    originalContent: 'export const x = 1;\n',
    modifiedContent: 'export const x = 2;\n',
    unifiedPatch: '@@ -1 +1 @@\n-export const x = 1;\n+export const x = 2;\n',
    isBinary: false,
    truncated: false,
  })),
  gitCommitDiff: vi.fn(),
  gitDiscardFile: vi.fn(),
  gitApplyHunk: vi.fn(),
  lspDetect: vi.fn(async () => []),
  lspStart: vi.fn(),
  lspStop: vi.fn(),
  lspRpcSend: vi.fn(),
  ideBridgeSyncContext: vi.fn(async () => {}),
  windowDetachPeek: vi.fn(),
  dbConnectionsList: vi.fn(async () => []),
  dbDiscoverProjectSources: vi.fn(async () => []),
  dbDriverStatus: vi.fn(async () => []),
  dbMcpStatus: vi.fn(async () => null),
  platformGetStatus: vi.fn(async () => null),
  presetsDetect: vi.fn(async () => ({})),
  presetsList: vi.fn(async () => []),
  presetsInstallRecipes: vi.fn(async () => []),
}));

import { SettingsModal, SkinSwitcherModal } from '@/features/settings';
import { useWorkspaceStore } from '@/features/workspace';
import { BUILTIN_SKINS, useSkinStore } from '@/skins';
import { GlassPeekPanel } from './GlassPeekPanel';
import { usePeekStore } from './store';

describe('Real DOM client mount for CodeMirror editor, diff view, and settings across all 8 skins', () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    useWorkspaceStore.setState({
      projectRoot: '/repo/aiter',
      workspaceKind: 'local-project',
      settingsOpen: true,
      skinSwitcherOpen: true,
    });
    usePeekStore.getState().reset();
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    host.remove();
  });

  it('mounts CodeMirrorEditor, CodeMirrorDiffView, SettingsModal, and hot-swaps all 12 skins cleanly', async () => {
    await act(async () => {
      usePeekStore.setState({ projectRoot: '/repo/aiter' });
      await usePeekStore.getState().openFile('src/main.ts', { mode: 'code', line: 2 });
      root.render(
        <div>
          <GlassPeekPanel />
          <SettingsModal />
          <SkinSwitcherModal />
        </div>,
      );
    });
    await act(async () => {
      await import('./CodeMirrorEditor');
      await import('./CodeMirrorDiffView');
    });
    expect(host.querySelector('.cm-editor')).not.toBeNull();

    for (const skin of BUILTIN_SKINS) {
      await act(async () => {
        await useSkinStore.getState().setSkin(skin);
      });
      expect(host.querySelector('.cm-editor')).not.toBeNull();
    }

    await act(async () => {
      await usePeekStore.getState().setViewMode('diff');
    });
    expect(host.querySelector('.cm-editor')).not.toBeNull();
  });
});
