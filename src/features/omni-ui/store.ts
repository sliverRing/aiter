import { create } from 'zustand';

import type {
  OmniDialoguePromptEvent,
  OmniDialogueReplyRequest,
  OmniReviewPromptEvent,
  OmniReviewReplyRequest,
} from '@/core/contracts/generated';
import { formatAppError, translate } from '@/core/i18n';
import { normalizeIpcError, omniDialogueReply, omniReviewReply } from '@/core/ipc';
import { showToast } from '@/core/toast';

export interface TimedDialoguePrompt extends OmniDialoguePromptEvent {
  receivedAtMs: number;
}

export interface TimedReviewPrompt extends OmniReviewPromptEvent {
  receivedAtMs: number;
}

interface OmniUiState {
  pendingDialogues: TimedDialoguePrompt[];
  pendingReviews: TimedReviewPrompt[];
  pushDialogue: (evt: OmniDialoguePromptEvent) => void;
  removeDialogue: (requestId: string) => void;
  pushReview: (evt: OmniReviewPromptEvent) => void;
  removeReview: (requestId: string) => void;
  submitDialogue: (reply: OmniDialogueReplyRequest) => Promise<void>;
  submitReview: (reply: OmniReviewReplyRequest) => Promise<void>;
}

export const useOmniStore = create<OmniUiState>((set) => ({
  pendingDialogues: [],
  pendingReviews: [],

  pushDialogue: (evt) =>
    set((state) => {
      if (state.pendingDialogues.some((item) => item.requestId === evt.requestId)) {
        return state;
      }
      return {
        pendingDialogues: [...state.pendingDialogues, { ...evt, receivedAtMs: Date.now() }],
      };
    }),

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

  removeReview: (requestId) =>
    set((state) => ({
      pendingReviews: state.pendingReviews.filter((item) => item.requestId !== requestId),
    })),

  submitDialogue: async (reply) => {
    set((state) => ({
      pendingDialogues: state.pendingDialogues.filter((item) => item.requestId !== reply.requestId),
    }));
    try {
      await omniDialogueReply(reply);
    } catch (err) {
      showToast(formatAppError(normalizeIpcError(err), translate()), 'error');
    }
  },

  submitReview: async (reply) => {
    set((state) => ({
      pendingReviews: state.pendingReviews.filter((item) => item.requestId !== reply.requestId),
    }));
    try {
      await omniReviewReply(reply);
    } catch (err) {
      showToast(formatAppError(normalizeIpcError(err), translate()), 'error');
    }
  },
}));
