import { HighlightStyle, syntaxHighlighting } from '@codemirror/language';
import type { Extension } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { tags } from '@lezer/highlight';

import type { SkinDefinition } from '@/core/contracts/generated';

export function buildCodemirrorTheme(skin: SkinDefinition, monoFont: string | null): Extension {
  const ed = skin.editor;
  const resolvedFont = monoFont?.trim() || skin.typography.monoFontFallback;

  const uiTheme = EditorView.theme(
    {
      '&': {
        backgroundColor: 'transparent',
        color: 'var(--text-primary)',
        fontSize: '12.5px',
      },
      '.cm-scroller': {
        fontFamily: resolvedFont,
        lineHeight: '1.55',
      },
      '.cm-content': {
        caretColor: 'var(--accent-alt)',
        paddingTop: '8px',
        paddingBottom: '28px',
      },
      '.cm-cursor, .cm-dropCursor': {
        borderLeftColor: 'var(--accent-alt)',
        borderLeftWidth: '2px',
      },
      '&.cm-focused .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection': {
        backgroundColor: 'var(--bg-active)',
      },
      '.cm-activeLine': {
        backgroundColor: ed.lineHighlight,
      },
      '.cm-gutters': {
        backgroundColor: 'transparent',
        color: 'var(--text-muted)',
        borderRight: '1px solid var(--border-subtle)',
        userSelect: 'none',
      },
      '.cm-activeLineGutter': {
        backgroundColor: ed.lineHighlight,
        color: 'var(--text-primary)',
      },
      '.cm-foldGutter .cm-gutterElement': {
        padding: '0 3px',
        color: 'var(--text-muted)',
        cursor: 'pointer',
      },
      '.cm-foldPlaceholder': {
        backgroundColor: 'var(--bg-hover)',
        color: 'var(--text-muted)',
        border: '1px solid var(--border-subtle)',
        borderRadius: '4px',
        padding: '0 4px',
        margin: '0 2px',
      },
      '.cm-changedLine': {
        backgroundColor: ed.diffAddedBg,
      },
      '.cm-deletedChunk': {
        backgroundColor: ed.diffRemovedBg,
      },
      '.cm-insertedLine': {
        backgroundColor: ed.diffAddedBg,
      },
      '.cm-tooltip': {
        backgroundColor: 'var(--bg-surface)',
        color: 'var(--text-primary)',
        border: '1px solid var(--border-subtle)',
        borderRadius: 'var(--radius-sm)',
        boxShadow: 'var(--shadow-md)',
      },
      '.cm-tooltip-autocomplete > ul': {
        fontFamily: resolvedFont,
        fontSize: '11.5px',
      },
      '.cm-tooltip-autocomplete > ul > li[aria-selected]': {
        backgroundColor: 'var(--bg-active)',
        color: 'var(--text-primary)',
      },
      '.cm-aiter-hover-card': {
        maxWidth: '460px',
        maxHeight: '220px',
        overflowY: 'auto',
        padding: '6px 9px',
        fontFamily: resolvedFont,
        fontSize: '11.5px',
        lineHeight: '1.45',
        whiteSpace: 'pre-wrap',
        color: 'var(--text-primary)',
      },
      '.cm-lintRange-error': {
        textDecoration: 'underline wavy var(--status-deleted)',
      },
      '.cm-lintRange-warning': {
        textDecoration: 'underline wavy var(--status-waiting)',
      },
      '.cm-lintRange-info': {
        textDecoration: 'underline dotted var(--accent-alt)',
      },
      '.cm-diagnostic': {
        padding: '4px 8px',
        fontFamily: resolvedFont,
        fontSize: '11.5px',
      },
      '.cm-diagnostic-error': {
        borderLeft: '3px solid var(--status-deleted)',
      },
      '.cm-diagnostic-warning': {
        borderLeft: '3px solid var(--status-waiting)',
      },
    },
    { dark: skin.meta.mode === 'dark' },
  );

  const highlightStyle = HighlightStyle.define([
    { tag: [tags.keyword, tags.operatorKeyword, tags.modifier], color: ed.keyword },
    { tag: [tags.string, tags.special(tags.string), tags.regexp], color: ed.string },
    { tag: [tags.number, tags.bool, tags.null, tags.atom], color: ed.number },
    {
      tag: [tags.function(tags.variableName), tags.function(tags.propertyName)],
      color: ed.function,
    },
    {
      tag: [tags.typeName, tags.className, tags.namespace, tags.tagName],
      color: ed.type,
    },
    {
      tag: [tags.comment, tags.lineComment, tags.blockComment],
      color: ed.comment,
      fontStyle: 'italic',
    },
    { tag: [tags.propertyName, tags.attributeName], color: 'var(--accent-alt)' },
    { tag: [tags.punctuation, tags.bracket], color: 'var(--text-secondary)' },
  ]);

  return [uiTheme, syntaxHighlighting(highlightStyle)];
}
