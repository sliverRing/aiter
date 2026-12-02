import { useState } from 'react';

import type {
  KvmEdgeSide,
  KvmModifierProfile,
  PeerCapabilityScope,
  PeerLinkStatusSnapshot,
  TrustedPeerInfo,
} from '@/core/contracts/generated';
import { useI18n } from '@/core/i18n';
import { isMacPlatform } from '@/core/shortcuts/registry';
import { SkinIcon } from '@/design-system/icons';
import {
  Badge,
  SegmentedControl,
  Select,
  type SelectOption,
  StatusDot,
  Switch,
} from '@/design-system/primitives';
import { useSkinStore } from '@/skins';
import { KvmDisplayStage, formatPeerPlatform } from './KvmDisplayStage';
import {
  captureIssueLabel,
  isPeerReachable,
  peerBadgeTone,
  peerDotStatus,
  peerState,
  peerStatusText,
} from './peerHealth';
import { usePeerLinkStore } from './store';

export interface KvmTopologyCardProps {
  snapshot: PeerLinkStatusSnapshot;
}

type EdgeChoice = KvmEdgeSide | 'none';

export function KvmTopologyCard({ snapshot }: KvmTopologyCardProps) {
  const { t } = useI18n();
  const packId = useSkinStore((s) => s.activeSkin.icons.packId);
  const busy = usePeerLinkStore((s) => s.busy);
  const pending = usePeerLinkStore((s) => s.pending);
  const dropTargetNodeId = usePeerLinkStore((s) => s.dropTargetNodeId);
  const setEnabled = usePeerLinkStore((s) => s.setEnabled);
  const connectAndPair = usePeerLinkStore((s) => s.connectAndPair);
  const connectPeer = usePeerLinkStore((s) => s.connectPeer);
  const checkAccessibility = usePeerLinkStore((s) => s.checkAccessibility);
  const waitingForAccessibility = usePeerLinkStore((s) => s.waitingForAccessibility);
  const requestedAccessibility = usePeerLinkStore((s) => s.requestedAccessibility);
  const checkingAccessibility = usePeerLinkStore((s) => s.checkingAccessibility);
  const toggleKvmLock = usePeerLinkStore((s) => s.toggleKvmLock);
  const setProtectedCorner = usePeerLinkStore((s) => s.setProtectedCorner);
  const updateGrant = usePeerLinkStore((s) => s.updateGrant);
  const revokePeer = usePeerLinkStore((s) => s.revokePeer);
  const [confirmRevokeId, setConfirmRevokeId] = useState<string | null>(null);

  const isMac = isMacPlatform();
  const { kvm, trustedPeers } = snapshot;

  const scopeOptions: ReadonlyArray<SelectOption<PeerCapabilityScope>> = [
    { value: 'own-device', label: t('peerLink.scope.ownDevice') },
    { value: 'shared-pane', label: t('peerLink.scope.sharedPane') },
    { value: 'drop-only', label: t('peerLink.scope.dropOnly') },
  ];

  const handleAssignEdge = (peer: TrustedPeerInfo, edge: KvmEdgeSide, offset: number) => {
    void updateGrant({
      nodeId: peer.nodeId,
      scope: 'own-device',
      kvmEdge: edge,
      kvmOffset: offset,
      kvmModifierProfile: peer.kvmModifierProfile,
    });
  };

  const showAccessBanner = isMac && !kvm.accessibilityGranted;

  return (
    <div className="space-y-4 text-[12px]">
      {kvm.captureIssue ? (
        <div className="skin-card-section flex flex-wrap items-center justify-between gap-3 border-strong px-4 py-2.5">
          <div className="flex min-w-0 items-center gap-2.5">
            <SkinIcon
              name="peer-kvm"
              size={16}
              packId={packId}
              className="shrink-0 text-status-modified"
            />
            <span className="text-[11.5px] text-secondary">
              {captureIssueLabel(kvm.captureIssue, t)}
            </span>
          </div>
          {isMac && kvm.captureIssue === 'event-tap-unavailable' ? (
            <button
              type="button"
              disabled={checkingAccessibility}
              onClick={() => void checkAccessibility(true)}
              className="skin-btn-primary h-[26px] shrink-0 cursor-pointer px-3 text-[11px] font-medium disabled:opacity-45"
            >
              {t(
                requestedAccessibility ? 'peerLink.kvmOpenSettings' : 'peerLink.kvmGrantAccessBtn',
              )}
            </button>
          ) : null}
        </div>
      ) : null}

      {showAccessBanner && kvm.captureIssue !== 'event-tap-unavailable' ? (
        <div className="skin-card-section flex flex-wrap items-center justify-between gap-3 border-strong px-4 py-2.5">
          <div className="flex min-w-0 items-center gap-2.5">
            <SkinIcon
              name="peer-kvm"
              size={16}
              packId={packId}
              className="shrink-0 text-accent-alt"
            />
            <span className="text-[11.5px] text-secondary">
              {t(
                waitingForAccessibility ? 'peerLink.kvmAccessPending' : 'peerLink.kvmAccessMissing',
              )}
            </span>
          </div>
          <button
            type="button"
            disabled={checkingAccessibility}
            onClick={() => void checkAccessibility(true)}
            className="skin-btn-primary h-[26px] shrink-0 cursor-pointer px-3 text-[11px] font-medium disabled:opacity-45"
          >
            {t(requestedAccessibility ? 'peerLink.kvmOpenSettings' : 'peerLink.kvmGrantAccessBtn')}
          </button>
        </div>
      ) : null}

      <KvmDisplayStage
        snapshot={snapshot}
        busy={busy}
        dropTargetNodeId={dropTargetNodeId}
        onToggleLock={() => void toggleKvmLock()}
        onEnableLink={() => void setEnabled(true)}
        onQuickConnect={(nodeId) => void connectAndPair(nodeId, '', 'own-device')}
        onAssignEdge={handleAssignEdge}
      />

      {trustedPeers.length > 0 ? (
        <section className="space-y-1.5">
          <div className="flex items-center justify-between px-0.5">
            <h3 className="text-[11px] font-semibold text-muted">
              {t('peerLink.kvmDevicesTitle')}
            </h3>
            <Badge mono>{trustedPeers.length}</Badge>
          </div>
          <div className="skin-card-section divide-y divide-subtle/60">
            {trustedPeers.map((peer) => {
              const isOwn = peer.scope === 'own-device';
              const state = peerState(peer);
              const pendingOp = pending[peer.nodeId];
              const isConfirmingRevoke = confirmRevokeId === peer.nodeId;
              const waitReason =
                isOwn && peer.signatureValid
                  ? state === 'offline'
                    ? t('peerLink.kvmWaitOffline')
                    : state === 'connecting' || state === 'reconnecting'
                      ? t('peerLink.kvmWaitConnecting')
                      : state === 'degraded'
                        ? t('peerLink.kvmWaitLatency')
                        : kvm.captureIssue
                          ? captureIssueLabel(kvm.captureIssue, t)
                          : showAccessBanner
                            ? t('peerLink.kvmWaitAccess')
                            : null
                  : null;
              return (
                <div
                  key={peer.nodeId}
                  className="flex flex-wrap items-center justify-between gap-3 px-4 py-2.5"
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <StatusDot status={peerDotStatus(peer)} label={peer.displayName} />
                      <span className="truncate text-[12.5px] font-medium text-primary">
                        {peer.displayName}
                      </span>
                      {snapshot.nodeId && !peer.signatureValid ? (
                        <Badge tone="deleted">{t('peerLink.tamperedBadge')}</Badge>
                      ) : (
                        <Badge
                          mono={isPeerReachable(peer) && peer.rttMs !== null}
                          tone={peerBadgeTone(peer)}
                        >
                          {peerStatusText(peer, t)}
                        </Badge>
                      )}
                    </div>
                    <div className="mt-0.5 pl-4 font-mono text-[10.5px] text-muted">
                      {formatPeerPlatform(peer.platform)}
                      {peer.peerScreenWidth && peer.peerScreenHeight
                        ? ` · ${peer.peerScreenWidth}×${peer.peerScreenHeight}`
                        : ''}
                      {peer.lastAddr ? ` · ${peer.lastAddr}` : ''}
                      {waitReason ? (
                        <span
                          className={state === 'offline' ? 'text-muted' : 'text-status-modified'}
                        >
                          {` · ${waitReason}`}
                        </span>
                      ) : null}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    {peer.signatureValid && state === 'offline' ? (
                      <button
                        type="button"
                        disabled={Boolean(pendingOp)}
                        onClick={() => void connectPeer(peer.nodeId)}
                        className="skin-btn-primary h-[24px] cursor-pointer px-2.5 text-[11px] font-medium disabled:opacity-45"
                      >
                        {t('peerLink.connectPeerBtn')}
                      </button>
                    ) : null}
                    {isOwn ? (
                      <>
                        {peer.kvmOffset !== 0 ? (
                          <button
                            type="button"
                            onClick={() =>
                              void updateGrant({
                                nodeId: peer.nodeId,
                                scope: peer.scope,
                                kvmEdge: peer.kvmEdge,
                                kvmOffset: 0,
                                kvmModifierProfile: peer.kvmModifierProfile,
                              })
                            }
                            className="glass-pill h-[24px] cursor-pointer rounded-skin-sm px-2 text-[10.5px] text-secondary hover:text-primary"
                          >
                            {t('peerLink.kvmResetAlignBtn')}
                          </button>
                        ) : null}
                        <SegmentedControl<EdgeChoice>
                          size="xs"
                          value={peer.kvmEdge ?? 'none'}
                          options={[
                            { id: 'left', label: t('peerLink.kvmEdgeLeft') },
                            { id: 'right', label: t('peerLink.kvmEdgeRight') },
                            { id: 'top', label: t('peerLink.kvmEdgeTop') },
                            { id: 'bottom', label: t('peerLink.kvmEdgeBottom') },
                            { id: 'none', label: t('peerLink.kvmEdgeNone') },
                          ]}
                          onChange={(choice) => {
                            const nextEdge: KvmEdgeSide | null = choice === 'none' ? null : choice;
                            void updateGrant({
                              nodeId: peer.nodeId,
                              scope: peer.scope,
                              kvmEdge: nextEdge,
                              kvmOffset: nextEdge === peer.kvmEdge ? peer.kvmOffset : 0,
                              kvmModifierProfile: peer.kvmModifierProfile,
                            });
                          }}
                        />
                        <SegmentedControl<KvmModifierProfile>
                          size="xs"
                          value={peer.kvmModifierProfile}
                          options={[
                            { id: 'mac-intuition', label: t('peerLink.kvmModMacIntuition') },
                            { id: 'native', label: t('peerLink.kvmModNative') },
                          ]}
                          onChange={(mod) =>
                            void updateGrant({
                              nodeId: peer.nodeId,
                              scope: peer.scope,
                              kvmEdge: peer.kvmEdge,
                              kvmOffset: peer.kvmOffset,
                              kvmModifierProfile: mod,
                            })
                          }
                        />
                      </>
                    ) : (
                      <Select
                        size="sm"
                        value={peer.scope}
                        options={scopeOptions}
                        ariaLabel={peer.displayName}
                        onChange={(nextScope) =>
                          void updateGrant({
                            nodeId: peer.nodeId,
                            scope: nextScope,
                            kvmEdge:
                              nextScope === 'own-device' ? (peer.kvmEdge ?? 'right') : peer.kvmEdge,
                            kvmOffset: peer.kvmOffset,
                            kvmModifierProfile: peer.kvmModifierProfile,
                          })
                        }
                        className="w-[156px]"
                      />
                    )}
                    {isConfirmingRevoke ? (
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          disabled={Boolean(pendingOp)}
                          onClick={() => {
                            setConfirmRevokeId(null);
                            void revokePeer(peer.nodeId);
                          }}
                          className="glass-pill h-[24px] cursor-pointer rounded-skin-sm border-strong px-2 text-[11px] font-medium text-status-deleted disabled:opacity-45"
                        >
                          {t('peerLink.revokeConfirmBtn')}
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmRevokeId(null)}
                          className="glass-pill h-[24px] cursor-pointer rounded-skin-sm px-2 text-[11px] text-muted hover:text-primary"
                        >
                          {t('peerLink.beamCancelBtn')}
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        disabled={Boolean(pendingOp)}
                        onClick={() => setConfirmRevokeId(peer.nodeId)}
                        className="glass-pill h-[24px] cursor-pointer rounded-skin-sm px-2 text-[11px] text-muted transition-colors hover:border-strong hover:text-status-deleted disabled:opacity-45"
                      >
                        {t('peerLink.revokeBtn')}
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      ) : null}

      {kvm.supported ? (
        <fieldset
          className="skin-card-section min-w-0 px-4 py-3 text-[12px]"
          aria-label={t('peerLink.protectedCorners')}
        >
          <div className="text-[11.5px] font-medium text-secondary">
            {t('peerLink.protectedCorners')}
          </div>
          <div className="mt-2.5 grid grid-cols-2 gap-x-6 gap-y-2.5">
            {(['top-left', 'top-right', 'bottom-left', 'bottom-right'] as const).map((corner) => (
              <div key={corner} className="flex items-center justify-between gap-2 text-secondary">
                <span>{t(`peerLink.corner.${corner}`)}</span>
                <Switch
                  label={t(`peerLink.corner.${corner}`)}
                  checked={kvm.protectedCorners.includes(corner)}
                  onCheckedChange={(enabled) => void setProtectedCorner(corner, enabled)}
                />
              </div>
            ))}
          </div>
        </fieldset>
      ) : null}
    </div>
  );
}
