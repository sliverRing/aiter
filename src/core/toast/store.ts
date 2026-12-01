import type { ActionId } from '@/core/shortcuts/registry';
import { create } from 'zustand';

export type ToastTone = 'info' | 'error';

interface ToastAction {
  label: string;
  shortcut: ActionId;
  onClick: () => void;
}

export interface ToastMessage {
  id: number;
  text: string;
  tone: ToastTone;
  action?: ToastAction | undefined;
}

interface ToastState {
  toast: ToastMessage | null;
  showToast: (text: string, tone?: ToastTone, action?: ToastAction) => void;
  clearToast: () => void;
}

let toastSeq = 0;

export const useToastStore = create<ToastState>((set) => ({
  toast: null,
  showToast: (text, tone, action) => {
    toastSeq += 1;
    set({ toast: { id: toastSeq, text, tone: tone ?? 'info', action } });
  },
  clearToast: () => set({ toast: null }),
}));

export function showToast(text: string, tone: ToastTone = 'info', action?: ToastAction): void {
  useToastStore.getState().showToast(text, tone, action);
}

export function clearToast(): void {
  useToastStore.getState().clearToast();
}
