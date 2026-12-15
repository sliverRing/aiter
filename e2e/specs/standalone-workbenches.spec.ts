import { expect, test } from '../harness/fixtures';

test.describe('Standalone SSH & Database Workbenches', () => {
  test('renders SSH Workbench (?sshWorkbench=1) and supports global shortcuts & modal escape', async ({
    appPage,
  }) => {
    await appPage.goto('/?sshWorkbench=1');
    await expect(appPage.locator('header')).toBeVisible();

    // Verify Cmd+K opens Command Palette in standalone SSH Workbench and Escape dismisses it
    await appPage.keyboard.press('Meta+k');
    const cmdDialog = appPage.getByRole('dialog');
    await expect(cmdDialog).toBeVisible();
    await appPage.keyboard.press('Escape');
    await expect(cmdDialog).toBeHidden();

    // Verify Cmd+E opens DraftBoxModal in standalone SSH Workbench and Escape dismisses it
    await appPage.keyboard.press('Meta+e');
    const draftTextarea = appPage.getByPlaceholder(/输入内容/);
    await expect(draftTextarea).toBeVisible();
    await appPage.keyboard.press('Escape');
    await expect(draftTextarea).toBeHidden();

    // Verify Cmd+B toggles SSH sidebar without errors
    await appPage.keyboard.press('Meta+b');
    await appPage.keyboard.press('Meta+b');

    // Verify AdaptiveTabBar matches FileSidebar design and never truncates '隧道 & 容器'
    const sidebar = appPage.locator('[data-ssh-workbench-sidebar="true"]');
    await expect(sidebar).toBeVisible();
    const netTab = sidebar.getByRole('tab', { name: '隧道 & 容器' });
    await expect(netTab).toHaveAttribute('data-active', 'false');
    await netTab.click();
    await expect(netTab).toHaveAttribute('data-active', 'true');
    const netLabelTruncated = await netTab.evaluate((btn) => {
      const spans = Array.from(btn.querySelectorAll('span'));
      const labelSpan = spans.at(-1);
      return labelSpan ? labelSpan.scrollWidth > labelSpan.clientWidth + 1 : true;
    });
    expect(netLabelTruncated).toBe(false);

    // Switch back to Hosts tab, verify Git SSH badge never crushes host title & hover has 0px jitter
    await sidebar.getByRole('tab', { name: '主机' }).click();
    const prodCard = sidebar.locator('[data-ssh-host-card="aiter:prod-gateway"]');
    await expect(prodCard).toBeVisible();
    await appPage.mouse.move(700, 400);
    const prodBefore = await prodCard.evaluate((el) => {
      const title = el.querySelector('[data-ssh-host-title="true"]');
      const r = el.getBoundingClientRect();
      const tr = title?.getBoundingClientRect();
      return { cardH: r.height, titleX: tr?.x ?? 0, titleW: tr?.width ?? 0 };
    });
    await prodCard.hover();
    await expect(prodCard.locator('[data-ssh-delete-btn="aiter:prod-gateway"]')).toBeVisible();
    const prodAfter = await prodCard.evaluate((el) => {
      const title = el.querySelector('[data-ssh-host-title="true"]');
      const r = el.getBoundingClientRect();
      const tr = title?.getBoundingClientRect();
      return { cardH: r.height, titleX: tr?.x ?? 0, titleW: tr?.width ?? 0 };
    });
    expect(prodAfter).toEqual(prodBefore);

    // Expand Git SSH fold, trigger auth verify, prove title stays wide and hover has 0px shift
    await sidebar.getByRole('button', { name: /Git SSH/ }).click();
    const giteeCard = sidebar.locator('[data-ssh-host-card="ssh-config:gitee.com"]');
    await expect(giteeCard).toBeVisible();
    await giteeCard.locator('button').first().click();
    const okBadge = giteeCard.locator('[data-ssh-test-badge="ok"]');
    await expect(okBadge).toContainText('659ms · Git SSH');

    await appPage.mouse.move(700, 400);
    const giteeBefore = await giteeCard.evaluate((el) => {
      const title = el.querySelector('[data-ssh-host-title="true"]');
      const badge = el.querySelector('[data-ssh-test-badge="ok"]');
      const cr = el.getBoundingClientRect();
      const tr = title?.getBoundingClientRect();
      const br = badge?.getBoundingClientRect();
      return {
        cardRight: cr.right,
        cardH: cr.height,
        titleX: tr?.x ?? 0,
        titleW: tr?.width ?? 0,
        badgeX: br?.x ?? 0,
        badgeRight: br?.right ?? 0,
      };
    });
    expect(giteeBefore.titleW).toBeGreaterThan(100);
    expect(giteeBefore.badgeRight).toBeLessThanOrEqual(giteeBefore.cardRight);

    await giteeCard.hover();
    const giteeAfter = await giteeCard.evaluate((el) => {
      const title = el.querySelector('[data-ssh-host-title="true"]');
      const badge = el.querySelector('[data-ssh-test-badge="ok"]');
      const cr = el.getBoundingClientRect();
      const tr = title?.getBoundingClientRect();
      const br = badge?.getBoundingClientRect();
      return {
        cardRight: cr.right,
        cardH: cr.height,
        titleX: tr?.x ?? 0,
        titleW: tr?.width ?? 0,
        badgeX: br?.x ?? 0,
        badgeRight: br?.right ?? 0,
      };
    });
    expect(giteeAfter).toEqual(giteeBefore);

    // Verify Appearance Settings dual-variant switcher uses unified SegmentedControl
    await appPage.keyboard.press('Meta+,');
    const settingsDialog = appPage.getByRole('dialog');
    await expect(settingsDialog).toBeVisible();
    await settingsDialog.getByRole('button', { name: '外观' }).click();
    const obsidianSwitch = settingsDialog.locator('[data-skin-grid="true"] [role="tablist"]');
    await expect(obsidianSwitch.locator('.skin-segmented-thumb-inline')).toHaveCount(1);
    await appPage.keyboard.press('Escape');
  });

  test('renders Database Workbench (?dbWorkbench=1) and supports global shortcuts & modal escape', async ({
    appPage,
  }) => {
    await appPage.goto('/?dbWorkbench=1');
    await expect(appPage.locator('header')).toBeVisible();

    // Verify Cmd+K opens Command Palette in standalone Database Workbench
    await appPage.keyboard.press('Meta+k');
    const cmdDialog = appPage.getByRole('dialog');
    await expect(cmdDialog).toBeVisible();
    await appPage.keyboard.press('Escape');
    await expect(cmdDialog).toBeHidden();

    // Verify Cmd+E opens DraftBoxModal in standalone Database Workbench
    await appPage.keyboard.press('Meta+e');
    const draftTextarea = appPage.getByPlaceholder(/输入内容/);
    await expect(draftTextarea).toBeVisible();
    await appPage.keyboard.press('Escape');
    await expect(draftTextarea).toBeHidden();
  });
});

test.describe('Windows 菜单路由（WebKit 模拟 IPC）', () => {
  test.use({ seedOptions: { openProjectOnBoot: false } });
  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'platform', { configurable: true, value: 'Win32' });
    });
  });

  for (const scratch of [false, true]) {
    test(
      scratch ? '临时终端从文件菜单和命令面板请求独立窗口' : '欢迎页从文件菜单在当前窗口打开',
      async ({ appPage }) => {
        if (scratch) {
          await appPage.goto('/?scratch=1');
          await expect(appPage.locator('[data-workspace-main]')).toBeVisible();
        }
        const opens = () =>
          appPage.evaluate(() => window.__AITER_E2E__.getDbCalls().standaloneOpens);
        await appPage
          .locator('[data-win-menubar]')
          .getByRole('button', { name: '文件', exact: true })
          .click();
        await appPage.getByRole('menuitem', { name: '数据库工作台', exact: true }).click();
        const toggle = appPage.locator('[data-db-terminal-toggle]');
        if (!scratch) {
          await expect(toggle).toBeVisible();
          expect(await opens()).toBe(0);
          return;
        }
        await expect.poll(opens).toBe(1);
        await expect(toggle).toHaveCount(0);
        await appPage.keyboard.press('Control+Shift+P');
        const palette = appPage.getByRole('dialog');
        await palette.getByRole('textbox').fill('database workbench');
        await palette.getByRole('button', { name: /打开独立数据库工作台/ }).click();
        await expect.poll(opens).toBe(2);
        await expect(toggle).toHaveCount(0);
      },
    );
  }
});
