import { describe, expect, it, vi } from 'vitest';

const fsMocks = vi.hoisted(() => ({
  fsWriteFile: vi.fn(),
  fsFormatFile: vi.fn(),
  lspSaveDocument: vi.fn(),
  refreshGitStatus: vi.fn(async () => undefined),
  showToast: vi.fn(),
}));

vi.mock('@/core/ipc', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/core/ipc')>();
  return {
    ...actual,
    fsWriteFile: fsMocks.fsWriteFile,
    fsFormatFile: fsMocks.fsFormatFile,
  };
});

vi.mock('@/core/toast', () => ({
  showToast: fsMocks.showToast,
}));

vi.mock('@/features/sidebar', () => ({
  useTreeStore: {
    getState: () => ({
      refreshGitStatus: fsMocks.refreshGitStatus,
    }),
  },
}));

vi.mock('@/skins', () => ({
  useSkinStore: {
    getState: () => ({
      formatOnSave: false,
    }),
  },
}));

vi.mock('./lspClient', () => ({
  lspClient: {
    saveDocument: fsMocks.lspSaveDocument,
  },
}));

import { type TabControllerAdapter, saveTabDocument } from './tabDocumentController';
import type { GlassTabState } from './tabHelpers';

function makeCodeTab(overrides?: Partial<GlassTabState>): GlassTabState {
  return {
    lifetime: {},
    id: 'tab-1',
    kind: 'code',
    title: 'app.ts',
    relPath: 'src/app.ts',
    viewMode: 'code',
    diffLayout: 'unified',
    diffScope: 'worktree',
    commitHash: null,
    commitShortHash: null,
    targetLine: null,
    jumpNonce: 0,
    loading: false,
    saving: false,
    error: null,
    fileData: null,
    diffData: null,
    draftContent: 'const x = 2;',
    savedContent: 'const x = 1;',
    isDirty: true,
    diskChangedWhileDirty: false,
    chunkState: null,
    pinned: false,
    dbMeta: undefined,
    ...overrides,
  };
}

function makeAdapter(
  getTabRef: () => GlassTabState,
  setTab: (next: GlassTabState) => void,
): TabControllerAdapter {
  const seqMap = new Map<string, number>();
  return {
    getTab: (tabId) => (getTabRef().id === tabId ? getTabRef() : undefined),
    getRoot: () => '/proj',
    isBusyFormatting: () => false,
    setFormatting: vi.fn(),
    patchTab: (_tabId, updater) => {
      const curr = getTabRef();
      setTab(typeof updater === 'function' ? updater(curr) : { ...curr, ...updater });
    },
    nextLoadSeq: (tabId) => {
      const next = (seqMap.get(tabId) ?? 0) + 1;
      seqMap.set(tabId, next);
      return next;
    },
    isCurrentLoadSeq: (tabId, seq) => seqMap.get(tabId) === seq,
    onDraftUpdated: vi.fn(),
  };
}

describe('tabDocumentController', () => {
  it('preserves dirty flag when newer edits happen while save is in flight', async () => {
    let tab = makeCodeTab();
    fsMocks.fsWriteFile.mockImplementation(async () => {
      tab = { ...tab, draftContent: 'const x = 3;' };
    });
    const adapter = makeAdapter(
      () => tab,
      (next) => {
        tab = next;
      },
    );

    const ok = await saveTabDocument(adapter, tab.id);

    expect(ok).toBe(true);
    expect(tab.isDirty).toBe(true);
    expect(tab.savedContent).toBe('const x = 2;');
    expect(tab.draftContent).toBe('const x = 3;');
  });

  it('clears dirty flag cleanly when draft did not change during save', async () => {
    let tab = makeCodeTab();
    fsMocks.fsWriteFile.mockResolvedValue(undefined);
    const adapter = makeAdapter(
      () => tab,
      (next) => {
        tab = next;
      },
    );

    const ok = await saveTabDocument(adapter, tab.id);

    expect(ok).toBe(true);
    expect(tab.isDirty).toBe(false);
    expect(tab.savedContent).toBe('const x = 2;');
  });
});
