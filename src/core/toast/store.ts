import { create } from 'zustand';

export type ToastTone = 'info' | 'error';

export interface ToastMessage {
  id: number;
  text: string;
  tone: ToastTone;
}

interface ToastState {
  toast: ToastMessage | null;
  showToast: (text: string, tone?: ToastTone) => void;
  clearToast: () => void;
}

let toastSeq = 0;

export const useToastStore = create<ToastState>((set) => ({
  toast: null,
  showToast: (text, tone = 'info') => {
    toastSeq += 1;
    set({ toast: { id: toastSeq, text, tone } });
  },
  clearToast: () => set({ toast: null }),
}));

export function showToast(text: string, tone: ToastTone = 'info'): void {
  useToastStore.getState().showToast(text, tone);
}

export function clearToast(): void {
  useToastStore.getState().clearToast();
}
