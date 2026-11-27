import type { PaneModel } from './storeHelpers';

const AI_PRESET_IDS = new Set(['claude', 'codex', 'antigravity', 'opencode', 'aider']);

function isLiveTerminalPane(pane: PaneModel | undefined): pane is PaneModel {
  return Boolean(pane && pane.mode === 'terminal' && pane.ptyId);
}

export function pickRivalAiPane(
  panes: Record<string, PaneModel>,
  orderedPaneIds: readonly string[],
  sourcePaneId?: string | null,
  allowSameFallback = false,
): PaneModel | null {
  const sourcePane = sourcePaneId ? panes[sourcePaneId] : undefined;
  const sourcePreset = sourcePane?.presetId ?? null;

  const others = orderedPaneIds
    .map((id) => panes[id])
    .filter((p): p is PaneModel => isLiveTerminalPane(p) && p.id !== sourcePaneId);

  const distinctAi = others.find(
    (p) =>
      p.presetId &&
      p.presetId !== 'shell' &&
      p.presetId !== sourcePreset &&
      AI_PRESET_IDS.has(p.presetId),
  );
  if (distinctAi) return distinctAi;

  const distinctCustom = others.find(
    (p) => p.presetId && p.presetId !== 'shell' && p.presetId !== sourcePreset,
  );
  if (distinctCustom) return distinctCustom;

  const anyOtherAi = others.find((p) => p.presetId && p.presetId !== 'shell');
  if (anyOtherAi) return anyOtherAi;

  if (others[0]) return others[0];

  if (allowSameFallback && isLiveTerminalPane(sourcePane)) {
    return sourcePane;
  }
  return null;
}

export function buildAdversarialReviewPrompt(
  relPaths: readonly string[],
  diffSnippet?: string | null,
): string {
  const unique = [...new Set(relPaths.map((p) => p.trim()).filter(Boolean))];
  const refs = unique
    .slice(0, 12)
    .map((p) => `@${p}`)
    .join(' ');
  const more = unique.length > 12 ? ` (+${unique.length - 12} more)` : '';
  const trimmedDiff = (diffSnippet ?? '').trim().slice(0, 2000);
  const parts = [
    'Review the following changes for bugs, regressions, edge cases, and missing error handling:',
    refs ? `${refs}${more}` : '',
    trimmedDiff ? `\`\`\`diff\n${trimmedDiff}\n\`\`\`` : '',
  ].filter(Boolean);
  return parts.join('\n\n');
}

export function buildHandoffBriefPrompt(
  sourceTitle: string,
  sourceCwd: string | null,
  tailLines: readonly string[],
): string {
  const cleanTail = tailLines
    .map((line) => line.replace(/\s+$/, ''))
    .filter((line) => line.trim().length > 0)
    .slice(-16);
  const header = `Continuing task from "${sourceTitle || 'Agent'}"${sourceCwd ? ` (${sourceCwd})` : ''}:`;
  if (cleanTail.length === 0) {
    return `${header}\nSummarize remaining work cleanly and continue from the current repository state.`;
  }
  return `${header}\nRecent session output:\n\`\`\`text\n${cleanTail.join('\n')}\n\`\`\`\nPick up from here without redoing completed steps.`;
}
