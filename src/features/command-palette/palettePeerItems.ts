import type { TranslateFn } from '@/core/i18n';
import { getShortcutKeycaps } from '@/core/shortcuts/registry';
import type { SemanticIconId } from '@/design-system/icons';
import { usePeerLinkStore } from '@/features/peer-link';
import { executeAction } from '@/features/shell';

export interface PalettePeerEntry {
  id: string;
  category: string;
  label: string;
  search: string;
  icon: SemanticIconId;
  keycaps?: string[] | undefined;
  run: () => void;
}

export function buildPeerLinkPaletteItems(
  t: TranslateFn,
  wrap: (fn: () => void) => () => void,
): PalettePeerEntry[] {
  return [
    {
      id: 'peer-link-open',
      category: t('palette.catWorkspace'),
      label: t('palette.cmdPeerLink'),
      search: 'peer link lan mesh multi device kvm mouse keyboard share windows mac',
      icon: 'peer-link',
      keycaps: getShortcutKeycaps('workspace.peerLink'),
      run: wrap(() => {
        usePeerLinkStore.getState().setModalOpen(true);
      }),
    },
    {
      id: 'peer-beam-clipboard',
      category: t('palette.catWorkspace'),
      label: t('palette.cmdPeerBeamClipboard'),
      search: 'peer beam drop clipboard screenshot image send',
      icon: 'peer-beam',
      keycaps: getShortcutKeycaps('workspace.peerBeam'),
      run: wrap(() => {
        void usePeerLinkStore.getState().quickBeamClipboard();
      }),
    },
    {
      id: 'peer-kvm-lock',
      category: t('palette.catWorkspace'),
      label: t('palette.cmdKvmToggleLock'),
      search: 'kvm lock unlock cursor screen edge mouse',
      icon: 'peer-kvm',
      keycaps: getShortcutKeycaps('workspace.kvmLockCursor'),
      run: wrap(() => {
        void executeAction('workspace.kvmLockCursor');
      }),
    },
  ];
}
