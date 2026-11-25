import { beforeEach, describe, expect, it, vi } from 'vitest';

const ipcMocks = vi.hoisted(() => ({
  fsReadFile: vi.fn(),
  fsWriteFile: vi.fn(),
  gitDiffFile: vi.fn(),
  gitDiscardFile: vi.fn(),
  gitStatus: vi.fn(),
  windowDetachPeek: vi.fn(),
}));

vi.mock('@/core/ipc', () => ({
  getCurrentWindowLabel: () => 'main',
  fsReadFile: ipcMocks.fsReadFile,
  fsWriteFile: ipcMocks.fsWriteFile,
  gitDiffFile: ipcMocks.gitDiffFile,
  gitDiscardFile: ipcMocks.gitDiscardFile,
  gitStatus: ipcMocks.gitStatus,
  windowDetachPeek: ipcMocks.windowDetachPeek,
  ptyKill: vi.fn(() => Promise.resolve()),
  ptyWrite: vi.fn(() => Promise.resolve()),
  ptyWriteBatch: vi.fn(() => Promise.resolve()),
  windowNotify: vi.fn(() => Promise.resolve()),
  settingsSave: vi.fn(() => Promise.resolve()),
  openExternalUrl: vi.fn(() => Promise.resolve()),
  fsCreateEntry: vi.fn(() => Promise.resolve()),
  fsReadDir: vi.fn(() => Promise.resolve([])),
  fsRenameEntry: vi.fn(() => Promise.resolve()),
  fsRevealInOs: vi.fn(() => Promise.resolve()),
  fsTrashEntry: vi.fn(() => Promise.resolve()),
  pickProjectFolder: vi.fn(() => Promise.resolve(null)),
  projectGetConfig: vi.fn(),
  projectListRecent: vi.fn(() => Promise.resolve([])),
  projectRemoveRecent: vi.fn(() => Promise.resolve()),
  projectSaveConfig: vi.fn(),
  windowOpenProject: vi.fn(),
  windowRegisterProject: vi.fn(() => Promise.resolve(null)),
  windowSetTitle: vi.fn(() => Promise.resolve()),
  normalizeIpcError: (err: unknown) => ({
    code: 'INTERNAL_ERROR' as const,
    message: err instanceof Error ? err.message : String(err),
    params: [],
  }),
}));

vi.mock('@/core/toast', () => ({
  showToast: vi.fn(),
  useToastStore: {
    getState: () => ({ showToast: vi.fn() }),
  },
}));

vi.mock('@/features/sidebar', () => ({
  useTreeStore: {
    getState: () => ({
      refreshGitStatus: vi.fn(() => Promise.resolve()),
      refreshAllExpanded: vi.fn(() => Promise.resolve()),
    }),
  },
}));

import { useWorkspaceStore } from '@/features/workspace';
import { usePeekStore } from './store';

describe('usePeekStore', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    usePeekStore.getState().reset();
    useWorkspaceStore.setState({ projectRoot: '/repo/aiter', confirmRequest: null });
    ipcMocks.gitStatus.mockResolvedValue({ isRepo: false, branch: null, entries: {} });
  });

  it('opens file, tracks dirty edits, saves, and toggles pinned mode', async () => {
    ipcMocks.fsReadFile.mockResolvedValueOnce({
      relPath: 'src/a.ts',
      content: 'const x = 1;\n',
      encoding: 'utf-8',
      isBinary: false,
      byteSize: 13,
      truncated: false,
    });

    await usePeekStore.getState().openFile('src/a.ts', { line: 4 });
    expect(usePeekStore.getState().isOpen).toBe(true);
    expect(usePeekStore.getState().targetLine).toBe(4);
    expect(usePeekStore.getState().isDirty).toBe(false);

    usePeekStore.getState().updateDraft('const x = 2;\n');
    expect(usePeekStore.getState().isDirty).toBe(true);

    ipcMocks.fsWriteFile.mockResolvedValueOnce(undefined);
    const saved = await usePeekStore.getState().saveFile();
    expect(saved).toBe(true);
    expect(ipcMocks.fsWriteFile).toHaveBeenCalledWith('/repo/aiter', 'src/a.ts', 'const x = 2;\n');
    expect(usePeekStore.getState().isDirty).toBe(false);
    expect(usePeekStore.getState().savedContent).toBe('const x = 2;\n');

    usePeekStore.getState().togglePinned();
    expect(usePeekStore.getState().presentation).toBe('pinned');
  });

  it('reloads silently when clean and flags disk conflict when dirty', async () => {
    ipcMocks.fsReadFile.mockResolvedValueOnce({
      relPath: 'src/b.ts',
      content: 'v1\n',
      encoding: 'utf-8',
      isBinary: false,
      byteSize: 3,
      truncated: false,
    });
    await usePeekStore.getState().openFile('src/b.ts');

    const loadingTransitions: boolean[] = [];
    const unsub = usePeekStore.subscribe((s) => {
      loadingTransitions.push(s.loading);
    });

    ipcMocks.fsReadFile.mockResolvedValueOnce({
      relPath: 'src/b.ts',
      content: 'v2\n',
      encoding: 'utf-8',
      isBinary: false,
      byteSize: 3,
      truncated: false,
    });
    await usePeekStore.getState().handleFsChanged(['src/b.ts'], []);
    unsub();

    expect(loadingTransitions.every((v) => !v)).toBe(true);
    expect(usePeekStore.getState().draftContent).toBe('v2\n');
    expect(usePeekStore.getState().diskChangedWhileDirty).toBe(false);

    usePeekStore.getState().updateDraft('local unsaved\n');
    await usePeekStore.getState().handleFsChanged(['src/b.ts'], []);
    expect(usePeekStore.getState().diskChangedWhileDirty).toBe(true);
    expect(usePeekStore.getState().draftContent).toBe('local unsaved\n');

    usePeekStore.getState().dismissDiskConflict();
    expect(usePeekStore.getState().diskChangedWhileDirty).toBe(false);
  });
});
