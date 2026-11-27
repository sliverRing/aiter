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
        lineHeight: '1.58',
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
      '&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection':
        {
          backgroundColor: `${ed.selectionBg} !important`,
        },
      '.cm-selectionMatch': {
        backgroundColor: ed.selectionMatchBg,
        borderRadius: '2px',
        outline: '1px solid var(--border-subtle)',
      },
      '&.cm-focused .cm-matchingBracket': {
        backgroundColor: ed.selectionMatchBg,
        color: 'var(--text-primary)',
        outline: '1px solid var(--accent-alt)',
        borderRadius: '2px',
      },
      '&.cm-focused .cm-nonmatchingBracket': {
        backgroundColor: ed.diffRemovedBg,
        color: 'var(--status-deleted)',
        outline: '1px solid var(--status-deleted)',
        borderRadius: '2px',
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
      '.cm-changedLine, .cm-insertedLine': {
        backgroundColor: ed.diffAddedBg,
      },
      '.cm-deletedChunk': {
        backgroundColor: ed.diffRemovedBg,
        borderLeft: '2px solid var(--status-deleted)',
      },
      '.cm-changedLine .cm-changedText, .cm-insertedLine .cm-changedText': {
        backgroundColor: ed.diffAddedTextBg,
        borderRadius: '2px',
      },
      '.cm-deletedChunk .cm-changedText, .cm-a .cm-changedText': {
        backgroundColor: ed.diffRemovedTextBg,
        borderRadius: '2px',
      },
      '.cm-panels': {
        backgroundColor: 'var(--bg-surface)',
        color: 'var(--text-primary)',
        borderBottom: '1px solid var(--border-subtle)',
      },
      '.cm-search': {
        padding: '5px 10px',
        fontFamily: 'var(--font-ui)',
        fontSize: '11.5px',
      },
      '.cm-textfield': {
        backgroundColor: 'var(--bg-terminal)',
        color: 'var(--text-primary)',
        border: '1px solid var(--border-subtle)',
        borderRadius: 'var(--radius-sm)',
        padding: '2px 7px',
        fontSize: '11.5px',
        outline: 'none',
      },
      '.cm-textfield:focus': {
        borderColor: 'var(--accent)',
      },
      '.cm-panel button, .cm-button': {
        backgroundImage: 'none',
        backgroundColor: 'var(--btn-secondary-bg)',
        color: 'var(--text-secondary)',
        border: '1px solid var(--border-subtle)',
        borderRadius: 'var(--radius-sm)',
        padding: '2px 8px',
        fontSize: '11px',
        cursor: 'pointer',
      },
      '.cm-panel button:hover, .cm-button:hover': {
        backgroundColor: 'var(--btn-secondary-hover)',
        color: 'var(--text-primary)',
      },
      '.cm-searchMatch': {
        backgroundColor: ed.selectionMatchBg,
        outline: '1px solid var(--accent-alt)',
        borderRadius: '2px',
      },
      '.cm-searchMatch.cm-searchMatch-selected': {
        backgroundColor: ed.selectionBg,
        outline: '1px solid var(--accent)',
      },
      '.cm-tooltip': {
        backgroundColor: 'var(--bg-popover)',
        color: 'var(--text-primary)',
        border: '1px solid var(--border-strong)',
        borderRadius: 'var(--radius-sm)',
        boxShadow: 'var(--shadow-floating)',
        backdropFilter: 'blur(var(--glass-blur))',
        WebkitBackdropFilter: 'blur(var(--glass-blur))',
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
    { tag: [tags.controlKeyword], color: ed.controlKeyword },
    {
      tag: [
        tags.keyword,
        tags.definitionKeyword,
        tags.moduleKeyword,
        tags.operatorKeyword,
        tags.modifier,
      ],
      color: ed.keyword,
    },
    {
      tag: [
        tags.self,
        tags.bool,
        tags.null,
        tags.atom,
        tags.constant(tags.variableName),
        tags.standard(tags.variableName),
      ],
      color: ed.constant,
    },
    { tag: [tags.number, tags.integer, tags.float, tags.unit], color: ed.number },
    { tag: [tags.string, tags.docString, tags.character], color: ed.string },
    {
      tag: [tags.regexp, tags.escape, tags.special(tags.string), tags.special(tags.brace)],
      color: ed.regexp,
    },
    {
      tag: [
        tags.function(tags.variableName),
        tags.function(tags.propertyName),
        tags.function(tags.definition(tags.variableName)),
        tags.function(tags.definition(tags.propertyName)),
      ],
      color: ed.function,
    },
    {
      tag: [tags.macroName, tags.annotation, tags.meta, tags.processingInstruction],
      color: ed.macroName,
    },
    {
      tag: [
        tags.typeName,
        tags.className,
        tags.namespace,
        tags.labelName,
        tags.definition(tags.typeName),
      ],
      color: ed.type,
    },
    { tag: [tags.tagName, tags.standard(tags.tagName)], color: ed.tag },
    {
      tag: [tags.propertyName, tags.attributeName, tags.definition(tags.propertyName)],
      color: ed.property,
    },
    { tag: [tags.variableName, tags.definition(tags.variableName)], color: ed.variable },
    {
      tag: [
        tags.operator,
        tags.compareOperator,
        tags.logicOperator,
        tags.arithmeticOperator,
        tags.bitwiseOperator,
        tags.updateOperator,
        tags.derefOperator,
        tags.typeOperator,
      ],
      color: ed.operator,
    },
    {
      tag: [
        tags.punctuation,
        tags.separator,
        tags.bracket,
        tags.paren,
        tags.squareBracket,
        tags.brace,
        tags.angleBracket,
      ],
      color: 'var(--text-secondary)',
    },
    {
      tag: [tags.comment, tags.lineComment, tags.blockComment, tags.docComment],
      color: ed.comment,
      fontStyle: 'italic',
    },
    {
      tag: [tags.heading, tags.heading1, tags.heading2, tags.heading3],
      color: ed.keyword,
      fontWeight: '600',
    },
    {
      tag: [tags.heading4, tags.heading5, tags.heading6],
      color: ed.function,
      fontWeight: '600',
    },
    { tag: [tags.emphasis], color: ed.variable, fontStyle: 'italic' },
    { tag: [tags.strong], color: ed.constant, fontWeight: '700' },
    { tag: [tags.strikethrough], color: 'var(--text-muted)', textDecoration: 'line-through' },
    { tag: [tags.link, tags.url], color: ed.function, textDecoration: 'underline' },
    { tag: [tags.monospace], color: ed.string },
    { tag: [tags.quote], color: ed.comment, fontStyle: 'italic' },
    { tag: [tags.inserted], color: 'var(--status-added)' },
    { tag: [tags.deleted], color: 'var(--status-deleted)' },
    { tag: [tags.changed], color: 'var(--status-modified)' },
    {
      tag: [tags.invalid],
      color: 'var(--status-deleted)',
      textDecoration: 'underline wavy var(--status-deleted)',
    },
  ]);

  return [uiTheme, syntaxHighlighting(highlightStyle)];
}
