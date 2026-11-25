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
  const normalized = unifiedPatch.replace(/\r\n/g, '\n');
  if (!normalized.trim()) return [];
  const lines = normalized.split('\n');
  if (lines.length > 0 && lines[lines.length - 1] === '') {
    lines.pop();
  }

  const firstHunkIdx = lines.findIndex((line) => HUNK_HEADER_RE.test(line));
  if (firstHunkIdx === -1) return [];

  const fileHeader = lines.slice(0, firstHunkIdx);
  const hunks: ParsedDiffHunk[] = [];

  let cursor = firstHunkIdx;
  while (cursor < lines.length) {
    const headerLine = lines[cursor] ?? '';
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
    while (nextIdx < lines.length && !HUNK_HEADER_RE.test(lines[nextIdx] ?? '')) {
      const line = lines[nextIdx] ?? '';
      if (line.startsWith('+') && !line.startsWith('+++')) {
        addedLines += 1;
      } else if (line.startsWith('-') && !line.startsWith('---')) {
        removedLines += 1;
      }
      nextIdx += 1;
    }

    const body = lines.slice(cursor, nextIdx);
    const patch = `${[...fileHeader, ...body].join('\n')}\n`;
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
