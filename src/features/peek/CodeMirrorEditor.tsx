import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
import { bracketMatching, foldGutter, foldKeymap, indentOnInput } from '@codemirror/language';
import { highlightSelectionMatches, search, searchKeymap } from '@codemirror/search';
import { Compartment, EditorState, StateEffect, StateField } from '@codemirror/state';
import {
  crosshairCursor,
  Decoration,
  type DecorationSet,
  drawSelection,
  EditorView,
  highlightActiveLine,
  highlightActiveLineGutter,
  keymap,
  lineNumbers,
  rectangularSelection,
} from '@codemirror/view';
import { useEffect, useRef } from 'react';
import {
  captureEditorSession,
  restoreEditorSession,
  useEditorTabSession,
} from '@/core/workbench/editorTabSession';

import { useSkinStore } from '@/skins';
import { loadLanguageExtension } from './cmLanguages';
import { buildLspAndCompletionExtensions } from './cmLspExtension';
import { buildCodemirrorTheme } from './cmTheme';
import type { LspUiStatus } from './lspClient';
import { extractPeekSelection } from './selectionHelpers';
import type { PeekSelection } from './store';

const vimSaveHandlers = new WeakMap<EditorView, () => void>();
let vimExRegistered = false;

function extractCm6View(cm: unknown): EditorView | null {
  if (typeof cm !== 'object' || cm === null || !('cm6' in cm)) return null;
  const candidate = cm.cm6;
  return candidate instanceof EditorView ? candidate : null;
}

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
  projectRoot?: string | undefined;
  relPath: string;
  content: string;
  readOnly: boolean;
  wordWrap?: boolean | undefined;
  vimMode?: boolean | undefined;
  lspEnabled?: boolean | undefined;
  targetLine: number | null;
  targetEndLine?: number | null | undefined;
  jumpNonce: number;
  onChange: (next: string) => void;
  onSave: () => void;
  onToggleWordWrap?: (() => void) | undefined;
  restoreActiveSelection?: boolean | undefined;
  onSelectionChange: (selection: PeekSelection | null) => void;
  onCursorChange?: ((info: EditorCursorInfo) => void) | undefined;
  onGoToDefinition?: ((relPath: string, line: number) => void) | undefined;
  onLspStatusChange?: ((status: LspUiStatus) => void) | undefined;
}

export function CodeMirrorEditor({
  projectRoot,
  relPath,
  content,
  readOnly,
  wordWrap = false,
  vimMode = false,
  lspEnabled = true,
  targetLine,
  targetEndLine,
  jumpNonce,
  onChange,
  onSave,
  onToggleWordWrap,
  restoreActiveSelection = true,
  onSelectionChange,
  onCursorChange,
  onGoToDefinition,
  onLspStatusChange,
}: CodeMirrorEditorProps) {
  const session = useEditorTabSession();
  const hostRef = useRef<HTMLDivElement | null>(null);
  const viewRef = useRef<EditorView | null>(null);
  const compsRef = useRef({
    theme: new Compartment(),
    lang: new Compartment(),
    readOnly: new Compartment(),
    wrap: new Compartment(),
    lineSep: new Compartment(),
    vim: new Compartment(),
    lsp: new Compartment(),
  });
  const callbacksRef = useRef({
    onChange,
    onSave,
    onToggleWordWrap,
    onSelectionChange,
    onCursorChange,
    onGoToDefinition,
    onLspStatusChange,
  });
  callbacksRef.current = {
    onChange,
    onSave,
    onToggleWordWrap,
    onSelectionChange,
    onCursorChange,
    onGoToDefinition,
    onLspStatusChange,
  };
  const applyingExternalRef = useRef(false);

  const flashTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const activeSkin = useSkinStore((s) => s.activeSkin);
  const monoFont = useSkinStore((s) => s.monoFont);

  // Mount CodeMirror once per component lifecycle and swap config cleanly via Compartments.
  // biome-ignore lint/correctness/useExhaustiveDependencies: initial state captured at mount; subsequent changes synchronize via Compartments
  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const { theme, lang, readOnly: readOnlyComp, wrap, lineSep, vim, lsp } = compsRef.current;
    const skinState = useSkinStore.getState();

    const restored = restoreEditorSession(session.snapshot, content);
    const state = EditorState.create({
      ...(restored.selection ? { selection: restored.selection } : {}),
      doc: content,
      extensions: [
        lineSep.of(content.includes('\r\n') ? EditorState.lineSeparator.of('\r\n') : []),
        vim.of([]),
        lineNumbers(),
        highlightActiveLineGutter(),
        highlightActiveLine(),
        foldGutter(),
        history(),
        ...restored.extensions,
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
        lsp.of([]),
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
    if (restored.selection && session.snapshot) view.dispatch({ effects: session.snapshot.scroll });
    viewRef.current = view;
    vimSaveHandlers.set(view, () => callbacksRef.current.onSave());
    callbacksRef.current.onCursorChange?.(readCursorInfo(view.state));

    return () => {
      if (flashTimerRef.current !== null) {
        clearTimeout(flashTimerRef.current);
        flashTimerRef.current = null;
      }
      session.snapshot = captureEditorSession(view);
      view.destroy();
      viewRef.current = null;
    };
  }, []);

  useEffect(() => {
    const view = viewRef.current;
    const host = hostRef.current;
    if (restoreActiveSelection && view && host) {
      callbacksRef.current.onSelectionChange(extractPeekSelection(view, host));
    }
  }, [restoreActiveSelection]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const current = view.state.doc.toString();
    if (current === content) return;
    applyingExternalRef.current = true;
    view.dispatch({
      effects: compsRef.current.lineSep.reconfigure(
        content.includes('\r\n') ? EditorState.lineSeparator.of('\r\n') : [],
      ),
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

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    if (!vimMode) {
      view.dispatch({ effects: compsRef.current.vim.reconfigure([]) });
      return;
    }
    let cancelled = false;
    void import('@replit/codemirror-vim').then(({ Vim, vim }) => {
      if (cancelled || !viewRef.current) return;
      if (!vimExRegistered) {
        vimExRegistered = true;
        Vim.defineEx('write', 'w', (cm) => {
          const cm6 = extractCm6View(cm);
          if (cm6) {
            vimSaveHandlers.get(cm6)?.();
          }
        });
      }
      viewRef.current.dispatch({
        effects: compsRef.current.vim.reconfigure(vim({ status: false })),
      });
    });
    return () => {
      cancelled = true;
    };
  }, [vimMode]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({
      effects: compsRef.current.lsp.reconfigure(
        buildLspAndCompletionExtensions({
          projectRoot,
          relPath,
          readOnly,
          lspEnabled,
          onGoToDefinition: (targetPath, line) =>
            callbacksRef.current.onGoToDefinition?.(targetPath, line),
          onLspStatusChange: (st) => callbacksRef.current.onLspStatusChange?.(st),
        }),
      ),
    });
  }, [projectRoot, relPath, readOnly, lspEnabled]);

  const hasContent = content.length > 0;
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const nextKey = resolveLineJumpKey(
      relPath,
      targetLine,
      jumpNonce,
      hasContent,
      session.lastJump,
    );
    if (!nextKey || targetLine === null) return;
    session.lastJump = nextKey;

    const clamped = Math.min(targetLine, view.state.doc.lines);
    const lineInfo = view.state.doc.line(clamped);
    view.dispatch({
      selection: {
        anchor: lineInfo.from,
        head:
          targetEndLine && targetEndLine >= clamped
            ? view.state.doc.line(Math.min(targetEndLine, view.state.doc.lines)).to
            : lineInfo.from,
      },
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
  }, [relPath, targetLine, targetEndLine, jumpNonce, hasContent, session]);

  return <div ref={hostRef} className="peek-cm-host" />;
}
export default CodeMirrorEditor;
