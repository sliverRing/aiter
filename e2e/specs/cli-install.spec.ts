import type { Page } from '@playwright/test';
import type { DetectResult } from '../../src/core/contracts/generated';
import { expect, test } from '../harness/fixtures';
import { createDefaultMockSeed } from '../harness/mockWorkspaceData';

const missing: DetectResult = {
  installed: false,
  status: 'notInstalled',
  binPath: null,
  missingPathDir: null,
};
const outside: DetectResult = {
  installed: true,
  status: 'foundOutsidePath',
  binPath: 'D:\\工具\\codex.exe',
  missingPathDir: 'D:\\工具',
};

function seed(exitCode: number, detected: DetectResult, available = true) {
  return {
    detectMap: { ...createDefaultMockSeed().detectMap, codex: missing },
    install: {
      exitCode,
      detected,
      recipes: [
        {
          presetId: 'codex',
          docsUrl: 'https://developers.openai.com/codex/cli',
          recipes: [
            {
              id: 'codex-npm',
              manager: 'npm',
              label: 'npm',
              command: 'npm install -g @openai/codex',
              available,
              recommended: available,
            },
          ],
        },
      ],
    },
  };
}

async function openInstall(page: Page) {
  await page.getByRole('button', { name: /未安装的工具/ }).click();
  await page.getByRole('button', { name: '一键安装', exact: true }).click();
  return page.getByRole('button', { name: '在终端运行安装' });
}

test.describe('安装成功', () => {
  test.use({ seedOptions: seed(0, outside) });
  test('一键安装完成后在同一分屏打开 Shell，提示确认用户 PATH', async ({ appPage }) => {
    await (await openInstall(appPage)).click();
    await expect(appPage.getByRole('dialog').getByText('添加到用户 PATH')).toBeVisible();
    await expect(appPage.getByText('HKCU\\Environment\\Path')).toBeVisible();
    const ptys = await appPage.evaluate(() => window.__AITER_E2E__.getSpawnedPtys());
    expect(ptys.map((p) => [p.installRecipeId, p.command])).toEqual([
      ['codex-npm', null],
      [null, null],
    ]);
    expect(ptys[0]?.paneId).toBe(ptys[1]?.paneId);
  });
  test('确认写入后可以从 CLI 设置单独撤销该目录', async ({ appPage }) => {
    await (await openInstall(appPage)).click();
    await appPage.getByRole('button', { name: '确认写入' }).click();
    await expect(appPage.getByText(/已写入 HKCU/)).toBeVisible();
    await appPage.locator('[data-activity-rail="true"] button[aria-label="设置"]').click();
    const settings = appPage.getByRole('dialog', { name: '设置', exact: true });
    await settings.getByRole('button', { name: 'CLI 与片段' }).click();
    await expect(settings.getByText('管理 PATH 注册')).toBeVisible();
    await settings.getByRole('button', { name: '撤销此目录的注册' }).click();
    const confirm = appPage.getByRole('dialog', { name: '撤销此目录的注册' });
    await confirm.getByRole('button', { name: '撤销此目录的注册' }).click();
    await expect(settings.getByText('管理 PATH 注册')).toHaveCount(0);
    await expect(settings.getByRole('button', { name: '注册 PATH', exact: true })).toBeVisible();
  });
});

test.describe('安装器退出失败', () => {
  test.use({ seedOptions: seed(7, outside) });
  test('失败后运行其他成功命令不会触发注册', async ({ appPage }) => {
    await (await openInstall(appPage)).click();
    await expect(appPage.getByText('Codex CLI 安装未完成，请查看终端输出')).toBeVisible();
    await expect
      .poll(() => appPage.evaluate(() => window.__AITER_E2E__.getSpawnedPtys().length))
      .toBe(2);
    await appPage.evaluate(() => {
      const shell = window.__AITER_E2E__.getSpawnedPtys().find((p) => p.installRecipeId === null);
      if (shell)
        window.__AITER_E2E__.emitPtyOutput(shell.ptyId, '\x1b]133;C\x07ok\r\n\x1b]133;D;0\x07');
    });
    await expect(appPage.getByText('添加到用户 PATH')).toHaveCount(0);
    await appPage.locator('.terminal-canvas').click({ button: 'right' });
    await appPage.getByRole('button', { name: '查找…', exact: true }).click();
    await appPage.getByPlaceholder('搜索终端输出…').fill('installer-final-line');
    await expect(appPage.locator('[data-pane-search]')).toContainText(/1\s*\/\s*1/);
  });
});

test.describe('退出成功但未找到 CLI', () => {
  test.use({ seedOptions: seed(0, missing) });
  test('重新检测后显示未找到', async ({ appPage }) => {
    await (await openInstall(appPage)).click();
    await expect(appPage.getByText('安装程序已结束，仍未找到 Codex CLI')).toBeVisible();
  });
});

test.describe('缺少安装工具', () => {
  test.use({ seedOptions: seed(0, missing, false) });
  test('保留官方文档与定位入口并禁用运行', async ({ appPage }) => {
    await expect(await openInstall(appPage)).toBeDisabled();
    await expect(appPage.getByRole('button', { name: '查看官方文档' })).toBeEnabled();
    await expect(appPage.getByRole('button', { name: /定位已有路径/ })).toBeEnabled();
    expect(await appPage.evaluate(() => window.__AITER_E2E__.getSpawnedPtys())).toEqual([]);
  });
});
