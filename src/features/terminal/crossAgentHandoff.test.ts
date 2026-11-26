import { describe, expect, it } from 'vitest';

import {
  buildAdversarialReviewPrompt,
  buildHandoffBriefPrompt,
  pickRivalAiPane,
} from './crossAgentHandoff';
import { makeEmptyPane } from './storeLayoutActions';

describe('crossAgentHandoff', () => {
  it('picks another running AI pane with a distinct preset over shell or same preset', () => {
    const claude = {
      ...makeEmptyPane('Claude', '/repo'),
      id: 'p-claude',
      mode: 'terminal' as const,
      ptyId: 'pty-1',
      presetId: 'claude',
    };
    const shell = {
      ...makeEmptyPane('Shell', '/repo'),
      id: 'p-shell',
      mode: 'terminal' as const,
      ptyId: 'pty-2',
      presetId: 'shell',
    };
    const codex = {
      ...makeEmptyPane('Codex', '/repo'),
      id: 'p-codex',
      mode: 'terminal' as const,
      ptyId: 'pty-3',
      presetId: 'codex',
    };
    const panes = { 'p-claude': claude, 'p-shell': shell, 'p-codex': codex };

    expect(pickRivalAiPane(panes, ['p-claude', 'p-shell', 'p-codex'], 'p-claude')?.id).toBe(
      'p-codex',
    );
    expect(pickRivalAiPane(panes, ['p-claude', 'p-shell'], 'p-claude')?.id).toBe('p-shell');
    expect(pickRivalAiPane(panes, ['p-claude'], 'p-claude', false)).toBeNull();
    expect(pickRivalAiPane(panes, ['p-claude'], 'p-claude', true)?.id).toBe('p-claude');
  });

  it('builds concise adversarial review and handoff prompts', () => {
    const review = buildAdversarialReviewPrompt(['src/a.ts', 'src/a.ts', 'src/b.ts'], '-old\n+new');
    expect(review).toContain('@src/a.ts @src/b.ts');
    expect(review).toContain('```diff\n-old\n+new\n```');

    const handoff = buildHandoffBriefPrompt('Claude', '/repo', ['', 'Step 1 ok', 'Next: tests']);
    expect(handoff).toContain('Continuing task from "Claude" (/repo):');
    expect(handoff).toContain('Step 1 ok\nNext: tests');
  });
});
