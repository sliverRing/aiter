import { create } from 'zustand';

import type {
  PairingSessionView,
  PeerBeamSendRequest,
  PeerCapabilityScope,
  PeerGrantUpdateRequest,
  PeerLinkStatusSnapshot,
} from '@/core/contracts/generated';
import { formatAppError, translate } from '@/core/i18n';
import {
  normalizeIpcError,
  peerLinkConnectAndPair,
  peerLinkGetStatus,
  peerLinkOpenPin,
  peerLinkPanicDisconnect,
  peerLinkRespondBeam,
  peerLinkRespondPairing,
  peerLinkRevokePeer,
  peerLinkSendBeam,
  peerLinkSetEnabled,
  peerLinkSetKvmEnabled,
  peerLinkToggleKvmLock,
  peerLinkUpdateGrant,
} from '@/core/ipc';
import { showToast } from '@/core/toast';

export type PeerLinkTabId = 'devices' | 'kvm' | 'beam';

interface PeerLinkState {
  modalOpen: boolean;
  activeTab: PeerLinkTabId;
  snapshot: PeerLinkStatusSnapshot | null;
  busy: boolean;
  setModalOpen: (open: boolean, tab?: PeerLinkTabId) => void;
  setActiveTab: (tab: PeerLinkTabId) => void;
  applySnapshot: (snapshot: PeerLinkStatusSnapshot) => void;
  refresh: () => Promise<PeerLinkStatusSnapshot | null>;
  setEnabled: (enabled: boolean) => Promise<void>;
  openPin: () => Promise<PairingSessionView | null>;
  connectAndPair: (target: string, pin: string, scope: PeerCapabilityScope) => Promise<boolean>;
  respondPairing: (approve: boolean, scope: PeerCapabilityScope) => Promise<void>;
  updateGrant: (request: PeerGrantUpdateRequest) => Promise<void>;
  revokePeer: (nodeId: string) => Promise<void>;
  sendBeam: (request: PeerBeamSendRequest, targetName?: string) => Promise<boolean>;
  respondBeam: (beamId: string, accept: boolean) => Promise<void>;
  setKvmEnabled: (enabled: boolean, promptAccessibility: boolean) => Promise<void>;
  toggleKvmLock: () => Promise<void>;
  panicDisconnect: () => Promise<void>;
  quickBeamClipboard: () => Promise<void>;
}

function toastIpcErr(err: unknown): void {
  showToast(formatAppError(normalizeIpcError(err), translate()), 'error');
}

export const usePeerLinkStore = create<PeerLinkState>((set, get) => ({
  modalOpen: false,
  activeTab: 'devices',
  snapshot: null,
  busy: false,

  setModalOpen: (open, tab) => {
    const nextTab = tab === 'kvm' ? 'devices' : tab;
    set((prev) => ({
      modalOpen: open,
      activeTab: nextTab ?? (prev.activeTab === 'kvm' ? 'devices' : prev.activeTab),
    }));
    if (open) {
      void get().refresh();
    }
  },

  setActiveTab: (tab) => set({ activeTab: tab === 'kvm' ? 'devices' : tab }),

  applySnapshot: (snapshot) => {
    const prev = get().snapshot;
    const hadConfirm = prev?.activePairing?.phase === 'awaiting-confirm';
    const nowConfirm =
      snapshot.activePairing?.direction === 'incoming' &&
      snapshot.activePairing.phase === 'awaiting-confirm';
    set((state) => ({
      snapshot,
      modalOpen: !hadConfirm && nowConfirm ? true : state.modalOpen,
      activeTab: !hadConfirm && nowConfirm ? 'devices' : state.activeTab,
    }));
  },

  refresh: async () => {
    try {
      const snap = await peerLinkGetStatus();
      set({ snapshot: snap });
      return snap;
    } catch {
      return null;
    }
  },

  setEnabled: async (enabled) => {
    set({ busy: true });
    try {
      const snap = await peerLinkSetEnabled(enabled);
      set({ snapshot: snap });
    } catch (err: unknown) {
      toastIpcErr(err);
    } finally {
      set({ busy: false });
    }
  },

  openPin: async () => {
    set({ busy: true });
    try {
      const view = await peerLinkOpenPin();
      await get().refresh();
      return view;
    } catch (err: unknown) {
      toastIpcErr(err);
      return null;
    } finally {
      set({ busy: false });
    }
  },

  connectAndPair: async (target, pin, scope) => {
    set({ busy: true });
    try {
      const snap = await peerLinkConnectAndPair(target, pin, scope);
      set({ snapshot: snap });
      showToast(translate()('peerLink.pairedSuccessToast'), 'info');
      return true;
    } catch (err: unknown) {
      toastIpcErr(err);
      return false;
    } finally {
      set({ busy: false });
    }
  },

  respondPairing: async (approve, scope) => {
    try {
      const snap = await peerLinkRespondPairing(approve, scope);
      set({ snapshot: snap });
      if (approve) {
        showToast(translate()('peerLink.pairedSuccessToast'), 'info');
      }
    } catch (err: unknown) {
      toastIpcErr(err);
    }
  },

  updateGrant: async (request) => {
    try {
      const snap = await peerLinkUpdateGrant(request);
      set({ snapshot: snap });
    } catch (err: unknown) {
      toastIpcErr(err);
    }
  },

  revokePeer: async (nodeId) => {
    try {
      const snap = await peerLinkRevokePeer(nodeId);
      set({ snapshot: snap });
      showToast(translate()('peerLink.revokedToast'), 'info');
    } catch (err: unknown) {
      toastIpcErr(err);
    }
  },

  sendBeam: async (request, targetName) => {
    set({ busy: true });
    try {
      const snap = await peerLinkSendBeam(request);
      set({ snapshot: snap });
      showToast(
        translate()('peerLink.beamSentToast', {
          name: targetName || request.targetNodeId.slice(0, 8),
        }),
        'info',
      );
      return true;
    } catch (err: unknown) {
      toastIpcErr(err);
      return false;
    } finally {
      set({ busy: false });
    }
  },

  respondBeam: async (beamId, accept) => {
    try {
      const snap = await peerLinkRespondBeam(beamId, accept);
      set({ snapshot: snap });
    } catch (err: unknown) {
      toastIpcErr(err);
    }
  },

  setKvmEnabled: async (enabled, promptAccessibility) => {
    set({ busy: true });
    try {
      const kvm = await peerLinkSetKvmEnabled(enabled, promptAccessibility);
      set((s) => (s.snapshot ? { snapshot: { ...s.snapshot, kvm } } : {}));
    } catch (err: unknown) {
      toastIpcErr(err);
      await get().refresh();
    } finally {
      set({ busy: false });
    }
  },

  toggleKvmLock: async () => {
    try {
      const kvm = await peerLinkToggleKvmLock();
      set((s) => (s.snapshot ? { snapshot: { ...s.snapshot, kvm } } : {}));
    } catch (err: unknown) {
      toastIpcErr(err);
    }
  },

  panicDisconnect: async () => {
    try {
      const snap = await peerLinkPanicDisconnect();
      set({ snapshot: snap });
      showToast(translate()('peerLink.panicDoneToast'), 'info');
    } catch (err: unknown) {
      toastIpcErr(err);
    }
  },

  quickBeamClipboard: async () => {
    const snap = get().snapshot ?? (await get().refresh());
    const online = snap?.trustedPeers.filter((p) => p.connected && p.signatureValid) ?? [];
    if (online.length === 1 && online[0]) {
      await get().sendBeam(
        {
          targetNodeId: online[0].nodeId,
          text: null,
          filePath: null,
          fromClipboard: true,
        },
        online[0].displayName,
      );
      return;
    }
    get().setModalOpen(true, 'beam');
  },
}));
