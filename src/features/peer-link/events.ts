import { translate } from '@/core/i18n';
import {
  onLoginStartupChanged,
  onPeerBeamProgress,
  onPeerBeamReceived,
  onPeerLatency,
  onPeerLinkUpdated,
  onPeerPaired,
  type UnlistenFn,
} from '@/core/ipc';
import { useLoginStartupStore } from '@/core/platform/loginStartup';
import { showToast } from '@/core/toast';
import { usePeerLinkStore } from './store';

/** Every window receives beam events; only the focused one should announce them. */
export function shouldAnnounceInThisWindow(): boolean {
  return typeof document !== 'undefined' && document.hasFocus();
}

export function listenPeerLinkEvents(): Promise<UnlistenFn>[] {
  const listeners = [
    onPeerLinkUpdated((snap) => usePeerLinkStore.getState().applySnapshot(snap)),
    onLoginStartupChanged((status) => {
      useLoginStartupStore.getState().apply(status);
      usePeerLinkStore.getState().dismissStartupOffer();
    }),
    onPeerLatency((update) => usePeerLinkStore.getState().applyLatency(update)),
    onPeerPaired((scope) => void usePeerLinkStore.getState().onPaired(scope)),
    onPeerBeamProgress((progress) => usePeerLinkStore.getState().applyBeamProgress(progress)),
    onPeerBeamReceived((item) => {
      if (!shouldAnnounceInThisWindow()) return;
      showToast(
        translate()('peerLink.beamReceivedToast', { name: item.fromName, title: item.title }),
        'info',
      );
    }),
  ];
  // Re-sync once every listener is attached so nothing emitted during startup is missed.
  void Promise.all(listeners).then(
    () => usePeerLinkStore.getState().refresh(),
    () => {},
  );
  return listeners;
}
