export interface ParsedDiffHunk {
  index: number;
  header: string;
  oldStart: number;
  newStart: number;
  addedLines: number;
  removedLines: number;
  patch: string;
}

const HUNK_HEADER_RE = /^@@\s+-(\d+)(?:,\d+)?\s+\+(\d+)(?:,\d+)?\s+@@/;

export function parseUnifiedPatchHunks(unifiedPatch: string): ParsedDiffHunk[] {
  if (!unifiedPatch.trim()) return [];
  const rawLines = unifiedPatch.split('\n');
  if (rawLines.length > 0 && rawLines[rawLines.length - 1] === '') {
    rawLines.pop();
  }
  const cleanHeaderLine = (line: string) => (line.endsWith('\r') ? line.slice(0, -1) : line);

  const firstHunkIdx = rawLines.findIndex((line) => HUNK_HEADER_RE.test(cleanHeaderLine(line)));
  if (firstHunkIdx === -1) return [];

  const fileHeader = rawLines.slice(0, firstHunkIdx).map(cleanHeaderLine);
  const hunks: ParsedDiffHunk[] = [];

  let cursor = firstHunkIdx;
  while (cursor < rawLines.length) {
    const headerLine = cleanHeaderLine(rawLines[cursor] ?? '');
    const match = HUNK_HEADER_RE.exec(headerLine);
    if (!match) {
      cursor += 1;
      continue;
    }
    const oldStart = Number.parseInt(match[1] ?? '1', 10);
    const newStart = Number.parseInt(match[2] ?? '1', 10);

    let nextIdx = cursor + 1;
    let addedLines = 0;
    let removedLines = 0;
    while (
      nextIdx < rawLines.length &&
      !HUNK_HEADER_RE.test(cleanHeaderLine(rawLines[nextIdx] ?? ''))
    ) {
      const line = rawLines[nextIdx] ?? '';
      if (line.startsWith('+') && !line.startsWith('+++')) {
        addedLines += 1;
      } else if (line.startsWith('-') && !line.startsWith('---')) {
        removedLines += 1;
      }
      nextIdx += 1;
    }

    // Keep body line endings intact so `git apply` matches CRLF worktree files accurately.
    const body = rawLines.slice(cursor + 1, nextIdx);
    const patch = `${[...fileHeader, headerLine, ...body].join('\n')}\n`;
    hunks.push({
      index: hunks.length,
      header: headerLine,
      oldStart: Number.isNaN(oldStart) ? 1 : oldStart,
      newStart: Number.isNaN(newStart) ? 1 : newStart,
      addedLines,
      removedLines,
      patch,
    });
    cursor = nextIdx;
  }

  return hunks;
}
