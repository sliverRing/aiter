import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { PeerLinkStatusSnapshot } from '@/core/contracts/generated';

const ipcMocks = vi.hoisted(() => ({
  peerLinkSendBeam: vi.fn(),
  peerLinkGetStatus: vi.fn(),
}));

vi.mock('@/core/ipc', () => ({
  peerLinkSendBeam: ipcMocks.peerLinkSendBeam,
  peerLinkGetStatus: ipcMocks.peerLinkGetStatus,
  peerLinkSetEnabled: vi.fn(),
  peerLinkOpenPin: vi.fn(),
  peerLinkConnectAndPair: vi.fn(),
  peerLinkRespondPairing: vi.fn(),
  peerLinkUpdateGrant: vi.fn(),
  peerLinkRevokePeer: vi.fn(),
  peerLinkRespondBeam: vi.fn(),
  peerLinkSetKvmEnabled: vi.fn(),
  peerLinkToggleKvmLock: vi.fn(),
  peerLinkPanicDisconnect: vi.fn(),
  clipboardWriteText: vi.fn(),
  fsRevealInOs: vi.fn(),
  pickLocalUploadFiles: vi.fn(() => Promise.resolve([])),
  normalizeIpcError: (err: unknown) => ({
    code: 'PEER_LINK_ERROR',
    message: String(err),
    params: null,
  }),
}));

import { KvmTopologyCard } from './KvmTopologyCard';
import { PeerBeamPanel } from './PeerBeamPanel';
import { PeerDevicesTab } from './PeerDevicesTab';
import { usePeerLinkStore } from './store';

function sampleSnapshot(): PeerLinkStatusSnapshot {
  return {
    enabled: true,
    nodeId: 'a'.repeat(64),
    shortId: 'AAAA-AAAA',
    displayName: 'MacStudio',
    platform: 'macos',
    quicPort: 47501,
    localIps: ['192.168.1.10'],
    quickConnectCode: 'aiter://link/v1/192.168.1.10:47501#482-915',
    discoveredPeers: [],
    trustedPeers: [
      {
        nodeId: 'b'.repeat(64),
        shortId: 'BBBB-BBBB',
        displayName: 'Win11-PC',
        platform: 'windows',
        scope: 'own-device',
        lastAddr: '192.168.1.20:47501',
        connected: true,
        rttMs: 2,
        kvmEdge: 'right',
        kvmOffset: 150,
        kvmModifierProfile: 'mac-intuition',
        peerScreenWidth: 1920,
        peerScreenHeight: 1080,
        signatureValid: true,
        trustedAt: '2026-11-28T12:00:00Z',
        expiresAt: null,
      },
    ],
    activePairing: null,
    recentBeams: [
      {
        id: 'beam-1',
        fromNodeId: 'b'.repeat(64),
        fromName: 'Win11-PC',
        kind: 'image-png',
        title: 'clipboard-120000.png',
        textContent: null,
        byteLen: 12800,
        savedPath: '/tmp/aiter-clips/clipboard-120000.png',
        pendingAccept: false,
        createdAtMs: 1700000000000,
      },
    ],
    kvm: {
      supported: true,
      accessibilityGranted: true,
      enabled: true,
      daemonRunning: true,
      activeTargetNodeId: null,
      activeTargetName: null,
      cursorLocked: false,
      localScreenWidth: 2560,
      localScreenHeight: 1440,
    },
  };
}

describe('Peer Link & Seamless KVM store and components', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    usePeerLinkStore.setState({
      modalOpen: false,
      activeTab: 'devices',
      snapshot: null,
      busy: false,
    });
  });

  it('renders KVM spatial topology card in both docked-peer and zero-peer invitation states', () => {
    const snap = sampleSnapshot();
    const html = renderToStaticMarkup(<KvmTopologyCard snapshot={snap} />);
    expect(html).toContain('MacStudio');
    expect(html).toContain('2560×1440');
    expect(html).toContain('Win11-PC');
    expect(html).toContain('2ms');
    expect(html).toContain('Esc');

    const emptyHtml = renderToStaticMarkup(
      <KvmTopologyCard snapshot={{ ...snap, trustedPeers: [] }} />,
    );
    expect(emptyHtml).toContain('MacStudio');
    expect(emptyHtml).not.toContain('Win11-PC');
  });

  it('renders unified PeerDevicesTab with proportional stage, peer resolution, and nearby one-click connect', () => {
    const snap = sampleSnapshot();
    const liveHtml = renderToStaticMarkup(
      <PeerDevicesTab
        snapshot={{
          ...snap,
          discoveredPeers: [
            {
              nodeId: 'd'.repeat(64),
              shortId: 'DDDD-DDDD',
              displayName: 'MacBook-Air',
              platform: 'macos',
              addresses: ['192.168.1.45'],
              quicPort: 47501,
              routeKind: 'lan-direct',
              lastSeenMs: Date.now(),
            },
          ],
        }}
      />,
    );
    expect(liveHtml).toContain('Win11-PC');
    expect(liveHtml).toContain('1920×1080');
    expect(liveHtml).toContain('2ms');
    expect(liveHtml).toContain('MacBook-Air');
    expect(liveHtml).not.toContain('role="switch"');

    const offHtml = renderToStaticMarkup(<PeerDevicesTab snapshot={{ ...snap, enabled: false }} />);
    expect(offHtml).not.toEqual(liveHtml);

    usePeerLinkStore.getState().setModalOpen(true, 'kvm');
    expect(usePeerLinkStore.getState().activeTab).toBe('devices');
  });

  it('renders PeerBeamPanel with connected peer target and recent screenshot drop', () => {
    const snap = sampleSnapshot();
    const html = renderToStaticMarkup(<PeerBeamPanel snapshot={snap} />);
    expect(html).toContain('Win11-PC');
    expect(html).toContain('clipboard-120000.png');
    expect(html).toContain('/tmp/aiter-clips/clipboard-120000.png');
  });

  it('auto-opens modal when an incoming SAS confirmation arrives and one-click beams when 1 peer is online', async () => {
    const snap = sampleSnapshot();
    usePeerLinkStore.getState().applySnapshot({
      ...snap,
      activePairing: {
        sessionId: 'sess-1',
        peerNodeId: 'c'.repeat(64),
        peerShortId: 'CCCC-CCCC',
        peerName: 'Surface-Pro',
        peerPlatform: 'windows',
        peerAddr: '192.168.1.33:47501',
        direction: 'incoming',
        phase: 'awaiting-confirm',
        pinCode: null,
        sasCode: '7F3A-91C0',
        expiresAtMs: Date.now() + 60_000,
        error: null,
      },
    });
    expect(usePeerLinkStore.getState().modalOpen).toBe(true);
    expect(usePeerLinkStore.getState().activeTab).toBe('devices');

    ipcMocks.peerLinkSendBeam.mockResolvedValueOnce(snap);
    usePeerLinkStore.setState({ modalOpen: false, snapshot: snap });
    await usePeerLinkStore.getState().quickBeamClipboard();
    expect(ipcMocks.peerLinkSendBeam).toHaveBeenCalledWith({
      targetNodeId: 'b'.repeat(64),
      text: null,
      filePath: null,
      fromClipboard: true,
    });
  });
});
