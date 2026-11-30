import { useEffect, useState } from 'react';

import type { PeerCapabilityScope } from '@/core/contracts/generated';
import { useI18n } from '@/core/i18n';
import { clipboardWriteText } from '@/core/ipc';
import { showToast } from '@/core/toast';
import { SkinIcon } from '@/design-system/icons';
import { ModalShell, usePresence } from '@/design-system/primitives';
import { useSkinStore } from '@/skins';
import { KvmTopologyCard } from './KvmTopologyCard';
import { PeerBeamPanel } from './PeerBeamPanel';
import { type PeerLinkTabId, usePeerLinkStore } from './store';

export function PeerLinkModal() {
  const { t } = useI18n();
  const packId = useSkinStore((s) => s.activeSkin.icons.packId);
  const modalOpen = usePeerLinkStore((s) => s.modalOpen);
  const activeTab = usePeerLinkStore((s) => s.activeTab);
  const snapshot = usePeerLinkStore((s) => s.snapshot);
  const busy = usePeerLinkStore((s) => s.busy);
  const setModalOpen = usePeerLinkStore((s) => s.setModalOpen);
  const setActiveTab = usePeerLinkStore((s) => s.setActiveTab);
  const setEnabled = usePeerLinkStore((s) => s.setEnabled);
  const openPin = usePeerLinkStore((s) => s.openPin);
  const connectAndPair = usePeerLinkStore((s) => s.connectAndPair);
  const respondPairing = usePeerLinkStore((s) => s.respondPairing);
  const updateGrant = usePeerLinkStore((s) => s.updateGrant);
  const revokePeer = usePeerLinkStore((s) => s.revokePeer);
  const panicDisconnect = usePeerLinkStore((s) => s.panicDisconnect);

  const [targetInput, setTargetInput] = useState('');
  const [pinInput, setPinInput] = useState('');
  const [pairScope, setPairScope] = useState<PeerCapabilityScope>('own-device');
  const [inboundScope, setInboundScope] = useState<PeerCapabilityScope>('own-device');

  const { mounted, phase } = usePresence(modalOpen, 150);

  useEffect(() => {
    if (!modalOpen) return;
    const timer = setInterval(() => {
      void usePeerLinkStore.getState().refresh();
    }, 3000);
    return () => clearInterval(timer);
  }, [modalOpen]);

  if (!mounted || !snapshot) return null;

  const tabs: Array<{ id: PeerLinkTabId; label: string }> = [
    { id: 'devices', label: t('peerLink.tabDevices') },
    { id: 'kvm', label: t('peerLink.tabKvm') },
    { id: 'beam', label: t('peerLink.tabBeam') },
  ];

  const activePairing = snapshot.activePairing;
  const anyConnected = snapshot.trustedPeers.some((p) => p.connected) || snapshot.kvm.enabled;

  const handleCopyQuickCode = async () => {
    if (!snapshot.quickConnectCode) return;
    await clipboardWriteText(snapshot.quickConnectCode);
    showToast(t('peerLink.quickCodeCopiedToast'), 'info');
  };

  const handlePairSubmit = async () => {
    if (!targetInput.trim()) return;
    const ok = await connectAndPair(targetInput.trim(), pinInput.trim(), pairScope);
    if (ok) {
      setTargetInput('');
      setPinInput('');
    }
  };

  return (
    <ModalShell
      open={mounted}
      phase={phase}
      onClose={() => setModalOpen(false)}
      maxWidthClassName="max-w-[660px]"
      title={t('peerLink.title')}
      subtitle={[snapshot.displayName, snapshot.shortId, snapshot.localIps.join(' / ')]
        .filter(Boolean)
        .join(' · ')}
      headerIcon={
        <SkinIcon name="peer-link" size={18} packId={packId} className="text-accent-alt" />
      }
      headerExtra={
        <div className="flex items-center gap-2">
          {anyConnected ? (
            <button
              type="button"
              onClick={() => void panicDisconnect()}
              className="glass-pill inline-flex h-[24px] cursor-pointer items-center gap-1 rounded-skin-sm px-2 text-[11px] font-medium text-status-deleted hover:border-strong"
            >
              <span>{t('peerLink.panicDisconnectBtn')}</span>
            </button>
          ) : null}
          <button
            type="button"
            disabled={busy}
            onClick={() => void setEnabled(!snapshot.enabled)}
            className={[
              'glass-pill inline-flex h-[24px] cursor-pointer items-center gap-1.5 rounded-skin-sm px-2.5 text-[11px] font-medium transition-colors',
              snapshot.enabled
                ? 'border-strong bg-active text-status-added'
                : 'text-secondary hover:text-primary',
            ].join(' ')}
          >
            <span
              className={[
                'h-1.5 w-1.5 rounded-full',
                snapshot.enabled ? 'bg-status-added' : 'bg-muted',
              ].join(' ')}
            />
            <span>{t('peerLink.enableSwitch')}</span>
          </button>
        </div>
      }
    >
      <div className="flex shrink-0 items-center gap-1 border-b border-subtle px-5 pt-2">
        {tabs.map((tab) => {
          const isAct = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveTab(tab.id)}
              className={[
                'cursor-pointer border-b-2 px-3 py-2 text-[12px] font-medium transition-colors',
                isAct
                  ? 'border-accent text-primary'
                  : 'border-transparent text-muted hover:text-secondary',
              ].join(' ')}
            >
              {tab.label}
            </button>
          );
        })}
      </div>

      <div className="max-h-[68vh] overflow-y-auto px-5 py-4">
        {activeTab === 'kvm' ? (
          <KvmTopologyCard snapshot={snapshot} />
        ) : activeTab === 'beam' ? (
          <PeerBeamPanel snapshot={snapshot} />
        ) : (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-skin-md border border-subtle bg-hover px-3.5 py-2.5">
              <div className="flex items-center gap-2">
                <SkinIcon
                  name="peer-shield"
                  size={16}
                  packId={packId}
                  className="text-accent-alt"
                />
                <div>
                  <div className="text-[12px] font-medium text-primary">
                    {t('peerLink.thisDeviceLabel')}
                    {snapshot.shortId ? (
                      <span className="font-mono"> · {snapshot.shortId}</span>
                    ) : null}
                  </div>
                  {snapshot.enabled && snapshot.quicPort > 0 ? (
                    <div className="font-mono text-[10.5px] text-muted">
                      QUIC :{snapshot.quicPort} · {snapshot.localIps.join(', ') || '0.0.0.0'}
                    </div>
                  ) : null}
                </div>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void openPin()}
                  className="glass-pill h-[26px] cursor-pointer rounded-skin-sm border-strong px-2.5 text-[11.5px] font-medium text-primary hover:bg-active"
                >
                  {t('peerLink.openPinBtn')}
                </button>
                {snapshot.quickConnectCode ? (
                  <button
                    type="button"
                    onClick={() => void handleCopyQuickCode()}
                    className="glass-pill h-[26px] cursor-pointer rounded-skin-sm px-2.5 text-[11.5px] text-secondary hover:text-primary"
                  >
                    {t('peerLink.copyQuickCodeBtn')}
                  </button>
                ) : null}
              </div>
            </div>

            {activePairing ? (
              <div className="space-y-2 rounded-skin-md border border-strong bg-active px-3.5 py-3">
                {activePairing.phase === 'awaiting-pin' && activePairing.pinCode ? (
                  <div className="flex items-center justify-between gap-3">
                    <span className="text-[12px] text-secondary">
                      {t('peerLink.pinActiveTitle')}
                    </span>
                    <span className="font-mono text-[20px] font-bold tracking-wider text-accent-alt">
                      {activePairing.pinCode}
                    </span>
                  </div>
                ) : null}
                {activePairing.phase === 'awaiting-confirm' && activePairing.sasCode ? (
                  <div className="space-y-2.5">
                    <div className="font-mono text-[13px] font-semibold text-accent-alt">
                      {t('peerLink.sasConfirmTitle', { sas: activePairing.sasCode })}
                    </div>
                    {activePairing.direction === 'incoming' ? (
                      <>
                        <p className="text-[11.5px] text-secondary">
                          {t('peerLink.sasIncomingBody', {
                            name: activePairing.peerName,
                            platform: activePairing.peerPlatform,
                            addr: activePairing.peerAddr,
                          })}
                        </p>
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <select
                            value={inboundScope}
                            onChange={(e) => setInboundScope(e.target.value as PeerCapabilityScope)}
                            className="skin-input h-[26px] rounded-skin-sm px-2 text-[11.5px] text-primary"
                          >
                            <option value="own-device">{t('peerLink.scope.ownDevice')}</option>
                            <option value="shared-pane">{t('peerLink.scope.sharedPane')}</option>
                            <option value="drop-only">{t('peerLink.scope.dropOnly')}</option>
                          </select>
                          <div className="flex items-center gap-2">
                            <button
                              type="button"
                              onClick={() => void respondPairing(false, inboundScope)}
                              className="glass-pill h-[26px] cursor-pointer rounded-skin-sm px-2.5 text-[11.5px] text-muted hover:text-primary"
                            >
                              {t('peerLink.rejectPairBtn')}
                            </button>
                            <button
                              type="button"
                              onClick={() => void respondPairing(true, inboundScope)}
                              className="glass-pill h-[26px] cursor-pointer rounded-skin-sm border-strong px-3 text-[11.5px] font-medium text-primary hover:bg-hover"
                            >
                              {t('peerLink.approvePairBtn')}
                            </button>
                          </div>
                        </div>
                      </>
                    ) : (
                      <p className="text-[11.5px] text-secondary">
                        {t('peerLink.sasOutgoingBody', { name: activePairing.peerName })}
                      </p>
                    )}
                  </div>
                ) : null}
              </div>
            ) : null}

            <div className="flex flex-wrap items-center gap-2">
              <input
                type="text"
                value={targetInput}
                onChange={(e) => {
                  const val = e.target.value;
                  setTargetInput(val);
                  if (val.startsWith('aiter://link/v1/') && val.includes('#')) {
                    const hashPin = val.split('#')[1]?.trim() ?? '';
                    if (hashPin) setPinInput(hashPin);
                  }
                }}
                placeholder={t('peerLink.pairTargetPlaceholder')}
                className="skin-input h-[28px] min-w-[220px] flex-1 rounded-skin-sm px-2.5 font-mono text-[11.5px] text-primary"
              />
              <input
                type="text"
                value={pinInput}
                onChange={(e) => setPinInput(e.target.value)}
                placeholder={t('peerLink.pairPinPlaceholder')}
                className="skin-input h-[28px] w-[96px] rounded-skin-sm px-2.5 text-center font-mono text-[12px] text-primary"
              />
              <select
                value={pairScope}
                onChange={(e) => setPairScope(e.target.value as PeerCapabilityScope)}
                className="skin-input h-[28px] rounded-skin-sm px-2 text-[11px] text-primary"
              >
                <option value="own-device">{t('peerLink.scope.ownDevice')}</option>
                <option value="shared-pane">{t('peerLink.scope.sharedPane')}</option>
                <option value="drop-only">{t('peerLink.scope.dropOnly')}</option>
              </select>
              <button
                type="button"
                disabled={busy || !targetInput.trim()}
                onClick={() => void handlePairSubmit()}
                className="glass-pill h-[28px] cursor-pointer rounded-skin-sm border-strong px-3 text-[11.5px] font-medium text-primary hover:bg-active disabled:opacity-45"
              >
                {t('peerLink.connectPairBtn')}
              </button>
            </div>

            <div className="space-y-1.5">
              <div className="text-[11px] font-medium text-muted">
                {t('peerLink.discoveredTitle')}
              </div>
              {snapshot.discoveredPeers.length === 0 ? (
                <div className="rounded-skin-sm border border-dashed border-subtle px-3 py-2.5 text-[11px] text-muted">
                  {t('peerLink.discoveredEmpty')}
                </div>
              ) : (
                snapshot.discoveredPeers.map((peer) => (
                  <div
                    key={peer.nodeId}
                    className="flex items-center justify-between gap-2 rounded-skin-sm border border-subtle px-3 py-2"
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="truncate text-[12px] font-medium text-primary">
                          {peer.displayName}
                        </span>
                        <span className="font-mono text-[10px] text-muted">
                          {peer.shortId} · {peer.platform}
                        </span>
                        <span className="rounded-skin-sm bg-hover px-1.5 py-0.5 text-[10px] text-accent-alt">
                          {peer.routeKind === 'virtual-mesh'
                            ? t('peerLink.routeMesh')
                            : t('peerLink.routeLan')}
                        </span>
                      </div>
                      <div className="font-mono text-[10px] text-muted">
                        {peer.addresses[0]}:{peer.quicPort}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => setTargetInput(peer.nodeId)}
                      className="glass-pill h-[24px] cursor-pointer rounded-skin-sm px-2.5 text-[11px] text-primary hover:border-strong"
                    >
                      {t('peerLink.useDiscoveredBtn')}
                    </button>
                  </div>
                ))
              )}
            </div>

            <div className="space-y-1.5">
              <div className="text-[11px] font-medium text-muted">{t('peerLink.trustedTitle')}</div>
              {snapshot.trustedPeers.length === 0 ? (
                <div className="py-2 text-[11px] text-muted">{t('peerLink.trustedEmpty')}</div>
              ) : (
                snapshot.trustedPeers.map((peer) => (
                  <div
                    key={peer.nodeId}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-skin-sm border border-subtle bg-hover px-3 py-2"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <span
                          className={[
                            'h-1.5 w-1.5 shrink-0 rounded-full',
                            peer.connected ? 'bg-status-added' : 'bg-muted',
                          ].join(' ')}
                        />
                        <span className="truncate text-[12px] font-medium text-primary">
                          {peer.displayName}
                        </span>
                        <span className="font-mono text-[10px] text-muted">
                          {peer.shortId} · {peer.platform}
                        </span>
                        {snapshot.nodeId && !peer.signatureValid ? (
                          <span className="text-[10px] text-status-deleted">
                            {t('peerLink.tamperedBadge')}
                          </span>
                        ) : peer.connected ? (
                          <span className="font-mono text-[10px] text-status-added">
                            {peer.rttMs !== null
                              ? t('peerLink.statusOnline', { ms: peer.rttMs })
                              : t('peerLink.statusConnecting')}
                          </span>
                        ) : (
                          <span className="text-[10px] text-muted">
                            {t('peerLink.statusOffline')}
                          </span>
                        )}
                      </div>
                    </div>
                    <div className="flex items-center gap-2">
                      <select
                        value={peer.scope}
                        onChange={(e) =>
                          void updateGrant({
                            nodeId: peer.nodeId,
                            scope: e.target.value as PeerCapabilityScope,
                            kvmEdge: peer.kvmEdge,
                            kvmModifierProfile: peer.kvmModifierProfile,
                          })
                        }
                        className="skin-input h-[24px] rounded-skin-sm px-2 text-[11px] text-primary"
                      >
                        <option value="own-device">{t('peerLink.scope.ownDevice')}</option>
                        <option value="shared-pane">{t('peerLink.scope.sharedPane')}</option>
                        <option value="drop-only">{t('peerLink.scope.dropOnly')}</option>
                      </select>
                      <button
                        type="button"
                        onClick={() => void revokePeer(peer.nodeId)}
                        className="glass-pill h-[24px] cursor-pointer rounded-skin-sm px-2 text-[11px] text-status-deleted hover:border-strong"
                      >
                        {t('peerLink.revokeBtn')}
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        )}
      </div>
    </ModalShell>
  );
}
