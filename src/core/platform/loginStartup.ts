import { create } from 'zustand';

import type { LoginStartupStatus } from '@/core/contracts/generated';
import { formatAppError, translate } from '@/core/i18n';
import {
  normalizeIpcError,
  platformGetLoginStartup,
  platformOpenLoginSettings,
  platformSetLoginStartup,
} from '@/core/ipc';
import { showToast } from '@/core/toast';

interface LoginStartupState {
  status: LoginStartupStatus | null;
  saving: boolean;
  readFailed: boolean;
  refresh: () => Promise<void>;
  apply: (status: LoginStartupStatus) => void;
  change: (enabled: boolean) => Promise<boolean>;
  openSystemSettings: () => Promise<void>;
}

let revision = 0;
export const useLoginStartupStore = create<LoginStartupState>((set, get) => ({
  status: null,
  saving: false,
  readFailed: false,
  refresh: async () => {
    if (get().saving) return;
    const request = ++revision;
    try {
      const status = await platformGetLoginStartup();
      if (revision === request) set({ status, readFailed: false });
    } catch {
      if (revision === request) set({ status: null, readFailed: true });
    }
  },
  apply: (status) => {
    revision++;
    set({ status, readFailed: false });
  },
  change: async (enabled) => {
    if (get().saving) return false;
    revision++;
    set({ saving: true });
    try {
      get().apply(await platformSetLoginStartup(enabled));
      return true;
    } catch (err: unknown) {
      showToast(formatAppError(normalizeIpcError(err), translate()), 'error');
      return false;
    } finally {
      set({ saving: false });
    }
  },
  openSystemSettings: async () => {
    try {
      await platformOpenLoginSettings();
    } catch (err: unknown) {
      showToast(formatAppError(normalizeIpcError(err), translate()), 'error');
    }
  },
}));
