import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { PeerLinkStatusSnapshot } from '@/core/contracts/generated';
import { formatAppError, formatPeerError, translate, useI18nStore } from '@/core/i18n';
import { normalizeIpcError } from '@/core/ipc/client';

const ipcMocks = vi.hoisted(() => ({
  platformTakeLoginStartupOffer: vi.fn(),
  platformSetLoginStartup: vi.fn(),
  peerLinkSendBeam: vi.fn(),
  peerLinkGetStatus: vi.fn(),
  peerLinkCheckAccessibility: vi.fn(),
  peerLinkConnectPeer: vi.fn(),
  peerLinkCancelBeam: vi.fn(),
  peerLinkGetBeamText: vi.fn(),
  peerLinkUpdateGrant: vi.fn(),
  peerLinkUpdateKvmPrefs: vi.fn(),
  peerLinkSetEnabled: vi.fn(),
  peerLinkSetProtectedCorner: vi.fn(),
  peerLinkToggleKvmLock: vi.fn(),
  peerLinkOpenInputMonitoringSettings: vi.fn(),
  peerLinkPanicDisconnect: vi.fn(),
}));

vi.mock('@/core/ipc', () => ({
  peerLinkSendBeam: ipcMocks.peerLinkSendBeam,
  peerLinkGetStatus: ipcMocks.peerLinkGetStatus,
  platformTakeLoginStartupOffer: ipcMocks.platformTakeLoginStartupOffer,
  platformSetLoginStartup: ipcMocks.platformSetLoginStartup,
  peerLinkSetEnabled: ipcMocks.peerLinkSetEnabled,
  peerLinkOpenPin: vi.fn(),
  peerLinkConnectAndPair: vi.fn(),
  peerLinkConnectPeer: ipcMocks.peerLinkConnectPeer,
  peerLinkRespondPairing: vi.fn(),
  peerLinkUpdateGrant: ipcMocks.peerLinkUpdateGrant,
  peerLinkRevokePeer: vi.fn(),
  peerLinkRespondBeam: vi.fn(),
  peerLinkCancelBeam: ipcMocks.peerLinkCancelBeam,
  peerLinkGetBeamText: ipcMocks.peerLinkGetBeamText,
  peerLinkCheckAccessibility: ipcMocks.peerLinkCheckAccessibility,
  peerLinkUpdateKvmPrefs: ipcMocks.peerLinkUpdateKvmPrefs,
  peerLinkOpenInputMonitoringSettings: ipcMocks.peerLinkOpenInputMonitoringSettings,
  peerLinkToggleKvmLock: ipcMocks.peerLinkToggleKvmLock,
  peerLinkSetProtectedCorner: ipcMocks.peerLinkSetProtectedCorner,
  peerLinkPanicDisconnect: ipcMocks.peerLinkPanicDisconnect,
  peerLinkRevealBeam: vi.fn(),
  onPeerFileDrag: vi.fn(() => Promise.resolve(() => {})),
  onPeerBeamProgress: vi.fn(() => Promise.resolve(() => {})),
  onPeerBeamReceived: vi.fn(() => Promise.resolve(() => {})),
  onPeerLatency: vi.fn(() => Promise.resolve(() => {})),
  onPeerLinkUpdated: vi.fn(() => Promise.resolve(() => {})),
  onPeerPaired: vi.fn(() => Promise.resolve(() => {})),
  onLoginStartupChanged: vi.fn(() => Promise.resolve(() => {})),
  subscribeTauriEvent: vi.fn(() => () => {}),
  clipboardWriteText: vi.fn(),
  fsRevealInOs: vi.fn(),
  pickLocalUploadFiles: vi.fn(() => Promise.resolve([])),
  normalizeIpcError: (err: unknown) => normalizeIpcError(err),
}));

vi.mock('zustand', async () => {
  const React = await import('react');
  const actual = await vi.importActual<typeof import('zustand')>('zustand');
  const { createStore } =
    await vi.importActual<typeof import('zustand/vanilla')>('zustand/vanilla');
  const buildStore = <T,>(initializer: import('zustand/vanilla').StateCreator<T>) => {
    const api = createStore<T>(initializer);
    const useBound = <U = T>(selector: (state: T) => U = (s) => s as unknown as U) => {
      const readSnapshot = () => {
        const state = api.getState();
        const first = selector(state);
        const second = selector(state);
        if (!Object.is(first, second)) {
          throw new Error('Unstable Zustand selector returned a new reference on identical state');
        }
        return first;
      };
      return React.useSyncExternalStore(api.subscribe, readSnapshot, readSnapshot);
    };
    return Object.assign(useBound, api);
  };
  return {
    ...actual,
    create: <T,>(initializer?: import('zustand/vanilla').StateCreator<T>) =>
      initializer ? buildStore(initializer) : buildStore,
  };
});

import { shouldAnnounceInThisWindow } from './events';
import { KvmDisplayStage } from './KvmDisplayStage';
import { KvmTopologyCard } from './KvmTopologyCard';
import { PeerBeamPanel, resolveBeamTargetSelection, submitTextBeamDraft } from './PeerBeamPanel';
import { PeerConnectionButton, peerConnectionSummary } from './PeerConnectionButton';
import { PeerControlsTab } from './PeerControlsTab';
import { PeerDevicesTab } from './PeerDevicesTab';
import { PeerLinkModal } from './PeerLinkModal';
import { usePeerLinkStore } from './store';

function sampleSnapshot(): PeerLinkStatusSnapshot {
  return {
    enabled: true,
    nodeId: 'a'.repeat(64),
    shortId: 'AAAA-AAAA',
    displayName: 'MacStudio',
    platform: 'macos',
    firewallSetupFailed: false,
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
        connectionState: 'live',
        rttMs: 2,
        kvmEdge: 'right',
        kvmOffset: 150,
        kvmModifierProfile: 'mac-intuition',
        kvmScreenAvailable: true,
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
        textTruncated: false,
        byteLen: 12800,
        savedPath: '/tmp/aiter-clips/clipboard-120000.png',
        pendingAccept: false,
        createdAtMs: 1700000000000,
      },
    ],
    kvm: {
      supported: true,
      accessibilityGranted: true,
      listenEventGranted: true,
      postEventGranted: true,
      enabled: true,
      daemonRunning: true,
      backendKind: 'macos',
      datagramFallbackActive: false,
      activeTargetNodeId: null,
      activeTargetName: null,
      cursorLocked: false,
      protectedCorners: [],
      localScreenWidth: 2560,
      localScreenHeight: 1440,
      captureIssue: null,
      prefsRevision: 0,
      edgeDwellMs: 40,
      highLatencyMode: false,
      autoClipboardSync: true,
      clipboardIncludeImage: true,
      scrollReverse: false,
      scrollScalePercent: 100,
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
      pending: {},
      transfers: {},
      dropTargetNodeId: null,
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
    expect(peerConnectionSummary(snapshot).latency).toBe('<1 ms');
    peer.rttMs = 180;
    expect(peerConnectionSummary(snapshot).tone).toBe('poor');
    peer.connected = false;
    peer.connectionState = 'reconnecting';
    snapshot.trustedPeers = [peer];
    expect(peerConnectionSummary(snapshot)).toMatchObject({ count: 0, recovering: true });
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
    expect(liveHtml).not.toContain(translate()('peerLink.kvmEnableLabel'));

    const offHtml = renderToStaticMarkup(<PeerDevicesTab snapshot={{ ...snap, enabled: false }} />);
    expect(offHtml).not.toEqual(liveHtml);

    usePeerLinkStore.getState().setModalOpen(true, 'kvm');
    expect(usePeerLinkStore.getState().activeTab).toBe('devices');
  });

  it('reports unsuccessful Windows firewall setup with the actual listening port only while disconnected', () => {
    const snap = {
      ...sampleSnapshot(),
      platform: 'windows',
      firewallSetupFailed: true,
      quicPort: 53566,
    };
    const offline = {
      ...snap,
      trustedPeers: snap.trustedPeers.map((peer) => ({ ...peer, connected: false })),
    };
    const render = (snapshot: PeerLinkStatusSnapshot) =>
      renderToStaticMarkup(<PeerDevicesTab snapshot={snapshot} />);
    const warning = translate()('peerLink.windowsFirewallSetupFailed', { port: 53566 });
    expect(render(offline)).toContain(warning);
    expect(render(snap)).not.toContain(warning);
    expect(render({ ...offline, enabled: false })).not.toContain(warning);
    expect(render({ ...offline, firewallSetupFailed: false })).not.toContain(warning);
    expect(render({ ...offline, platform: 'macos' })).not.toContain(warning);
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
          textTruncated: false,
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
          textTruncated: false,
          byteLen: 19,
          savedPath: null,
          pendingAccept: false,
          createdAtMs: 1700000010000,
        },
      ],
    };
    const prevPreference = useI18nStore.getState().preference;
    try {
      for (const { locale, macLabel, winLabel } of [
        {
          locale: 'zh-CN' as const,
          macLabel: '在访达中显示',
          winLabel: '在资源管理器中显示',
        },
        {
          locale: 'en-US' as const,
          macLabel: 'Reveal in Finder',
          winLabel: 'Reveal in File Explorer',
        },
      ]) {
        useI18nStore.getState().setPreference(locale);

        vi.stubGlobal('navigator', { platform: 'MacIntel' });
        const macHtml = renderToStaticMarkup(<PeerBeamPanel snapshot={mixedSnap} />);
        expect(macHtml).toContain('Win11-PC');
        expect(macHtml).toContain('uninstall.exe');
        expect(macHtml).toContain(macLabel);
        expect(macHtml).not.toContain(winLabel);
        expect(macHtml).toContain('你好世界');

        vi.stubGlobal('navigator', { platform: 'Win32' });
        const winHtml = renderToStaticMarkup(<PeerBeamPanel snapshot={mixedSnap} />);
        expect(winHtml).toContain(winLabel);
        expect(winHtml).not.toContain(macLabel);
      }
    } finally {
      vi.unstubAllGlobals();
      useI18nStore.getState().setPreference(prevPreference);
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
      clientBeamId: expect.any(String),
    });
  });

  it('optimistically updates KVM edge/offset and rolls back on IPC failure (UX-01)', async () => {
    const snap = sampleSnapshot();
    usePeerLinkStore.setState({ snapshot: snap });

    let rejectGrant!: (err: unknown) => void;
    ipcMocks.peerLinkUpdateGrant.mockReturnValueOnce(
      new Promise((_, reject) => {
        rejectGrant = reject;
      }),
    );

    const pendingPromise = usePeerLinkStore.getState().updateGrant({
      nodeId: 'b'.repeat(64),
      scope: 'own-device',
      kvmEdge: 'left',
      kvmOffset: -120,
      kvmModifierProfile: 'mac-intuition',
    });

    const optimisticPeer = usePeerLinkStore.getState().snapshot?.trustedPeers[0];
    expect(optimisticPeer?.kvmEdge).toBe('left');
    expect(optimisticPeer?.kvmOffset).toBe(-120);
    expect(usePeerLinkStore.getState().pending['b'.repeat(64)]).toBe('grant');

    rejectGrant({ code: 'PEER_LINK_ERROR', message: 'raw', params: [['reason', 'peerOffline']] });
    await pendingPromise;

    const rolledBack = usePeerLinkStore.getState().snapshot?.trustedPeers[0];
    expect(rolledBack?.kvmEdge).toBe('right');
    expect(rolledBack?.kvmOffset).toBe(150);
    expect(usePeerLinkStore.getState().pending['b'.repeat(64)]).toBeUndefined();
  });

  it('renders connectionState badges, offline connect button, captureIssue, and waiting reasons', () => {
    const t = translate();
    const snap = sampleSnapshot();
    const peer = snap.trustedPeers[0];
    if (!peer) throw new Error('missing peer');

    const offlineHtml = renderToStaticMarkup(
      <KvmTopologyCard
        snapshot={{
          ...snap,
          trustedPeers: [{ ...peer, connected: false, connectionState: 'offline', rttMs: null }],
          kvm: { ...snap.kvm, captureIssue: 'secure-input-active' },
        }}
      />,
    );
    expect(offlineHtml).toContain(t('peerLink.state.offline'));
    expect(offlineHtml).toContain(t('peerLink.connectPeerBtn'));
    expect(offlineHtml).toContain(t('peerLink.captureIssue.secureInput'));
    expect(offlineHtml).toContain(t('peerLink.kvmWaitOffline'));

    const paused = renderToStaticMarkup(
      <KvmTopologyCard
        snapshot={{ ...snap, trustedPeers: [{ ...peer, kvmScreenAvailable: false }] }}
      />,
    );
    expect(paused).toContain('2ms');
    expect(paused).toContain(t('peerLink.kvmWaitRemote'));
    expect(paused).not.toContain(t('peerLink.connectPeerBtn'));
    expect(renderToStaticMarkup(<KvmTopologyCard snapshot={snap} />)).not.toContain(
      t('peerLink.kvmWaitRemote'),
    );

    const degradedHtml = renderToStaticMarkup(
      <KvmTopologyCard
        snapshot={{
          ...snap,
          trustedPeers: [{ ...peer, connectionState: 'degraded', rttMs: 145 }],
        }}
      />,
    );
    expect(degradedHtml).toContain('145ms');
    expect(degradedHtml).toContain(t('peerLink.kvmWaitLatency'));
  });

  it('renders per-transfer progress with cancel, truncated text toggle, and registry keycaps', async () => {
    const t = translate();
    const snap = sampleSnapshot();
    usePeerLinkStore.setState({
      snapshot: snap,
      transfers: {
        'beam-up-1': {
          beamId: 'beam-up-1',
          nodeId: 'b'.repeat(64),
          direction: 'outgoing',
          title: 'archive.tar.gz',
          transferredBytes: 512 * 1024,
          totalBytes: 1024 * 1024,
          phase: 'transferring',
          errorReason: null,
        },
      },
    });

    const html = renderToStaticMarkup(
      <PeerBeamPanel
        snapshot={{
          ...snap,
          recentBeams: [
            {
              id: 'beam-trunc-1',
              fromNodeId: 'b'.repeat(64),
              fromName: 'Win11-PC',
              kind: 'text',
              title: 'long snippet',
              textContent: 'preview...',
              textTruncated: true,
              byteLen: 16384,
              savedPath: null,
              pendingAccept: false,
              createdAtMs: 1700000010000,
            },
          ],
        }}
      />,
    );
    expect(html).toContain('archive.tar.gz');
    expect(html).toContain('50%');
    expect(html).toContain(t('peerLink.beamCancelBtn'));
    expect(html).toContain(t('peerLink.beamViewFullBtn'));
    const sendBtnMatch = html.match(
      new RegExp(`<button[^>]*>[^]*?${t('peerLink.beamSendTextBtn')}[^]*?</button>`),
    );
    expect(sendBtnMatch?.[0]).toContain('<kbd');

    ipcMocks.peerLinkSendBeam.mockResolvedValue(snap);
    await usePeerLinkStore.getState().sendFiles('b'.repeat(64), ['/tmp/a.txt', '/tmp/b.txt']);
    expect(ipcMocks.peerLinkSendBeam).toHaveBeenCalledTimes(2);
    const ids = ipcMocks.peerLinkSendBeam.mock.calls.map(
      (c) => (c[0] as { clientBeamId: string }).clientBeamId,
    );
    expect(new Set(ids).size).toBe(2);
  });

  it('localizes peer error reasons without leaking raw detail and announces only in focused window', () => {
    const t = translate();
    const raw = {
      code: 'TIMEOUT' as const,
      message: 'internal english timeout text',
      params: [['reason', 'beamAckTimeout']] as Array<[string, string]>,
    };
    const normalized = normalizeIpcError({
      code: 'PEER_LINK_ERROR',
      message: 'raw english peer error',
      params: [['reason', 'peerOffline']],
    });
    expect(normalized.code).toBe('PEER_LINK_ERROR');
    expect(formatAppError(normalized, t)).toBe(t('peerLink.reason.peerOffline'));
    expect(formatAppError(raw, t)).toBe(t('peerLink.reason.beamAckTimeout'));
    expect(formatPeerError({ code: 'CLIPBOARD_ERROR', message: 'secret', params: null }, t)).toBe(
      t('peerLink.errorGeneric'),
    );

    try {
      vi.stubGlobal('document', { hasFocus: () => false });
      expect(shouldAnnounceInThisWindow()).toBe(false);
      vi.stubGlobal('document', { hasFocus: () => true });
      expect(shouldAnnounceInThisWindow()).toBe(true);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('keeps draft recipient unbound when removed (UI-01), dedupes in-flight text sends (UI-02), and preserves newer draft on completion (UI-03)', async () => {
    const basePeer = sampleSnapshot().trustedPeers[0];
    if (!basePeer) throw new Error('missing peer');
    const peerA = { ...basePeer, nodeId: 'a'.repeat(64), displayName: 'PeerA' };
    const peerB = { ...basePeer, nodeId: 'b'.repeat(64), displayName: 'PeerB' };

    // UI-01: removing PeerA with a non-empty draft clears selection instead of retargeting PeerB.
    expect(resolveBeamTargetSelection(peerA.nodeId, [peerB], true)).toBe('');
    expect(resolveBeamTargetSelection('', [peerB], true)).toBe('');
    expect(resolveBeamTargetSelection(peerA.nodeId, [peerB], false)).toBe(peerB.nodeId);

    // UI-02 & UI-03: concurrent submit ignored while in flight, and newer draft version survives.
    let resolveFirst!: (ok: boolean) => void;
    const sendBeam = vi.fn(
      () =>
        new Promise<boolean>((r) => {
          resolveFirst = r;
        }),
    );
    const clearDraft = vi.fn();
    let version = 1;
    const sendingRef = { current: false };
    const setSending = vi.fn();

    const first = submitTextBeamDraft({
      selectedPeer: peerA,
      draft: 'draft-v1',
      draftVersion: version,
      getCurrentVersion: () => version,
      sendingRef,
      setSending,
      sendBeam,
      clearDraft,
    });
    const duplicate = await submitTextBeamDraft({
      selectedPeer: peerA,
      draft: 'draft-v1',
      draftVersion: version,
      getCurrentVersion: () => version,
      sendingRef,
      setSending,
      sendBeam,
      clearDraft,
    });
    expect(duplicate).toBe(false);
    expect(sendBeam).toHaveBeenCalledTimes(1);

    // User edits draft to v2 while v1 is in flight -> completion must NOT clear draft.
    version = 2;
    resolveFirst(true);
    expect(await first).toBe(true);
    expect(clearDraft).not.toHaveBeenCalled();
    expect(sendingRef.current).toBe(false);

    // Next submit with matching version clears draft cleanly.
    const second = submitTextBeamDraft({
      selectedPeer: peerA,
      draft: 'draft-v2',
      draftVersion: version,
      getCurrentVersion: () => version,
      sendingRef,
      setSending,
      sendBeam: vi.fn(async () => true),
      clearDraft,
    });
    expect(await second).toBe(true);
    expect(clearDraft).toHaveBeenCalledTimes(1);
  });

  it('renders single titlebar peer button without stray panic close button (UX-09)', async () => {
    const t = translate();
    const snap = sampleSnapshot();
    usePeerLinkStore.setState({ snapshot: { ...snap, trustedPeers: [] } });
    const idleHtml = renderToStaticMarkup(
      <PeerConnectionButton packId="default" open={false} onClick={() => {}} />,
    );
    expect(idleHtml).not.toContain(t('peerLink.panicDisconnectBtn'));

    usePeerLinkStore.setState({ snapshot: snap });
    const connectedHtml = renderToStaticMarkup(
      <PeerConnectionButton packId="default" open={false} onClick={() => {}} />,
    );
    expect(connectedHtml.replaceAll('&amp;', '&')).toContain(t('titlebar.peerLinkAria'));
    expect(connectedHtml.replaceAll('&amp;', '&')).not.toContain(t('peerLink.panicDisconnectBtn'));
    expect(connectedHtml.match(/<button/g)?.length).toBe(1);

    ipcMocks.peerLinkPanicDisconnect.mockResolvedValue({ ...snap, trustedPeers: [] });
    await usePeerLinkStore.getState().panicDisconnect();
    expect(ipcMocks.peerLinkPanicDisconnect).toHaveBeenCalledTimes(1);
  });

  it('renders local control settings in dedicated PeerControlsTab instead of KvmTopologyCard', () => {
    const t = translate();
    const snap = sampleSnapshot();

    const topoHtml = renderToStaticMarkup(<KvmTopologyCard snapshot={snap} />);
    expect(topoHtml).not.toContain(t('peerLink.protectedCorners'));

    const controlsHtml = renderToStaticMarkup(<PeerControlsTab snapshot={snap} />);
    expect(controlsHtml.match(/role="switch"/g)?.length).toBe(9);
    expect(controlsHtml).toContain(t('peerLink.protectedCorners'));
    expect(controlsHtml).toContain(t('peerLink.corner.top-left'));
    expect(controlsHtml).toContain(t('peerLink.corner.bottom-right'));
    expect(controlsHtml).toContain(t('peerLink.controlsEdgeDwellLabel'));
    expect(controlsHtml).toContain('40ms');
    expect(controlsHtml).toContain(t('peerLink.controlsHighLatencyLabel'));
    expect(controlsHtml).toContain(t('peerLink.controlsAutoClipboardLabel'));
    expect(controlsHtml).toContain(t('peerLink.controlsScrollReverseLabel'));
    expect(controlsHtml).toContain(t('peerLink.kvmLockCursorBtn'));
    expect(controlsHtml).toContain(t('peerLink.kvmEscapeHint'));
    expect(controlsHtml).toContain(t('peerLink.kvmAccessGranted'));
    expect(controlsHtml).toContain(t('peerLink.kvmInputMonitoringGranted'));
    expect(controlsHtml).toContain('macos');
    expect(controlsHtml).toContain(t('peerLink.controlsDatagramOk'));

    const fallbackSnap: PeerLinkStatusSnapshot = {
      ...snap,
      kvm: {
        ...snap.kvm,
        listenEventGranted: false,
        datagramFallbackActive: true,
        captureIssue: 'elevated-window-blocked',
      },
    };
    const issueHtml = renderToStaticMarkup(<PeerControlsTab snapshot={fallbackSnap} />);
    expect(issueHtml).toContain(t('peerLink.controlsDatagramFallback'));
    expect(issueHtml).toContain(t('peerLink.captureIssue.elevatedWindow'));
    expect(issueHtml).toContain(t('peerLink.kvmOpenInputMonitoringBtn'));

    const topoIssueHtml = renderToStaticMarkup(<KvmTopologyCard snapshot={fallbackSnap} />);
    expect(topoIssueHtml).toContain(t('peerLink.captureIssue.elevatedWindow'));

    usePeerLinkStore.setState({ modalOpen: true, activeTab: 'controls', snapshot: snap });
    const modalHtml = renderToStaticMarkup(<PeerLinkModal />);
    expect(modalHtml).toContain(t('peerLink.tabControls'));
    expect(modalHtml).toContain(t('peerLink.protectedCorners'));
    usePeerLinkStore.setState({ modalOpen: false, activeTab: 'devices' });
  });

  it('overlays pending KVM prefs across stale snapshots and rolls back on IPC failure', async () => {
    const snap = sampleSnapshot();
    usePeerLinkStore.getState().applySnapshot(snap);

    let resolveIpc!: (next: PeerLinkStatusSnapshot) => void;
    ipcMocks.peerLinkUpdateKvmPrefs.mockImplementationOnce(
      () =>
        new Promise<PeerLinkStatusSnapshot>((resolve) => {
          resolveIpc = resolve;
        }),
    );

    const inflight = usePeerLinkStore.getState().updateKvmPrefs({ highLatencyMode: true });
    expect(usePeerLinkStore.getState().snapshot?.kvm.highLatencyMode).toBe(true);

    // Concurrent stale snapshot arrival must not revert optimistic toggle.
    usePeerLinkStore.getState().applySnapshot(sampleSnapshot());
    expect(usePeerLinkStore.getState().snapshot?.kvm.highLatencyMode).toBe(true);

    await Promise.resolve();
    resolveIpc({
      ...snap,
      kvm: { ...snap.kvm, prefsRevision: 1, highLatencyMode: true },
    });
    await inflight;
    expect(usePeerLinkStore.getState().snapshot?.kvm.highLatencyMode).toBe(true);

    ipcMocks.peerLinkUpdateKvmPrefs.mockRejectedValueOnce(new Error('prefs failed'));
    await usePeerLinkStore.getState().updateKvmPrefs({ scrollReverse: true });
    expect(usePeerLinkStore.getState().snapshot?.kvm.scrollReverse).toBe(false);
  });

  it('keeps a saved KVM preference when an ignored refresh returns before a failed write', async () => {
    const base = sampleSnapshot();
    const store = usePeerLinkStore.getState();
    store.applySnapshot(base);

    let finishRefresh!: (status: PeerLinkStatusSnapshot) => void;
    ipcMocks.peerLinkGetStatus.mockImplementationOnce(
      () =>
        new Promise<PeerLinkStatusSnapshot>((resolve) => {
          finishRefresh = resolve;
        }),
    );
    const refresh = store.refresh();
    ipcMocks.peerLinkUpdateKvmPrefs.mockResolvedValueOnce({
      ...base,
      kvm: { ...base.kvm, prefsRevision: 1, edgeDwellMs: 120 },
    });
    await store.updateKvmPrefs({ edgeDwellMs: 120 });
    finishRefresh(base);
    await refresh;

    ipcMocks.peerLinkUpdateKvmPrefs.mockRejectedValueOnce(new Error('prefs failed'));
    await store.updateKvmPrefs({ scrollScalePercent: 150 });
    expect(usePeerLinkStore.getState().snapshot?.kvm).toMatchObject({
      edgeDwellMs: 120,
      scrollScalePercent: 100,
    });
  });

  it('ignores older KVM preferences in broadcasts and sibling replies while applying their runtime state', async () => {
    const base = sampleSnapshot();
    const store = usePeerLinkStore.getState();
    store.applySnapshot(base);

    let finishLock!: (kvm: PeerLinkStatusSnapshot['kvm']) => void;
    ipcMocks.peerLinkToggleKvmLock.mockImplementationOnce(
      () =>
        new Promise<PeerLinkStatusSnapshot['kvm']>((resolve) => {
          finishLock = resolve;
        }),
    );
    const lock = store.toggleKvmLock();
    ipcMocks.peerLinkUpdateKvmPrefs.mockResolvedValueOnce({
      ...base,
      kvm: { ...base.kvm, prefsRevision: 1, edgeDwellMs: 120 },
    });
    await store.updateKvmPrefs({ edgeDwellMs: 120 });

    store.applySnapshot({ ...base, enabled: false });
    expect(usePeerLinkStore.getState().snapshot).toMatchObject({
      enabled: false,
      kvm: { prefsRevision: 1, edgeDwellMs: 120 },
    });
    finishLock({ ...base.kvm, cursorLocked: true });
    await lock;
    expect(usePeerLinkStore.getState().snapshot?.kvm).toMatchObject({
      prefsRevision: 1,
      edgeDwellMs: 120,
      cursorLocked: true,
    });
    store.applySnapshot({ ...base, kvm: { ...base.kvm, prefsRevision: 2, edgeDwellMs: 200 } });
    expect(usePeerLinkStore.getState().snapshot?.kvm.edgeDwellMs).toBe(200);
  });

  it('keeps the latest KVM edit visible while saving writes in the order requested', async () => {
    const base = sampleSnapshot();
    const store = usePeerLinkStore.getState();
    store.applySnapshot(base);

    let finishFirst!: (status: PeerLinkStatusSnapshot) => void;
    ipcMocks.peerLinkUpdateKvmPrefs
      .mockImplementationOnce(
        () =>
          new Promise<PeerLinkStatusSnapshot>((resolve) => {
            finishFirst = resolve;
          }),
      )
      .mockResolvedValueOnce({ ...base, kvm: { ...base.kvm, prefsRevision: 2, edgeDwellMs: 70 } });

    const first = store.updateKvmPrefs({ edgeDwellMs: 120 });
    const second = store.updateKvmPrefs({ edgeDwellMs: 70 });
    await Promise.resolve();
    expect(ipcMocks.peerLinkUpdateKvmPrefs).toHaveBeenCalledTimes(1);
    expect(usePeerLinkStore.getState().snapshot?.kvm.edgeDwellMs).toBe(70);

    finishFirst({ ...base, kvm: { ...base.kvm, prefsRevision: 1, edgeDwellMs: 120 } });
    await Promise.all([first, second]);
    expect(ipcMocks.peerLinkUpdateKvmPrefs).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ edgeDwellMs: 70 }),
    );
    expect(usePeerLinkStore.getState().snapshot?.kvm.edgeDwellMs).toBe(70);
  });

  it('separates accessibility from input monitoring and gates UDP badge on reachable peers', () => {
    const t = translate();
    const base = sampleSnapshot();
    const postMissing: PeerLinkStatusSnapshot = {
      ...base,
      enabled: false,
      trustedPeers: base.trustedPeers.map((p) => ({
        ...p,
        connected: false,
        connectionState: 'offline',
      })),
      kvm: {
        ...base.kvm,
        postEventGranted: false,
        listenEventGranted: true,
        captureIssue: 'post-event-missing',
      },
    };
    const html = renderToStaticMarkup(<PeerControlsTab snapshot={postMissing} />);
    expect(html).toContain(t('peerLink.kvmInputMonitoringGranted'));
    expect(html).toContain(renderToStaticMarkup(t('peerLink.kvmAccessMissing')));
    expect(html).not.toContain(t('peerLink.controlsDatagramOk'));
    expect(html).not.toContain(t('peerLink.controlsDatagramFallback'));
  });

  it('preserves pending KVM prefs across sibling calls, queued failures, and permission polling (UX-01, UX-06)', async () => {
    const base = sampleSnapshot();
    usePeerLinkStore.getState().applySnapshot(base);

    let rejectFirst!: (err: Error) => void;
    let resolveSecond!: (next: PeerLinkStatusSnapshot) => void;
    ipcMocks.peerLinkUpdateKvmPrefs
      .mockImplementationOnce(
        () =>
          new Promise<PeerLinkStatusSnapshot>((_res, rej) => {
            rejectFirst = rej;
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise<PeerLinkStatusSnapshot>((res) => {
            resolveSecond = res;
          }),
      );

    const p1 = usePeerLinkStore.getState().updateKvmPrefs({ edgeDwellMs: 120 });
    const p2 = usePeerLinkStore.getState().updateKvmPrefs({ edgeDwellMs: 70 });
    expect(usePeerLinkStore.getState().snapshot?.kvm.edgeDwellMs).toBe(70);

    // Concurrent sibling setEnabled / toggleKvmLock must preserve pending edgeDwellMs: 70.
    ipcMocks.peerLinkSetEnabled.mockResolvedValueOnce({ ...base, enabled: false });
    await usePeerLinkStore.getState().setEnabled(false);
    expect(usePeerLinkStore.getState().snapshot?.kvm.edgeDwellMs).toBe(70);

    ipcMocks.peerLinkToggleKvmLock.mockResolvedValueOnce({ ...base.kvm, cursorLocked: true });
    await usePeerLinkStore.getState().toggleKvmLock();
    expect(usePeerLinkStore.getState().snapshot?.kvm.cursorLocked).toBe(true);
    expect(usePeerLinkStore.getState().snapshot?.kvm.edgeDwellMs).toBe(70);

    // The failed first write must not overwrite the newer pending edit or runtime state.
    rejectFirst(new Error('first failed'));
    await p1;
    expect(usePeerLinkStore.getState().snapshot?.kvm.edgeDwellMs).toBe(70);

    resolveSecond({ ...base, kvm: { ...base.kvm, prefsRevision: 1, edgeDwellMs: 70 } });
    await p2;
    expect(usePeerLinkStore.getState().snapshot?.kvm).toMatchObject({
      edgeDwellMs: 70,
      cursorLocked: true,
    });

    // openInputMonitoringSettings triggers waitingForAccessibility while modal is open and checkAccessibility respects input-monitoring-missing.
    usePeerLinkStore.setState({ modalOpen: true, waitingForAccessibility: false });
    ipcMocks.peerLinkOpenInputMonitoringSettings.mockResolvedValueOnce(undefined);
    await usePeerLinkStore.getState().openInputMonitoringSettings();
    expect(usePeerLinkStore.getState().waitingForAccessibility).toBe(true);

    ipcMocks.peerLinkCheckAccessibility.mockResolvedValueOnce({
      ...base.kvm,
      accessibilityGranted: true,
      postEventGranted: true,
      captureIssue: 'input-monitoring-missing',
    });
    await usePeerLinkStore.getState().checkAccessibility(false);
    expect(usePeerLinkStore.getState().waitingForAccessibility).toBe(true);

    ipcMocks.peerLinkCheckAccessibility.mockResolvedValueOnce({
      ...base.kvm,
      accessibilityGranted: true,
      postEventGranted: true,
      captureIssue: null,
    });
    await usePeerLinkStore.getState().checkAccessibility(false);
    expect(usePeerLinkStore.getState().waitingForAccessibility).toBe(false);
    usePeerLinkStore.setState({ modalOpen: false });
  });

  it('filters paired peers in KvmDisplayStage and renders dismissible loading modal on null snapshot (UX-05, UX-10)', () => {
    const t = translate();
    const base = sampleSnapshot();
    const pairedPeer = base.trustedPeers[0];
    expect(pairedPeer).toBeDefined();
    if (!pairedPeer) return;

    const stageSnap: PeerLinkStatusSnapshot = {
      ...base,
      trustedPeers: [{ ...pairedPeer, kvmEdge: null }],
      discoveredPeers: [
        {
          nodeId: pairedPeer.nodeId,
          shortId: pairedPeer.shortId,
          displayName: pairedPeer.displayName,
          platform: pairedPeer.platform,
          addresses: ['192.168.1.20'],
          quicPort: 47501,
          routeKind: 'lan-direct',
          lastSeenMs: 1700000000000,
        },
      ],
      kvm: {
        ...base.kvm,
        postEventGranted: false,
      },
    };
    const stageHtml = renderToStaticMarkup(
      <KvmDisplayStage
        snapshot={stageSnap}
        onToggleLock={() => {}}
        onEnableLink={() => {}}
        onQuickConnect={() => {}}
        onAssignEdge={() => {}}
      />,
    );
    expect(stageHtml).toContain(pairedPeer.displayName);
    expect(stageHtml).toContain(t('peerLink.kvmUnassignedDesc'));
    expect(stageHtml).toContain(`>${t('peerLink.kvmEdgeRight')}</button>`);
    expect(stageHtml).not.toContain(
      t('peerLink.kvmFoundNearbyTitle', { name: pairedPeer.displayName }),
    );

    usePeerLinkStore.setState({ modalOpen: true, snapshot: null });
    const loadingHtml = renderToStaticMarkup(<PeerLinkModal />);
    expect(loadingHtml).toContain(t('peerLink.loadingState'));
    expect(loadingHtml).toContain(t('common.retry'));
    usePeerLinkStore.setState({ modalOpen: false });
  });
});
