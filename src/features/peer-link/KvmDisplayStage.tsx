import { type PointerEvent as ReactPointerEvent, useEffect, useRef, useState } from 'react';

import type {
  KvmEdgeSide,
  PeerLinkStatusSnapshot,
  TrustedPeerInfo,
} from '@/core/contracts/generated';
import { useI18n } from '@/core/i18n';
import { StatusDot } from '@/design-system/primitives';
import {
  captureIssueLabel,
  healthTextClass,
  peerDotStatus,
  peerHealthTone,
  peerState,
  peerStatusText,
} from './peerHealth';

export interface KvmDisplayStageProps {
  snapshot: PeerLinkStatusSnapshot;
  busy?: boolean | undefined;
  dropTargetNodeId?: string | null | undefined;
  onToggleLock: () => void;
  onEnableLink: () => void;
  onQuickConnect: (nodeId: string) => void;
  onAssignEdge: (peer: TrustedPeerInfo, edge: KvmEdgeSide, offset: number) => void;
}

/** Mouse/pen: moving this far after pressing starts the drag immediately. */
const DRAG_START_PX = 4;
/** Touch fallback: hold this long before the card becomes draggable. */
const TOUCH_HOLD_MS = 175;
/** Touch: moving farther than this before the hold completes is treated as a scroll. */
const TOUCH_CANCEL_PX = 14;

interface PendingHoldState {
  peer: TrustedPeerInfo;
  pointerId: number;
  touch: boolean;
  armed: boolean;
  startX: number;
  startY: number;
  origCenterX: number;
  origCenterY: number;
  peerW: number;
  peerH: number;
  restX: number;
  restY: number;
  timer: ReturnType<typeof setTimeout> | null;
}

interface DragState {
  peer: TrustedPeerInfo;
  pointerId: number;
  anchorX: number;
  anchorY: number;
  origCenterX: number;
  origCenterY: number;
  peerW: number;
  peerH: number;
  restX: number;
  restY: number;
  tx: number;
  ty: number;
  hoverEdge: KvmEdgeSide;
  hoverOffset: number;
}

function clampNum(val: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, val));
}

function dampedPull(delta: number, maxPull = 260, gain = 0.68): number {
  const scaled = delta * gain;
  const abs = Math.abs(scaled);
  if (abs === 0) return 0;
  return Math.sign(scaled) * maxPull * (1 - Math.exp(-abs / maxPull));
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
  dropTargetNodeId = null,
  onToggleLock,
  onEnableLink,
  onQuickConnect,
  onAssignEdge,
}: KvmDisplayStageProps) {
  const { t } = useI18n();
  const localBoxRef = useRef<HTMLDivElement | null>(null);
  const pendingHoldRef = useRef<PendingHoldState | null>(null);
  const dragStateRef = useRef<DragState | null>(null);
  const onAssignEdgeRef = useRef(onAssignEdge);
  onAssignEdgeRef.current = onAssignEdge;
  const [pressingNodeId, setPressingNodeId] = useState<string | null>(null);
  const [dragState, setDragState] = useState<DragState | null>(null);
  dragStateRef.current = dragState;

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
  const pairedIds = new Set(trustedPeers.map((p) => p.nodeId));
  const firstDiscovered = discoveredPeers.find((p) => !pairedIds.has(p.nodeId));

  useEffect(() => {
    let frame: number | null = null;
    let latest: { x: number; y: number } | null = null;

    const cancelHold = () => {
      const hold = pendingHoldRef.current;
      if (hold) {
        if (hold.timer !== null) clearTimeout(hold.timer);
        pendingHoldRef.current = null;
      }
      setPressingNodeId(null);
    };

    const cancelFrame = () => {
      if (frame !== null) {
        window.cancelAnimationFrame(frame);
        frame = null;
      }
    };

    const beginDrag = (hold: PendingHoldState) => {
      cancelHold();
      const initial: DragState = {
        peer: hold.peer,
        pointerId: hold.pointerId,
        anchorX: hold.startX,
        anchorY: hold.startY,
        origCenterX: hold.origCenterX,
        origCenterY: hold.origCenterY,
        peerW: hold.peerW,
        peerH: hold.peerH,
        restX: hold.restX,
        restY: hold.restY,
        tx: hold.restX,
        ty: hold.restY,
        hoverEdge: hold.peer.kvmEdge ?? 'right',
        hoverOffset: hold.peer.kvmOffset,
      };
      dragStateRef.current = initial;
      setDragState(initial);
    };

    const finishDrag = (commit: boolean) => {
      cancelHold();
      if (commit && frame !== null && latest) applyPointer(latest.x, latest.y);
      cancelFrame();
      latest = null;
      const current = dragStateRef.current;
      if (!current) return;
      dragStateRef.current = null;
      setDragState(null);
      if (
        commit &&
        (current.hoverEdge !== current.peer.kvmEdge ||
          current.hoverOffset !== current.peer.kvmOffset)
      ) {
        onAssignEdgeRef.current(current.peer, current.hoverEdge, current.hoverOffset);
      }
    };

    const onWindowPointerMove = (ev: PointerEvent) => {
      const hold = pendingHoldRef.current;
      if (hold && ev.pointerId === hold.pointerId) {
        if ((ev.buttons & 1) === 0) {
          cancelHold();
          return;
        }
        const dist = Math.hypot(ev.clientX - hold.startX, ev.clientY - hold.startY);
        if (hold.touch) {
          if (hold.armed) beginDrag(hold);
          else if (dist > TOUCH_CANCEL_PX) cancelHold();
        } else if (dist > DRAG_START_PX) {
          beginDrag(hold);
        }
        if (!dragStateRef.current) return;
      }

      const drag = dragStateRef.current;
      if (!drag || ev.pointerId !== drag.pointerId) return;
      if ((ev.buttons & 1) === 0) {
        finishDrag(true);
        return;
      }
      latest = { x: ev.clientX, y: ev.clientY };
      if (frame === null) {
        frame = window.requestAnimationFrame(() => {
          frame = null;
          if (latest) applyPointer(latest.x, latest.y);
        });
      }
    };

    function applyPointer(clientX: number, clientY: number) {
      const drag = dragStateRef.current;
      if (!drag) return;
      const pullX = dampedPull(clientX - drag.anchorX);
      const pullY = dampedPull(clientY - drag.anchorY);
      let hoverEdge = drag.hoverEdge;
      let hoverOffset = drag.hoverOffset;
      let tx = drag.restX + pullX;
      let ty = drag.restY + pullY;

      const localRect = localBoxRef.current?.getBoundingClientRect();
      if (localRect && localRect.width > 0 && localRect.height > 0) {
        const localCx = localRect.left + localRect.width / 2;
        const localCy = localRect.top + localRect.height / 2;
        const virtualCx = drag.origCenterX + pullX;
        const virtualCy = drag.origCenterY + pullY;
        const relX = virtualCx - localCx;
        const relY = virtualCy - localCy;

        if (Math.abs(relX) / localRect.width >= Math.abs(relY) / localRect.height) {
          hoverEdge = relX < 0 ? 'left' : 'right';
          const raw = Math.round((relY / localRect.height) * 1000);
          hoverOffset = Math.abs(raw) <= 85 ? 0 : clampNum(raw, -450, 450);
          const slotCx =
            hoverEdge === 'left'
              ? localRect.left - 14 - drag.peerW / 2
              : localRect.right + 14 + drag.peerW / 2;
          const slotCy = localCy + (hoverOffset / 1000) * localRect.height;
          tx += (slotCx - virtualCx) * 0.22;
          ty += (slotCy - virtualCy) * 0.22;
        } else {
          hoverEdge = relY < 0 ? 'top' : 'bottom';
          const raw = Math.round((relX / localRect.width) * 1000);
          hoverOffset = Math.abs(raw) <= 85 ? 0 : clampNum(raw, -450, 450);
          const slotCx = localCx + (hoverOffset / 1000) * localRect.width;
          const slotCy =
            hoverEdge === 'top'
              ? localRect.top - 14 - drag.peerH / 2
              : localRect.bottom + 14 + drag.peerH / 2;
          tx += (slotCx - virtualCx) * 0.22;
          ty += (slotCy - virtualCy) * 0.22;
        }
      }

      const next: DragState = { ...drag, tx, ty, hoverEdge, hoverOffset };
      dragStateRef.current = next;
      setDragState(next);
    }

    const onWindowPointerUp = () => finishDrag(true);
    const onWindowCancel = () => finishDrag(false);

    window.addEventListener('pointermove', onWindowPointerMove);
    window.addEventListener('pointerup', onWindowPointerUp);
    window.addEventListener('pointercancel', onWindowCancel);
    window.addEventListener('blur', onWindowCancel);
    return () => {
      cancelHold();
      cancelFrame();
      window.removeEventListener('pointermove', onWindowPointerMove);
      window.removeEventListener('pointerup', onWindowPointerUp);
      window.removeEventListener('pointercancel', onWindowCancel);
      window.removeEventListener('blur', onWindowCancel);
    };
  }, []);

  const handlePointerDown = (
    peer: TrustedPeerInfo,
    restX: number,
    restY: number,
    peerW: number,
    peerH: number,
    e: ReactPointerEvent<HTMLDivElement>,
  ) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const previous = pendingHoldRef.current;
    if (previous?.timer) clearTimeout(previous.timer);
    pendingHoldRef.current = null;
    const rect = e.currentTarget.getBoundingClientRect();
    const touch = e.pointerType === 'touch';
    const hold: PendingHoldState = {
      peer,
      pointerId: e.pointerId,
      touch,
      armed: false,
      startX: e.clientX,
      startY: e.clientY,
      origCenterX: rect.left + rect.width / 2,
      origCenterY: rect.top + rect.height / 2,
      peerW,
      peerH,
      restX,
      restY,
      timer: null,
    };
    if (touch) {
      // Touch keeps a short long-press so swipes still scroll the modal.
      hold.timer = setTimeout(() => {
        if (pendingHoldRef.current === hold) hold.armed = true;
      }, TOUCH_HOLD_MS);
    }
    pendingHoldRef.current = hold;
    setPressingNodeId(peer.nodeId);
  };

  const renderDropBadge = (edge: KvmEdgeSide, label: string, posClass: string) => {
    if (!dragState || peerAtEdge(edge)) return null;
    const isOver = dragState.hoverEdge === edge;
    return (
      <div
        data-kvm-drop-edge={edge}
        data-drop-over={isOver ? 'true' : 'false'}
        aria-hidden="true"
        className={[
          'kvm-monitor-ghost pointer-events-none absolute z-10 flex items-center justify-center rounded-skin-sm px-2.5 py-1 text-[10px] font-medium transition-all duration-150',
          isOver ? 'scale-105 text-accent-alt' : 'opacity-75 text-muted',
          posClass,
        ].join(' ')}
      >
        {label}
      </div>
    );
  };

  const renderLocalMonitor = (showStand: boolean) => (
    <div className="relative flex flex-col items-center select-none">
      {renderDropBadge(
        'top',
        t('peerLink.kvmEdgeTop'),
        '-top-[30px] left-1/2 -translate-x-1/2 h-[22px] min-w-[64px]',
      )}
      {renderDropBadge(
        'bottom',
        t('peerLink.kvmEdgeBottom'),
        '-bottom-[30px] left-1/2 -translate-x-1/2 h-[22px] min-w-[64px]',
      )}
      {renderDropBadge(
        'left',
        t('peerLink.kvmEdgeLeft'),
        '-left-[64px] top-1/2 -translate-y-1/2 h-[48px] w-[52px]',
      )}
      {renderDropBadge(
        'right',
        t('peerLink.kvmEdgeRight'),
        '-right-[64px] top-1/2 -translate-y-1/2 h-[48px] w-[52px]',
      )}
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

  const renderDockedPeer = (edge: KvmEdgeSide) => {
    const peer = peerAtEdge(edge);
    if (!peer) return null;
    const isDraggingThis = dragState?.peer.nodeId === peer.nodeId;
    const isPressingThis = pressingNodeId === peer.nodeId;
    const isDropOver = dragState?.hoverEdge === edge;
    const horizontal = edge === 'left' || edge === 'right';

    const peerDims = calcMonitorDims(
      peer.peerScreenWidth ?? 1920,
      peer.peerScreenHeight ?? 1080,
      maxRefW,
    );
    const offsetPx = horizontal
      ? Math.round((peer.kvmOffset / 1000) * localDims.h)
      : Math.round((peer.kvmOffset / 1000) * localDims.w);
    const restX = horizontal ? 0 : offsetPx;
    const restY = horizontal ? offsetPx : 0;

    const state = peerState(peer);
    const needsAccess =
      snapshot.platform === 'macos' && !(kvm.accessibilityGranted && kvm.postEventGranted);
    const waitReason =
      state === 'offline'
        ? t('peerLink.kvmWaitOffline')
        : state === 'connecting' || state === 'reconnecting'
          ? t('peerLink.kvmWaitConnecting')
          : state === 'degraded'
            ? t('peerLink.kvmWaitLatency')
            : kvm.captureIssue
              ? captureIssueLabel(kvm.captureIssue, t)
              : needsAccess
                ? t('peerLink.kvmWaitAccess')
                : null;
    const ready = waitReason === null;
    const active = kvm.activeTargetNodeId === peer.nodeId;
    const isFileDropOver = dropTargetNodeId === peer.nodeId;
    const resText =
      peer.peerScreenWidth && peer.peerScreenHeight
        ? `${peer.peerScreenWidth}×${peer.peerScreenHeight}`
        : null;

    const transformVal =
      isDraggingThis && dragState
        ? `translate3d(${Math.round(dragState.tx)}px, ${Math.round(dragState.ty)}px, 0) scale(1.03)`
        : isPressingThis
          ? `translate3d(${restX}px, ${restY}px, 0) scale(0.985)`
          : restX !== 0 || restY !== 0
            ? `translate3d(${restX}px, ${restY}px, 0)`
            : undefined;

    return (
      <div
        data-kvm-drop-edge={edge}
        data-peer-drop-node={peer.nodeId}
        data-dragging={isDraggingThis ? 'true' : 'false'}
        data-tooltip={waitReason ?? undefined}
        onPointerDown={(e) => handlePointerDown(peer, restX, restY, peerDims.w, peerDims.h, e)}
        style={{
          transform: transformVal,
          zIndex: isDraggingThis ? 30 : undefined,
          transition: isDraggingThis ? 'none' : 'transform 220ms cubic-bezier(0.22, 1, 0.36, 1)',
        }}
        className={[
          'flex flex-col items-center touch-none select-none',
          isDraggingThis ? 'cursor-grabbing' : 'cursor-grab',
        ].join(' ')}
      >
        <div
          data-active={active || isDropOver || isFileDropOver ? 'true' : 'false'}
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
                  status={ready ? 'running' : peerDotStatus(peer)}
                  label={peer.displayName}
                />
                <span className="text-[9.5px] font-medium text-secondary">
                  {formatPeerPlatform(peer.platform)}
                </span>
              </span>
              <span
                className={`shrink-0 font-mono text-[9px] whitespace-nowrap ${healthTextClass(peerHealthTone(peer))}`}
              >
                {peerStatusText(peer, t)}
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
            <div className="mb-1.5 flex min-w-0 shrink-0 items-center justify-center px-2">
              {waitReason && state !== 'offline' ? (
                <span className="max-w-full truncate text-[9px] leading-none whitespace-nowrap text-status-modified">
                  {waitReason}
                </span>
              ) : resText ? (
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
    <section
      aria-label={t('peerLink.kvmStageTitle')}
      className="kvm-spatial-stage relative overflow-hidden px-5 py-4"
    >
      {kvm.enabled && kvm.cursorLocked ? (
        <div className="mb-2.5 flex justify-end">
          <button
            type="button"
            onClick={onToggleLock}
            className="glass-pill inline-flex h-[22px] cursor-pointer items-center gap-1.5 rounded-skin-sm border-strong bg-active px-2.5 text-[10.5px] font-medium text-accent-alt transition-colors"
          >
            {t('peerLink.kvmUnlockCursorBtn')}
          </button>
        </div>
      ) : null}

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
              <div className="flex h-[98px] flex-col items-center justify-center gap-1.5 rounded-skin-sm px-3 text-center">
                <span className="max-w-full truncate text-[11.5px] font-semibold text-primary">
                  {unassignedOwnPeer
                    ? unassignedOwnPeer.displayName
                    : firstDiscovered
                      ? t('peerLink.kvmFoundNearbyTitle', { name: firstDiscovered.displayName })
                      : t('peerLink.kvmEmptyPeerTitle')}
                </span>
                <span className="text-[10px] leading-[1.35] text-muted">
                  {unassignedOwnPeer
                    ? t('peerLink.kvmUnassignedDesc')
                    : firstDiscovered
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
        <div className="flex flex-col items-center justify-center gap-2 py-4">
          {renderDockedPeer('top')}
          {topPeer ? <span className="kvm-seam-bar h-[2.5px] w-[58px]" /> : null}
          <div className="flex items-center justify-center gap-2">
            {renderDockedPeer('left')}
            {leftPeer ? <span className="kvm-seam-bar -mt-2 h-[48px] w-[2.5px]" /> : null}
            {renderLocalMonitor(!bottomPeer)}
            {rightPeer ? <span className="kvm-seam-bar -mt-2 h-[48px] w-[2.5px]" /> : null}
            {renderDockedPeer('right')}
          </div>
          {bottomPeer ? <span className="kvm-seam-bar h-[2.5px] w-[58px]" /> : null}
          {renderDockedPeer('bottom')}
        </div>
      )}
    </section>
  );
}
