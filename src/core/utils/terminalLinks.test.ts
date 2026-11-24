import { describe, expect, it } from 'vitest';

import { findTerminalLinksInLine } from './terminalLinks';

describe('terminal link parser', () => {
  it('parses URLs, bare localhost ports, and project files with line/column numbers', () => {
    const line =
      'Local: localhost:5173, Docs: https://tauri.app/v2/, File: @src/pty.rs:42:10 and ./src/App.tsx:8.';
    const links = findTerminalLinksInLine(line);
    expect(links).toHaveLength(4);
    expect(links[0]).toMatchObject({ kind: 'url', target: 'http://localhost:5173' });
    expect(links[1]).toMatchObject({ kind: 'url', target: 'https://tauri.app/v2/' });
    expect(links[2]).toMatchObject({ kind: 'file', target: 'src/pty.rs', line: 42, col: 10 });
    expect(links[3]).toMatchObject({ kind: 'file', target: 'src/App.tsx', line: 8 });
  });

  it('ignores email addresses and semantic version literals', () => {
    const line = 'Contact dev@example.com about release v0.1.0 in Cargo.toml';
    const links = findTerminalLinksInLine(line);
    expect(links).toHaveLength(1);
    expect(links[0]).toMatchObject({ kind: 'file', target: 'Cargo.toml' });
  });
});
