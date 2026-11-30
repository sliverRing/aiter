import { translate } from '@/core/i18n';
import {
  onLoginStartupChanged,
  onPeerBeamReceived,
  onPeerLatency,
  onPeerLinkUpdated,
  onPeerPaired,
} from '@/core/ipc';
import { useLoginStartupStore } from '@/core/platform/loginStartup';
import { showToast } from '@/core/toast';
import { usePeerLinkStore } from './store';

export function listenPeerLinkEvents() {
  return [
    onPeerLinkUpdated((snap) => usePeerLinkStore.getState().applySnapshot(snap)),
    onLoginStartupChanged((status) => {
      useLoginStartupStore.getState().apply(status);
      usePeerLinkStore.getState().dismissStartupOffer();
    }),
    onPeerLatency((update) => usePeerLinkStore.getState().applyLatency(update)),
    onPeerPaired((scope) => void usePeerLinkStore.getState().onPaired(scope)),
    onPeerBeamReceived((item) => {
      showToast(
        translate()('peerLink.beamReceivedToast', { name: item.fromName, title: item.title }),
        'info',
      );
    }),
  ];
}
