import type { EditorView } from '@codemirror/view';

import type { PeekSelection } from './store';

export function extractPeekSelection(
  view: EditorView,
  container: HTMLElement | null,
): PeekSelection | null {
  const main = view.state.selection.main;
  if (main.empty) return null;

  const text = view.state.sliceDoc(main.from, main.to);
  if (!text) return null;

  const startLine = view.state.doc.lineAt(main.from).number;
  const endPos = main.to > main.from ? main.to - 1 : main.to;
  const endLine = view.state.doc.lineAt(endPos).number;

  const coords = view.coordsAtPos(main.from);
  const rect = container?.getBoundingClientRect();
  let top = 12;
  let left = 12;
  if (coords && rect) {
    const rawTop = coords.top - rect.top - 42;
    top =
      rawTop < 8 ? Math.min(Math.max(8, coords.bottom - rect.top + 8), rect.height - 44) : rawTop;
    left = Math.min(Math.max(10, coords.left - rect.left), Math.max(10, rect.width - 320));
  }

  return {
    startLine: Math.min(startLine, endLine),
    endLine: Math.max(startLine, endLine),
    text,
    top,
    left,
  };
}
