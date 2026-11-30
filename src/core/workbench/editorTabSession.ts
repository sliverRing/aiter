import { historyField } from '@codemirror/commands';
import type { EditorSelection, Extension, Text } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';

import { defineTabResource } from './tabRuntime';

interface EditorSnapshot {
  doc: Text;
  selection: EditorSelection;
  history: unknown;
  scroll: ReturnType<EditorView['scrollSnapshot']>;
}

export const useEditorTabSession = defineTabResource(() => ({
  snapshot: null as EditorSnapshot | null,
  lastJump: null as string | null,
}));

export function restoreEditorSession(
  snapshot: EditorSnapshot | null,
  content: string,
): {
  selection?: EditorSelection;
  extensions: Extension[];
} {
  if (!snapshot || snapshot.doc.toString() !== content) return { extensions: [] };
  return { selection: snapshot.selection, extensions: [historyField.init(() => snapshot.history)] };
}

export function captureEditorSession(view: EditorView): EditorSnapshot {
  return {
    doc: view.state.doc,
    selection: view.state.selection,
    history: view.state.field(historyField),
    scroll: view.scrollSnapshot(),
  };
}
