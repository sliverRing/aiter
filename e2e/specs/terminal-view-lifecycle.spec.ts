import type { Page } from '@playwright/test';
import { expect, test } from '../harness/fixtures';
import { createDefaultMockSeed } from '../harness/mockWorkspaceData';

const livePtyIds = (page: Page) =>
  page.evaluate(() => window.__AITER_E2E__.getSpawnedPtys().map((pty) => pty.ptyId));

test('切换已运行的视图沿用终端、绘制资源与字符网格', async ({ appPage }) => {
  const launch = () =>
    appPage
      .getByRole('region')
      .getByRole('button', { name: /Default Shell/ })
      .click();
  await launch();
  await appPage.getByRole('button', { name: '新建视图' }).click();
  await launch();
  const tabs = appPage.locator('.tab-strip-scroll [data-strip-item]');
  const select = (index: number) => tabs.nth(index).locator('button').first().click();
  const rendering = () =>
    appPage.evaluate(() => ({
      shaders: window.__AITER_E2E__.getCompiledFragmentShaders().length,
      resizes: window.__AITER_E2E__.getPtyResizeCount(),
    }));
  await expect.poll(() => livePtyIds(appPage)).toHaveLength(2);
  await select(0);
  await select(1);
  // Let both ResizeObservers deliver the initial geometry before comparing steady-state visits.
  await appPage.waitForTimeout(250);
  const before = await rendering();
  const ids = await livePtyIds(appPage);
  for (let i = 0; i < 10; i++) {
    await select(i % 2);
    await appPage.waitForTimeout(200);
  }
  expect(before.shaders).toBeGreaterThan(0);
  expect(await rendering()).toEqual(before);
  expect(await livePtyIds(appPage)).toEqual(ids);
  const focusedPane = appPage.getByRole('region');
  const input = focusedPane.locator('textarea.xterm-helper-textarea');
  await input.pressSequentially('before-');
  const original = await input.elementHandle();
  await focusedPane.locator('[data-tooltip*="双击重命名终端标题"]').dblclick();
  await focusedPane.locator('input[type=text]').fill('会话仍在');
  await focusedPane.locator('input[type=text]').press('Enter');
  await expect(focusedPane.locator('.skin-pane-header')).toContainText('会话仍在');
  await input.pressSequentially('still-here');
  await input.press('Enter');
  expect(await original?.evaluate((node) => node.isConnected)).toBe(true);
  expect(await livePtyIds(appPage)).toEqual(ids);
  expect(
    await appPage.evaluate(() => window.__AITER_E2E__.getSpawnedPtys().at(-1)?.submittedLines),
  ).toContain('before-still-here');
});

test('独立数据库工作台收起再展开终端保留原会话', async ({ appPage }) => {
  await appPage.goto('/?dbWorkbench=1');
  const toggle = appPage.locator('[data-db-terminal-toggle]');
  expect(await livePtyIds(appPage)).toHaveLength(0);
  await toggle.click();
  await expect.poll(() => livePtyIds(appPage)).toHaveLength(1);
  const panes = appPage.getByRole('region');
  await panes.first().getByRole('button', { name: '向下分屏' }).click();
  await panes
    .nth(1)
    .getByRole('button', { name: /Default Shell/ })
    .click();
  await expect.poll(() => livePtyIds(appPage)).toHaveLength(2);
  const ids = await livePtyIds(appPage);
  const input = panes.first().locator('textarea.xterm-helper-textarea');
  await input.pressSequentially('before-');
  await toggle.click();
  await expect(appPage.getByRole('region')).toHaveCount(0);
  await appPage.keyboard.press('Meta+Shift+k');
  expect(await livePtyIds(appPage)).toEqual(ids);
  await toggle.click();
  await expect(panes).toHaveCount(2);
  await expect(panes.first().locator('.xterm-screen')).toBeVisible();
  expect(await livePtyIds(appPage)).toEqual(ids);
  await input.pressSequentially('after');
  await input.press('Enter');
  expect(
    await appPage.evaluate(() => window.__AITER_E2E__.getSpawnedPtys()[0]?.submittedLines),
  ).toContain('before-after');
});

test('独立 SFTP 浏览根目录变化保留 SSH 会话', async ({ appPage }) => {
  await appPage.goto('/?remoteSftp=1&hostId=aiter%3Aprod-gateway&root=%2Fsrv');
  await expect.poll(() => livePtyIds(appPage)).toHaveLength(1);
  const ids = await livePtyIds(appPage);
  const textarea = appPage.getByRole('region').locator('textarea.xterm-helper-textarea');
  const element = await textarea.elementHandle();
  await textarea.pressSequentially('before-');
  await appPage.evaluate(() =>
    window.__AITER_E2E__.emitTauriEvent('sftp-root-changed', '/srv/next'),
  );
  await expect(
    appPage.locator('[data-focus-scope="sidebar"] [data-tooltip="/srv/next"]'),
  ).toBeVisible();
  await textarea.pressSequentially('after-directory-change');
  await textarea.press('Enter');
  expect(
    await appPage.evaluate(() => window.__AITER_E2E__.getSpawnedPtys()[0]?.submittedLines),
  ).toContain('before-after-directory-change');
  expect(await element?.evaluate((original) => original.isConnected)).toBe(true);
  expect(await livePtyIds(appPage)).toEqual(ids);
});

test('保存后台终端的新输出与清屏后的空缓冲', async ({ appPage }) => {
  await appPage.getByRole('button', { name: /Default Shell/ }).click();
  await expect.poll(() => livePtyIds(appPage)).toHaveLength(1);
  const [id] = await livePtyIds(appPage);
  if (!id) throw new Error('缺少测试终端');
  await appPage.getByRole('button', { name: '新建视图' }).click();
  const write = (text: string) =>
    appPage.evaluate(([pty, chunk]) => window.__AITER_E2E__.emitPtyOutput(pty, chunk), [
      id,
      text,
    ] as const);
  const saved = () =>
    appPage.evaluate(() => {
      window.dispatchEvent(new Event('blur'));
      const leaf = window.__AITER_E2E__.getSavedProjectConfig().lastLayout?.tabs[0]?.root;
      return leaf?.type === 'leaf' ? leaf.ghostTailLines : null;
    });
  await write('\r\nbackground-tail');
  await expect.poll(saved).toContain('background-tail');
  await write('\x1b[2J\x1b[H');
  await expect.poll(saved).toEqual([]);
});

test('光标和键盘设置沿用渲染器，改变窗口大小则通知原终端', async ({ appPage }) => {
  await appPage.getByRole('button', { name: /Default Shell/ }).click();
  await expect.poll(() => livePtyIds(appPage)).toHaveLength(1);
  await appPage.keyboard.press('Meta+,');
  const dialog = appPage.getByRole('dialog', { name: '设置' });
  await dialog.getByRole('button', { name: '通用', exact: true }).click();
  const snapshot = () =>
    appPage.evaluate(
      () =>
        [
          window.__AITER_E2E__.getPtyResizeCount(),
          window.__AITER_E2E__.getCompiledFragmentShaders().length,
        ] as const,
    );
  await appPage.waitForTimeout(250);
  const [resizes, shaders] = await snapshot();
  await dialog.getByRole('button', { name: '竖线' }).click();
  await dialog.getByRole('switch', { name: /Option 键作为 Meta/ }).click();
  await dialog.getByRole('switch', { name: '光标闪烁' }).click();
  await appPage.keyboard.press('Escape');
  await appPage.waitForTimeout(250);
  expect(await snapshot()).toEqual([resizes, shaders]);
  await appPage.setViewportSize({ width: 1030, height: 720 });
  await expect.poll(async () => (await snapshot())[0]).toBeGreaterThan(resizes);
});

test.describe('xterm 同步输出', () => {
  test.use({
    seedOptions: {
      settings: {
        ...createDefaultMockSeed().settings,
        backgroundEnabled: true,
        backgroundPath: '/tmp/fixture.png',
      },
    },
  });
  test('跨写入清屏时保留已经绘制的帧，结束同步才显示新帧', async ({ appPage }) => {
    await appPage.getByRole('button', { name: /Default Shell/ }).click();
    await expect.poll(() => livePtyIds(appPage)).toHaveLength(1);
    const [id] = await livePtyIds(appPage);
    if (!id) throw new Error('缺少测试终端');
    const rows = appPage.locator('.xterm-rows');
    const write = (text: string) =>
      appPage.evaluate(([pty, chunk]) => window.__AITER_E2E__.emitPtyOutput(pty, chunk), [
        id,
        text,
      ] as const);
    await write('\x1b[2J\x1b[Hprevious-frame');
    await expect(rows).toContainText('previous-frame');
    await write('\x1b[?202');
    await write('6h\x1b[2J\x1b[Hnext-frame');
    await appPage.waitForTimeout(100);
    await expect(rows).toContainText('previous-frame', { timeout: 250 });
    await write('\x1b[?2026l');
    await expect(rows).toContainText('next-frame');
    await expect(rows).not.toContainText('previous-frame');
  });
});
