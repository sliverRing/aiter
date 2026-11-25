import { create } from 'zustand';

import type {
  ContentReplaceResult,
  ContentSearchRequest,
  ContentSearchResult,
} from '@/core/contracts/generated';
import { formatAppError, translate } from '@/core/i18n';
import { fsReplaceContent, fsSearchContent, normalizeIpcError } from '@/core/ipc';

export type SearchToggleKey = 'isRegex' | 'caseSensitive' | 'wholeWord';

interface SearchState {
  projectRoot: string | null;
  query: string;
  replacement: string;
  isRegex: boolean;
  caseSensitive: boolean;
  wholeWord: boolean;
  includeGlob: string;
  excludeGlob: string;
  showReplace: boolean;
  showFilters: boolean;
  loading: boolean;
  replacing: boolean;
  error: string | null;
  result: ContentSearchResult | null;
  collapsedFiles: Record<string, boolean>;
  focusNonce: number;
  setQuery: (query: string) => void;
  setReplacement: (replacement: string) => void;
  toggleOption: (key: SearchToggleKey) => void;
  setIncludeGlob: (glob: string) => void;
  setExcludeGlob: (glob: string) => void;
  setShowReplace: (show: boolean) => void;
  setShowFilters: (show: boolean) => void;
  toggleFileCollapsed: (relPath: string) => void;
  requestFocus: () => void;
  runSearch: (
    projectRoot: string,
    override?: Partial<
      Pick<
        SearchState,
        'query' | 'isRegex' | 'caseSensitive' | 'wholeWord' | 'includeGlob' | 'excludeGlob'
      >
    >,
  ) => Promise<void>;
  previewReplace: (
    projectRoot: string,
    relPaths?: string[],
  ) => Promise<ContentReplaceResult | null>;
  applyReplace: (projectRoot: string, relPaths?: string[]) => Promise<ContentReplaceResult | null>;
  reset: (projectRoot?: string | null) => void;
}

let searchSeq = 0;

function buildSearchRequest(state: SearchState): ContentSearchRequest {
  return {
    query: state.query,
    isRegex: state.isRegex,
    caseSensitive: state.caseSensitive,
    wholeWord: state.wholeWord,
    includeGlob: state.includeGlob.trim() || null,
    excludeGlob: state.excludeGlob.trim() || null,
    maxMatches: 500,
  };
}

export const useSearchStore = create<SearchState>((set, get) => ({
  projectRoot: null,
  query: '',
  replacement: '',
  isRegex: false,
  caseSensitive: false,
  wholeWord: false,
  includeGlob: '',
  excludeGlob: '',
  showReplace: false,
  showFilters: false,
  loading: false,
  replacing: false,
  error: null,
  result: null,
  collapsedFiles: {},
  focusNonce: 0,

  setQuery: (query) => set({ query }),
  setReplacement: (replacement) => set({ replacement }),
  toggleOption: (key) => set((state) => ({ [key]: !state[key] })),
  setIncludeGlob: (includeGlob) => set({ includeGlob }),
  setExcludeGlob: (excludeGlob) => set({ excludeGlob }),
  setShowReplace: (showReplace) => set({ showReplace }),
  setShowFilters: (showFilters) => set({ showFilters }),
  toggleFileCollapsed: (relPath) =>
    set((state) => ({
      collapsedFiles: {
        ...state.collapsedFiles,
        [relPath]: !state.collapsedFiles[relPath],
      },
    })),
  requestFocus: () => set((state) => ({ focusNonce: state.focusNonce + 1 })),

  runSearch: async (projectRoot, override) => {
    const reqSeq = ++searchSeq;
    const merged: SearchState = override ? { ...get(), ...override } : get();
    if (!projectRoot || !merged.query.trim()) {
      set({ projectRoot: projectRoot || null, loading: false, error: null, result: null });
      return;
    }
    set({ projectRoot, loading: true, error: null });
    try {
      const result = await fsSearchContent(projectRoot, buildSearchRequest(merged));
      if (reqSeq !== searchSeq) return;
      set({ result, loading: false, error: null, collapsedFiles: {} });
    } catch (err: unknown) {
      if (reqSeq !== searchSeq) return;
      set({
        loading: false,
        error: formatAppError(normalizeIpcError(err), translate()),
      });
    }
  },

  previewReplace: async (projectRoot, relPaths) => {
    const state = get();
    if (!projectRoot || !state.query.trim()) return null;
    set({ error: null });
    try {
      return await fsReplaceContent(projectRoot, {
        query: state.query,
        replacement: state.replacement,
        isRegex: state.isRegex,
        caseSensitive: state.caseSensitive,
        wholeWord: state.wholeWord,
        includeGlob: state.includeGlob.trim() || null,
        excludeGlob: state.excludeGlob.trim() || null,
        relPaths: relPaths ?? null,
        dryRun: true,
      });
    } catch (err: unknown) {
      set({ error: formatAppError(normalizeIpcError(err), translate()) });
      return null;
    }
  },

  applyReplace: async (projectRoot, relPaths) => {
    const state = get();
    if (!projectRoot || !state.query.trim()) return null;
    set({ replacing: true, error: null });
    try {
      const res = await fsReplaceContent(projectRoot, {
        query: state.query,
        replacement: state.replacement,
        isRegex: state.isRegex,
        caseSensitive: state.caseSensitive,
        wholeWord: state.wholeWord,
        includeGlob: state.includeGlob.trim() || null,
        excludeGlob: state.excludeGlob.trim() || null,
        relPaths: relPaths ?? null,
        dryRun: false,
      });
      set({ replacing: false });
      return res;
    } catch (err: unknown) {
      set({
        replacing: false,
        error: formatAppError(normalizeIpcError(err), translate()),
      });
      return null;
    }
  },

  reset: (projectRoot = null) => {
    searchSeq += 1;
    set({
      projectRoot,
      query: '',
      replacement: '',
      isRegex: false,
      caseSensitive: false,
      wholeWord: false,
      includeGlob: '',
      excludeGlob: '',
      showReplace: false,
      showFilters: false,
      loading: false,
      replacing: false,
      error: null,
      result: null,
      collapsedFiles: {},
    });
  },
}));
