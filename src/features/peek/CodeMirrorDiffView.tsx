import { MergeView, unifiedMergeView } from '@codemirror/merge';
import { EditorState, type Extension } from '@codemirror/state';
import { EditorView, lineNumbers } from '@codemirror/view';
import { useEffect, useRef, useState } from 'react';

import { useSkinStore } from '@/skins';
import { loadLanguageExtension } from './cmLanguages';
import { buildCodemirrorTheme } from './cmTheme';
import { extractPeekSelection } from './selectionHelpers';
import type { PeekDiffLayout, PeekSelection } from './store';

export interface CodeMirrorDiffViewProps {
  relPath: string;
  originalContent: string;
  modifiedContent: string;
  diffLayout: PeekDiffLayout;
  focusLine?: number | null | undefined;
  focusNonce?: number | undefined;
  onSelectionChange: (selection: PeekSelection | null) => void;
}

export function CodeMirrorDiffView({
  relPath,
  originalContent,
  modifiedContent,
  diffLayout,
  focusLine = null,
  focusNonce = 0,
  onSelectionChange,
}: CodeMirrorDiffViewProps) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const targetViewRef = useRef<EditorView | null>(null);
  const onSelRef = useRef(onSelectionChange);
  onSelRef.current = onSelectionChange;
  const [langExt, setLangExt] = useState<Extension>([]);
  const activeSkin = useSkinStore((s) => s.activeSkin);
  const monoFont = useSkinStore((s) => s.monoFont);

  useEffect(() => {
    let cancelled = false;
    setLangExt([]);
    void loadLanguageExtension(relPath).then((ext) => {
      if (!cancelled) setLangExt(ext);
    });
    return () => {
      cancelled = true;
    };
  }, [relPath]);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    host.innerHTML = '';

    const shared = [
      lineNumbers(),
      EditorState.readOnly.of(true),
      EditorView.editable.of(false),
      buildCodemirrorTheme(activeSkin, monoFont),
      langExt,
    ];
    const selectionListener = EditorView.updateListener.of((update) => {
      if (update.selectionSet) {
        onSelRef.current(extractPeekSelection(update.view, host));
      }
    });

    if (diffLayout === 'split') {
      const merge = new MergeView({
        a: { doc: originalContent, extensions: shared },
        b: { doc: modifiedContent, extensions: [...shared, selectionListener] },
        parent: host,
        highlightChanges: true,
        gutter: true,
      });
      targetViewRef.current = merge.b;
      return () => {
        targetViewRef.current = null;
        merge.destroy();
      };
    }

    const view = new EditorView({
      state: EditorState.create({
        doc: modifiedContent,
        extensions: [
          ...shared,
          unifiedMergeView({
            original: originalContent,
            highlightChanges: true,
            gutter: true,
            mergeControls: false,
          }),
          selectionListener,
        ],
      }),
      parent: host,
    });
    targetViewRef.current = view;
    return () => {
      targetViewRef.current = null;
      view.destroy();
    };
  }, [originalContent, modifiedContent, diffLayout, activeSkin, monoFont, langExt]);

  useEffect(() => {
    const view = targetViewRef.current;
    if (!view || !focusLine || focusLine < 1 || focusNonce <= 0) return;
    const clamped = Math.min(focusLine, view.state.doc.lines);
    const pos = view.state.doc.line(clamped).from;
    view.dispatch({ effects: EditorView.scrollIntoView(pos, { y: 'center' }) });
  }, [focusLine, focusNonce]);

  return <div ref={hostRef} className="peek-cm-host" />;
}

export default CodeMirrorDiffView;
