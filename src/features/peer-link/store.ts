import { create } from 'zustand';

import type {
  KvmCorner,
  KvmPreferencesUpdate,
  PairingSessionView,
  PeerBeamProgress,
  PeerBeamSendRequest,
  PeerCapabilityScope,
  PeerGrantUpdateRequest,
  PeerKvmStatus,
  PeerLatencyUpdate,
  PeerLinkStatusSnapshot,
  TrustedPeerInfo,
} from '@/core/contracts/generated';
import { formatPeerError, translate } from '@/core/i18n';
import {
  normalizeIpcError,
  peerLinkCancelBeam,
  peerLinkCheckAccessibility,
  peerLinkConnectAndPair,
  peerLinkConnectPeer,
  peerLinkGetStatus,
  peerLinkOpenInputMonitoringSettings,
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
  peerLinkUpdateKvmPrefs,
  platformTakeLoginStartupOffer,
} from '@/core/ipc';
import { useLoginStartupStore } from '@/core/platform/loginStartup';
import { showToast } from '@/core/toast';

export type PeerLinkTabId = 'devices' | 'kvm' | 'beam' | 'controls';

/** Per-device in-flight operation; replaces the old global `busy` for device actions. */
export type PeerPendingOp = 'connect' | 'revoke' | 'grant';

/** UI-side view of one beam transfer (outgoing ones appear before the first progress event). */
export type PeerBeamTransfer = PeerBeamProgress;

const TRANSFER_DONE_LINGER_MS = 1500;
const TRANSFER_FAILED_LINGER_MS = 5000;

interface PeerLinkState {
  modalOpen: boolean;
  activeTab: PeerLinkTabId;
  snapshot: PeerLinkStatusSnapshot | null;
  /** Global operations only (listener toggle, PIN). Device actions use `pending`. */
  busy: boolean;
  pending: Record<string, PeerPendingOp>;
  transfers: Record<string, PeerBeamTransfer>;
  dropTargetNodeId: string | null;
  setModalOpen: (open: boolean, tab?: PeerLinkTabId) => void;
  setActiveTab: (tab: PeerLinkTabId) => void;
  startupOffer: boolean;
  onPaired: (scope: PeerCapabilityScope) => Promise<void>;
  dismissStartupOffer: () => void;
  acceptStartupOffer: () => Promise<void>;
  applyLatency: (update: PeerLatencyUpdate) => void;
  applySnapshot: (snapshot: PeerLinkStatusSnapshot) => void;
  applyBeamProgress: (progress: PeerBeamProgress) => void;
  refresh: () => Promise<PeerLinkStatusSnapshot | null>;
  setEnabled: (enabled: boolean) => Promise<void>;
  openPin: () => Promise<PairingSessionView | null>;
  connectAndPair: (target: string, pin: string, scope: PeerCapabilityScope) => Promise<boolean>;
  connectPeer: (nodeId: string) => Promise<void>;
  respondPairing: (
    sessionId: string,
    approve: boolean,
    scope: PeerCapabilityScope,
  ) => Promise<void>;
  updateGrant: (request: PeerGrantUpdateRequest) => Promise<void>;
  revokePeer: (nodeId: string) => Promise<void>;
  sendBeam: (
    request: Omit<PeerBeamSendRequest, 'clientBeamId'>,
    targetName?: string,
    options?: { silent?: boolean | undefined },
  ) => Promise<boolean>;
  sendFiles: (nodeId: string, filePaths: string[], targetName?: string) => Promise<void>;
  cancelBeam: (beamId: string) => Promise<void>;
  dismissTransfer: (beamId: string) => void;
  setDropTarget: (nodeId: string | null) => void;
  respondBeam: (beamId: string, accept: boolean) => Promise<void>;
  waitingForAccessibility: boolean;
  requestedAccessibility: boolean;
  checkingAccessibility: boolean;
  checkAccessibility: (request?: boolean, forceOpenSettings?: boolean) => Promise<void>;
  openInputMonitoringSettings: () => Promise<void>;
  updateKvmPrefs: (patch: Partial<KvmPreferencesUpdate>) => Promise<void>;
  toggleKvmLock: () => Promise<void>;
  setProtectedCorner: (corner: KvmCorner, enabled: boolean) => Promise<void>;
  panicDisconnect: () => Promise<void>;
  quickBeamClipboard: () => Promise<void>;
}

function toastIpcErr(err: unknown): void {
  showToast(formatPeerError(normalizeIpcError(err), translate()), 'error');
}

function ipcReason(err: unknown): string | undefined {
  return normalizeIpcError(err).params?.find(([k]) => k === 'reason')?.[1];
}

function newClientBeamId(): string {
  const c = globalThis.crypto;
  if (c && typeof c.randomUUID === 'function') return c.randomUUID();
  return `beam-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function fileBaseName(path: string): string {
  const parts = path.split(/[\\/]/);
  return parts[parts.length - 1] || path;
}

function beamTitle(request: Omit<PeerBeamSendRequest, 'clientBeamId'>): string {
  if (request.filePath) return fileBaseName(request.filePath);
  const t = translate();
  return request.fromClipboard ? t('peerLink.beamClipboardTitle') : t('peerLink.beamTextTitle');
}

function withoutKey<T>(record: Record<string, T>, key: string): Record<string, T> {
  if (!(key in record)) return record;
  const next = { ...record };
  delete next[key];
  return next;
}

/** Optimistically applies a grant change, swapping an occupant off the target edge like the backend. */
export function applyGrantToPeers(
  peers: TrustedPeerInfo[],
  request: PeerGrantUpdateRequest,
): TrustedPeerInfo[] {
  const subject = peers.find((p) => p.nodeId === request.nodeId);
  if (!subject) return peers;
  const vacated = subject.kvmEdge;
  return peers.map((p) => {
    if (p.nodeId === request.nodeId) {
      return {
        ...p,
        scope: request.scope,
        kvmEdge: request.kvmEdge,
        kvmOffset: request.kvmOffset,
        kvmModifierProfile: request.kvmModifierProfile,
      };
    }
    if (
      request.scope === 'own-device' &&
      request.kvmEdge !== null &&
      p.scope === 'own-device' &&
      p.kvmEdge === request.kvmEdge
    ) {
      return { ...p, kvmEdge: vacated };
    }
    return p;
  });
}

type PeerLinkSet = (updater: (state: PeerLinkState) => Partial<PeerLinkState>) => void;

function markPending(set: PeerLinkSet, key: string, op: PeerPendingOp): void {
  set((s) => ({ pending: { ...s.pending, [key]: op } }));
}

function clearPending(set: PeerLinkSet, key: string): void {
  set((s) => ({ pending: withoutKey(s.pending, key) }));
}

/** In-flight grant and KVM pref edits, re-applied on top of snapshots that race the IPC round-trip. */
const pendingGrants = new Map<string, PeerGrantUpdateRequest>();
type KvmPrefKey = keyof KvmPreferencesUpdate;
type KvmPrefValue = boolean | number;
type KvmPrefs = Pick<PeerKvmStatus, KvmPrefKey | 'prefsRevision'>;
const pendingKvmFields = new Map<KvmPrefKey, { seq: number; value: KvmPrefValue }>();
let kvmPrefsSeq = 0;
let kvmPrefsWrites = Promise.resolve();
let lastServerKvmPrefs: KvmPrefs | null = null;
const transferTimers = new Map<string, ReturnType<typeof setTimeout>>();

function kvmPrefsFromStatus(kvm: PeerKvmStatus): KvmPrefs {
  return {
    prefsRevision: kvm.prefsRevision,
    edgeDwellMs: kvm.edgeDwellMs,
    highLatencyMode: kvm.highLatencyMode,
    autoClipboardSync: kvm.autoClipboardSync,
    clipboardIncludeImage: kvm.clipboardIncludeImage,
    scrollReverse: kvm.scrollReverse,
    scrollScalePercent: kvm.scrollScalePercent,
  };
}

function applyKvmPrefsPatch(
  kvm: PeerKvmStatus,
  fields: Map<KvmPrefKey, { seq: number; value: KvmPrefValue }>,
): PeerKvmStatus {
  if (fields.size === 0) return kvm;
  const next = { ...kvm };
  const edgeDwell = fields.get('edgeDwellMs');
  if (typeof edgeDwell?.value === 'number') next.edgeDwellMs = edgeDwell.value;
  const highLatency = fields.get('highLatencyMode');
  if (typeof highLatency?.value === 'boolean') next.highLatencyMode = highLatency.value;
  const autoClip = fields.get('autoClipboardSync');
  if (typeof autoClip?.value === 'boolean') next.autoClipboardSync = autoClip.value;
  const clipImg = fields.get('clipboardIncludeImage');
  if (typeof clipImg?.value === 'boolean') next.clipboardIncludeImage = clipImg.value;
  const scrollRev = fields.get('scrollReverse');
  if (typeof scrollRev?.value === 'boolean') next.scrollReverse = scrollRev.value;
  const scrollScale = fields.get('scrollScalePercent');
  if (typeof scrollScale?.value === 'number') next.scrollScalePercent = scrollScale.value;
  return next;
}

function overlayPendingGrants(snapshot: PeerLinkStatusSnapshot): PeerLinkStatusSnapshot {
  if (pendingGrants.size === 0 && pendingKvmFields.size === 0) return snapshot;
  let trustedPeers = snapshot.trustedPeers;
  for (const request of pendingGrants.values()) {
    trustedPeers = applyGrantToPeers(trustedPeers, request);
  }
  const kvm = applyKvmPrefsPatch(snapshot.kvm, pendingKvmFields);
  return { ...snapshot, trustedPeers, kvm };
}

function confirmKvmPrefs(kvm: PeerKvmStatus): KvmPrefs {
  const previous = lastServerKvmPrefs;
  if (
    usePeerLinkStore.getState().snapshot &&
    previous &&
    previous.prefsRevision > kvm.prefsRevision
  ) {
    return previous;
  }
  const prefs = kvmPrefsFromStatus(kvm);
  lastServerKvmPrefs = prefs;
  return prefs;
}

function applyServerSnapshot(snapshot: PeerLinkStatusSnapshot): PeerLinkStatusSnapshot {
  const prefs = confirmKvmPrefs(snapshot.kvm);
  const merged =
    prefs.prefsRevision === snapshot.kvm.prefsRevision
      ? snapshot
      : { ...snapshot, kvm: { ...snapshot.kvm, ...prefs } };
  return overlayPendingGrants(merged);
}

function applyServerKvm(kvm: PeerKvmStatus): PeerKvmStatus {
  return applyKvmPrefsPatch({ ...kvm, ...confirmKvmPrefs(kvm) }, pendingKvmFields);
}

function scheduleTransferCleanup(
  beamId: string,
  delayMs: number,
  dismiss: (beamId: string) => void,
): void {
  const existing = transferTimers.get(beamId);
  if (existing !== undefined) clearTimeout(existing);
  transferTimers.set(
    beamId,
    setTimeout(() => {
      transferTimers.delete(beamId);
      dismiss(beamId);
    }, delayMs),
  );
}

export const usePeerLinkStore = create<PeerLinkState>((set, get) => ({
  modalOpen: false,
  activeTab: 'devices',
  snapshot: null,
  busy: false,
  pending: {},
  transfers: {},
  dropTargetNodeId: null,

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
      if (!snapshot || !snapshot.trustedPeers.some((p) => p.nodeId === nodeId)) return {};
      return {
        snapshot: {
          ...snapshot,
          trustedPeers: snapshot.trustedPeers.map((p) => {
            if (p.nodeId !== nodeId) return p;
            // A latency sample proves the session is live even if our snapshot is stale.
            const reachable = p.connectionState === 'live' || p.connectionState === 'degraded';
            return {
              ...p,
              rttMs,
              connected: true,
              connectionState: reachable ? p.connectionState : 'live',
            };
          }),
        },
      };
    }),

  applySnapshot: (incoming) => {
    const snapshot = applyServerSnapshot(incoming);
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

  applyBeamProgress: (progress) => {
    set((s) => ({ transfers: { ...s.transfers, [progress.beamId]: progress } }));
    if (progress.phase !== 'transferring') {
      scheduleTransferCleanup(
        progress.beamId,
        progress.phase === 'completed' ? TRANSFER_DONE_LINGER_MS : TRANSFER_FAILED_LINGER_MS,
        get().dismissTransfer,
      );
    }
  },

  refresh: async () => {
    const previous = get().snapshot;
    try {
      const incoming = await peerLinkGetStatus();
      const current = get().snapshot;
      if (current !== previous) return current;
      const snap = applyServerSnapshot(incoming);
      set({ snapshot: snap });
      return snap;
    } catch {
      return null;
    }
  },

  setEnabled: async (enabled) => {
    set({ busy: true });
    try {
      const snap = applyServerSnapshot(await peerLinkSetEnabled(enabled));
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
    markPending(set, target, 'connect');
    try {
      const snap = await peerLinkConnectAndPair(target, pin, scope);
      set({ snapshot: applyServerSnapshot(snap) });
      return true;
    } catch (err: unknown) {
      toastIpcErr(err);
      return false;
    } finally {
      clearPending(set, target);
    }
  },

  connectPeer: async (nodeId) => {
    if (get().pending[nodeId]) return;
    markPending(set, nodeId, 'connect');
    try {
      const snap = await peerLinkConnectPeer(nodeId);
      set({ snapshot: applyServerSnapshot(snap) });
    } catch (err: unknown) {
      toastIpcErr(err);
    } finally {
      clearPending(set, nodeId);
    }
  },

  respondPairing: async (sessionId, approve, scope) => {
    try {
      const snap = await peerLinkRespondPairing(sessionId, approve, scope);
      set({ snapshot: applyServerSnapshot(snap) });
    } catch (err: unknown) {
      toastIpcErr(err);
    }
  },

  updateGrant: async (request) => {
    const before = get().snapshot?.trustedPeers ?? null;
    pendingGrants.set(request.nodeId, request);
    set((s) =>
      s.snapshot
        ? {
            snapshot: {
              ...s.snapshot,
              trustedPeers: applyGrantToPeers(s.snapshot.trustedPeers, request),
            },
          }
        : {},
    );
    markPending(set, request.nodeId, 'grant');
    const settle = () => {
      if (pendingGrants.get(request.nodeId) !== request) return false;
      pendingGrants.delete(request.nodeId);
      clearPending(set, request.nodeId);
      return true;
    };
    try {
      const snap = await peerLinkUpdateGrant(request);
      if (settle()) set({ snapshot: applyServerSnapshot(snap) });
    } catch (err: unknown) {
      if (settle() && before) {
        // Roll back only the peers this request touched; keep any newer fields from events.
        const touched = new Set(
          applyGrantToPeers(before, request)
            .filter((p, i) => p !== before[i])
            .map((p) => p.nodeId),
        );
        set((s) =>
          s.snapshot
            ? {
                snapshot: {
                  ...s.snapshot,
                  trustedPeers: s.snapshot.trustedPeers.map((p) => {
                    const prior = touched.has(p.nodeId)
                      ? before.find((b) => b.nodeId === p.nodeId)
                      : undefined;
                    return prior
                      ? {
                          ...p,
                          scope: prior.scope,
                          kvmEdge: prior.kvmEdge,
                          kvmOffset: prior.kvmOffset,
                          kvmModifierProfile: prior.kvmModifierProfile,
                        }
                      : p;
                  }),
                },
              }
            : {},
        );
      }
      toastIpcErr(err);
    }
  },

  revokePeer: async (nodeId) => {
    markPending(set, nodeId, 'revoke');
    try {
      const snap = await peerLinkRevokePeer(nodeId);
      set({ snapshot: applyServerSnapshot(snap) });
      showToast(translate()('peerLink.revokedToast'), 'info');
    } catch (err: unknown) {
      toastIpcErr(err);
    } finally {
      clearPending(set, nodeId);
    }
  },

  sendBeam: async (request, targetName, options) => {
    const clientBeamId = newClientBeamId();
    const transfer: PeerBeamTransfer = {
      beamId: clientBeamId,
      nodeId: request.targetNodeId,
      direction: 'outgoing',
      title: beamTitle(request),
      transferredBytes: 0,
      totalBytes: 0,
      phase: 'transferring',
      errorReason: null,
    };
    set((s) => ({ transfers: { ...s.transfers, [clientBeamId]: transfer } }));
    const finish = (phase: PeerBeamTransfer['phase'], errorReason: string | null) => {
      set((s) => {
        const current = s.transfers[clientBeamId];
        if (!current) return {};
        const transferredBytes =
          phase === 'completed' ? current.totalBytes : current.transferredBytes;
        return {
          transfers: {
            ...s.transfers,
            [clientBeamId]: { ...current, phase, errorReason, transferredBytes },
          },
        };
      });
      const linger = phase === 'completed' ? TRANSFER_DONE_LINGER_MS : TRANSFER_FAILED_LINGER_MS;
      scheduleTransferCleanup(clientBeamId, linger, get().dismissTransfer);
    };
    try {
      const snap = await peerLinkSendBeam({ ...request, clientBeamId });
      set({ snapshot: applyServerSnapshot(snap) });
      finish('completed', null);
      if (!options?.silent) {
        showToast(
          translate()('peerLink.beamSentToast', {
            name: targetName || request.targetNodeId.slice(0, 8),
          }),
          'info',
        );
      }
      return true;
    } catch (err: unknown) {
      const reason = ipcReason(err) ?? null;
      if (reason === 'beamCancelled') {
        finish('cancelled', reason);
        return false;
      }
      finish('failed', reason);
      toastIpcErr(err);
      return false;
    }
  },

  sendFiles: async (nodeId, filePaths, targetName) => {
    if (filePaths.length === 0) return;
    const results = await Promise.all(
      filePaths.map((filePath) =>
        get().sendBeam(
          { targetNodeId: nodeId, text: null, filePath, fromClipboard: false },
          targetName,
          { silent: true },
        ),
      ),
    );
    const sent = results.filter(Boolean).length;
    if (sent === 0) return;
    const name = targetName || nodeId.slice(0, 8);
    const t = translate();
    showToast(
      sent === 1
        ? t('peerLink.beamSentToast', { name })
        : t('peerLink.beamFilesSentToast', { name, count: sent }),
      'info',
    );
  },

  cancelBeam: async (beamId) => {
    set((s) => {
      const current = s.transfers[beamId];
      if (!current || current.phase !== 'transferring') return {};
      return { transfers: { ...s.transfers, [beamId]: { ...current, phase: 'cancelled' } } };
    });
    scheduleTransferCleanup(beamId, TRANSFER_FAILED_LINGER_MS, get().dismissTransfer);
    try {
      await peerLinkCancelBeam(beamId);
    } catch (err: unknown) {
      if (ipcReason(err) !== 'beamCancelled') toastIpcErr(err);
    }
  },

  dismissTransfer: (beamId) => {
    const timer = transferTimers.get(beamId);
    if (timer !== undefined) {
      clearTimeout(timer);
      transferTimers.delete(beamId);
    }
    set((s) => ({ transfers: withoutKey(s.transfers, beamId) }));
  },

  setDropTarget: (nodeId) => {
    if (get().dropTargetNodeId !== nodeId) set({ dropTargetNodeId: nodeId });
  },

  respondBeam: async (beamId, accept) => {
    try {
      const snap = await peerLinkRespondBeam(beamId, accept);
      set({ snapshot: applyServerSnapshot(snap) });
    } catch (err: unknown) {
      toastIpcErr(err);
    }
  },

  requestedAccessibility: false,
  waitingForAccessibility: false,
  checkingAccessibility: false,
  checkAccessibility: async (request = false, forceOpenSettings) => {
    if (get().checkingAccessibility) return;
    const openSettings = forceOpenSettings ?? (request && get().requestedAccessibility);
    set({ checkingAccessibility: true });
    try {
      const rawKvm = await peerLinkCheckAccessibility(request, openSettings);
      const kvm = applyServerKvm(rawKvm);
      const accessReady =
        kvm.accessibilityGranted &&
        kvm.postEventGranted &&
        kvm.captureIssue !== 'input-monitoring-missing';
      set((s) => ({
        snapshot: s.snapshot ? { ...s.snapshot, kvm } : null,
        requestedAccessibility: !accessReady && (request || s.requestedAccessibility),
        waitingForAccessibility:
          s.modalOpen && !accessReady && (request || s.waitingForAccessibility),
      }));
    } catch (err: unknown) {
      if (request) toastIpcErr(err);
    } finally {
      set({ checkingAccessibility: false });
    }
  },

  setProtectedCorner: async (corner, enabled) => {
    try {
      const kvm = applyServerKvm(await peerLinkSetProtectedCorner(corner, enabled));
      set((s) => (s.snapshot ? { snapshot: { ...s.snapshot, kvm } } : {}));
    } catch (err: unknown) {
      toastIpcErr(err);
    }
  },

  openInputMonitoringSettings: async () => {
    set((s) => ({ waitingForAccessibility: s.modalOpen }));
    try {
      await peerLinkOpenInputMonitoringSettings();
    } catch (err: unknown) {
      set({ waitingForAccessibility: false });
      toastIpcErr(err);
    }
  },

  updateKvmPrefs: async (patch) => {
    const entries: [KvmPrefKey, KvmPrefValue][] = [];
    for (const [k, v] of Object.entries(patch) as [KvmPrefKey, KvmPrefValue | null | undefined][]) {
      if (v !== null && v !== undefined) entries.push([k, v]);
    }
    if (entries.length === 0) return;
    const seq = ++kvmPrefsSeq;
    const prevKvm = get().snapshot?.kvm ?? null;
    for (const [k, value] of entries) {
      pendingKvmFields.set(k, { seq, value });
    }
    set((s) => (s.snapshot ? { snapshot: overlayPendingGrants(s.snapshot) } : {}));
    // Send writes in user order while allowing later values to appear immediately.
    const write = kvmPrefsWrites.then(() =>
      peerLinkUpdateKvmPrefs({
        edgeDwellMs: patch.edgeDwellMs ?? null,
        highLatencyMode: patch.highLatencyMode ?? null,
        autoClipboardSync: patch.autoClipboardSync ?? null,
        clipboardIncludeImage: patch.clipboardIncludeImage ?? null,
        scrollReverse: patch.scrollReverse ?? null,
        scrollScalePercent: patch.scrollScalePercent ?? null,
      }),
    );
    kvmPrefsWrites = write.then(
      () => {},
      () => {},
    );
    try {
      const snap = await write;
      for (const [k] of entries) {
        if (pendingKvmFields.get(k)?.seq === seq) pendingKvmFields.delete(k);
      }
      const prefs = confirmKvmPrefs(snap.kvm);
      set(({ snapshot }) => {
        const current = snapshot ?? snap;
        return {
          snapshot: overlayPendingGrants({ ...current, kvm: { ...current.kvm, ...prefs } }),
        };
      });
    } catch (err: unknown) {
      for (const [k] of entries) {
        if (pendingKvmFields.get(k)?.seq === seq) pendingKvmFields.delete(k);
      }
      const fallbackPrefs = lastServerKvmPrefs ?? (prevKvm && kvmPrefsFromStatus(prevKvm));
      if (fallbackPrefs) {
        set((s) =>
          s.snapshot
            ? {
                snapshot: {
                  ...s.snapshot,
                  kvm: applyKvmPrefsPatch(
                    { ...s.snapshot.kvm, ...fallbackPrefs },
                    pendingKvmFields,
                  ),
                },
              }
            : {},
        );
      }
      toastIpcErr(err);
    }
  },

  toggleKvmLock: async () => {
    try {
      const kvm = applyServerKvm(await peerLinkToggleKvmLock());
      set((s) => (s.snapshot ? { snapshot: { ...s.snapshot, kvm } } : {}));
    } catch (err: unknown) {
      toastIpcErr(err);
    }
  },

  panicDisconnect: async () => {
    try {
      const snap = applyServerSnapshot(await peerLinkPanicDisconnect());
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
