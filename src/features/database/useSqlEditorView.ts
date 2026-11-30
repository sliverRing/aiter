import {
  captureEditorSession,
  restoreEditorSession,
  useEditorTabSession,
} from '@/core/workbench/editorTabSession';
import { type CompletionContext, autocompletion } from '@codemirror/autocomplete';
import { defaultKeymap, history, historyKeymap } from '@codemirror/commands';
import { bracketMatching } from '@codemirror/language';
import { highlightSelectionMatches, search, searchKeymap } from '@codemirror/search';
import { Compartment, EditorState } from '@codemirror/state';
import {
  EditorView,
  drawSelection,
  highlightActiveLine,
  highlightActiveLineGutter,
  keymap,
  lineNumbers,
} from '@codemirror/view';
import { useEffect, useMemo, useRef } from 'react';

import type { DbSchemaTree } from '@/core/contracts/generated';
import { buildCodemirrorTheme, sqlLanguage } from '@/features/peek';
import { useSkinStore } from '@/skins';

const sqlEditorLayoutTheme = EditorView.theme({
  '&': {
    height: '100%',
  },
  '.cm-scroller': {
    overflow: 'auto',
  },
  '.cm-lineNumbers .cm-gutterElement': {
    minWidth: '32px',
    padding: '0 8px 0 6px',
    fontVariantNumeric: 'tabular-nums',
  },
});

export interface UseSqlEditorViewOptions {
  enabled: boolean;
  value: string;
  schemaTree: DbSchemaTree | undefined;
  onChange: (nextSql: string) => void;
  onRunSelection: () => void;
}

export function resolveStatementAtCursor(view: EditorView | null, fallbackSql: string): string {
  if (!view) return fallbackSql;
  const sel = view.state.selection.main;
  if (!sel.empty) {
    return view.state.sliceDoc(sel.from, sel.to);
  }
  const docText = view.state.doc.toString();
  const before = docText.slice(0, sel.head);
  const after = docText.slice(sel.head);
  const start = before.lastIndexOf(';') + 1;
  const endOffset = after.indexOf(';');
  const end = endOffset === -1 ? docText.length : sel.head + endOffset;
  return docText.slice(start, end).trim() || docText;
}

export function useSqlEditorView({
  enabled,
  value,
  schemaTree,
  onChange,
  onRunSelection,
}: UseSqlEditorViewOptions) {
  const session = useEditorTabSession();
  const hostRef = useRef<HTMLDivElement | null>(null);
  const viewRef = useRef<EditorView | null>(null);
  const themeCompRef = useRef(new Compartment());
  const applyingExternalRef = useRef(false);

  const activeSkin = useSkinStore((s) => s.activeSkin);
  const monoFont = useSkinStore((s) => s.monoFont);

  const callbacksRef = useRef({ onChange, onRunSelection });
  callbacksRef.current = { onChange, onRunSelection };
  const initialDocRef = useRef(value);
  initialDocRef.current = value;
  const skinRef = useRef({ activeSkin, monoFont });
  skinRef.current = { activeSkin, monoFont };

  const completionOptions = useMemo(() => {
    const opts: { label: string; type: string; detail?: string }[] = [];
    for (const sc of schemaTree?.schemas ?? []) {
      for (const tbl of [...sc.tables, ...sc.views]) {
        opts.push({ label: tbl.name, type: 'class', detail: `${sc.schemaName} (${tbl.kind})` });
        for (const col of tbl.columns) {
          opts.push({
            label: col.name,
            type: 'property',
            detail: `${tbl.name}.${col.dataType}`,
          });
        }
      }
    }
    return opts;
  }, [schemaTree]);

  const completionRef = useRef(completionOptions);
  completionRef.current = completionOptions;

  useEffect(() => {
    if (!enabled) return;
    const host = hostRef.current;
    if (!host) return;

    const schemaComplete = (ctx: CompletionContext) => {
      const word = ctx.matchBefore(/[\w.]+/);
      if (!word || (word.from === word.to && !ctx.explicit)) return null;
      return { from: word.from, options: completionRef.current };
    };

    const restored = restoreEditorSession(session.snapshot, initialDocRef.current);
    const view = new EditorView({
      parent: host,
      state: EditorState.create({
        doc: initialDocRef.current,
        ...(restored.selection ? { selection: restored.selection } : {}),
        extensions: [
          lineNumbers(),
          drawSelection(),
          highlightActiveLine(),
          highlightActiveLineGutter(),
          bracketMatching(),
          highlightSelectionMatches(),
          search({ top: true }),
          history(),
          ...restored.extensions,
          sqlLanguage,
          sqlEditorLayoutTheme,
          autocompletion({ override: [schemaComplete] }),
          themeCompRef.current.of(
            buildCodemirrorTheme(skinRef.current.activeSkin, skinRef.current.monoFont),
          ),
          keymap.of([
            {
              key: 'Mod-Enter',
              run: () => {
                callbacksRef.current.onRunSelection();
                return true;
              },
            },
            ...searchKeymap,
            ...defaultKeymap,
            ...historyKeymap,
          ]),
          EditorView.updateListener.of((upd) => {
            if (upd.docChanged && !applyingExternalRef.current) {
              callbacksRef.current.onChange(upd.state.doc.toString());
            }
          }),
        ],
      }),
    });
    if (restored.selection && session.snapshot) view.dispatch({ effects: session.snapshot.scroll });
    viewRef.current = view;
    return () => {
      session.snapshot = captureEditorSession(view);
      view.destroy();
      viewRef.current = null;
    };
  }, [enabled, session]);

  useEffect(() => {
    viewRef.current?.dispatch({
      effects: themeCompRef.current.reconfigure(buildCodemirrorTheme(activeSkin, monoFont)),
    });
  }, [activeSkin, monoFont]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const cur = view.state.doc.toString();
    if (cur === value) return;
    applyingExternalRef.current = true;
    view.dispatch({ changes: { from: 0, to: cur.length, insert: value } });
    applyingExternalRef.current = false;
  }, [value]);

  return { hostRef, viewRef };
}
