import { create } from 'zustand';

import type { PromptSnippet } from '@/core/contracts/generated';
import { snippetsList, snippetsSave } from '@/core/ipc';

export type DraftTargetMode = 'active' | 'broadcast';

interface DraftState {
  open: boolean;
  text: string;
  targetMode: DraftTargetMode;
  snippets: PromptSnippet[];
  snippetsLoaded: boolean;
  pendingInsert: string | null;
  loadSnippets: () => Promise<void>;
  saveSnippets: (snippets: PromptSnippet[]) => Promise<void>;
  openDraft: (prefillAppend?: string) => void;
  closeDraft: () => void;
  toggleDraft: () => void;
  setText: (text: string) => void;
  setTargetMode: (mode: DraftTargetMode) => void;
  insertIntoDraft: (chunk: string) => void;
  consumePendingInsert: () => void;
  clearDraftText: () => void;
}

export const useDraftStore = create<DraftState>((set, get) => ({
  open: false,
  text: '',
  targetMode: 'active',
  snippets: [],
  snippetsLoaded: false,
  pendingInsert: null,

  loadSnippets: async () => {
    try {
      const snippets = await snippetsList();
      set({ snippets, snippetsLoaded: true });
    } catch {
      set({ snippetsLoaded: true });
    }
  },

  saveSnippets: async (next) => {
    await snippetsSave(next);
    set({ snippets: next, snippetsLoaded: true });
  },

  openDraft: (prefillAppend) => {
    if (!prefillAppend) {
      set({ open: true });
      return;
    }
    const { open, text, pendingInsert } = get();
    if (open) {
      const joined = pendingInsert ? `${pendingInsert}${prefillAppend}` : prefillAppend;
      set({ pendingInsert: joined });
      return;
    }
    const separator = text && !text.endsWith('\n') ? '\n' : '';
    set({ open: true, text: text ? `${text}${separator}${prefillAppend}` : prefillAppend });
  },

  closeDraft: () => set({ open: false }),
  toggleDraft: () => set((state) => ({ open: !state.open })),
  setText: (text) => set({ text }),
  setTargetMode: (targetMode) => set({ targetMode }),

  insertIntoDraft: (chunk) =>
    set((state) => ({
      pendingInsert: state.pendingInsert ? `${state.pendingInsert}${chunk}` : chunk,
    })),

  consumePendingInsert: () => set({ pendingInsert: null }),
  clearDraftText: () => set({ text: '', pendingInsert: null }),
}));
