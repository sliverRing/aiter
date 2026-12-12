import type { PeekOpenFileEvent } from '@/core/contracts/generated';
import { windowConfirmPeekTransfer, windowTakePeekPayload } from '@/core/ipc';
import { isSameFsPath } from '@/core/utils';
import { usePeekStore } from './store';

function receivedAllTabs(evt: PeekOpenFileEvent): boolean {
  const result = usePeekStore.getState().buildHotExitState();
  const sameRoot = (root: string | null, expected: string | null) => {
    const a = root ?? evt.projectRoot;
    const b = expected ?? evt.projectRoot;
    return a === b || isSameFsPath(a, b);
  };
  const incoming = evt.state;
  if (!incoming)
    return result.tabs.some(
      (tab) => tab.relPath === evt.relPath && sameRoot(tab.projectRoot, null),
    );
  if (incoming.tabs.length + incoming.dbTabs.length === 0) return false;
  return (
    incoming.tabs.every((src) =>
      result.tabs.some(
        (tab) =>
          tab.relPath === src.relPath &&
          sameRoot(tab.projectRoot, src.projectRoot) &&
          (!src.isDirty ||
            (tab.draftContent === src.draftContent && tab.savedContent === src.savedContent)),
      ),
    ) &&
    incoming.dbTabs.every((src) =>
      result.dbTabs.some(
        (tab) =>
          tab.kind === src.kind &&
          tab.connectionId === src.connectionId &&
          tab.schemaName === src.schemaName &&
          tab.tableName === src.tableName &&
          tab.draftSql === src.draftSql,
      ),
    )
  );
}

// The event is only a wake-up. Startup and reuse both claim one pending payload
// from the receiving window's own registry entry.
export async function receivePeekTransfer(): Promise<void> {
  const evt = await windowTakePeekPayload();
  if (!evt) return;
  let accepted = false;
  try {
    if (evt.state) {
      if ((evt.state.dbTabs?.length ?? 0) > 0) {
        const { useDatabaseStore } = await import('@/features/database');
        await useDatabaseStore.getState().initForProject(evt.projectRoot || null);
      }
      await usePeekStore.getState().hydrateFromHotExitState(evt.projectRoot, evt.state, {
        open: true,
        forcePresentation: 'expanded',
        mergeWithOpenTabs: true,
        selectIncoming: true,
      });
    } else {
      await usePeekStore.getState().openFile(evt.relPath, {
        projectRoot: evt.projectRoot,
        mode: evt.mode,
        line: evt.line,
        force: true,
      });
    }
    accepted = receivedAllTabs(evt);
  } finally {
    await windowConfirmPeekTransfer(evt.transferId, accepted);
  }
}
