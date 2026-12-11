import type {
  KvmCorner,
  KvmPreferencesUpdate,
  PairingSessionView,
  PeerBeamSendRequest,
  PeerCapabilityScope,
  PeerGrantUpdateRequest,
  PeerKvmStatus,
  PeerLinkStatusSnapshot,
} from '@/core/contracts/generated';
import { invokeCommand } from './client';

export async function peerLinkGetStatus(): Promise<PeerLinkStatusSnapshot> {
  return invokeCommand<PeerLinkStatusSnapshot>('peer_link_get_status');
}

export async function peerLinkSetEnabled(enabled: boolean): Promise<PeerLinkStatusSnapshot> {
  return invokeCommand<PeerLinkStatusSnapshot>('peer_link_set_enabled', { enabled });
}

export async function peerLinkOpenPin(): Promise<PairingSessionView> {
  return invokeCommand<PairingSessionView>('peer_link_open_pin');
}

export async function peerLinkConnectAndPair(
  target: string,
  pin: string,
  scope: PeerCapabilityScope,
): Promise<PeerLinkStatusSnapshot> {
  return invokeCommand<PeerLinkStatusSnapshot>('peer_link_connect_and_pair', {
    target,
    pin,
    scope,
  });
}

export async function peerLinkRespondPairing(
  sessionId: string,
  approve: boolean,
  scope: PeerCapabilityScope,
): Promise<PeerLinkStatusSnapshot> {
  return invokeCommand<PeerLinkStatusSnapshot>('peer_link_respond_pairing', {
    sessionId,
    approve,
    scope,
  });
}

export async function peerLinkUpdateGrant(
  request: PeerGrantUpdateRequest,
): Promise<PeerLinkStatusSnapshot> {
  return invokeCommand<PeerLinkStatusSnapshot>('peer_link_update_grant', { request });
}

export async function peerLinkRevokePeer(nodeId: string): Promise<PeerLinkStatusSnapshot> {
  return invokeCommand<PeerLinkStatusSnapshot>('peer_link_revoke_peer', { nodeId });
}

export async function peerLinkSendBeam(
  request: PeerBeamSendRequest,
): Promise<PeerLinkStatusSnapshot> {
  return invokeCommand<PeerLinkStatusSnapshot>('peer_link_send_beam', { request });
}

export async function peerLinkRespondBeam(
  beamId: string,
  accept: boolean,
): Promise<PeerLinkStatusSnapshot> {
  return invokeCommand<PeerLinkStatusSnapshot>('peer_link_respond_beam', {
    beamId,
    accept,
  });
}

export async function peerLinkCheckAccessibility(
  prompt: boolean,
  openSettings: boolean,
): Promise<PeerKvmStatus> {
  return invokeCommand<PeerKvmStatus>('peer_link_check_accessibility', { prompt, openSettings });
}

export async function peerLinkToggleKvmLock(): Promise<PeerKvmStatus> {
  return invokeCommand<PeerKvmStatus>('peer_link_toggle_kvm_lock');
}

export async function peerLinkPanicDisconnect(): Promise<PeerLinkStatusSnapshot> {
  return invokeCommand<PeerLinkStatusSnapshot>('peer_link_panic_disconnect');
}

export async function peerLinkRevealBeam(beamId: string): Promise<void> {
  return invokeCommand<void>('peer_link_reveal_beam', { beamId });
}

/** Dial a trusted peer right away (no pairing) and reset its reconnect backoff. */
export async function peerLinkConnectPeer(nodeId: string): Promise<PeerLinkStatusSnapshot> {
  return invokeCommand<PeerLinkStatusSnapshot>('peer_link_connect_peer', { nodeId });
}

export async function peerLinkCancelBeam(beamId: string): Promise<void> {
  return invokeCommand<void>('peer_link_cancel_beam', { beamId });
}

/** Full text of a text beam whose snapshot preview was truncated. */
export async function peerLinkGetBeamText(beamId: string): Promise<string> {
  return invokeCommand<string>('peer_link_get_beam_text', { beamId });
}

export function peerLinkSetProtectedCorner(
  corner: KvmCorner,
  enabled: boolean,
): Promise<PeerKvmStatus> {
  return invokeCommand<PeerKvmStatus>('peer_link_set_protected_corner', { corner, enabled });
}

export function peerLinkUpdateKvmPrefs(
  update: KvmPreferencesUpdate,
): Promise<PeerLinkStatusSnapshot> {
  return invokeCommand<PeerLinkStatusSnapshot>('peer_link_update_kvm_prefs', { update });
}

export function peerLinkOpenInputMonitoringSettings(): Promise<void> {
  return invokeCommand<void>('peer_link_open_input_monitoring_settings');
}
