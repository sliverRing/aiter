import { expect, test } from '../harness/fixtures';

test.describe('CLI Protocol Compatibility, Quick Open & Multi-Pane Broadcast', () => {
  test('enforces per-CLI Shift+Enter newline escape sequences, Quick Open file jump, and Draft Box broadcast', async ({
    appPage,
  }) => {
    const paneRegion = (index: number) =>
      appPage.locator('[role="region"]').filter({
        has: appPage.locator('.skin-pane-index', { hasText: String(index) }),
      });

    // Launch Antigravity CLI (Kitty CSI-u: \x1b[13;2u) in Pane 1
    await paneRegion(1)
      .getByRole('button', { name: /Antigravity CLI/ })
      .click();

    // Split right -> Launch Aider (Alt+CR: \x1b\r) in Pane 2
    await paneRegion(1).locator('button[aria-label="向右分屏"]').click();
    await expect(paneRegion(2)).toBeVisible();
    await paneRegion(2).getByRole('button', { name: /Aider/ }).click();

    await expect
      .poll(() => appPage.evaluate(() => window.__AITER_E2E__.getSpawnedPtys().length))
      .toBe(2);

    // Verify Shift+Enter sends Kitty CSI-u (\x1b[13;2u) in Antigravity CLI
    const agyTextarea = paneRegion(1).locator('textarea.xterm-helper-textarea');
    await agyTextarea.focus();
    await appPage.keyboard.press('Shift+Enter');

    // Verify Shift+Enter sends Alt+CR (\x1b\r) in Aider
    const aiderTextarea = paneRegion(2).locator('textarea.xterm-helper-textarea');
    await aiderTextarea.focus();
    await appPage.keyboard.press('Shift+Enter');

    await expect
      .poll(async () => {
        const ptys = await appPage.evaluate(() => window.__AITER_E2E__.getSpawnedPtys());
        return {
          agyHasCsiU: ptys[0]?.writtenText.includes('\x1b[13;2u') ?? false,
          aiderHasAltCr: ptys[1]?.writtenText.includes('\x1b\r') ?? false,
        };
      })
      .toEqual({ agyHasCsiU: true, aiderHasAltCr: true });

    // Open Quick Open via Cmd+P, search "batch_resolve", press Enter -> opens Glass Peek code editor
    await appPage.keyboard.press('Meta+p');
    const quickOpenInput = appPage.getByPlaceholder('搜索文件名…');
    await expect(quickOpenInput).toBeVisible();
    await quickOpenInput.fill('batch_resolve');
    await appPage.keyboard.press('Enter');

    await expect(
      appPage.locator('[data-tab-item="true"]').filter({ hasText: 'batch_resolve.go' }),
    ).toBeVisible();

    // Open Draft Box via Titlebar, switch target to "全部终端 (2)", and broadcast prompt
    await appPage.locator('header button[aria-label="打开输入框"]').click();
    const draftTextarea = appPage.getByPlaceholder(/输入内容/);
    await expect(draftTextarea).toBeVisible();
    await draftTextarea.fill('统一审查 batch_resolve 并发锁');
    await appPage.getByRole('tab', { name: /全部终端/ }).click();
    await appPage.getByRole('button', { name: /发送到全部分屏/ }).click();

    await expect
      .poll(async () => {
        const ptys = await appPage.evaluate(() => window.__AITER_E2E__.getSpawnedPtys());
        return ptys.every((p) => p.writtenText.includes('统一审查 batch_resolve 并发锁'));
      })
      .toBe(true);
  });
});
