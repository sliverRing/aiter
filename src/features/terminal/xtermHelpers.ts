import type { IDisposable, Terminal } from '@xterm/xterm';

import { clipboardSaveImage, ptyWrite } from '@/core/ipc';
import { findTerminalLinksInLine, formatImagePasteRef } from '@/core/utils';
import type { PaneLaunchSpec } from './storeHelpers';

const encoder = new TextEncoder();

export function attachTerminalLinkProvider(
  term: Terminal,
  onOpenUrl: (url: string) => void,
  onRevealFile: (relPath: string, line?: number, col?: number) => void,
): IDisposable {
  return term.registerLinkProvider({
    provideLinks(bufferLineNumber, callback) {
      const line = term.buffer.active.getLine(bufferLineNumber - 1);
      if (!line) {
        callback(undefined);
        return;
      }
      const lineText = line.translateToString(true);
      const parsed = findTerminalLinksInLine(lineText);
      if (parsed.length === 0) {
        callback(undefined);
        return;
      }
      callback(
        parsed.map((item) => ({
          range: {
            start: { x: item.startCol + 1, y: bufferLineNumber },
            end: { x: item.endCol, y: bufferLineNumber },
          },
          text: item.raw,
          activate(event) {
            if (!event.metaKey && !event.ctrlKey) return;
            if (item.kind === 'url') {
              onOpenUrl(item.target);
            } else {
              onRevealFile(item.target, item.line, item.col);
            }
          },
        })),
      );
    },
  });
}

export function handleTerminalImagePaste(
  event: ClipboardEvent,
  projectRoot: string,
  getPtyId: () => string | null,
  launchSpec: PaneLaunchSpec,
  onPasted: (fileName: string) => void,
  onError: (err: unknown) => void,
): void {
  const plain = event.clipboardData?.getData('text/plain') ?? '';
  if (plain.length > 0) return;

  const ptyId = getPtyId();
  if (!ptyId) return;

  event.preventDefault();
  void clipboardSaveImage(projectRoot).then(
    (saved) => {
      if (!saved) return;
      const livePty = getPtyId();
      if (!livePty) return;
      const refText = formatImagePasteRef(
        launchSpec.imagePasteMode,
        launchSpec.fileRefTemplate,
        saved.absPath,
      );
      void ptyWrite(livePty, encoder.encode(refText));
      onPasted(saved.fileName);
    },
    (err: unknown) => onError(err),
  );
}
