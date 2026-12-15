import { useEffect, useState } from 'react';

import type { PeerCapabilityScope, PeerLinkStatusSnapshot } from '@/core/contracts/generated';
import { formatPeerError, useI18n } from '@/core/i18n';
import { clipboardWriteText, normalizeIpcError } from '@/core/ipc';
import { useLoginStartupStore } from '@/core/platform/loginStartup';
import { showToast } from '@/core/toast';
import { SkinIcon } from '@/design-system/icons';
import { Badge, SegmentedControl, Select, type SelectOption } from '@/design-system/primitives';
import { useSkinStore } from '@/skins';
import { formatPeerPlatform } from './KvmDisplayStage';
import { KvmTopologyCard } from './KvmTopologyCard';
import { usePeerLinkStore } from './store';

export interface PeerDevicesTabProps {
  snapshot: PeerLinkStatusSnapshot;
}

export function PeerDevicesTab({ snapshot }: PeerDevicesTabProps) {
  const { t } = useI18n();
  const startupOffer = usePeerLinkStore((s) => s.startupOffer);
  const acceptStartupOffer = usePeerLinkStore((s) => s.acceptStartupOffer);
  const dismissStartupOffer = usePeerLinkStore((s) => s.dismissStartupOffer);
  const savingStartup = useLoginStartupStore((s) => s.saving);
  const packId = useSkinStore((s) => s.activeSkin.icons.packId);
  const busy = usePeerLinkStore((s) => s.busy);
  const pending = usePeerLinkStore((s) => s.pending);
  const setEnabled = usePeerLinkStore((s) => s.setEnabled);
  const openPin = usePeerLinkStore((s) => s.openPin);
  const connectAndPair = usePeerLinkStore((s) => s.connectAndPair);
  const respondPairing = usePeerLinkStore((s) => s.respondPairing);

  const [manualOpen, setManualOpen] = useState(false);
  const [targetInput, setTargetInput] = useState('');
  const [pinInput, setPinInput] = useState('');
  const [pairScope, setPairScope] = useState<PeerCapabilityScope>('own-device');
  const [inboundChoice, setInboundChoice] = useState<{
    sessionId: string;
    scope: PeerCapabilityScope;
  } | null>(null);
  const [remainSecs, setRemainSecs] = useState<number>(0);
  const [respondingPairingId, setRespondingPairingId] = useState<string | null>(null);

  const activePairing = snapshot.activePairing;
  const trustedIds = new Set(snapshot.trustedPeers.map((p) => p.nodeId));
  const unpairedDiscovered = snapshot.discoveredPeers.filter((d) => !trustedIds.has(d.nodeId));
  const showFirewallFailure =
    snapshot.enabled &&
    snapshot.platform === 'windows' &&
    snapshot.firewallSetupFailed &&
    !snapshot.trustedPeers.some((peer) => peer.connected);
  const showManual = manualOpen || activePairing?.phase === 'awaiting-pin';

  useEffect(() => {
    if (!activePairing) {
      setRemainSecs(0);
      return;
    }
    const update = () => {
      const diff = Math.max(0, Math.ceil((activePairing.expiresAtMs - Date.now()) / 1000));
      setRemainSecs(diff);
    };
    update();
    const timer = setInterval(update, 1000);
    return () => clearInterval(timer);
  }, [activePairing]);

  const scopeOptions: ReadonlyArray<SelectOption<PeerCapabilityScope>> = [
    { value: 'own-device', label: t('peerLink.scope.ownDevice') },
    { value: 'shared-pane', label: t('peerLink.scope.sharedPane') },
    { value: 'drop-only', label: t('peerLink.scope.dropOnly') },
  ];

  const requestedScope = activePairing?.requestedScope ?? 'drop-only';
  const inboundOptions = scopeOptions.slice(
    scopeOptions.findIndex((option) => option.value === requestedScope),
  );
  const inboundScope =
    activePairing && inboundChoice?.sessionId === activePairing.sessionId
      ? inboundChoice.scope
      : requestedScope;

  const handleRespondPairing = async (
    sessionId: string,
    approve: boolean,
    scope: PeerCapabilityScope,
  ) => {
    if (respondingPairingId === sessionId) return;
    setRespondingPairingId(sessionId);
    try {
      await respondPairing(sessionId, approve, scope);
    } finally {
      setRespondingPairingId((cur) => (cur === sessionId ? null : cur));
    }
  };

  const handleCopyQuickCode = async () => {
    if (!snapshot.quickConnectCode) return;
    try {
      await clipboardWriteText(snapshot.quickConnectCode);
      showToast(t('peerLink.quickCodeCopiedToast'), 'info');
    } catch (err: unknown) {
      showToast(formatPeerError(normalizeIpcError(err), t), 'error');
    }
  };

  const handlePairSubmit = async () => {
    if (!targetInput.trim()) return;
    const ok = await connectAndPair(targetInput.trim(), pinInput.trim(), pairScope);
    if (ok) {
      setTargetInput('');
      setPinInput('');
    }
  };

  const pinDigits = activePairing?.pinCode
    ? activePairing.pinCode.replace(/\D/g, '').split('')
    : [];

  return (
    <div className="space-y-4 text-[12px]">
      {startupOffer ? (
        <section className="skin-card-section flex flex-wrap items-center justify-between gap-3 px-4 py-3">
          <span className="text-secondary">{t('peerLink.loginStartupOffer')}</span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={savingStartup}
              onClick={dismissStartupOffer}
              className="glass-pill h-[26px] cursor-pointer rounded-skin-sm px-3 text-[11px] text-secondary"
            >
              {t('peerLink.loginStartupLater')}
            </button>
            <button
              type="button"
              disabled={savingStartup}
              onClick={() => void acceptStartupOffer()}
              className="skin-btn-primary h-[26px] cursor-pointer px-3 text-[11px] font-medium"
            >
              {t('peerLink.loginStartupEnable')}
            </button>
          </div>
        </section>
      ) : null}
      {activePairing?.phase === 'awaiting-confirm' && activePairing.sasCode ? (
        <section className="skin-card-section border-strong p-4">
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-[12.5px] font-semibold text-primary">
                {t('peerLink.sasConfirmTitle', { sas: activePairing.sasCode })}
              </span>
              <Badge mono tone="accent" className="px-2.5 py-1 text-[12px]">
                {activePairing.sasCode}
              </Badge>
            </div>
            {activePairing.direction === 'incoming' ? (
              <>
                <p className="text-[11.5px] text-secondary">
                  {t('peerLink.sasIncomingBody', {
                    name: activePairing.peerName,
                    platform: formatPeerPlatform(activePairing.peerPlatform),
                    addr: activePairing.peerAddr,
                  })}
                </p>
                <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                  <SegmentedControl
                    size="sm"
                    value={inboundScope}
                    onChange={(scope) =>
                      setInboundChoice({ sessionId: activePairing.sessionId, scope })
                    }
                    options={inboundOptions.map(({ value, label }) => ({ id: value, label }))}
                  />
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={respondingPairingId === activePairing.sessionId}
                      onClick={() =>
                        void handleRespondPairing(activePairing.sessionId, false, inboundScope)
                      }
                      className="skin-btn-secondary h-[28px] cursor-pointer px-3 text-[11.5px] font-medium disabled:cursor-not-allowed disabled:opacity-45"
                    >
                      {t('peerLink.rejectPairBtn')}
                    </button>
                    <button
                      type="button"
                      disabled={respondingPairingId === activePairing.sessionId}
                      onClick={() =>
                        void handleRespondPairing(activePairing.sessionId, true, inboundScope)
                      }
                      className="skin-btn-primary h-[28px] cursor-pointer px-3.5 text-[11.5px] font-medium disabled:cursor-not-allowed disabled:opacity-45"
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
        </section>
      ) : null}

      <KvmTopologyCard snapshot={snapshot} />

      {showFirewallFailure ? (
        <p role="status" className="skin-card-section px-4 py-3 text-[11.5px] text-secondary">
          {t('peerLink.windowsFirewallSetupFailed', { port: snapshot.quicPort || 47501 })}
        </p>
      ) : null}

      {!snapshot.enabled || unpairedDiscovered.length > 0 || snapshot.trustedPeers.length === 0 ? (
        <section className="space-y-1.5">
          <div className="flex items-center justify-between px-0.5">
            <h3 className="text-[11px] font-semibold text-muted">
              {t('peerLink.discoveredTitle')}
            </h3>
            {unpairedDiscovered.length > 0 ? <Badge mono>{unpairedDiscovered.length}</Badge> : null}
          </div>
          {!snapshot.enabled ? (
            <div className="skin-card-section flex items-center justify-between gap-3 px-4 py-3">
              <span className="text-[11.5px] text-muted">{t('peerLink.discoveredDisabled')}</span>
              <button
                type="button"
                disabled={busy}
                onClick={() => void setEnabled(true)}
                className="skin-btn-primary h-[26px] shrink-0 cursor-pointer px-3 text-[11px] font-medium disabled:opacity-45"
              >
                {t('peerLink.listenerOnBtn')}
              </button>
            </div>
          ) : unpairedDiscovered.length === 0 ? (
            <div className="skin-card-section flex items-start gap-2.5 px-4 py-3 text-[11.5px] text-muted">
              <span className="mt-1.5 h-2 w-2 shrink-0 animate-pulse rounded-full bg-accent" />
              <div className="space-y-1">
                <div>{t('peerLink.discoveredScanning')}</div>
                {snapshot.platform === 'windows' && !showFirewallFailure ? (
                  <div className="text-[11px] text-muted/85">
                    {t('peerLink.windowsFirewallHint', { port: snapshot.quicPort || 47501 })}
                  </div>
                ) : null}
              </div>
            </div>
          ) : (
            <div className="skin-card-section divide-y divide-subtle/60">
              {unpairedDiscovered.map((peer) => (
                <div
                  key={peer.nodeId}
                  className="flex items-center justify-between gap-3 px-4 py-2.5"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <span className="truncate text-[12.5px] font-medium text-primary">
                        {peer.displayName}
                      </span>
                      <Badge mono>{peer.shortId}</Badge>
                      <Badge tone={peer.routeKind === 'virtual-mesh' ? 'added' : 'accent'}>
                        {peer.routeKind === 'virtual-mesh'
                          ? t('peerLink.routeMesh')
                          : t('peerLink.routeLan')}
                      </Badge>
                    </div>
                    <div className="mt-0.5 font-mono text-[10.5px] text-muted">
                      {formatPeerPlatform(peer.platform)} · {peer.addresses[0]}:{peer.quicPort}
                    </div>
                  </div>
                  <button
                    type="button"
                    disabled={Boolean(pending[peer.nodeId])}
                    onClick={() => void connectAndPair(peer.nodeId, '', 'own-device')}
                    className="skin-btn-primary h-[26px] shrink-0 cursor-pointer px-3.5 text-[11px] font-medium disabled:opacity-45"
                  >
                    {t('peerLink.useDiscoveredBtn')}
                  </button>
                </div>
              ))}
            </div>
          )}
        </section>
      ) : null}

      <section className="space-y-2 pt-0.5">
        <button
          type="button"
          onClick={() => setManualOpen((v) => !v)}
          className="flex cursor-pointer items-center gap-1.5 px-0.5 text-[11px] font-medium text-muted transition-colors hover:text-primary"
        >
          <SkinIcon
            name={showManual ? 'chevron-down' : 'chevron-right'}
            size={14}
            packId={packId}
          />
          <span>{t('peerLink.manualPairToggle')}</span>
        </button>

        {showManual ? (
          <div className="grid grid-cols-1 gap-3 md:grid-cols-12">
            <div className="skin-card-section flex flex-col justify-between gap-2.5 p-3.5 md:col-span-5">
              <div className="space-y-0.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[12px] font-semibold text-primary">
                    {t('peerLink.receivePairTitle')}
                  </span>
                  {activePairing?.phase === 'awaiting-pin' && remainSecs > 0 ? (
                    <Badge mono tone="accent">
                      {remainSecs}s
                    </Badge>
                  ) : null}
                </div>
                <p className="text-[10.5px] text-muted">{t('peerLink.receivePairDesc')}</p>
              </div>

              <div className="flex items-center gap-1 select-all">
                {[0, 1, 2, 3, 4, 5].map((idx) => {
                  const ch = pinDigits[idx];
                  return (
                    <span
                      key={idx}
                      className={[
                        'flex h-[28px] flex-1 items-center justify-center rounded-skin-sm border font-mono text-[12.5px] font-semibold',
                        ch
                          ? 'border-strong bg-surface text-accent-alt'
                          : 'border-subtle/70 bg-terminal/40 text-muted/45',
                      ].join(' ')}
                    >
                      {ch ?? '·'}
                    </span>
                  );
                })}
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {activePairing?.phase === 'awaiting-pin' ? (
                  <>
                    {snapshot.quickConnectCode ? (
                      <button
                        type="button"
                        onClick={() => void handleCopyQuickCode()}
                        className="skin-btn-primary inline-flex h-[28px] flex-1 cursor-pointer items-center justify-center px-2.5 text-[11px] font-medium"
                      >
                        {t('peerLink.copyQuickCodeBtn')}
                      </button>
                    ) : null}
                    <button
                      type="button"
                      onClick={() =>
                        void respondPairing(activePairing.sessionId, false, 'drop-only')
                      }
                      className="skin-btn-secondary h-[28px] cursor-pointer px-2.5 text-[11px] font-medium"
                    >
                      {t('peerLink.pinCancelBtn')}
                    </button>
                  </>
                ) : (
                  <>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void openPin()}
                      className="skin-btn-secondary inline-flex h-[28px] flex-1 cursor-pointer items-center justify-center px-2.5 text-[11px] font-medium disabled:opacity-45"
                    >
                      {t('peerLink.openPinBtn')}
                    </button>
                    {snapshot.quickConnectCode ? (
                      <button
                        type="button"
                        onClick={() => void handleCopyQuickCode()}
                        className="skin-btn-secondary inline-flex h-[28px] cursor-pointer items-center px-2.5 text-[11px] font-medium"
                      >
                        {t('peerLink.copyQuickCodeBtn')}
                      </button>
                    ) : null}
                  </>
                )}
              </div>
            </div>

            <div className="skin-card-section flex flex-col justify-between gap-2.5 p-3.5 md:col-span-7">
              <span className="text-[12px] font-semibold text-primary">
                {t('peerLink.initiatePairTitle')}
              </span>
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
                className="skin-input h-[28px] w-full rounded-skin-sm px-2.5 font-mono text-[11px] text-primary"
              />
              <div className="flex items-center gap-2">
                <input
                  type="text"
                  inputMode="numeric"
                  maxLength={7}
                  value={pinInput}
                  onChange={(e) => setPinInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && targetInput.trim()) {
                      e.preventDefault();
                      void handlePairSubmit();
                    }
                  }}
                  placeholder={t('peerLink.pairPinPlaceholder')}
                  className="skin-input h-[28px] w-[104px] shrink-0 rounded-skin-sm px-2 text-center font-mono text-[11.5px] tracking-wider text-primary"
                />
                <Select
                  value={pairScope}
                  options={scopeOptions}
                  onChange={setPairScope}
                  ariaLabel={t('peerLink.initiatePairTitle')}
                  className="min-w-0 flex-1"
                />
                <button
                  type="button"
                  disabled={!targetInput.trim() || Boolean(pending[targetInput.trim()])}
                  onClick={() => void handlePairSubmit()}
                  className="skin-btn-primary h-[28px] shrink-0 cursor-pointer px-3 text-[11px] font-medium disabled:opacity-45"
                >
                  {t('peerLink.connectPairBtn')}
                </button>
              </div>
            </div>
          </div>
        ) : null}
      </section>
    </div>
  );
}
