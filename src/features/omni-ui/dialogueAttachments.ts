import type { OmniDialogueAttachment } from '@/core/contracts/generated';
import { formatAppError, translate } from '@/core/i18n';
import { clipboardDialogueAttachments, normalizeIpcError, pickLocalUploadFiles } from '@/core/ipc';
import { showToast } from '@/core/toast';
import { isAbsoluteFsPath, toRelativeFsPath } from '@/core/utils';
import { useOmniStore } from './store';

export function addDialogueFiles(
  requestId: string,
  root: string,
  paths: readonly string[],
  temporary = false,
) {
  const store = useOmniStore.getState();
  const prompt = store.pendingDialogues.find((q) => q.requestId === requestId);
  if (
    !prompt ||
    prompt.submitting ||
    prompt.isL2Gate ||
    (!prompt.allowFreeText && prompt.kind !== 'text_input')
  )
    return;
  const attachments = [...(prompt.draft?.attachments ?? [])];
  for (const absolute of paths) {
    if (!isAbsoluteFsPath(absolute)) continue;
    const rel = !temporary && root ? toRelativeFsPath(absolute, root) : null;
    if (rel?.split('/').includes('..')) continue;
    const path = rel || absolute;
    const scope = temporary ? 'temporary' : rel ? 'project' : 'local';
    if (!attachments.some((file) => file.scope === scope && file.path === path)) {
      attachments.push({ scope, path, startLine: null, endLine: null });
    }
  }
  store.editDialogue(requestId, { attachments });
}

export async function attachDialogueFiles(requestId: string, root: string, paste: boolean) {
  const store = useOmniStore.getState();
  const prompt = store.pendingDialogues.find((q) => q.requestId === requestId);
  if (!prompt || prompt.submitting || prompt.draft?.attaching) return;
  store.editDialogue(requestId, { attaching: true });
  try {
    if (paste) {
      const refs = await clipboardDialogueAttachments(root);
      if (refs.length === 0) {
        showToast(translate()('omni.noClipboardFiles'), 'info');
        return;
      }
      addDialogueFiles(
        requestId,
        root,
        refs.map((file) => file.path),
        refs[0]?.scope === 'temporary',
      );
    } else {
      addDialogueFiles(requestId, root, await pickLocalUploadFiles(translate()('omni.attach')));
    }
  } catch (err) {
    showToast(formatAppError(normalizeIpcError(err), translate()), 'error');
  } finally {
    store.editDialogue(requestId, { attaching: false });
  }
}

/** A drop on any prompt must never fall through to PTY input or SFTP upload. */
export function routeDialogueDrop(paths: string[], position?: { x: number; y: number }): boolean {
  if (!position) return false;
  const scale = window.devicePixelRatio || 1;
  const card = document
    .elementFromPoint(position.x / scale, position.y / scale)
    ?.closest<HTMLElement>('[data-omni-dialogue]');
  if (!card) return false;
  const { omniDialogue, attachmentRoot } = card.dataset;
  if (omniDialogue && attachmentRoot !== undefined)
    addDialogueFiles(omniDialogue, attachmentRoot, paths);
  return true;
}

export function updateRange(
  file: OmniDialogueAttachment,
  start: number | null,
  end: number | null,
): OmniDialogueAttachment {
  if (!start || start < 1 || !Number.isInteger(start) || start > 4294967295)
    return { ...file, startLine: null, endLine: null };
  return {
    ...file,
    startLine: start,
    endLine: end && end >= start && Number.isInteger(end) && end <= 4294967295 ? end : null,
  };
}
