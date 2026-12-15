import type {
  KvmCaptureIssue,
  PaneStatus,
  PeerConnectionState,
  PeerLinkStatusSnapshot,
  TrustedPeerInfo,
} from '@/core/contracts/generated';
import type { NoParamMessageKey, TranslateFn } from '@/core/i18n';
import type { BadgeTone } from '@/design-system/primitives';

/** Smoothed RTT below this is comfortable for KVM. */
export const RTT_GOOD_MS = 50;
/** Smoothed RTT above this is shown as poor. */
export const RTT_POOR_MS = 120;

export type PeerHealthTone = 'good' | 'warn' | 'poor' | 'idle';

type PeerHealthInput = Pick<TrustedPeerInfo, 'connected' | 'connectionState' | 'rttMs'>;

export function peerState(peer: PeerHealthInput): PeerConnectionState {
  return peer.connectionState ?? (peer.connected ? 'live' : 'offline');
}

export function isPeerReachable(peer: PeerHealthInput): boolean {
  const state = peerState(peer);
  return state === 'live' || state === 'degraded';
}

/** `rttMs` is smoothed by the backend; 0 means under one millisecond. */
export function formatRtt(ms: number): string {
  return ms < 1 ? '<1ms' : `${Math.round(ms)}ms`;
}

export function rttTone(ms: number): Exclude<PeerHealthTone, 'idle'> {
  if (ms < RTT_GOOD_MS) return 'good';
  if (ms <= RTT_POOR_MS) return 'warn';
  return 'poor';
}

export function peerHealthTone(peer: PeerHealthInput): PeerHealthTone {
  const state = peerState(peer);
  if (state === 'offline') return 'idle';
  if (state === 'connecting' || state === 'reconnecting') return 'warn';
  if (peer.rttMs !== null) return rttTone(peer.rttMs);
  return state === 'degraded' ? 'warn' : 'good';
}

const BADGE_TONE: Record<PeerHealthTone, BadgeTone> = {
  good: 'added',
  warn: 'modified',
  poor: 'deleted',
  idle: 'neutral',
};

export function peerBadgeTone(peer: PeerHealthInput): BadgeTone {
  return BADGE_TONE[peerHealthTone(peer)];
}

const DOT_CLASS: Record<PeerHealthTone, string> = {
  good: 'bg-status-added',
  warn: 'bg-status-modified',
  poor: 'bg-status-deleted',
  idle: 'bg-muted',
};

export function healthDotClass(tone: PeerHealthTone): string {
  return DOT_CLASS[tone];
}

const TEXT_CLASS: Record<PeerHealthTone, string> = {
  good: 'text-status-added',
  warn: 'text-status-modified',
  poor: 'text-status-deleted',
  idle: 'text-muted',
};

export function healthTextClass(tone: PeerHealthTone): string {
  return TEXT_CLASS[tone];
}

export function peerDotStatus(peer: PeerHealthInput): PaneStatus {
  const state = peerState(peer);
  if (state === 'live') return 'running';
  if (state === 'offline') return 'idle';
  return 'waiting';
}

const STATE_LABEL: Record<PeerConnectionState, NoParamMessageKey> = {
  offline: 'peerLink.state.offline',
  connecting: 'peerLink.state.connecting',
  live: 'peerLink.state.live',
  degraded: 'peerLink.state.degraded',
  reconnecting: 'peerLink.state.reconnecting',
};

export function peerStateLabel(peer: PeerHealthInput, t: TranslateFn): string {
  return t(STATE_LABEL[peerState(peer)]);
}

/** Short status for badges: latency when measured and reachable, otherwise the state. */
export function peerStatusText(peer: PeerHealthInput, t: TranslateFn): string {
  if (isPeerReachable(peer) && peer.rttMs !== null) return formatRtt(peer.rttMs);
  return peerStateLabel(peer, t);
}

const CAPTURE_ISSUE_LABEL: Record<KvmCaptureIssue, NoParamMessageKey> = {
  'event-tap-unavailable': 'peerLink.captureIssue.eventTap',
  'input-hook-unavailable': 'peerLink.captureIssue.inputHook',
  'secure-input-active': 'peerLink.captureIssue.secureInput',
  'elevated-window-blocked': 'peerLink.captureIssue.elevatedWindow',
  'input-monitoring-missing': 'peerLink.captureIssue.inputMonitoring',
  'post-event-missing': 'peerLink.captureIssue.postEvent',
  'daemon-crashed': 'peerLink.captureIssue.daemonCrashed',
  'wayland-portal-unavailable': 'peerLink.captureIssue.waylandPortal',
};

export function captureIssueLabel(issue: KvmCaptureIssue, t: TranslateFn): string {
  return t(CAPTURE_ISSUE_LABEL[issue]);
}

export function kvmWaitReason(
  peer: TrustedPeerInfo,
  snapshot: PeerLinkStatusSnapshot,
  t: TranslateFn,
): string | null {
  if (peer.scope !== 'own-device' || !peer.signatureValid) return null;
  const state = peerState(peer);
  if (state === 'offline') return t('peerLink.kvmWaitOffline');
  if (state === 'connecting' || state === 'reconnecting') return t('peerLink.kvmWaitConnecting');
  if (state === 'degraded') return t('peerLink.kvmWaitLatency');
  const { kvm, platform } = snapshot;
  if (kvm.captureIssue) return captureIssueLabel(kvm.captureIssue, t);
  if (platform === 'macos' && !(kvm.accessibilityGranted && kvm.postEventGranted)) {
    return t('peerLink.kvmWaitAccess');
  }
  return peer.kvmScreenAvailable ? null : t('peerLink.kvmWaitRemote');
}
