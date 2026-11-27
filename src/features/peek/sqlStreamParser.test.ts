import { ensureSyntaxTree } from '@codemirror/language';
import { EditorState } from '@codemirror/state';
import { classHighlighter, highlightTree } from '@lezer/highlight';
import { describe, expect, it } from 'vitest';

import { sqlLanguage } from './sqlStreamParser';

function collectHighlightedSpans(sql: string): Array<{ text: string; classes: string }> {
  const state = EditorState.create({
    doc: sql,
    extensions: [sqlLanguage],
  });
  const tree = ensureSyntaxTree(state, state.doc.length, 2000);
  expect(tree).not.toBeNull();
  if (!tree) return [];
  const spans: Array<{ text: string; classes: string }> = [];
  highlightTree(tree, classHighlighter, (from, to, classes) => {
    spans.push({ text: sql.slice(from, to), classes });
  });
  return spans;
}

describe('sqlLanguage DDL and DML syntax highlighting', () => {
  it('highlights PostgreSQL CREATE TABLE DDL columns, compound types, defaults, functions, casts, and comments', () => {
    const ddl = [
      'CREATE TABLE dj_alarm_record (',
      "  id bigint NOT NULL PRIMARY KEY DEFAULT nextval('dj_alarm_record_id_seq'::regclass) /* 报警记录ID */,",
      '  source_type character varying(50) NOT NULL,',
      '  created_at timestamp with time zone NOT NULL DEFAULT CURRENT_TIMESTAMP,',
      '  CONSTRAINT fk_device FOREIGN KEY (device_id) REFERENCES dj_device(id)',
      ');',
    ].join('\n');

    const spans = collectHighlightedSpans(ddl);
    const firstByText = new Map<string, string>();
    for (const span of spans) {
      if (!firstByText.has(span.text)) firstByText.set(span.text, span.classes);
    }

    expect(firstByText.get('CREATE')).toContain('tok-keyword');
    expect(firstByText.get('TABLE')).toContain('tok-keyword');
    expect(firstByText.get('dj_alarm_record')).toContain('tok-variableName');
    expect(firstByText.get('id')).toContain('tok-propertyName');
    expect(firstByText.get('source_type')).toContain('tok-propertyName');
    expect(firstByText.get('created_at')).toContain('tok-propertyName');
    expect(firstByText.get('bigint')).toContain('tok-typeName');
    expect(firstByText.get('DEFAULT')).toContain('tok-keyword');
    expect(firstByText.get('NULL')).toContain('tok-atom');
    expect(firstByText.get('nextval')).toContain('tok-variableName');
    expect(firstByText.get("'dj_alarm_record_id_seq'")).toContain('tok-string');
    expect(firstByText.get('::')).toContain('tok-operator');
    expect(firstByText.get('regclass')).toContain('tok-typeName');
    expect(firstByText.get('/* 报警记录ID */')).toContain('tok-comment');
    expect(firstByText.get('character')).toContain('tok-typeName');
    expect(firstByText.get('varying')).toContain('tok-typeName');
    expect(firstByText.get('50')).toContain('tok-number');
    expect(firstByText.get('timestamp')).toContain('tok-typeName');
    expect(firstByText.get('zone')).toContain('tok-typeName');
    expect(firstByText.get('CURRENT_TIMESTAMP')).toContain('tok-atom');
    expect(firstByText.get('CONSTRAINT')).toContain('tok-keyword');
    expect(firstByText.get('REFERENCES')).toContain('tok-keyword');
  });

  it('distinguishes SQL single-quoted string literals from double-quoted identifiers', () => {
    const sql = `SELECT "public"."users"."email" FROM "public"."users" WHERE status = 'it''s_ok';`;
    const spans = collectHighlightedSpans(sql);
    const byText = new Map(spans.map((s) => [s.text, s.classes]));

    expect(byText.get('"email"')).toContain('tok-propertyName');
    expect(byText.get("'it''s_ok'")).toContain('tok-string');
    expect(byText.get('WHERE')).toContain('tok-keyword');
  });

  it('handles PostgreSQL dollar-quoted strings and does not enter CREATE TABLE mode on LOCK/ALTER TABLE', () => {
    const sql = [
      'CREATE FUNCTION fn_demo() RETURNS void AS $body$',
      'BEGIN',
      '  SELECT 1 FROM hidden_inside_dollar_string;',
      'END;',
      '$body$ LANGUAGE plpgsql;',
      'LOCK TABLE orders IN ACCESS EXCLUSIVE MODE;',
      'SELECT COALESCE(\n  total_amount,\n  0\n) FROM orders;',
    ].join('\n');

    const spans = collectHighlightedSpans(sql);
    const dollarSpans = spans.filter((s) => s.text.includes('hidden_inside_dollar_string'));
    expect(dollarSpans.length).toBeGreaterThan(0);
    for (const s of dollarSpans) {
      expect(s.classes).toContain('tok-string');
    }

    const totalAmountSpan = spans.find((s) => s.text === 'total_amount');
    expect(totalAmountSpan?.classes).toContain('tok-variableName');
    expect(totalAmountSpan?.classes).not.toContain('tok-propertyName');
  });
});
