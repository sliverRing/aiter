import type { PeerLinkStatusSnapshot } from '@/core/contracts/generated';
import { useI18n } from '@/core/i18n';
import { getShortcutKeycaps } from '@/core/shortcuts/registry';
import { SkinIcon } from '@/design-system/icons';
import { IconButton } from '@/design-system/primitives';
import {
  healthDotClass,
  isPeerReachable,
  type PeerHealthTone,
  peerState,
  rttTone,
} from './peerHealth';
import { usePeerLinkStore } from './store';

function formatSummaryMs(ms: number): string {
  return ms < 1 ? '<1' : String(Math.round(ms));
}

export function peerConnectionSummary(snapshot: PeerLinkStatusSnapshot | null) {
  const valid = snapshot?.trustedPeers.filter((peer) => peer.signatureValid) ?? [];
  const peers = valid.filter((peer) => peer.connected && isPeerReachable(peer));
  const recovering = valid.some((peer) => {
    const state = peerState(peer);
    return state === 'reconnecting' || state === 'connecting';
  });
  const active = snapshot?.kvm.activeTargetNodeId;
  const measured = (active ? peers.filter((peer) => peer.nodeId === active) : peers).flatMap(
    (peer) => (peer.rttMs === null ? [] : [peer.rttMs]),
  );
  const min = Math.min(...measured);
  const max = Math.max(...measured);
  const degraded = peers.some((peer) => peerState(peer) === 'degraded');
  const tone: PeerHealthTone =
    measured.length > 0 ? rttTone(max) : peers.length > 0 ? 'good' : 'idle';
  return {
    count: peers.length,
    recovering: peers.length === 0 && recovering,
    target: snapshot?.kvm.activeTargetName ?? null,
    tone: degraded && tone === 'good' ? 'warn' : tone,
    latency:
      measured.length === 0
        ? '—'
        : min === max
          ? `${formatSummaryMs(min)} ms`
          : `${formatSummaryMs(min)}–${formatSummaryMs(max)} ms`,
  };
}

export function PeerConnectionButton({
  packId,
  open,
  onClick,
}: {
  packId: string;
  open: boolean;
  onClick: () => void;
}) {
  const { t } = useI18n();
  const snapshot = usePeerLinkStore((s) => s.snapshot);
  const panicDisconnect = usePeerLinkStore((s) => s.panicDisconnect);
  const { count, recovering, target, tone, latency } = peerConnectionSummary(snapshot);
  if (count === 0 && !target && !recovering) {
    return (
      <IconButton
        label={t('titlebar.peerLinkAria')}
        shortcut={getShortcutKeycaps('workspace.peerLink')}
        active={open}
        onClick={onClick}
      >
        <SkinIcon name="peer-link" size={14} packId={packId} />
      </IconButton>
    );
  }
  const status = target
    ? t('titlebar.peerKvmActive', { name: target })
    : recovering
      ? t('peerLink.state.reconnecting')
      : t('titlebar.peerConnectedCount', { count });
  const dotTone: PeerHealthTone = recovering ? 'warn' : tone;
  const canPanicDisconnect = count > 0 || Boolean(target);
  return (
    <div className="inline-flex min-w-0 items-center gap-1">
      <button
        type="button"
        data-no-drag
        data-active={open}
        data-health={dotTone}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={`${t('titlebar.peerLinkAria')} · ${status} · ${t('titlebar.peerLatency')} ${latency}`}
        onClick={onClick}
        className={`glass-pill inline-flex h-[24px] min-w-0 cursor-pointer items-center gap-1.5 rounded-skin-sm px-2 text-[10.5px] font-medium text-primary hover:bg-hover ${open ? 'border-strong bg-active' : ''}`}
      >
        <span
          aria-hidden="true"
          className={`h-1.5 w-1.5 shrink-0 rounded-full ${healthDotClass(dotTone)} ${recovering ? 'animate-pulse' : ''}`}
        />
        <span className="truncate">{status}</span>
        <span className="shrink-0 border-l border-subtle pl-1.5 font-mono text-muted tabular-nums">
          {latency}
        </span>
      </button>
      {canPanicDisconnect ? (
        <IconButton
          data-no-drag
          label={t('peerLink.panicDisconnectBtn')}
          onClick={() => void panicDisconnect()}
          className="h-[24px] w-[24px] shrink-0 px-0 text-muted hover:text-status-deleted"
        >
          <SkinIcon name="close" size={14} packId={packId} />
        </IconButton>
      ) : null}
    </div>
  );
}
