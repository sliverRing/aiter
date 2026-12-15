import { create } from 'zustand';

import type {
  OmniDialogueAttachment,
  OmniDialoguePromptEvent,
  OmniDialogueReplyRequest,
  OmniReviewLineComment,
  OmniReviewPromptEvent,
  OmniReviewReplyRequest,
} from '@/core/contracts/generated';
import { formatAppError, translate } from '@/core/i18n';
import { normalizeIpcError, omniDialogueReply, omniReviewReply } from '@/core/ipc';
import { showToast } from '@/core/toast';

interface DialogueDraft {
  text: string;
  selectedIds: string[];
  attachments: OmniDialogueAttachment[];
  attaching: boolean;
}

export interface TimedDialoguePrompt extends OmniDialoguePromptEvent {
  draft?: Partial<DialogueDraft> | undefined;
  submitting?: boolean | undefined;
  receivedAtMs: number;
}

interface ReviewDraft {
  summaryComment: string;
  lineComments: OmniReviewLineComment[];
  selectedFile: string;
  lineInput: string;
  sideInput: 'new' | 'old';
  lineCommentInput: string;
  showLineForm: boolean;
}

export interface TimedReviewPrompt extends OmniReviewPromptEvent {
  draft?: Partial<ReviewDraft> | undefined;
  submitting?: boolean | undefined;
  receivedAtMs: number;
}

export interface PaneStepProgress {
  current: number;
  total: number;
  label: string;
}

interface OmniUiState {
  pendingDialogues: TimedDialoguePrompt[];
  pendingReviews: TimedReviewPrompt[];
  paneRoles: Record<string, string>;
  paneSteps: Record<string, PaneStepProgress>;
  pushDialogue: (evt: OmniDialoguePromptEvent) => void;
  editDialogue: (requestId: string, patch: Partial<DialogueDraft>) => void;
  removeDialogue: (requestId: string) => void;
  pushReview: (evt: OmniReviewPromptEvent) => void;
  editReview: (requestId: string, patch: Partial<ReviewDraft>) => void;
  removeReview: (requestId: string) => void;
  setPaneRole: (paneId: string, role: string | null) => void;
  clearPaneRole: (paneId: string) => void;
  setPaneStep: (paneId: string, step: PaneStepProgress | null) => void;
  clearPaneStep: (paneId: string) => void;
  clearPaneState: (paneId: string) => void;
  resetOmniUi: () => void;
  submitDialogue: (reply: OmniDialogueReplyRequest) => Promise<void>;
  submitReview: (reply: OmniReviewReplyRequest) => Promise<void>;
}

export const useOmniStore = create<OmniUiState>((set, get) => ({
  pendingDialogues: [],
  pendingReviews: [],
  paneRoles: {},
  paneSteps: {},

  pushDialogue: (evt) =>
    set((state) => {
      if (state.pendingDialogues.some((item) => item.requestId === evt.requestId)) {
        return state;
      }
      return {
        pendingDialogues: [...state.pendingDialogues, { ...evt, receivedAtMs: Date.now() }],
      };
    }),

  editDialogue: (requestId, patch) =>
    set((state) => ({
      pendingDialogues: state.pendingDialogues.map((item) =>
        item.requestId === requestId && (!item.submitting || patch.attaching === false)
          ? { ...item, draft: { ...item.draft, ...patch } }
          : item,
      ),
    })),

  removeDialogue: (requestId) =>
    set((state) => ({
      pendingDialogues: state.pendingDialogues.filter((item) => item.requestId !== requestId),
    })),

  pushReview: (evt) =>
    set((state) => {
      if (state.pendingReviews.some((item) => item.requestId === evt.requestId)) {
        return state;
      }
      return {
        pendingReviews: [...state.pendingReviews, { ...evt, receivedAtMs: Date.now() }],
      };
    }),

  editReview: (requestId, patch) =>
    set((state) => ({
      pendingReviews: state.pendingReviews.map((item) =>
        item.requestId === requestId && !item.submitting
          ? { ...item, draft: { ...item.draft, ...patch } }
          : item,
      ),
    })),

  removeReview: (requestId) =>
    set((state) => ({
      pendingReviews: state.pendingReviews.filter((item) => item.requestId !== requestId),
    })),

  setPaneRole: (paneId, role) =>
    set((state) => {
      const clean = role?.trim() ?? '';
      if (!clean) {
        if (!(paneId in state.paneRoles)) return state;
        const { [paneId]: _removed, ...rest } = state.paneRoles;
        return { paneRoles: rest };
      }
      if (state.paneRoles[paneId] === clean) return state;
      return {
        paneRoles: { ...state.paneRoles, [paneId]: clean },
      };
    }),

  clearPaneRole: (paneId) =>
    set((state) => {
      if (!(paneId in state.paneRoles)) return state;
      const { [paneId]: _removed, ...rest } = state.paneRoles;
      return { paneRoles: rest };
    }),

  setPaneStep: (paneId, step) =>
    set((state) => {
      if (!step || step.total <= 0) {
        if (!(paneId in state.paneSteps)) return state;
        const { [paneId]: _removed, ...rest } = state.paneSteps;
        return { paneSteps: rest };
      }
      return {
        paneSteps: { ...state.paneSteps, [paneId]: step },
      };
    }),

  clearPaneStep: (paneId) =>
    set((state) => {
      if (!(paneId in state.paneSteps)) return state;
      const { [paneId]: _removed, ...rest } = state.paneSteps;
      return { paneSteps: rest };
    }),

  clearPaneState: (paneId) =>
    set((state) => {
      const hasRole = paneId in state.paneRoles;
      const hasStep = paneId in state.paneSteps;
      const hasDialogue = state.pendingDialogues.some((item) => item.paneId === paneId);
      if (!hasRole && !hasStep && !hasDialogue) return state;
      const { [paneId]: _r, ...nextRoles } = state.paneRoles;
      const { [paneId]: _s, ...nextSteps } = state.paneSteps;
      return {
        paneRoles: hasRole ? nextRoles : state.paneRoles,
        paneSteps: hasStep ? nextSteps : state.paneSteps,
        pendingDialogues: hasDialogue
          ? state.pendingDialogues.filter((item) => item.paneId !== paneId)
          : state.pendingDialogues,
      };
    }),

  resetOmniUi: () =>
    set({
      pendingDialogues: [],
      pendingReviews: [],
      paneRoles: {},
      paneSteps: {},
    }),

  submitDialogue: async (reply) => {
    const prompt = get().pendingDialogues.find((item) => item.requestId === reply.requestId);
    if (!prompt || prompt.submitting || (prompt.draft?.attaching && !reply.cancelled)) return;
    if (Date.now() >= prompt.receivedAtMs + prompt.timeoutMs) {
      get().removeDialogue(reply.requestId);
      return;
    }
    const markSubmitting = (submitting: boolean) =>
      set((state) => ({
        pendingDialogues: state.pendingDialogues.map((item) =>
          item.requestId === reply.requestId ? { ...item, submitting } : item,
        ),
      }));
    markSubmitting(true);
    try {
      await omniDialogueReply(reply);
      get().removeDialogue(reply.requestId);
    } catch (err) {
      const error = normalizeIpcError(err);
      if (error.code === 'INVALID_INPUT') get().removeDialogue(reply.requestId);
      else markSubmitting(false);
      showToast(formatAppError(error, translate()), 'error');
    }
  },

  submitReview: async (reply) => {
    const prompt = get().pendingReviews.find((item) => item.requestId === reply.requestId);
    if (!prompt || prompt.submitting) return;
    const markSubmitting = (submitting: boolean) =>
      set((state) => ({
        pendingReviews: state.pendingReviews.map((item) =>
          item.requestId === reply.requestId ? { ...item, submitting } : item,
        ),
      }));
    markSubmitting(true);
    try {
      await omniReviewReply(reply);
      get().removeReview(reply.requestId);
    } catch (err) {
      markSubmitting(false);
      showToast(formatAppError(normalizeIpcError(err), translate()), 'error');
    }
  },
}));
