import { defaultKeymap } from '@codemirror/commands';
import { bracketMatching } from '@codemirror/language';
import { highlightSelectionMatches, search, searchKeymap } from '@codemirror/search';
import { Compartment, EditorState } from '@codemirror/state';
import {
  drawSelection,
  EditorView,
  highlightActiveLine,
  highlightActiveLineGutter,
  keymap,
  lineNumbers,
} from '@codemirror/view';
import { useEffect, useRef } from 'react';

import { buildCodemirrorTheme, sqlLanguage } from '@/features/peek';
import { useSkinStore } from '@/skins';

export interface DbSqlCodeBlockProps {
  code: string;
  fillHeight?: boolean | undefined;
  className?: string | undefined;
}

const readOnlyLayoutTheme = EditorView.theme({
  '&': {
    height: '100%',
    fontSize: '12px',
  },
  '.cm-scroller': {
    overflow: 'auto',
    lineHeight: '1.62',
  },
  '.cm-content': {
    paddingTop: '10px',
    paddingBottom: '16px',
    paddingRight: '14px',
  },
  '.cm-gutters': {
    paddingLeft: '4px',
  },
  '.cm-lineNumbers .cm-gutterElement': {
    minWidth: '34px',
    padding: '0 10px 0 6px',
    fontVariantNumeric: 'tabular-nums',
  },
  '.cm-cursorLayer': {
    display: 'none !important',
  },
});

const autoHeightLayoutTheme = EditorView.theme({
  '&': {
    maxHeight: 'inherit',
    fontSize: '11.5px',
  },
  '.cm-scroller': {
    overflow: 'auto',
    maxHeight: 'inherit',
    lineHeight: '1.55',
  },
  '.cm-content': {
    paddingTop: '6px',
    paddingBottom: '8px',
    paddingRight: '12px',
  },
  '.cm-lineNumbers .cm-gutterElement': {
    minWidth: '28px',
    padding: '0 8px 0 6px',
    fontVariantNumeric: 'tabular-nums',
  },
  '.cm-cursorLayer': {
    display: 'none !important',
  },
});

export function DbSqlCodeBlock({ code, fillHeight = true, className }: DbSqlCodeBlockProps) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const viewRef = useRef<EditorView | null>(null);
  const themeCompRef = useRef(new Compartment());

  const activeSkin = useSkinStore((s) => s.activeSkin);
  const monoFont = useSkinStore((s) => s.monoFont);

  const initRef = useRef({ code, activeSkin, monoFont });
  initRef.current = { code, activeSkin, monoFont };

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const { code: initialCode, activeSkin: skin, monoFont: font } = initRef.current;

    const view = new EditorView({
      parent: host,
      state: EditorState.create({
        doc: initialCode,
        extensions: [
          EditorState.readOnly.of(true),
          EditorView.lineWrapping,
          lineNumbers(),
          drawSelection(),
          highlightActiveLine(),
          highlightActiveLineGutter(),
          bracketMatching(),
          highlightSelectionMatches(),
          search({ top: true }),
          sqlLanguage,
          fillHeight ? readOnlyLayoutTheme : autoHeightLayoutTheme,
          themeCompRef.current.of(buildCodemirrorTheme(skin, font)),
          keymap.of([...searchKeymap, ...defaultKeymap]),
        ],
      }),
    });
    viewRef.current = view;
    return () => {
      view.destroy();
      viewRef.current = null;
    };
  }, [fillHeight]);

  useEffect(() => {
    viewRef.current?.dispatch({
      effects: themeCompRef.current.reconfigure(buildCodemirrorTheme(activeSkin, monoFont)),
    });
  }, [activeSkin, monoFont]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const cur = view.state.doc.toString();
    if (cur === code) return;
    view.dispatch({ changes: { from: 0, to: cur.length, insert: code } });
  }, [code]);

  return <div ref={hostRef} data-sql-code-block="true" className={className} />;
}
