import { describe, expect, it } from 'vitest';

import { createPromptTitleTracker, summarizePromptForTitle } from './promptTitleTracker';

describe('promptTitleTracker', () => {
  it('ignores slash commands, empty lines, and single-token confirmations', () => {
    expect(summarizePromptForTitle('')).toBeNull();
    expect(summarizePromptForTitle('/model')).toBeNull();
    expect(summarizePromptForTitle('/plan create architecture')).toBeNull();
    expect(summarizePromptForTitle('y')).toBeNull();
    expect(summarizePromptForTitle('yes')).toBeNull();
    expect(summarizePromptForTitle('1')).toBeNull();
  });

  it('summarizes Chinese and English prompts cleanly and truncates long prompts', () => {
    expect(summarizePromptForTitle('查看下"dev-doc/安全审计报告与最终技术架构方案.md"')).toBe(
      '查看下"dev-doc/安全审计报告与最终技术架构方案.md"',
    );
    const long =
      '请帮我全面检查整个代码仓库中所有与终端亮色皮肤对比度以及面板标题动态更新相关的模块并输出重构方案';
    const summary = summarizePromptForTitle(long);
    expect(summary).not.toBeNull();
    expect(Array.from(summary ?? '').length).toBeLessThanOrEqual(40);
    expect(summary?.endsWith('…')).toBe(true);
  });

  it('tracks interactive typing, backspace, soft newlines, bracketed paste, and Enter submission', () => {
    const committed: string[] = [];
    const tracker = createPromptTitleTracker((title) => committed.push(title));

    // Slash command first (like `/model` in Antigravity CLI) should be ignored
    tracker.feed('/model\r');
    expect(committed).toEqual([]);

    // Typing with backspace + soft newline + Enter
    tracker.feed('查看下错\x7f"dev-doc/安全审计报告.md"\x1b[13;2u重点看P0\r');
    expect(committed).toEqual(['查看下"dev-doc/安全审计报告.md" 重点看P0']);

    // Ctrl+C cancels current buffer
    tracker.feed('半截输入\x03新问题排查\r');
    expect(committed).toEqual(['查看下"dev-doc/安全审计报告.md" 重点看P0', '新问题排查']);

    // Bracketed paste followed by Enter
    tracker.feed('\x1b[200~第一行内容\n第二行内容\x1b[201~');
    expect(committed).toHaveLength(2);
    tracker.feed('\r');
    expect(committed[2]).toBe('第一行内容 第二行内容');
  });
});
