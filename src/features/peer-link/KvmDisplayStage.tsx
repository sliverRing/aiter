import { type PointerEvent as ReactPointerEvent, useRef, useState } from 'react';

import type {
  KvmEdgeSide,
  PeerLinkStatusSnapshot,
  TrustedPeerInfo,
} from '@/core/contracts/generated';
import { useI18n } from '@/core/i18n';
import { StatusDot } from '@/design-system/primitives';

export interface KvmDisplayStageProps {
  snapshot: PeerLinkStatusSnapshot;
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

export function formatPeerPlatform(platform: string): string {
  const norm = platform.trim().toLowerCase();
  if (norm === 'macos' || norm === 'darwin' || norm === 'mac') return 'macOS';
  if (norm === 'windows' || norm === 'win32' || norm === 'win') return 'Windows';
  if (norm === 'linux') return 'Linux';
  return platform;
}

function PlatformOsGlyph({ platform, className }: { platform: string; className?: string }) {
  const norm = platform.trim().toLowerCase();
  if (norm === 'windows' || norm === 'win32' || norm === 'win') {
    return (
      <svg aria-hidden="true" viewBox="0 0 20 20" className={className ?? 'h-[18px] w-[18px]'}>
        <rect x="2.5" y="2.5" width="6.8" height="6.8" rx="1.1" fill="currentColor" />
        <rect x="10.7" y="2.5" width="6.8" height="6.8" rx="1.1" fill="currentColor" />
        <rect x="2.5" y="10.7" width="6.8" height="6.8" rx="1.1" fill="currentColor" />
        <rect x="10.7" y="10.7" width="6.8" height="6.8" rx="1.1" fill="currentColor" />
      </svg>
    );
  }
  if (norm === 'linux') {
    return (
      <svg aria-hidden="true" viewBox="0 0 24 24" className={className ?? 'h-[19px] w-[19px]'}>
        <path
          fill="currentColor"
          fillRule="evenodd"
          clipRule="evenodd"
          d="M12 2.5c-2.6 0-4.4 1.95-4.4 4.85 0 1.25.25 2.28.62 3.05C6.75 11.75 5.8 13.7 5.8 15.85c0 2.65 1.55 4.65 3.9 5.2-.45.45-.55 1.05-.1 1.35.55.35 1.65.1 2.4-.45.75.55 1.85.8 2.4.45.45-.3.35-.9-.1-1.35 2.35-.55 3.9-2.55 3.9-5.2 0-2.15-.95-4.1-2.42-5.45.37-.77.62-1.8.62-3.05 0-2.9-1.8-4.85-4.4-4.85zm-1.45 4.1a.85.85 0 1 0 0 1.7.85.85 0 0 0 0-1.7zm2.9 0a.85.85 0 1 0 0 1.7.85.85 0 0 0 0-1.7zM12 8.75c-.85 0-1.55.42-1.55.92 0 .52.7.98 1.55.98s1.55-.46 1.55-.98c0-.5-.7-.92-1.55-.92zm0 3.1c-1.95 0-3.35 1.65-3.35 3.95 0 2.25 1.4 3.85 3.35 3.85s3.35-1.6 3.35-3.85c0-2.3-1.4-3.95-3.35-3.95z"
        />
      </svg>
    );
  }
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24" className={className ?? 'h-[19px] w-[19px]'}>
      <path
        fill="currentColor"
        d="M16.365 2.43c0 1.14-.435 2.22-1.185 3.03-.81.885-2.085 1.56-3.195 1.47-.135-1.095.405-2.25 1.155-3.015.81-.855 2.16-1.485 3.225-1.485zm3.24 14.94c-.51 1.155-.765 1.665-1.425 2.685-.93 1.425-2.235 3.195-3.855 3.21-1.44.015-1.815-.93-3.765-.915-1.95.015-2.37.93-3.81.915-1.62-.015-2.85-1.62-3.78-3.045-2.595-3.96-2.865-8.61-1.26-11.085 1.14-1.755 2.94-2.79 4.635-2.79 1.725 0 2.805.945 4.23.945 1.38 0 2.22-.945 4.215-.945 1.5 0 3.09.81 4.23 2.22-3.705 2.025-3.105 7.305.585 8.805z"
      />
    </svg>
  );
}

function calcMonitorDims(w: number, h: number, maxRefW: number): { w: number; h: number } {
  const safeW = Math.max(1280, w);
  const safeH = Math.max(720, h);
  const safeMax = Math.max(1920, maxRefW);
  const ratio = Math.sqrt(safeW / safeMax);
  const cardW = Math.round(clampNum(196 * (0.58 + 0.42 * ratio), 158, 204));
  const aspect = clampNum(safeW / safeH, 1.4, 2.25);
  const cardH = Math.round(clampNum(cardW / aspect, 96, 112));
  return { w: cardW, h: cardH };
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
  busy = false,
  onToggleLock,
  onEnableLink,
  onQuickConnect,
  onAssignEdge,
}: KvmDisplayStageProps) {
  const { t } = useI18n();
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
          <div className="flex h-[19px] shrink-0 items-center justify-between gap-2 border-b border-subtle/60 bg-sidebar/85 px-2.5 whitespace-nowrap">
            <span className="flex items-center gap-1 whitespace-nowrap">
              <span className="h-1.5 w-1.5 rounded-full bg-accent" />
              <span className="h-1.5 w-1.5 rounded-full bg-accent-alt/80" />
              <span className="ml-0.5 text-[9.5px] font-medium text-secondary">
                {formatPeerPlatform(snapshot.platform)}
              </span>
            </span>
            <span className="shrink-0 text-[9px] font-medium whitespace-nowrap text-accent-alt">
              {t('peerLink.thisDeviceLabel')}
            </span>
          </div>
          <div className="flex min-w-0 flex-1 flex-col items-center justify-center gap-1 px-2.5">
            <PlatformOsGlyph
              platform={snapshot.platform}
              className="h-[19px] w-[19px] text-primary"
            />
            <span
              data-tooltip={snapshot.displayName}
              className="max-w-full truncate text-[11px] leading-tight font-semibold text-primary"
            >
              {snapshot.displayName}
            </span>
          </div>
          <div className="mb-1.5 flex shrink-0 items-center justify-center px-2">
            <span className="font-mono text-[9px] leading-none whitespace-nowrap text-muted">
              {kvm.localScreenWidth}×{kvm.localScreenHeight}
            </span>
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
            <div className="flex h-[19px] shrink-0 items-center justify-between gap-2 border-b border-subtle/60 bg-sidebar/85 px-2.5 whitespace-nowrap">
              <span className="flex items-center gap-1.5 whitespace-nowrap">
                <StatusDot
                  status={ready ? 'running' : peer.connected ? 'waiting' : 'idle'}
                  label={peer.displayName}
                />
                <span className="text-[9.5px] font-medium text-secondary">
                  {formatPeerPlatform(peer.platform)}
                </span>
              </span>
              <span className="shrink-0 font-mono text-[9px] whitespace-nowrap text-muted">
                {peer.connected && peer.rttMs !== null
                  ? `${peer.rttMs}ms`
                  : peer.connected
                    ? t('peerLink.statusConnecting')
                    : t('peerLink.statusOffline')}
              </span>
            </div>
            <div className="flex min-w-0 flex-1 flex-col items-center justify-center gap-1 px-2.5">
              <PlatformOsGlyph
                platform={peer.platform}
                className="h-[19px] w-[19px] text-accent-alt"
              />
              <span
                data-tooltip={peer.displayName}
                className="max-w-full truncate text-[11px] leading-tight font-semibold text-primary"
              >
                {peer.displayName}
              </span>
            </div>
            <div className="mb-1.5 flex shrink-0 items-center justify-center px-2">
              {resText ? (
                <span className="font-mono text-[9px] leading-none whitespace-nowrap text-muted">
                  {resText}
                </span>
              ) : (
                <span className="h-[3px] w-[42px] rounded-full bg-surface/85" />
              )}
            </div>
          </div>
        </div>
        {horizontal ? <StandBase muted /> : null}
      </div>
    );
  };

  return (
    <div className="kvm-spatial-stage relative overflow-hidden px-5 pt-3.5 pb-5">
      <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5 select-none">
        <div className="flex items-center gap-1.5 text-[11px] font-medium text-secondary">
          <span>{t('peerLink.kvmStageTitle')}</span>
          <span className="text-[10.5px] font-normal text-muted">
            · {hasAnyDocked ? t('peerLink.kvmDragHint') : t('peerLink.kvmGateHint')}
          </span>
        </div>
        {kvm.enabled && kvm.cursorLocked ? (
          <button
            type="button"
            onClick={onToggleLock}
            className="glass-pill inline-flex h-[22px] cursor-pointer items-center gap-1.5 rounded-skin-sm border-strong bg-active px-2.5 text-[10.5px] font-medium text-accent-alt transition-colors"
          >
            {t('peerLink.kvmUnlockCursorBtn')}
          </button>
        ) : null}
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
