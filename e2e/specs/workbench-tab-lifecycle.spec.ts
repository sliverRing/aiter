import type { Page } from '@playwright/test';
import type { DbConnectionConfig, HotExitDbTabEntry } from '../../src/core/contracts/generated';
import { expect, test } from '../harness/fixtures';

const tab = (page: Page, title: string) =>
  page.locator('[data-tab-item="true"]').getByText(title, { exact: true });

test('文件标签切换后保留未保存文本、选区和撤销历史', async ({ appPage }) => {
  const tree = (name: string) =>
    appPage.locator('button.skin-tree-row').getByText(name, { exact: true });
  await tree('internal').click();
  await tree('service').click();
  await tree('batch_resolve.go').click();
  const editor = appPage.locator('.cm-content[contenteditable=true]');
  await editor.click();
  await editor.press('Meta+Home');
  await appPage.keyboard.insertText('unsaved-marker');
  await editor.press('Shift+ArrowLeft');
  await expect.poll(() => appPage.evaluate(() => window.getSelection()?.toString())).toBe('r');
  await tree('delete.go').click();
  await tab(appPage, 'batch_resolve.go').click();
  await expect(editor).toContainText('unsaved-marker');
  await expect(appPage.locator('[data-selection-capsule="true"]')).toBeVisible();
  await editor.focus();
  await expect.poll(() => appPage.evaluate(() => window.getSelection()?.toString())).toBe('r');
  await editor.press('Meta+z');
  await expect(editor).not.toContainText('unsaved-marker');
  await appPage.getByRole('button', { name: '双文件左右对照' }).click();
  await expect(editor).toHaveCount(2);
  const right = editor.nth(1);
  await right.focus();
  await right.press('Meta+Home');
  await right.press('Shift+ArrowRight');
  await tab(appPage, 'delete.go').click();
  await expect(appPage.locator('[data-selection-capsule="true"]').first()).toBeVisible();
  await editor.first().focus();
  await expect.poll(() => appPage.evaluate(() => window.getSelection()?.toString().length)).toBe(1);
});

const connection: DbConnectionConfig = {
  id: 'fixture-db',
  name: 'Fixture',
  engine: 'sqlite',
  envTag: 'dev',
  host: null,
  port: null,
  database: null,
  username: null,
  filePath: '/tmp/fixture.sqlite',
  sslMode: 'disable',
  caCertPath: null,
  sshHostId: null,
  secretRefId: null,
  tlsSecretRefId: null,
  readOnly: false,
  mcpReadonlyAllowed: false,
  pinnedProjectRoots: [],
  workbenchVisible: true,
  redisDb: null,
  extraParams: {},
};
const dbTab = (kind: string, title: string): HotExitDbTabEntry => ({
  kind,
  title,
  connectionId: kind === 'db-redis' ? 'fixture-redis' : connection.id,
  schemaName: null,
  tableName: kind === 'db-table' ? 'items' : null,
  draftSql: kind === 'db-console' ? 'SELECT 1;' : '',
  filtersJson: null,
  sortJson: null,
});
const dbCalls = (page: Page) => page.evaluate(() => window.__AITER_E2E__.getDbCalls());

test.describe('数据库工作面标签', () => {
  test.use({
    seedOptions: {
      database: {
        connections: [connection, { ...connection, id: 'fixture-redis', engine: 'redis' }],
        hotExit: {
          activeRelPath: null,
          isOpen: true,
          presentation: 'expanded',
          dockSide: 'right',
          tabs: [],
          dbTabs: [
            dbTab('db-table', '样例数据'),
            dbTab('db-console', '样例控制台'),
            dbTab('db-redis', '样例键列表'),
          ],
        },
      },
    },
  });

  test('保留原页上的待提交单元格，切回表和 Redis 都不重查', async ({ appPage }) => {
    const cell = appPage.locator('[data-db-cell="0:1"]');
    await expect(cell).toHaveText('original-cell');
    await cell.dblclick();
    await cell.locator('input').fill('staged-cell');
    await cell.locator('input').press('Enter');
    await expect(cell).toHaveAttribute('data-modified', 'true');
    const pages = (await dbCalls(appPage)).pages;
    await tab(appPage, '样例键列表').click();
    await expect(appPage.getByText('fixture-key')).toBeVisible();
    await tab(appPage, '样例数据').click();
    await expect(cell).toHaveText('staged-cell');
    await expect(cell).toHaveAttribute('data-modified', 'true');
    await appPage.getByRole('button', { name: '预览待执行 SQL' }).click();
    await expect(appPage.getByText('UPDATE items SET name = ...')).toBeVisible();
    await tab(appPage, '样例键列表').click();
    await expect(appPage.getByText('fixture-key')).toBeVisible();
    await appPage.waitForTimeout(300);
    expect(await dbCalls(appPage)).toMatchObject({ pages, scans: 1, queries: [] });
  });

  test('提交等待期间切换标签不会重复写入，完成后恢复编辑', async ({ appPage }) => {
    const cell = appPage.locator('[data-db-cell="0:1"]');
    await cell.dblclick();
    await cell.locator('input').fill('first-edit');
    await cell.locator('input').press('Enter');
    const commit = appPage.getByRole('button', { name: /提交变更/ });
    await commit.click();
    await tab(appPage, '样例控制台').click();
    await tab(appPage, '样例数据').click();
    await expect(commit).toBeDisabled();
    await expect(cell.locator('xpath=ancestor::*[@inert]').first()).toBeAttached();
    expect((await dbCalls(appPage)).commits).toBe(1);
    await appPage.evaluate(() => window.__AITER_E2E__.finishCommit());
    await expect(commit).toHaveCount(0);
    await cell.dblclick();
    await cell.locator('input').fill('next-edit');
    await cell.locator('input').press('Enter');
    await expect(cell).toHaveText('next-edit');
    await expect(cell).toHaveAttribute('data-modified', 'true');
  });

  test('读取失败后切回原表或 Redis 可以重新读取', async ({ appPage }) => {
    await expect(appPage.locator('[data-db-cell="0:1"]')).toBeVisible();
    const initialPages = (await dbCalls(appPage)).pages;
    await appPage.evaluate(() => window.__AITER_E2E__.failNextDbRead('page'));
    await appPage.locator('.db-grid-shell button[data-tooltip="刷新结构"]').first().click();
    await expect.poll(async () => (await dbCalls(appPage)).pages).toBe(initialPages + 1);
    await appPage.evaluate(() => window.__AITER_E2E__.failNextDbRead('scan'));
    await tab(appPage, '样例键列表').click();
    await expect.poll(async () => (await dbCalls(appPage)).scans).toBe(1);
    await tab(appPage, '样例数据').click();
    await expect.poll(async () => (await dbCalls(appPage)).pages).toBe(initialPages + 2);
    await tab(appPage, '样例键列表').click();
    await expect(appPage.getByText('fixture-key')).toBeVisible();
    expect((await dbCalls(appPage)).scans).toBe(2);
  });

  test('重复跳转同一主表的不同外键，定位正确的行并保护已有暂存', async ({ appPage }) => {
    const jump = (row: number) => appPage.locator(`[data-db-cell="${row}:2"] button`).click();
    const name = appPage.locator('[data-db-cell="0:1"]');
    await jump(0);
    await expect(name).toHaveText('owner-A');
    await tab(appPage, '样例数据').click();
    await jump(1);
    await expect(name).toHaveText('owner-B');
    await name.dblclick();
    await name.locator('input').fill('staged-owner');
    await name.locator('input').press('Enter');
    await tab(appPage, '样例数据').click();
    await jump(0);
    await appPage.getByRole('dialog').getByRole('button', { name: '取消' }).click();
    await expect(name).toHaveText('staged-owner');
    await expect(name).toHaveAttribute('data-modified', 'true');
  });

  for (const surface of ['console', 'table'] as const) {
    test(`${surface} 切回可取消原查询，后台完成的结果仍属于原标签`, async ({ appPage }) => {
      const title = surface === 'console' ? '样例控制台' : '样例数据';
      const other = surface === 'console' ? '样例数据' : '样例控制台';
      await tab(appPage, title).click();
      if (surface === 'table') {
        const cell = appPage.locator('[data-db-cell="0:1"]');
        await cell.dblclick();
        await cell.locator('input').fill('kept-during-query');
        await cell.locator('input').press('Enter');
        await appPage.locator('[data-tooltip="展开 SQL 输入框"]').click();
      }
      const run = appPage.getByRole('button', { name: '运行全部', exact: true });
      await run.click();
      const first = (await dbCalls(appPage)).queries[0];
      expect(first).toBeDefined();
      await tab(appPage, other).click();
      await tab(appPage, title).click();
      await appPage.getByRole('button', { name: '取消查询' }).click();
      expect((await dbCalls(appPage)).cancellations).toEqual([first?.id]);
      await run.click();
      await tab(appPage, other).click();
      const queries = (await dbCalls(appPage)).queries;
      expect(queries).toHaveLength(2);
      await appPage.evaluate((id) => window.__AITER_E2E__.finishQuery(id), queries[1]?.id ?? '');
      await tab(appPage, title).click();
      await expect(appPage.getByText('finished-query', { exact: true }).first()).toBeVisible();
      await expect(appPage.getByRole('button', { name: '取消查询' })).toHaveCount(0);
      expect((await dbCalls(appPage)).queries).toHaveLength(2);
      if (surface === 'table') {
        await appPage.getByRole('button', { name: '恢复表数据' }).first().click();
        await expect(appPage.locator('[data-db-cell="0:1"]')).toHaveText('kept-during-query');
        await expect(appPage.locator('[data-db-cell="0:1"]')).toHaveAttribute(
          'data-modified',
          'true',
        );
      }
    });
  }

  test('二次确认执行原先选中的语句，即使发起查询的编辑器已经卸载', async ({ appPage }) => {
    await tab(appPage, '样例控制台').click();
    const editor = appPage.locator('.cm-content[contenteditable=true]');
    await editor.fill('DROP TABLE example; SELECT 2;');
    await editor.press('Home');
    await appPage.getByRole('button', { name: '运行选中/当前句' }).click();
    await tab(appPage, '样例数据').click();
    const first = (await dbCalls(appPage)).queries[0];
    expect(first?.sql).toBe('DROP TABLE example');
    await appPage.evaluate((id) => window.__AITER_E2E__.finishQuery(id), first?.id ?? '');
    await appPage.getByRole('button', { name: '确认执行' }).click();
    const again = (await dbCalls(appPage)).queries.at(-1);
    expect(again).toMatchObject({ sql: first?.sql, confirmed: true });
    await appPage.evaluate((id) => window.__AITER_E2E__.finishQuery(id), again?.id ?? '');
  });
});
