import { expect, test } from '../harness/fixtures';

test.describe('Multi-Split AI CLI Compatibility, Title Isolation & Deterministic Restore', () => {
  test('4 concurrent AI CLI split panes isolate prompt titles, raw binary PTY writes, session IDs, and reload order', async ({
    appPage,
  }) => {
    await appPage.setViewportSize({ width: 1360, height: 860 });

    const paneRegion = (index: number) =>
      appPage.locator('[role="region"]').filter({
        has: appPage.locator('.skin-pane-index', { hasText: String(index) }),
      });

    // 1. Launch Antigravity CLI in Pane 1
    await expect(paneRegion(1)).toBeVisible();
    await paneRegion(1)
      .getByRole('button', { name: /Antigravity CLI/ })
      .click();

    // 2. Split right from Pane 1 -> Pane 2, launch a second concurrent Antigravity CLI
    await paneRegion(1).locator('button[aria-label="向右分屏"]').click();
    await expect(paneRegion(2)).toBeVisible();
    await paneRegion(2)
      .getByRole('button', { name: /Antigravity CLI/ })
      .click();

    // 3. Split down from Pane 1 -> creates bottom-left pane, launch Claude Code
    await paneRegion(1).locator('button[aria-label="向下分屏"]').click();
    await expect(appPage.locator('[role="region"]')).toHaveCount(3);
    // In DFS leaf order: [top-left (1), bottom-left (2), right (3)]
    await paneRegion(2)
      .getByRole('button', { name: /Claude Code/ })
      .click();

    // 4. Split down from right pane (index 3) -> creates bottom-right pane (index 4), launch Codex CLI
    await paneRegion(3).locator('button[aria-label="向下分屏"]').click();
    await expect(appPage.locator('[role="region"]')).toHaveCount(4);
    await paneRegion(4)
      .getByRole('button', { name: /Codex CLI/ })
      .click();

    // Wait for all 4 PTYs and xterm instances to mount
    await expect
      .poll(() => appPage.evaluate(() => window.__AITER_E2E__.getSpawnedPtys().length))
      .toBe(4);

    const expectedPrompts = [
      { paneIndex: 1, prompt: '修复鉴权超时异常' },
      { paneIndex: 2, prompt: '优化数据库慢查询' },
      { paneIndex: 3, prompt: '重构订单导出服务' },
      { paneIndex: 4, prompt: '排查网关断连重试' },
    ] as const;

    // Type distinct prompts into each pane's real xterm helper textarea
    for (const item of expectedPrompts) {
      const region = paneRegion(item.paneIndex);
      const textarea = region.locator('textarea.xterm-helper-textarea');
      await expect(textarea).toBeAttached();
      await textarea.focus();
      await appPage.keyboard.type(item.prompt);
      await appPage.keyboard.press('Enter');
    }

    // Emit additional boilerplate OSC 0 titles across all 4 PTYs to prove boilerplate immunity
    await appPage.evaluate(() => {
      for (const p of window.__AITER_E2E__.getSpawnedPtys()) {
        window.__AITER_E2E__.emitPtyOutput(p.ptyId, '\x1b]0;Antigravity\x07\x1b]2;Claude Code\x07');
      }
    });

    // Assert every pane header displays its exact prompt title with zero cross-stealing
    for (const item of expectedPrompts) {
      await expect(paneRegion(item.paneIndex).locator('.skin-pane-header')).toContainText(
        item.prompt,
      );
    }

    // Verify raw binary Uint8Array IPC was used for every pane and inputs stayed isolated
    const spawnedBeforeReload = await appPage.evaluate(() => window.__AITER_E2E__.getSpawnedPtys());
    expect(spawnedBeforeReload).toHaveLength(4);
    for (const pty of spawnedBeforeReload) {
      expect(pty.rawBinaryWrites).toBeGreaterThan(0);
    }
    const allSubmitted = spawnedBeforeReload.map((p) => p.submittedLines[0]);
    expect(new Set(allSubmitted).size).toBe(4);

    // Wait for deterministic session binder (450ms~1200ms) + immediate project_save_config flush
    await expect
      .poll(
        async () => {
          const cfg = await appPage.evaluate(() => window.__AITER_E2E__.getSavedProjectConfig());
          const root = cfg.lastLayout?.tabs[0]?.root;
          if (!root) return 0;
          const collectSessionIds = (node: typeof root): string[] => {
            if (node.type === 'leaf') {
              return node.aiSessionId ? [node.aiSessionId] : [];
            }
            return [...collectSessionIds(node.first), ...collectSessionIds(node.second)];
          };
          const ids = collectSessionIds(root);
          return new Set(ids).size;
        },
        { timeout: 6_000 },
      )
      .toBe(4);

    // Capture exact spatial grid geometry (top-left, bottom-left, top-right, bottom-right) before reload
    const boxesBefore = await Promise.all(
      [1, 2, 3, 4].map(async (idx) => {
        const box = await paneRegion(idx).boundingBox();
        return { idx, x: Math.round(box?.x ?? 0), y: Math.round(box?.y ?? 0) };
      }),
    );
    expect(boxesBefore[0]?.x).toBeLessThan(boxesBefore[2]?.x ?? 0);
    expect(boxesBefore[0]?.y).toBeLessThan(boxesBefore[1]?.y ?? 0);
    expect(boxesBefore[2]?.y).toBeLessThan(boxesBefore[3]?.y ?? 0);

    // Reload the app in WebKit and verify 100% deterministic restoration order, titles, and session IDs
    await appPage.reload();

    await expect(appPage.locator('[role="region"]')).toHaveCount(4);
    for (const item of expectedPrompts) {
      await expect(paneRegion(item.paneIndex).locator('.skin-pane-header')).toContainText(
        item.prompt,
      );
    }

    const boxesAfter = await Promise.all(
      [1, 2, 3, 4].map(async (idx) => {
        const box = await paneRegion(idx).boundingBox();
        return { idx, x: Math.round(box?.x ?? 0), y: Math.round(box?.y ?? 0) };
      }),
    );
    expect(boxesAfter).toEqual(boxesBefore);

    // Verify all 4 auto-resumed PTYs spawned cleanly on reload without swapping CLI commands
    await expect
      .poll(() => appPage.evaluate(() => window.__AITER_E2E__.getSpawnedPtys().length))
      .toBe(4);
    const resumedPtys = await appPage.evaluate(() => window.__AITER_E2E__.getSpawnedPtys());
    expect(resumedPtys.map((p) => p.presetId)).toEqual([
      'antigravity',
      'claude',
      'antigravity',
      'codex',
    ]);
  });

  test('Cmd+Opt+1..9 switches both visual focus and live keyboard input across launcher and TUI terminal panes without leaking into previous pane', async ({
    appPage,
  }) => {
    await appPage.setViewportSize({ width: 1280, height: 800 });

    const paneRegion = (index: number) =>
      appPage.locator('[role="region"]').filter({
        has: appPage.locator('.skin-pane-index', { hasText: String(index) }),
      });

    // 1. Pane 1 starts as QuickLauncher -> split right via Cmd+D -> Pane 2 becomes focused
    await expect(paneRegion(1)).toBeVisible();
    await appPage.keyboard.press('Meta+d');
    await expect(paneRegion(2)).toBeVisible();
    await expect(paneRegion(2)).toHaveAttribute('data-focused', 'true');

    // 2. Launch Claude Code in Pane 2 while Pane 1 is still QuickLauncher
    await paneRegion(2)
      .getByRole('button', { name: /Claude Code/ })
      .click();
    await expect
      .poll(() => appPage.evaluate(() => window.__AITER_E2E__.getSpawnedPtys().length))
      .toBe(1);

    await appPage.keyboard.type('only-in-pane-2');
    await appPage.keyboard.press('Enter');

    // 3. Switch to Pane 1 via Cmd+Opt+1 -> press '1' to launch preset #1 in Pane 1 (must NOT leak '1' into Pane 2!)
    await appPage.keyboard.press('Meta+Alt+Digit1');
    await expect(paneRegion(1)).toHaveAttribute('data-focused', 'true');
    await expect(paneRegion(2)).toHaveAttribute('data-focused', 'false');

    await appPage.keyboard.press('1');
    await expect
      .poll(() => appPage.evaluate(() => window.__AITER_E2E__.getSpawnedPtys().length))
      .toBe(2);

    // 4. Enable TUI mouse tracking (?1000h?1006h) on both PTYs and switch back & forth with Cmd+Opt+2 / Cmd+Opt+1
    await appPage.evaluate(() => {
      for (const p of window.__AITER_E2E__.getSpawnedPtys()) {
        window.__AITER_E2E__.emitPtyOutput(p.ptyId, '\x1b[?1000h\x1b[?1006h');
      }
    });

    await appPage.keyboard.press('Meta+Alt+Digit2');
    await expect(paneRegion(2)).toHaveAttribute('data-focused', 'true');
    await appPage.keyboard.type('second-turn-pane-2');
    await appPage.keyboard.press('Enter');

    await appPage.keyboard.press('Meta+Alt+Digit1');
    await expect(paneRegion(1)).toHaveAttribute('data-focused', 'true');
    await appPage.keyboard.type('first-turn-pane-1');
    await appPage.keyboard.press('Enter');

    // Click inside Pane 2's TUI mouse-tracking screen, then Cmd+Opt+1 back to Pane 1 and type
    await paneRegion(2).locator('.xterm-screen').click();
    await expect(paneRegion(2)).toHaveAttribute('data-focused', 'true');
    await appPage.keyboard.press('Meta+Alt+Digit1');
    await expect(paneRegion(1)).toHaveAttribute('data-focused', 'true');
    await appPage.keyboard.type('after-mouse-click-pane-1');
    await appPage.keyboard.press('Enter');

    const ptys = await appPage.evaluate(() => window.__AITER_E2E__.getSpawnedPtys());
    const pane2Pty = ptys[0];
    const pane1Pty = ptys[1];
    expect(pane2Pty?.submittedLines).toEqual(['only-in-pane-2', 'second-turn-pane-2']);
    expect(pane1Pty?.submittedLines).toEqual(['first-turn-pane-1', 'after-mouse-click-pane-1']);
  });
});
