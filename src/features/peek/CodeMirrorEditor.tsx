import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
import { bracketMatching, foldGutter, foldKeymap, indentOnInput } from '@codemirror/language';
import { highlightSelectionMatches, search, searchKeymap } from '@codemirror/search';
import { Compartment, EditorState, StateEffect, StateField } from '@codemirror/state';
import {
  Decoration,
  type DecorationSet,
  EditorView,
  crosshairCursor,
  drawSelection,
  highlightActiveLine,
  highlightActiveLineGutter,
  keymap,
  lineNumbers,
  rectangularSelection,
} from '@codemirror/view';
import { useEffect, useRef } from 'react';

import { useSkinStore } from '@/skins';
import { loadLanguageExtension } from './cmLanguages';
import { buildCodemirrorTheme } from './cmTheme';
import { extractPeekSelection } from './selectionHelpers';
import type { PeekSelection } from './store';

const setFlashLineEffect = StateEffect.define<number | null>();

const flashLineField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(value, tr) {
    let next = value.map(tr.changes);
    for (const eff of tr.effects) {
      if (eff.is(setFlashLineEffect)) {
        if (eff.value === null || eff.value < 1 || eff.value > tr.state.doc.lines) {
          next = Decoration.none;
        } else {
          const line = tr.state.doc.line(eff.value);
          next = Decoration.set([
            Decoration.line({ attributes: { class: 'cm-aiter-flash-line' } }).range(line.from),
          ]);
        }
      }
    }
    return next;
  },
  provide: (f) => EditorView.decorations.from(f),
});

export function resolveLineJumpKey(
  relPath: string,
  targetLine: number | null,
  jumpNonce: number,
  hasContent: boolean,
  lastJumpedKey: string | null,
): string | null {
  if (targetLine === null || targetLine < 1 || jumpNonce < 0) return null;
  if (!hasContent && targetLine > 1) return null;
  const nextKey = `${relPath}:${targetLine}:${jumpNonce}`;
  return nextKey === lastJumpedKey ? null : nextKey;
}

export interface EditorCursorInfo {
  line: number;
  col: number;
  selectionChars: number;
  totalLines: number;
}

function readCursorInfo(state: EditorState): EditorCursorInfo {
  const sel = state.selection.main;
  const line = state.doc.lineAt(sel.head);
  return {
    line: line.number,
    col: sel.head - line.from + 1,
    selectionChars: Math.abs(sel.to - sel.from),
    totalLines: state.doc.lines,
  };
}

export interface CodeMirrorEditorProps {
  relPath: string;
  content: string;
  readOnly: boolean;
  wordWrap?: boolean | undefined;
  targetLine: number | null;
  jumpNonce: number;
  onChange: (next: string) => void;
  onSave: () => void;
  onToggleWordWrap?: (() => void) | undefined;
  onSelectionChange: (selection: PeekSelection | null) => void;
  onCursorChange?: ((info: EditorCursorInfo) => void) | undefined;
}

export function CodeMirrorEditor({
  relPath,
  content,
  readOnly,
  wordWrap = false,
  targetLine,
  jumpNonce,
  onChange,
  onSave,
  onToggleWordWrap,
  onSelectionChange,
  onCursorChange,
}: CodeMirrorEditorProps) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const viewRef = useRef<EditorView | null>(null);
  const compsRef = useRef({
    theme: new Compartment(),
    lang: new Compartment(),
    readOnly: new Compartment(),
    wrap: new Compartment(),
  });
  const callbacksRef = useRef({
    onChange,
    onSave,
    onToggleWordWrap,
    onSelectionChange,
    onCursorChange,
  });
  callbacksRef.current = { onChange, onSave, onToggleWordWrap, onSelectionChange, onCursorChange };
  const applyingExternalRef = useRef(false);
  const lastJumpedKeyRef = useRef<string | null>(null);
  const flashTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const activeSkin = useSkinStore((s) => s.activeSkin);
  const monoFont = useSkinStore((s) => s.monoFont);

  // Mount CodeMirror once per component lifecycle and swap config cleanly via Compartments.
  // biome-ignore lint/correctness/useExhaustiveDependencies: initial state captured at mount; subsequent changes synchronize via Compartments
  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const { theme, lang, readOnly: readOnlyComp, wrap } = compsRef.current;
    const skinState = useSkinStore.getState();

    const state = EditorState.create({
      doc: content,
      extensions: [
        lineNumbers(),
        highlightActiveLineGutter(),
        highlightActiveLine(),
        foldGutter(),
        history(),
        drawSelection(),
        rectangularSelection(),
        crosshairCursor(),
        EditorState.allowMultipleSelections.of(true),
        indentOnInput(),
        bracketMatching(),
        search({ top: true }),
        highlightSelectionMatches(),
        flashLineField,
        keymap.of([
          {
            key: 'Mod-s',
            run: () => {
              callbacksRef.current.onSave();
              return true;
            },
          },
          {
            key: 'Alt-z',
            run: () => {
              callbacksRef.current.onToggleWordWrap?.();
              return true;
            },
          },
          indentWithTab,
          ...defaultKeymap,
          ...historyKeymap,
          ...foldKeymap,
          ...searchKeymap,
        ]),
        theme.of(buildCodemirrorTheme(skinState.activeSkin, skinState.monoFont)),
        lang.of([]),
        readOnlyComp.of(EditorState.readOnly.of(readOnly)),
        wrap.of(wordWrap ? EditorView.lineWrapping : []),
        EditorView.updateListener.of((update) => {
          if (update.docChanged && !applyingExternalRef.current) {
            callbacksRef.current.onChange(update.state.doc.toString());
          }
          if (update.selectionSet || update.docChanged) {
            callbacksRef.current.onSelectionChange(extractPeekSelection(update.view, host));
            callbacksRef.current.onCursorChange?.(readCursorInfo(update.state));
          }
        }),
      ],
    });

    const view = new EditorView({ state, parent: host });
    viewRef.current = view;
    callbacksRef.current.onCursorChange?.(readCursorInfo(view.state));

    return () => {
      if (flashTimerRef.current !== null) {
        clearTimeout(flashTimerRef.current);
        flashTimerRef.current = null;
      }
      view.destroy();
      viewRef.current = null;
    };
  }, []);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const current = view.state.doc.toString();
    if (current === content) return;
    applyingExternalRef.current = true;
    view.dispatch({
      changes: { from: 0, to: current.length, insert: content },
    });
    applyingExternalRef.current = false;
  }, [content]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({
      effects: compsRef.current.theme.reconfigure(buildCodemirrorTheme(activeSkin, monoFont)),
    });
  }, [activeSkin, monoFont]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({
      effects: compsRef.current.readOnly.reconfigure(EditorState.readOnly.of(readOnly)),
    });
  }, [readOnly]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({
      effects: compsRef.current.wrap.reconfigure(wordWrap ? EditorView.lineWrapping : []),
    });
  }, [wordWrap]);

  useEffect(() => {
    let cancelled = false;
    void loadLanguageExtension(relPath).then((ext) => {
      if (cancelled || !viewRef.current) return;
      viewRef.current.dispatch({
        effects: compsRef.current.lang.reconfigure(ext),
      });
    });
    return () => {
      cancelled = true;
    };
  }, [relPath]);

  const hasContent = content.length > 0;
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const nextKey = resolveLineJumpKey(
      relPath,
      targetLine,
      jumpNonce,
      hasContent,
      lastJumpedKeyRef.current,
    );
    if (!nextKey || targetLine === null) return;
    lastJumpedKeyRef.current = nextKey;

    const clamped = Math.min(targetLine, view.state.doc.lines);
    const lineInfo = view.state.doc.line(clamped);
    view.dispatch({
      selection: { anchor: lineInfo.from },
      effects: [
        EditorView.scrollIntoView(lineInfo.from, { y: 'center' }),
        setFlashLineEffect.of(clamped),
      ],
    });
    if (flashTimerRef.current !== null) {
      clearTimeout(flashTimerRef.current);
    }
    flashTimerRef.current = setTimeout(() => {
      flashTimerRef.current = null;
      if (viewRef.current === view) {
        view.dispatch({ effects: setFlashLineEffect.of(null) });
      }
    }, 1600);
  }, [relPath, targetLine, jumpNonce, hasContent]);

  return <div ref={hostRef} className="peek-cm-host" />;
}
export default CodeMirrorEditor;
