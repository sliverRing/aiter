import type {
  KvmEdgeSide,
  KvmModifierProfile,
  PeerLinkStatusSnapshot,
  TrustedPeerInfo,
} from '@/core/contracts/generated';
import { useI18n } from '@/core/i18n';
import { getShortcutKeycaps, isMacPlatform } from '@/core/shortcuts/registry';
import { SkinIcon } from '@/design-system/icons';
import { Keycap } from '@/design-system/primitives';
import { useSkinStore } from '@/skins';
import { usePeerLinkStore } from './store';

export interface KvmTopologyCardProps {
  snapshot: PeerLinkStatusSnapshot;
}

const EDGE_OPTIONS: ReadonlyArray<KvmEdgeSide | 'none'> = [
  'none',
  'left',
  'right',
  'top',
  'bottom',
];

export function KvmTopologyCard({ snapshot }: KvmTopologyCardProps) {
  const { t } = useI18n();
  const packId = useSkinStore((s) => s.activeSkin.icons.packId);
  const busy = usePeerLinkStore((s) => s.busy);
  const setKvmEnabled = usePeerLinkStore((s) => s.setKvmEnabled);
  const toggleKvmLock = usePeerLinkStore((s) => s.toggleKvmLock);
  const updateGrant = usePeerLinkStore((s) => s.updateGrant);

  const isMac = isMacPlatform();
  const escapeKeys = isMac ? ['Ctrl', 'Opt', 'Cmd', 'Esc'] : ['Ctrl', 'Alt', 'Shift', 'Esc'];
  const { kvm, trustedPeers } = snapshot;

  const peerAtEdge = (edge: KvmEdgeSide): TrustedPeerInfo | undefined =>
    trustedPeers.find((p) => p.scope === 'own-device' && p.kvmEdge === edge);

  const renderEdgeSlot = (edge: KvmEdgeSide, label: string) => {
    const peer = peerAtEdge(edge);
    const active = Boolean(peer && kvm.activeTargetNodeId === peer.nodeId);
    const ready = Boolean(peer?.connected && peer.rttMs !== null && peer.rttMs < 50);
    return (
      <div
        className={[
          'flex min-h-[54px] flex-col items-center justify-center rounded-skin-sm border px-2.5 py-1.5 text-center transition-colors',
          active
            ? 'border-strong bg-active text-primary'
            : peer
              ? 'border-subtle bg-hover text-primary'
              : 'border-dashed border-subtle text-muted',
        ].join(' ')}
      >
        <span className="text-[10px] text-muted">{label}</span>
        {peer ? (
          <div className="mt-0.5 flex items-center gap-1.5">
            <span
              className={[
                'h-1.5 w-1.5 shrink-0 rounded-full',
                ready ? 'bg-status-added' : 'bg-status-modified',
              ].join(' ')}
            />
            <span className="max-w-[110px] truncate text-[11.5px] font-medium">
              {peer.displayName}
            </span>
          </div>
        ) : (
          <span className="mt-0.5 text-[10.5px] opacity-60">—</span>
        )}
      </div>
    );
  };

  return (
    <div className="space-y-3.5">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-skin-md border border-subtle bg-hover px-3.5 py-2.5">
        <div className="flex items-center gap-2.5">
          <SkinIcon name="peer-kvm" size={16} packId={packId} className="text-accent-alt" />
          <div>
            <div className="text-[12.5px] font-medium text-primary">
              {t('peerLink.kvmEnableLabel')}
            </div>
            <div className="text-[10.5px] text-muted">{t('peerLink.kvmGateHint')}</div>
          </div>
        </div>
        <div className="flex items-center gap-2">
          {kvm.enabled ? (
            <button
              type="button"
              onClick={() => void toggleKvmLock()}
              className={[
                'glass-pill inline-flex h-[26px] cursor-pointer items-center gap-1.5 rounded-skin-sm px-2.5 text-[11px] font-medium transition-colors',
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
              <Keycap keys={getShortcutKeycaps('workspace.kvmLockCursor')} />
            </button>
          ) : null}
          <button
            type="button"
            disabled={!kvm.supported || busy}
            onClick={() => void setKvmEnabled(!kvm.enabled, false)}
            className={[
              'glass-pill inline-flex h-[26px] cursor-pointer items-center gap-1.5 rounded-skin-sm px-3 text-[11.5px] font-medium transition-colors disabled:opacity-45',
              kvm.enabled
                ? 'border-strong bg-active text-status-added'
                : 'text-primary hover:border-strong',
            ].join(' ')}
          >
            <span
              className={[
                'h-1.5 w-1.5 rounded-full',
                kvm.enabled ? 'bg-status-added' : 'bg-muted',
              ].join(' ')}
            />
            <span>{kvm.enabled ? 'ON' : 'OFF'}</span>
          </button>
        </div>
      </div>

      {isMac && !kvm.accessibilityGranted ? (
        <div className="flex items-center justify-between gap-3 rounded-skin-md border border-strong bg-hover px-3.5 py-2.5">
          <span className="text-[11.5px] text-status-modified">
            {t('peerLink.kvmAccessMissing')}
          </span>
          <button
            type="button"
            disabled={busy}
            onClick={() => void setKvmEnabled(true, true)}
            className="glass-pill shrink-0 cursor-pointer rounded-skin-sm border-strong px-2.5 py-1 text-[11px] font-medium text-primary hover:bg-active"
          >
            {t('peerLink.kvmGrantAccessBtn')}
          </button>
        </div>
      ) : null}

      <div className="grid grid-cols-3 items-center gap-2 rounded-skin-md border border-subtle p-3">
        <div />
        {renderEdgeSlot('top', t('peerLink.kvmEdgeTop'))}
        <div />

        {renderEdgeSlot('left', t('peerLink.kvmEdgeLeft'))}
        <div className="flex min-h-[62px] flex-col items-center justify-center rounded-skin-sm border border-strong bg-active px-2.5 py-2 text-center">
          <span className="text-[10px] text-accent-alt">{t('peerLink.thisDeviceLabel')}</span>
          <span className="mt-0.5 max-w-[130px] truncate text-[12px] font-semibold text-primary">
            {snapshot.displayName}
          </span>
          <span className="font-mono text-[10px] text-muted">
            {kvm.localScreenWidth}×{kvm.localScreenHeight}
          </span>
        </div>
        {renderEdgeSlot('right', t('peerLink.kvmEdgeRight'))}

        <div />
        {renderEdgeSlot('bottom', t('peerLink.kvmEdgeBottom'))}
        <div />
      </div>

      <div className="space-y-1.5">
        {trustedPeers.length === 0 ? (
          <div className="py-4 text-center text-[11.5px] text-muted">
            {t('peerLink.trustedEmpty')}
          </div>
        ) : (
          trustedPeers.map((peer) => {
            const isOwn = peer.scope === 'own-device';
            return (
              <div
                key={peer.nodeId}
                className="flex flex-wrap items-center justify-between gap-2 rounded-skin-sm border border-subtle px-3 py-2"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <span className="truncate text-[12px] font-medium text-primary">
                      {peer.displayName}
                    </span>
                    <span className="font-mono text-[10px] text-muted">{peer.platform}</span>
                    {peer.connected && peer.rttMs !== null ? (
                      <span className="font-mono text-[10px] text-status-added">
                        {peer.rttMs}ms
                      </span>
                    ) : (
                      <span className="text-[10px] text-muted">{t('peerLink.statusOffline')}</span>
                    )}
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <select
                    aria-label={peer.displayName}
                    disabled={!isOwn}
                    value={peer.kvmEdge ?? 'none'}
                    onChange={(e) => {
                      const raw = e.target.value;
                      const nextEdge: KvmEdgeSide | null =
                        raw === 'left' || raw === 'right' || raw === 'top' || raw === 'bottom'
                          ? raw
                          : null;
                      void updateGrant({
                        nodeId: peer.nodeId,
                        scope: peer.scope,
                        kvmEdge: nextEdge,
                        kvmModifierProfile: peer.kvmModifierProfile,
                      });
                    }}
                    className="skin-input h-[26px] rounded-skin-sm px-2 text-[11px] text-primary disabled:opacity-45"
                  >
                    {EDGE_OPTIONS.map((opt) => (
                      <option key={opt} value={opt}>
                        {opt === 'none'
                          ? t('peerLink.kvmEdgeNone')
                          : opt === 'left'
                            ? t('peerLink.kvmEdgeLeft')
                            : opt === 'right'
                              ? t('peerLink.kvmEdgeRight')
                              : opt === 'top'
                                ? t('peerLink.kvmEdgeTop')
                                : t('peerLink.kvmEdgeBottom')}
                      </option>
                    ))}
                  </select>
                  <select
                    aria-label={`${peer.displayName} modifiers`}
                    disabled={!isOwn}
                    value={peer.kvmModifierProfile}
                    onChange={(e) => {
                      const mod: KvmModifierProfile =
                        e.target.value === 'native' ? 'native' : 'mac-intuition';
                      void updateGrant({
                        nodeId: peer.nodeId,
                        scope: peer.scope,
                        kvmEdge: peer.kvmEdge,
                        kvmModifierProfile: mod,
                      });
                    }}
                    className="skin-input h-[26px] rounded-skin-sm px-2 text-[11px] text-primary disabled:opacity-45"
                  >
                    <option value="mac-intuition">{t('peerLink.kvmModMacIntuition')}</option>
                    <option value="native">{t('peerLink.kvmModNative')}</option>
                  </select>
                </div>
              </div>
            );
          })
        )}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 rounded-skin-sm bg-hover px-3 py-1.5 text-[11px] text-muted">
        <span>{t('peerLink.kvmEscapeHint')}</span>
        <Keycap keys={escapeKeys} />
      </div>
    </div>
  );
}
