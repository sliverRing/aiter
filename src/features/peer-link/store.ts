import { create } from 'zustand';

import type {
  KvmCorner,
  PairingSessionView,
  PeerBeamSendRequest,
  PeerCapabilityScope,
  PeerGrantUpdateRequest,
  PeerLatencyUpdate,
  PeerLinkStatusSnapshot,
} from '@/core/contracts/generated';
import { formatAppError, translate } from '@/core/i18n';
import {
  normalizeIpcError,
  peerLinkCheckAccessibility,
  peerLinkConnectAndPair,
  peerLinkGetStatus,
  peerLinkOpenPin,
  peerLinkPanicDisconnect,
  peerLinkRespondBeam,
  peerLinkRespondPairing,
  peerLinkRevokePeer,
  peerLinkSendBeam,
  peerLinkSetEnabled,
  peerLinkSetProtectedCorner,
  peerLinkToggleKvmLock,
  peerLinkUpdateGrant,
  platformTakeLoginStartupOffer,
} from '@/core/ipc';
import { useLoginStartupStore } from '@/core/platform/loginStartup';
import { showToast } from '@/core/toast';

export type PeerLinkTabId = 'devices' | 'kvm' | 'beam';

interface PeerLinkState {
  modalOpen: boolean;
  activeTab: PeerLinkTabId;
  snapshot: PeerLinkStatusSnapshot | null;
  busy: boolean;
  setModalOpen: (open: boolean, tab?: PeerLinkTabId) => void;
  setActiveTab: (tab: PeerLinkTabId) => void;
  startupOffer: boolean;
  onPaired: (scope: PeerCapabilityScope) => Promise<void>;
  dismissStartupOffer: () => void;
  acceptStartupOffer: () => Promise<void>;
  applyLatency: (update: PeerLatencyUpdate) => void;
  applySnapshot: (snapshot: PeerLinkStatusSnapshot) => void;
  refresh: () => Promise<PeerLinkStatusSnapshot | null>;
  setEnabled: (enabled: boolean) => Promise<void>;
  openPin: () => Promise<PairingSessionView | null>;
  connectAndPair: (target: string, pin: string, scope: PeerCapabilityScope) => Promise<boolean>;
  respondPairing: (
    sessionId: string,
    approve: boolean,
    scope: PeerCapabilityScope,
  ) => Promise<void>;
  updateGrant: (request: PeerGrantUpdateRequest) => Promise<void>;
  revokePeer: (nodeId: string) => Promise<void>;
  sendBeam: (request: PeerBeamSendRequest, targetName?: string) => Promise<boolean>;
  respondBeam: (beamId: string, accept: boolean) => Promise<void>;
  waitingForAccessibility: boolean;
  requestedAccessibility: boolean;
  checkingAccessibility: boolean;
  checkAccessibility: (request?: boolean) => Promise<void>;
  toggleKvmLock: () => Promise<void>;
  setProtectedCorner: (corner: KvmCorner, enabled: boolean) => Promise<void>;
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
      startupOffer: open && prev.startupOffer,
      waitingForAccessibility: open && prev.waitingForAccessibility,
      activeTab: nextTab ?? (prev.activeTab === 'kvm' ? 'devices' : prev.activeTab),
    }));
    if (open) {
      void get().refresh();
    }
  },

  setActiveTab: (tab) => set({ activeTab: tab === 'kvm' ? 'devices' : tab }),

  startupOffer: false,
  dismissStartupOffer: () => set({ startupOffer: false }),
  acceptStartupOffer: async () => {
    if (await useLoginStartupStore.getState().change(true)) {
      set({ startupOffer: false });
      if (useLoginStartupStore.getState().status === 'requires-approval') {
        await useLoginStartupStore.getState().openSystemSettings();
      }
    }
  },
  onPaired: async (scope) => {
    if (scope === 'own-device') {
      try {
        if (await platformTakeLoginStartupOffer()) {
          set({ startupOffer: true, activeTab: 'devices', modalOpen: true });
          return;
        }
      } catch (err: unknown) {
        toastIpcErr(err);
      }
    }
    showToast(translate()('peerLink.pairedSuccessToast'), 'info');
  },

  applyLatency: ({ nodeId, rttMs }) =>
    set(({ snapshot }) => {
      if (!snapshot) return {};
      return {
        snapshot: {
          ...snapshot,
          trustedPeers: snapshot.trustedPeers.map((p) =>
            p.nodeId === nodeId && p.connected ? { ...p, rttMs } : p,
          ),
        },
      };
    }),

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
    const previous = get().snapshot;
    try {
      const snap = await peerLinkGetStatus();
      if (get().snapshot === previous) set({ snapshot: snap });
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
      return true;
    } catch (err: unknown) {
      toastIpcErr(err);
      return false;
    } finally {
      set({ busy: false });
    }
  },

  respondPairing: async (sessionId, approve, scope) => {
    try {
      const snap = await peerLinkRespondPairing(sessionId, approve, scope);
      set({ snapshot: snap });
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

  requestedAccessibility: false,
  waitingForAccessibility: false,
  checkingAccessibility: false,
  checkAccessibility: async (request = false) => {
    if (get().checkingAccessibility) return;
    const openSettings = request && get().requestedAccessibility;
    set({ checkingAccessibility: true });
    try {
      const kvm = await peerLinkCheckAccessibility(request, openSettings);
      set((s) => ({
        snapshot: s.snapshot ? { ...s.snapshot, kvm } : null,
        requestedAccessibility: !kvm.accessibilityGranted && (request || s.requestedAccessibility),
        waitingForAccessibility:
          s.modalOpen && !kvm.accessibilityGranted && (request || s.waitingForAccessibility),
      }));
    } catch (err: unknown) {
      if (request) toastIpcErr(err);
    } finally {
      set({ checkingAccessibility: false });
    }
  },

  setProtectedCorner: async (corner, enabled) => {
    const previous = get().snapshot;
    try {
      const kvm = await peerLinkSetProtectedCorner(corner, enabled);
      if (previous && get().snapshot === previous) set({ snapshot: { ...previous, kvm } });
    } catch (err: unknown) {
      toastIpcErr(err);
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
