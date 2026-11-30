import type { PeerLinkStatusSnapshot } from '@/core/contracts/generated';
import { useI18n } from '@/core/i18n';
import { getShortcutKeycaps } from '@/core/shortcuts/registry';
import { SkinIcon } from '@/design-system/icons';
import { IconButton } from '@/design-system/primitives';
import { usePeerLinkStore } from './store';

export function peerConnectionSummary(snapshot: PeerLinkStatusSnapshot | null) {
  const peers =
    snapshot?.trustedPeers.filter((peer) => peer.connected && peer.signatureValid) ?? [];
  const active = snapshot?.kvm.activeTargetNodeId;
  const measured = (active ? peers.filter((peer) => peer.nodeId === active) : peers).flatMap(
    (peer) => (peer.rttMs === null ? [] : [peer.rttMs]),
  );
  const min = Math.min(...measured);
  const max = Math.max(...measured);
  return {
    count: peers.length,
    target: snapshot?.kvm.activeTargetName ?? null,
    latency: measured.length === 0 ? '—' : min === max ? `${min} ms` : `${min}–${max} ms`,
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
  const { count, target, latency } = peerConnectionSummary(snapshot);
  if (count === 0 && !target) {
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
    : t('titlebar.peerConnectedCount', { count });
  return (
    <button
      type="button"
      data-no-drag
      data-active={open}
      aria-haspopup="dialog"
      aria-expanded={open}
      aria-label={`${t('titlebar.peerLinkAria')} · ${status} · ${t('titlebar.peerLatency')} ${latency}`}
      onClick={onClick}
      className={`glass-pill inline-flex h-[24px] min-w-0 cursor-pointer items-center gap-1.5 rounded-skin-sm px-2 text-[10.5px] font-medium text-primary hover:bg-hover ${open ? 'border-strong bg-active' : ''}`}
    >
      <span aria-hidden="true" className="h-1.5 w-1.5 shrink-0 rounded-full bg-status-added" />
      <span className="truncate">{status}</span>
      <span className="shrink-0 border-l border-subtle pl-1.5 font-mono text-muted tabular-nums">
        {latency}
      </span>
    </button>
  );
}
