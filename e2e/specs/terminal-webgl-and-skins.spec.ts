import { expect, test } from '../harness/fixtures';

test.describe('WebKit WebGL2 Highp Pipeline, Terminal Protocol & 8-Skin Switching', () => {
  test('activates WebGL2 with upgraded highp fragment shaders and processes DEC 2026 + OSC 7 CWD', async ({
    appPage,
  }) => {
    const pane1 = appPage.locator('[role="region"]').first();
    await expect(pane1).toBeVisible();
    await pane1.getByRole('button', { name: /Default Shell/ }).click();

    const xtermScreen = pane1.locator('.xterm-screen');
    await expect(xtermScreen).toBeVisible();

    await expect
      .poll(() => appPage.evaluate(() => window.__AITER_E2E__.getSpawnedPtys().length))
      .toBe(1);

    const shaders = await appPage.evaluate(() => window.__AITER_E2E__.getCompiledFragmentShaders());
    if (shaders.length > 0) {
      const es300Shaders = shaders.filter((src) => src.includes('#version 300 es'));
      expect(es300Shaders.length).toBeGreaterThan(0);
      for (const src of es300Shaders) {
        expect(src).toContain('precision highp float;');
        expect(src).not.toContain('precision lowp float;');
      }
    }

    // Stream DEC 2026 synchronized CJK frame + OSC 7 CWD update + OSC 133 shell prompt marker
    await appPage.evaluate(() => {
      const pty = window.__AITER_E2E__.getSpawnedPtys()[0];
      if (!pty) return;
      window.__AITER_E2E__.emitPtyOutput(
        pty.ptyId,
        '\x1b[?2026h\x1b]7;file://localhost/workspace/demo-service/internal/service\x07\x1b]133;A\x07中文宽字符零撕裂渲染验证 🚀\r\n\x1b[?2026l',
      );
    });

    // Relative CWD badge in PaneFrame header updates immediately from OSC 7
    await expect(pane1.locator('.skin-pane-header')).toContainText('internal/service');
  });

  test('renders 3-column Appearance skin grid and switches cleanly across new skins with glass on/off', async ({
    appPage,
  }) => {
    await appPage.setViewportSize({ width: 1280, height: 800 });
    const html = appPage.locator('html');
    await expect(html).toHaveAttribute('data-skin', 'obsidian-pro');

    // Open Settings -> verify General has no redundant startup mode toggle, and CLI & Snippets supports inline create/edit
    await appPage.locator('header button[aria-label="设置"]').click();
    const settingsDialog = appPage.getByRole('dialog', { name: '设置' });
    await expect(settingsDialog).toBeVisible();
    await expect(settingsDialog.getByText('启动时打开')).toHaveCount(0);

    await settingsDialog.getByRole('button', { name: 'CLI 与片段' }).click();
    await expect(settingsDialog.getByRole('button', { name: '打开输入框' })).toHaveCount(0);
    await settingsDialog.getByRole('button', { name: '新建片段' }).click();
    await settingsDialog.getByPlaceholder('触发词，如 plan').fill('ship');
    await settingsDialog.getByPlaceholder('标题').fill('发布前自检');
    await settingsDialog
      .getByPlaceholder('正文支持变量：branch、changedFiles、relPath')
      .fill('检查 {{branch}} 构建与签名');
    await settingsDialog.getByRole('button', { name: '保存' }).click();
    await expect(settingsDialog.getByText('/ship')).toBeVisible();
    await expect(settingsDialog.getByText('发布前自检')).toBeVisible();

    // Switch to 外观 and verify 3 cards per row + all 11 skin families rendered
    await settingsDialog.getByRole('button', { name: '外观' }).click();

    const cards = settingsDialog.locator('[data-skin-grid="true"] .skin-preview-card');
    await expect(cards).toHaveCount(11);

    const row0Tops = await Promise.all(
      [0, 1, 2].map(async (i) => Math.round((await cards.nth(i).boundingBox())?.y ?? -1)),
    );
    const row1Top = Math.round((await cards.nth(3).boundingBox())?.y ?? -1);
    expect(row0Tops[0]).toBeGreaterThan(0);
    expect(row0Tops[1]).toBe(row0Tops[0]);
    expect(row0Tops[2]).toBe(row0Tops[0]);
    expect(row1Top).toBeGreaterThan((row0Tops[0] ?? 0) + 60);

    // Click Nordic Frost, Botanical Moss, Rosé Dusk, and Carta E-Ink directly in the 3-column grid
    await settingsDialog.getByText('Nordic Frost').first().click();
    await expect(html).toHaveAttribute('data-skin', 'nordic-frost');
    await expect(html).toHaveAttribute('data-chrome-style', 'frost');

    await settingsDialog.getByText('Botanical Moss').first().click();
    await expect(html).toHaveAttribute('data-skin', 'botanical-moss');
    await expect(html).toHaveAttribute('data-chrome-style', 'moss');

    await settingsDialog.getByText('Rosé Dusk').first().click();
    await expect(html).toHaveAttribute('data-skin', 'rose-dusk');
    await expect(html).toHaveAttribute('data-chrome-style', 'dusk');

    await settingsDialog.getByText('Carta E-Ink').first().click();
    await expect(html).toHaveAttribute('data-skin', 'carta-eink');
    await expect(html).toHaveAttribute('data-chrome-style', 'eink');
    await expect(html).toHaveAttribute('data-mode', 'light');
    await expect(settingsDialog.getByRole('button', { name: '皮肤快切' })).toHaveCount(0);

    // Close Settings and open global Skin Switcher via Cmd+Opt+T shortcut -> select Titanium Field
    await appPage.keyboard.press('Escape');
    await expect(settingsDialog).toBeHidden();
    await appPage.keyboard.press('Meta+Alt+t');
    const dialog = appPage.getByRole('dialog', { name: '切换皮肤' });
    await expect(dialog).toBeVisible();
    await dialog.getByText('Titanium Field').click();

    await expect(html).toHaveAttribute('data-skin', 'titanium-field');
    await expect(html).toHaveAttribute('data-chrome-style', 'field');
    await expect(html).toHaveAttribute('data-glass', 'on');

    const glassOnVars = await appPage.evaluate(() => {
      const style = getComputedStyle(document.documentElement);
      return {
        bgApp: style.getPropertyValue('--bg-app').trim().toUpperCase(),
        accent: style.getPropertyValue('--accent').trim().toUpperCase(),
      };
    });
    expect(glassOnVars.bgApp).toBe('RGB(22 21 20 / 0.86)');
    expect(glassOnVars.accent).toBe('#EB5E28');

    // Toggle glass off via macOS shortcut (Cmd+Opt+G) -> solid anodized instrument panel mode
    await appPage.keyboard.press('Meta+Alt+g');
    await expect(html).toHaveAttribute('data-glass', 'off');
    const glassOffBg = await appPage.evaluate(() =>
      getComputedStyle(document.documentElement).getPropertyValue('--bg-app').trim().toUpperCase(),
    );
    expect(glassOffBg).toBe('RGB(22 21 20 / 1)');

    // Persist across reload
    await appPage.reload();
    await expect(html).toHaveAttribute('data-skin', 'titanium-field');
    await expect(html).toHaveAttribute('data-chrome-style', 'field');
    await expect(html).toHaveAttribute('data-glass', 'off');
  });
});
