import { describe, expect, it } from 'vitest';

import { extractDocumentSymbols } from './symbolOutline';

describe('extractDocumentSymbols', () => {
  it('extracts TypeScript functions, arrow exports, classes, and types with line numbers', () => {
    const src = [
      'export interface UserProfile {',
      '  id: string;',
      '}',
      'export type UserRole = "admin" | "member";',
      'export class SessionManager {}',
      'export function openWorkspace() {}',
      'export const formatLabel = (raw: string) => raw.trim();',
    ].join('\n');

    expect(extractDocumentSymbols(src, 'src/auth.ts')).toEqual([
      { name: 'UserProfile', kind: 'type', line: 1, detail: 'interface' },
      { name: 'UserRole', kind: 'type', line: 4, detail: 'type' },
      { name: 'SessionManager', kind: 'class', line: 5, detail: 'class' },
      { name: 'openWorkspace', kind: 'fn', line: 6, detail: 'function' },
      { name: 'formatLabel', kind: 'fn', line: 7, detail: 'const' },
    ]);
  });

  it('extracts Rust, Python, Go, and Markdown symbols cleanly', () => {
    expect(
      extractDocumentSymbols(
        'pub struct SearchResult {}\npub async fn search_content() {}\nimpl SearchResult {',
        'src-tauri/src/fs_search.rs',
      ),
    ).toEqual([
      { name: 'SearchResult', kind: 'class', line: 1, detail: 'struct' },
      { name: 'search_content', kind: 'fn', line: 2, detail: 'fn' },
      { name: 'SearchResult', kind: 'class', line: 3, detail: 'impl' },
    ]);

    expect(
      extractDocumentSymbols('class Runner:\n  pass\nasync def run_task():\n  pass', 'bot.py'),
    ).toEqual([
      { name: 'Runner', kind: 'class', line: 1, detail: 'class' },
      { name: 'run_task', kind: 'fn', line: 3, detail: 'def' },
    ]);

    expect(extractDocumentSymbols('# Overview\n## Usage\n### Tips', 'README.md')).toEqual([
      { name: 'Overview', kind: 'heading', line: 1, detail: 'H1' },
      { name: 'Usage', kind: 'heading', line: 2, detail: 'H2' },
      { name: 'Tips', kind: 'heading', line: 3, detail: 'H3' },
    ]);
  });
});
