import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { PeerLinkStatusSnapshot } from '@/core/contracts/generated';
import { translate } from '@/core/i18n';

const ipcMocks = vi.hoisted(() => ({
  platformTakeLoginStartupOffer: vi.fn(),
  platformSetLoginStartup: vi.fn(),
  peerLinkSendBeam: vi.fn(),
  peerLinkGetStatus: vi.fn(),
  peerLinkCheckAccessibility: vi.fn(),
}));

vi.mock('@/core/ipc', () => ({
  peerLinkSendBeam: ipcMocks.peerLinkSendBeam,
  peerLinkGetStatus: ipcMocks.peerLinkGetStatus,
  platformTakeLoginStartupOffer: ipcMocks.platformTakeLoginStartupOffer,
  platformSetLoginStartup: ipcMocks.platformSetLoginStartup,
  peerLinkSetEnabled: vi.fn(),
  peerLinkOpenPin: vi.fn(),
  peerLinkConnectAndPair: vi.fn(),
  peerLinkRespondPairing: vi.fn(),
  peerLinkUpdateGrant: vi.fn(),
  peerLinkRevokePeer: vi.fn(),
  peerLinkRespondBeam: vi.fn(),
  peerLinkCheckAccessibility: ipcMocks.peerLinkCheckAccessibility,
  peerLinkToggleKvmLock: vi.fn(),
  peerLinkPanicDisconnect: vi.fn(),
  peerLinkRevealBeam: vi.fn(),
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
import { peerConnectionSummary } from './PeerConnectionButton';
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
      protectedCorners: [],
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

  it('offers login startup only after a confirmed own-device pairing and writes only on acceptance', async () => {
    const store = usePeerLinkStore.getState();
    const snapshot = sampleSnapshot();
    store.applySnapshot(snapshot);
    await store.onPaired('drop-only');
    await store.onPaired('shared-pane');
    expect(ipcMocks.platformTakeLoginStartupOffer).not.toHaveBeenCalled();
    ipcMocks.platformTakeLoginStartupOffer.mockResolvedValueOnce(true).mockResolvedValue(false);
    await store.onPaired('own-device');
    expect(usePeerLinkStore.getState().startupOffer).toBe(true);
    expect(ipcMocks.platformSetLoginStartup).not.toHaveBeenCalled();
    store.dismissStartupOffer();
    store.applySnapshot(snapshot);
    await store.onPaired('own-device');
    expect(usePeerLinkStore.getState().startupOffer).toBe(false);
    expect(ipcMocks.platformSetLoginStartup).not.toHaveBeenCalled();
    usePeerLinkStore.setState({ startupOffer: true });
    ipcMocks.platformSetLoginStartup.mockResolvedValue('enabled');
    await store.acceptStartupOffer();
    expect(ipcMocks.platformSetLoginStartup).toHaveBeenCalledWith(true);
    expect(usePeerLinkStore.getState().startupOffer).toBe(false);
  });

  it('shows only measured latency from connected trusted devices or the active target', () => {
    const snapshot = sampleSnapshot();
    const peer = snapshot.trustedPeers[0];
    if (!peer) throw new Error('missing test peer');
    snapshot.trustedPeers.push(
      { ...peer, nodeId: 'c', rttMs: 12 },
      { ...peer, nodeId: 'd', signatureValid: false, rttMs: 100 },
    );
    expect(peerConnectionSummary(snapshot)).toMatchObject({ count: 2, latency: '2–12 ms' });
    snapshot.kvm.activeTargetNodeId = peer.nodeId;
    expect(peerConnectionSummary(snapshot).latency).toBe('2 ms');
    peer.rttMs = null;
    expect(peerConnectionSummary(snapshot).latency).toBe('—');
    peer.rttMs = 0;
    expect(peerConnectionSummary(snapshot).latency).toBe('0 ms');
  });

  it('waits for an asynchronous macOS permission and retries only on user request', async () => {
    const snapshot = sampleSnapshot();
    const pending = { ...snapshot.kvm, accessibilityGranted: false, daemonRunning: false };
    usePeerLinkStore.setState({
      snapshot,
      modalOpen: true,
      waitingForAccessibility: false,
      requestedAccessibility: false,
    });
    ipcMocks.peerLinkCheckAccessibility.mockResolvedValue(pending);
    const check = usePeerLinkStore.getState().checkAccessibility;
    await check(true);
    expect(usePeerLinkStore.getState().waitingForAccessibility).toBe(true);
    await check();
    await check(true);
    ipcMocks.peerLinkCheckAccessibility.mockResolvedValue({
      ...pending,
      accessibilityGranted: true,
    });
    await check();
    expect(ipcMocks.peerLinkCheckAccessibility.mock.calls).toEqual([
      [true, false],
      [false, false],
      [true, true],
      [false, false],
    ]);
    expect(usePeerLinkStore.getState().waitingForAccessibility).toBe(false);
    expect(usePeerLinkStore.getState().snapshot?.kvm.daemonRunning).toBe(false);
  });

  it('renders KVM spatial topology card in both docked-peer and zero-peer invitation states', () => {
    const snap = sampleSnapshot();
    const html = renderToStaticMarkup(<KvmTopologyCard snapshot={snap} />);
    expect(html).toContain('MacStudio');
    expect(html).toContain('macOS');
    expect(html).toContain('2560×1440');
    expect(html).toContain('Win11-PC');
    expect(html).toContain('Windows');
    expect(html).toContain('1920×1080');
    expect(html).toContain('2ms');
    expect(html).not.toContain('Esc');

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

  it('renders PeerBeamPanel with OS-aware file reveal action and distinct text copy preview', () => {
    const snap = sampleSnapshot();
    const mixedSnap: PeerLinkStatusSnapshot = {
      ...snap,
      recentBeams: [
        ...snap.recentBeams,
        {
          id: 'beam-file-1',
          fromNodeId: 'b'.repeat(64),
          fromName: 'DESKTOP-TQ028A9',
          kind: 'file',
          title: 'uninstall.exe',
          textContent: null,
          byteLen: 2_411_724,
          savedPath: '/Users/dev/Downloads/uninstall.exe',
          pendingAccept: false,
          createdAtMs: 1700000005000,
        },
        {
          id: 'beam-text-1',
          fromNodeId: 'b'.repeat(64),
          fromName: 'DESKTOP-TQ028A9',
          kind: 'text',
          title: '你好世界',
          textContent: '你好世界\necho ok',
          byteLen: 19,
          savedPath: null,
          pendingAccept: false,
          createdAtMs: 1700000010000,
        },
      ],
    };
    const t = translate();
    try {
      vi.stubGlobal('navigator', { platform: 'MacIntel' });
      const macHtml = renderToStaticMarkup(<PeerBeamPanel snapshot={mixedSnap} />);
      expect(macHtml).toContain('Win11-PC');
      expect(macHtml).toContain('uninstall.exe');
      expect(macHtml).toContain(t('sidebar.menu.revealOs'));
      expect(macHtml).toContain('你好世界');

      vi.stubGlobal('navigator', { platform: 'Win32' });
      const winHtml = renderToStaticMarkup(<PeerBeamPanel snapshot={mixedSnap} />);
      expect(winHtml).toContain(t('sidebar.menu.revealExplorer'));
      expect(winHtml).not.toContain(t('sidebar.menu.revealOs'));
    } finally {
      vi.unstubAllGlobals();
    }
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
        requestedScope: 'own-device',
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
