import { beforeEach, describe, expect, it, vi } from 'vitest';

const ipcMocks = vi.hoisted(() => ({
  snippetsList: vi.fn(),
  snippetsSave: vi.fn(),
}));

vi.mock('@/core/ipc', () => ({
  snippetsList: ipcMocks.snippetsList,
  snippetsSave: ipcMocks.snippetsSave,
}));

import type { PromptSnippet } from '@/core/contracts/generated';
import { useDraftStore } from './draftStore';

describe('useDraftStore', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useDraftStore.setState({
      open: false,
      text: '',
      targetMode: 'active',
      snippets: [],
      snippetsLoaded: false,
      pendingInsert: null,
    });
  });

  it('appends prefill cleanly when closed vs pendingInsert when open', () => {
    useDraftStore.getState().openDraft('first line');
    expect(useDraftStore.getState().open).toBe(true);
    expect(useDraftStore.getState().text).toBe('first line');

    useDraftStore.getState().closeDraft();
    useDraftStore.getState().openDraft('second line');
    expect(useDraftStore.getState().text).toBe('first line\nsecond line');

    useDraftStore.getState().openDraft('chunk1');
    useDraftStore.getState().openDraft(' chunk2');
    expect(useDraftStore.getState().pendingInsert).toBe('chunk1 chunk2');

    useDraftStore.getState().consumePendingInsert();
    expect(useDraftStore.getState().pendingInsert).toBeNull();
  });

  it('inserts chunks, clears draft text, and loads/saves snippets', async () => {
    const sample: PromptSnippet[] = [
      { id: 's1', trigger: 'plan', title: 'Plan', body: 'Plan first' },
    ];
    ipcMocks.snippetsList.mockResolvedValueOnce(sample);
    ipcMocks.snippetsSave.mockResolvedValueOnce(undefined);

    await useDraftStore.getState().loadSnippets();
    expect(useDraftStore.getState().snippetsLoaded).toBe(true);
    expect(useDraftStore.getState().snippets).toEqual(sample);

    const updated = [...sample, { id: 's2', trigger: 'fix', title: 'Fix', body: 'Fix root cause' }];
    await useDraftStore.getState().saveSnippets(updated);
    expect(ipcMocks.snippetsSave).toHaveBeenCalledWith(updated);
    expect(useDraftStore.getState().snippets).toEqual(updated);

    useDraftStore.getState().setText('draft body');
    useDraftStore.getState().insertIntoDraft('@file.ts ');
    expect(useDraftStore.getState().pendingInsert).toBe('@file.ts ');
    useDraftStore.getState().clearDraftText();
    expect(useDraftStore.getState().text).toBe('');
    expect(useDraftStore.getState().pendingInsert).toBeNull();
  });

  it('marks snippetsLoaded even when loading snippets fails', async () => {
    ipcMocks.snippetsList.mockRejectedValueOnce(new Error('disk offline'));
    await useDraftStore.getState().loadSnippets();
    expect(useDraftStore.getState().snippetsLoaded).toBe(true);
    expect(useDraftStore.getState().snippets).toEqual([]);
  });
});
