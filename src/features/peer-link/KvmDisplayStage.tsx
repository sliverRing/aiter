import { type PointerEvent as ReactPointerEvent, useRef, useState } from 'react';

import type {
  KvmEdgeSide,
  PeerLinkStatusSnapshot,
  TrustedPeerInfo,
} from '@/core/contracts/generated';
import { useI18n } from '@/core/i18n';
import { SkinBrandEmblem, SkinIcon } from '@/design-system/icons';
import { Keycap, StatusDot } from '@/design-system/primitives';
import { useSkinStore } from '@/skins';

export interface KvmDisplayStageProps {
  snapshot: PeerLinkStatusSnapshot;
  escapeKeys: readonly string[];
  lockKeycaps: readonly string[];
  busy?: boolean | undefined;
  onToggleLock: () => void;
  onEnableLink: () => void;
  onQuickConnect: (nodeId: string) => void;
  onAssignEdge: (peer: TrustedPeerInfo, edge: KvmEdgeSide, offset: number) => void;
}

interface DragState {
  peer: TrustedPeerInfo;
  startX: number;
  startY: number;
  origCenterX: number;
  origCenterY: number;
  dx: number;
  dy: number;
  hoverEdge: KvmEdgeSide;
  hoverOffset: number;
}

function clampNum(val: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, val));
}

function calcMonitorDims(w: number, h: number, maxRefW: number): { w: number; h: number } {
  const safeMax = Math.max(1280, maxRefW);
  const scale = 176 / safeMax;
  return {
    w: Math.round(clampNum(w * scale, 126, 186)),
    h: Math.round(clampNum(h * scale, 74, 108)),
  };
}

function StandBase({ muted = false }: { muted?: boolean | undefined }) {
  return (
    <div
      className={`flex flex-col items-center select-none ${muted ? 'opacity-45' : ''}`}
      aria-hidden="true"
    >
      <span className="h-[6px] w-[24px] border-x border-subtle bg-surface/90" />
      <span className="h-[3px] w-[54px] rounded-full border border-subtle bg-surface" />
    </div>
  );
}

export function KvmDisplayStage({
  snapshot,
  escapeKeys,
  lockKeycaps,
  busy = false,
  onToggleLock,
  onEnableLink,
  onQuickConnect,
  onAssignEdge,
}: KvmDisplayStageProps) {
  const { t } = useI18n();
  const activeSkin = useSkinStore((s) => s.activeSkin);
  const packId = activeSkin.icons.packId;
  const chromeStyle = activeSkin.meta.chromeStyle;
  const localBoxRef = useRef<HTMLDivElement | null>(null);
  const [dragState, setDragState] = useState<DragState | null>(null);

  const { kvm, trustedPeers, discoveredPeers } = snapshot;
  const ownPeers = trustedPeers.filter((p) => p.scope === 'own-device' && p.signatureValid);
  const peerAtEdge = (edge: KvmEdgeSide): TrustedPeerInfo | undefined =>
    ownPeers.find((p) => p.kvmEdge === edge);

  const maxRefW = Math.max(kvm.localScreenWidth, ...ownPeers.map((p) => p.peerScreenWidth ?? 1920));
  const localDims = calcMonitorDims(kvm.localScreenWidth, kvm.localScreenHeight, maxRefW);

  const topPeer = peerAtEdge('top');
  const bottomPeer = peerAtEdge('bottom');
  const leftPeer = peerAtEdge('left');
  const rightPeer = peerAtEdge('right');
  const hasAnyDocked = Boolean(topPeer || bottomPeer || leftPeer || rightPeer);
  const unassignedOwnPeer = ownPeers.find((p) => p.kvmEdge === null);
  const firstDiscovered = discoveredPeers[0];

  const handlePointerDown = (peer: TrustedPeerInfo, e: ReactPointerEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    e.currentTarget.setPointerCapture(e.pointerId);
    setDragState({
      peer,
      startX: e.clientX,
      startY: e.clientY,
      origCenterX: rect.left + rect.width / 2,
      origCenterY: rect.top + rect.height / 2,
      dx: 0,
      dy: 0,
      hoverEdge: peer.kvmEdge ?? 'right',
      hoverOffset: peer.kvmOffset,
    });
  };

  const handlePointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!dragState) return;
    const dx = e.clientX - dragState.startX;
    const dy = e.clientY - dragState.startY;
    let hoverEdge = dragState.hoverEdge;
    let hoverOffset = dragState.hoverOffset;

    const localRect = localBoxRef.current?.getBoundingClientRect();
    if (localRect && localRect.width > 0 && localRect.height > 0) {
      const cx = dragState.origCenterX + dx;
      const cy = dragState.origCenterY + dy;
      const relX = cx - (localRect.left + localRect.width / 2);
      const relY = cy - (localRect.top + localRect.height / 2);
      if (Math.abs(relX) / localRect.width >= Math.abs(relY) / localRect.height) {
        hoverEdge = relX < 0 ? 'left' : 'right';
        const raw = Math.round((relY / localRect.height) * 1000);
        hoverOffset = Math.abs(raw) <= 75 ? 0 : clampNum(raw, -450, 450);
      } else {
        hoverEdge = relY < 0 ? 'top' : 'bottom';
        const raw = Math.round((relX / localRect.width) * 1000);
        hoverOffset = Math.abs(raw) <= 75 ? 0 : clampNum(raw, -450, 450);
      }
    }
    setDragState({ ...dragState, dx, dy, hoverEdge, hoverOffset });
  };

  const handlePointerUp = () => {
    if (!dragState) return;
    const { peer, hoverEdge, hoverOffset } = dragState;
    setDragState(null);
    if (hoverEdge !== peer.kvmEdge || hoverOffset !== peer.kvmOffset) {
      onAssignEdge(peer, hoverEdge, hoverOffset);
    }
  };

  const renderLocalMonitor = (showStand: boolean) => (
    <div className="flex flex-col items-center select-none">
      <div
        ref={localBoxRef}
        data-active={kvm.activeTargetNodeId === null ? 'true' : 'false'}
        style={{ width: `${localDims.w}px` }}
        className="kvm-monitor-bezel p-[4px]"
      >
        <div
          style={{ height: `${localDims.h}px` }}
          className="kvm-monitor-screen flex flex-col justify-between overflow-hidden"
        >
          <div className="flex h-[16px] items-center justify-between border-b border-subtle/60 bg-sidebar/85 px-2">
            <span className="flex items-center gap-1">
              <span className="h-1.5 w-1.5 rounded-full bg-accent" />
              <span className="h-1.5 w-1.5 rounded-full bg-accent-alt/80" />
              <span className="ml-0.5 text-[9px] font-medium text-secondary">
                {t('peerLink.thisDeviceLabel')}
              </span>
            </span>
            <span className="font-mono text-[8.5px] text-muted">
              {kvm.localScreenWidth}×{kvm.localScreenHeight}
            </span>
          </div>
          <div className="flex flex-col items-center gap-1 px-2">
            <SkinBrandEmblem size={18} chromeStyle={chromeStyle} />
            <span className="max-w-full truncate text-[11px] font-semibold text-primary">
              {snapshot.displayName}
            </span>
          </div>
          <div className="mx-auto mb-1.5 flex items-center gap-1 rounded-full border border-subtle/70 bg-surface/85 px-2 py-[2px]">
            <span className="h-1 w-1 rounded-full bg-accent" />
            <span className="h-1 w-1 rounded-full bg-accent-alt" />
            <span className="h-1 w-1 rounded-full bg-status-added/80" />
            <span className="h-1 w-1 rounded-full bg-muted/60" />
          </div>
        </div>
      </div>
      {showStand ? <StandBase /> : null}
    </div>
  );

  const renderSlotOrPeer = (edge: KvmEdgeSide, label: string) => {
    const peer = peerAtEdge(edge);
    const isDraggingThis = Boolean(peer && dragState?.peer.nodeId === peer.nodeId);
    const isDropOver = dragState?.hoverEdge === edge;
    const horizontal = edge === 'left' || edge === 'right';

    if (!peer) {
      if (!dragState) return null;
      return (
        <div
          data-kvm-drop-edge={edge}
          data-drop-over={isDropOver ? 'true' : 'false'}
          className={[
            'kvm-monitor-ghost flex items-center justify-center text-[10.5px] font-medium text-secondary',
            horizontal ? 'h-[82px] w-[112px]' : 'h-[40px] w-[142px]',
          ].join(' ')}
        >
          {label}
        </div>
      );
    }

    const peerDims = calcMonitorDims(
      peer.peerScreenWidth ?? 1920,
      peer.peerScreenHeight ?? 1080,
      maxRefW,
    );
    const offsetPx = horizontal
      ? Math.round((peer.kvmOffset / 1000) * localDims.h)
      : Math.round((peer.kvmOffset / 1000) * localDims.w);
    const restTransform =
      offsetPx !== 0
        ? horizontal
          ? `translate3d(0, ${offsetPx}px, 0)`
          : `translate3d(${offsetPx}px, 0, 0)`
        : undefined;

    const ready = peer.connected && peer.rttMs !== null && peer.rttMs < 50;
    const active = kvm.activeTargetNodeId === peer.nodeId;
    const resText =
      peer.peerScreenWidth && peer.peerScreenHeight
        ? `${peer.peerScreenWidth}×${peer.peerScreenHeight}`
        : null;

    return (
      <div
        data-kvm-drop-edge={edge}
        onPointerDown={(e) => handlePointerDown(peer, e)}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        style={
          isDraggingThis && dragState
            ? { transform: `translate3d(${dragState.dx}px, ${dragState.dy}px, 0)`, zIndex: 20 }
            : restTransform
              ? { transform: restTransform }
              : undefined
        }
        className="flex cursor-grab flex-col items-center select-none active:cursor-grabbing"
      >
        <div
          data-active={active || isDropOver ? 'true' : 'false'}
          style={{ width: `${peerDims.w}px` }}
          className="kvm-monitor-bezel p-[4px]"
        >
          <div
            style={{ height: `${peerDims.h}px` }}
            className="kvm-monitor-screen flex flex-col justify-between overflow-hidden"
          >
            <div className="flex h-[16px] items-center justify-between border-b border-subtle/60 bg-sidebar/85 px-2">
              <span className="flex items-center gap-1">
                <StatusDot status={ready ? 'running' : 'waiting'} label={peer.displayName} />
                <span className="text-[9px] text-secondary">{peer.platform}</span>
              </span>
              <span className="font-mono text-[8.5px] text-muted">
                {peer.connected && peer.rttMs !== null
                  ? `${resText ? `${resText} · ` : ''}${peer.rttMs}ms`
                  : t('peerLink.statusOffline')}
              </span>
            </div>
            <div className="flex flex-col items-center gap-1 px-2">
              <SkinIcon name="peer-kvm" size={14} packId={packId} className="text-accent-alt" />
              <span className="max-w-full truncate text-[11px] font-semibold text-primary">
                {peer.displayName}
              </span>
            </div>
            <div className="mx-3 mb-1.5 h-[3px] rounded-full bg-surface/85" />
          </div>
        </div>
        {horizontal ? <StandBase muted /> : null}
      </div>
    );
  };

  return (
    <div className="kvm-spatial-stage relative overflow-hidden px-5 pt-3.5 pb-5">
      <div className="flex flex-wrap items-center justify-between gap-2 pb-2 select-none">
        <div className="flex items-center gap-1.5 text-[11px] font-medium text-secondary">
          <span>{t('peerLink.kvmStageTitle')}</span>
          <span className="text-[10.5px] font-normal text-muted">
            · {hasAnyDocked ? t('peerLink.kvmDragHint') : t('peerLink.kvmGateHint')}
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-2 text-[10.5px] text-muted">
          {kvm.enabled ? (
            <button
              type="button"
              onClick={onToggleLock}
              className={[
                'glass-pill inline-flex h-[24px] cursor-pointer items-center gap-1.5 rounded-skin-sm px-2 text-[10.5px] font-medium transition-colors',
                kvm.cursorLocked
                  ? 'border-strong bg-active text-accent-alt'
                  : 'text-secondary hover:text-primary',
              ].join(' ')}
            >
              <span>
                {kvm.cursorLocked
                  ? t('peerLink.kvmUnlockCursorBtn')
                  : t('peerLink.kvmLockCursorBtn')}
              </span>
              <Keycap keys={lockKeycaps} />
            </button>
          ) : null}
          <span className="inline-flex items-center gap-1">
            <span>{t('peerLink.kvmEscapeHint')}</span>
            <Keycap keys={escapeKeys} />
          </span>
        </div>
      </div>

      {!hasAnyDocked ? (
        <div className="flex items-center justify-center gap-3 py-3">
          {renderLocalMonitor(true)}
          <div className="-mt-2 flex w-[48px] items-center justify-center" aria-hidden="true">
            <span className="kvm-seam-bar h-[44px] w-[2.5px] shrink-0" />
            <svg
              aria-hidden="true"
              viewBox="0 0 42 24"
              className="h-[24px] w-[42px] text-accent-alt"
            >
              <path
                d="M2 12H34"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.5"
                strokeDasharray="3 3"
              />
              <path
                d="M28 6L36 12L28 18"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.6"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          </div>
          <div className="flex flex-col items-center">
            <div className="kvm-monitor-ghost w-[186px] p-[4px]">
              <div className="flex h-[98px] flex-col items-center justify-center gap-1.5 rounded-[6px] px-3 text-center">
                <span className="max-w-full truncate text-[11.5px] font-semibold text-primary">
                  {firstDiscovered
                    ? t('peerLink.kvmFoundNearbyTitle', { name: firstDiscovered.displayName })
                    : t('peerLink.kvmEmptyPeerTitle')}
                </span>
                <span className="text-[10px] leading-[1.35] text-muted">
                  {firstDiscovered
                    ? t('peerLink.kvmFoundNearbyDesc')
                    : t('peerLink.kvmEmptyPeerDesc')}
                </span>
                {unassignedOwnPeer ? (
                  <button
                    type="button"
                    onClick={() => onAssignEdge(unassignedOwnPeer, 'right', 0)}
                    className="skin-btn-primary mt-0.5 h-[24px] cursor-pointer px-3 text-[11px] font-medium"
                  >
                    {t('peerLink.kvmEdgeRight')}
                  </button>
                ) : firstDiscovered ? (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => onQuickConnect(firstDiscovered.nodeId)}
                    className="skin-btn-primary mt-0.5 h-[24px] cursor-pointer px-3 text-[11px] font-medium disabled:opacity-45"
                  >
                    {t('peerLink.directConnectBtn')}
                  </button>
                ) : !snapshot.enabled ? (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={onEnableLink}
                    className="skin-btn-primary mt-0.5 h-[24px] cursor-pointer px-3 text-[11px] font-medium disabled:opacity-45"
                  >
                    {t('peerLink.listenerOnBtn')}
                  </button>
                ) : null}
              </div>
            </div>
            <StandBase muted />
          </div>
        </div>
      ) : (
        <div className="flex flex-col items-center justify-center gap-2 py-2">
          {renderSlotOrPeer('top', t('peerLink.kvmEdgeTop'))}
          {topPeer ? <span className="kvm-seam-bar h-[2.5px] w-[58px]" /> : null}
          <div className="flex items-center justify-center gap-2">
            {renderSlotOrPeer('left', t('peerLink.kvmEdgeLeft'))}
            {leftPeer ? <span className="kvm-seam-bar -mt-2 h-[48px] w-[2.5px]" /> : null}
            {renderLocalMonitor(!bottomPeer)}
            {rightPeer ? <span className="kvm-seam-bar -mt-2 h-[48px] w-[2.5px]" /> : null}
            {renderSlotOrPeer('right', t('peerLink.kvmEdgeRight'))}
          </div>
          {bottomPeer ? <span className="kvm-seam-bar h-[2.5px] w-[58px]" /> : null}
          {renderSlotOrPeer('bottom', t('peerLink.kvmEdgeBottom'))}
        </div>
      )}
    </div>
  );
}
