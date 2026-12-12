import { useEffect } from 'react';

import { useI18n } from '@/core/i18n';
import { onPeerFileDrag, subscribeTauriEvent } from '@/core/ipc';
import { getPeerInlineKeycaps } from '@/core/shortcuts/registry';
import { type SemanticIconId, SkinIcon } from '@/design-system/icons';
import {
  Badge,
  IconButton,
  Keycap,
  ModalShell,
  StatusDot,
  Switch,
  usePresence,
} from '@/design-system/primitives';
import { useSkinStore } from '@/skins';
import { PeerBeamPanel } from './PeerBeamPanel';
import { PeerControlsTab } from './PeerControlsTab';
import { PeerDevicesTab } from './PeerDevicesTab';
import { isPeerReachable } from './peerHealth';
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
  const panicDisconnect = usePeerLinkStore((s) => s.panicDisconnect);

  const { mounted, phase } = usePresence(modalOpen, 160);

  const hasSnapshot = Boolean(snapshot);
  useEffect(() => {
    if (!modalOpen || !hasSnapshot) return;
    const timer = setInterval(() => {
      void usePeerLinkStore.getState().refresh();
    }, 3000);
    return () => clearInterval(timer);
  }, [modalOpen, hasSnapshot]);

  const checkAccessibility = usePeerLinkStore((s) => s.checkAccessibility);
  const waiting = usePeerLinkStore((s) => s.waitingForAccessibility);
  const macAccessTabOpen =
    modalOpen &&
    (activeTab === 'devices' || activeTab === 'controls') &&
    snapshot?.platform === 'macos';
  useEffect(() => {
    if (!macAccessTabOpen) return;
    const check = () => void checkAccessibility();
    check();
    window.addEventListener('focus', check);
    const timer = waiting ? window.setInterval(check, 1500) : undefined;
    const expiry = waiting
      ? window.setTimeout(
          () => usePeerLinkStore.setState({ waitingForAccessibility: false }),
          90_000,
        )
      : undefined;
    return () => {
      window.removeEventListener('focus', check);
      window.clearInterval(timer);
      window.clearTimeout(expiry);
    };
  }, [macAccessTabOpen, waiting, checkAccessibility]);

  useEffect(() => {
    if (!modalOpen) {
      usePeerLinkStore.getState().setDropTarget(null);
      return;
    }
    return subscribeTauriEvent(onPeerFileDrag, (evt) => {
      const store = usePeerLinkStore.getState();
      if (evt.type === 'leave') {
        store.setDropTarget(null);
        return;
      }
      const el = document
        .elementFromPoint(evt.x, evt.y)
        ?.closest<HTMLElement>('[data-peer-drop-node]');
      const nodeId = el?.dataset.peerDropNode ?? null;
      if (evt.type === 'over') {
        store.setDropTarget(nodeId);
        return;
      }
      const targetId = nodeId ?? store.dropTargetNodeId;
      store.setDropTarget(null);
      if (!targetId || evt.paths.length === 0) return;
      const peer = store.snapshot?.trustedPeers.find(
        (p) => p.nodeId === targetId && p.signatureValid,
      );
      void store.sendFiles(targetId, evt.paths, peer?.displayName);
    });
  }, [modalOpen]);

  if (!mounted) return null;
  if (!snapshot) {
    return (
      <ModalShell
        open
        phase={phase}
        onClose={() => setModalOpen(false)}
        title={t('peerLink.title')}
        maxWidthClassName="max-w-[440px]"
        ariaLabel={t('peerLink.title')}
      >
        <div className="flex items-center justify-between gap-3 px-5 py-6 text-[12px] text-secondary">
          <span>{t('peerLink.loadingState')}</span>
          <button
            type="button"
            onClick={() => void usePeerLinkStore.getState().refresh()}
            className="skin-btn-secondary h-[28px] cursor-pointer px-3 text-[11.5px]"
          >
            {t('common.retry')}
          </button>
        </div>
      </ModalShell>
    );
  }

  const onlinePeers = snapshot.trustedPeers.filter(
    (p) => isPeerReachable(p) && p.signatureValid,
  ).length;
  const hasLiveSession = onlinePeers > 0 || snapshot.kvm.activeTargetNodeId !== null;
  const primaryIp = snapshot.localIps[0] ?? null;

  const navItems: Array<{
    id: PeerLinkTabId;
    label: string;
    subtitle: string;
    icon: SemanticIconId;
    badge?: number | undefined;
    dotActive?: boolean | undefined;
  }> = [
    {
      id: 'devices',
      label: t('peerLink.tabDevices'),
      subtitle: t('peerLink.tabDevicesSub'),
      icon: 'peer-kvm',
      badge: onlinePeers > 0 ? onlinePeers : undefined,
      dotActive: onlinePeers === 0 && snapshot.kvm.enabled,
    },
    {
      id: 'beam',
      label: t('peerLink.tabBeam'),
      subtitle: t('peerLink.tabBeamSub'),
      icon: 'peer-beam',
      badge: snapshot.recentBeams.length > 0 ? snapshot.recentBeams.length : undefined,
    },
    {
      id: 'controls',
      label: t('peerLink.tabControls'),
      subtitle: t('peerLink.tabControlsSub'),
      icon: 'settings',
    },
  ];

  const currentNav = navItems.find((item) => item.id === activeTab) ?? navItems[0];

  return (
    <ModalShell
      open
      hideHeader
      phase={phase}
      onClose={() => setModalOpen(false)}
      maxWidthClassName="max-w-[900px]"
      sheetClassName="h-[600px] max-h-[86vh] !flex-row"
      ariaLabel={t('peerLink.title')}
    >
      <aside className="flex min-h-0 w-[204px] shrink-0 flex-col gap-1 overflow-y-auto border-r border-subtle/50 bg-sidebar/75 p-3.5 select-none">
        <div className="mb-2 flex items-center gap-2 px-2 py-1 font-display text-[13px] font-semibold text-primary">
          <SkinIcon name="peer-link" size={16} packId={packId} className="text-accent-alt" />
          <span>{t('peerLink.title')}</span>
        </div>

        {navItems.map((item) => {
          const selected = item.id === activeTab;
          return (
            <button
              key={item.id}
              type="button"
              data-active={selected ? 'true' : 'false'}
              onClick={() => setActiveTab(item.id)}
              className={[
                'skin-list-item flex h-[34px] w-full items-center justify-between gap-2 rounded-skin-sm px-2.5 text-left text-[12px]',
                selected ? 'font-medium text-primary' : 'text-secondary',
              ].join(' ')}
            >
              <span className="flex min-w-0 items-center gap-2.5">
                <SkinIcon
                  name={item.icon}
                  size={14}
                  packId={packId}
                  className={selected ? 'text-accent-alt' : 'text-muted'}
                />
                <span className="truncate">{item.label}</span>
              </span>
              {item.badge !== undefined ? (
                <Badge mono tone={selected ? 'accent' : 'neutral'}>
                  {item.badge}
                </Badge>
              ) : item.dotActive ? (
                <StatusDot status="running" label={item.label} />
              ) : null}
            </button>
          );
        })}

        <div className="mt-auto space-y-2 rounded-skin-md border border-subtle/60 bg-surface/50 p-3">
          <div className="flex items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-1.5">
              <StatusDot
                status={snapshot.enabled ? 'running' : 'idle'}
                label={t('peerLink.enableSwitch')}
              />
              <span className="truncate text-[11px] font-medium text-secondary">
                {t('peerLink.enableSwitch')}
              </span>
            </div>
            <Switch
              checked={snapshot.enabled}
              disabled={busy}
              label={t('peerLink.enableSwitch')}
              onCheckedChange={(next) => void setEnabled(next)}
            />
          </div>

          <div className="space-y-1 border-t border-subtle/50 pt-2">
            <div
              data-tooltip={snapshot.displayName}
              className="truncate text-[11.5px] font-semibold text-primary"
            >
              {snapshot.displayName}
            </div>
            <div className="flex items-center justify-between gap-1 font-mono text-[10px] text-muted">
              {snapshot.enabled && primaryIp ? (
                <span
                  data-tooltip={snapshot.localIps.join(' · ')}
                  className="truncate text-secondary select-text"
                >
                  {primaryIp}:{snapshot.quicPort}
                </span>
              ) : (
                <span>{t('peerLink.listenerOffLabel')}</span>
              )}
              <span className="shrink-0">{snapshot.shortId}</span>
            </div>
          </div>

          {hasLiveSession ? (
            <button
              type="button"
              data-tone="danger"
              onClick={() => void panicDisconnect()}
              className="glass-pill flex h-[26px] w-full cursor-pointer items-center justify-center rounded-skin-sm text-[11px] font-medium text-status-deleted"
            >
              {t('peerLink.panicDisconnectBtn')}
            </button>
          ) : null}
        </div>
      </aside>

      <section className="flex min-w-0 flex-1 flex-col bg-drawer/88">
        <div className="flex items-center justify-between gap-3 border-b border-subtle px-5 py-3.5">
          <div className="min-w-0">
            <h2 className="truncate font-display text-[14px] font-semibold text-primary">
              {currentNav?.label}
            </h2>
            {currentNav?.subtitle ? (
              <p className="mt-0.5 truncate text-[11px] text-muted">{currentNav.subtitle}</p>
            ) : null}
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            <Keycap keys={getPeerInlineKeycaps('dismissModal')} />
            <IconButton
              variant="ghost"
              label={t('common.close')}
              onClick={() => setModalOpen(false)}
              className="h-[24px] w-[24px] px-0"
            >
              <SkinIcon name="close" size={14} packId={packId} />
            </IconButton>
          </div>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto px-6 py-5">
          <div key={activeTab} className="panel-content-enter">
            {activeTab === 'beam' ? (
              <PeerBeamPanel snapshot={snapshot} />
            ) : activeTab === 'controls' ? (
              <PeerControlsTab snapshot={snapshot} />
            ) : (
              <PeerDevicesTab snapshot={snapshot} />
            )}
          </div>
        </div>
      </section>
    </ModalShell>
  );
}
