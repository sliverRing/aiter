import { expect, test } from '../harness/fixtures';

test('idle project focus notifications do not restart Git', async ({ appPage }) => {
  const statusCount = () => appPage.evaluate(() => window.__AITER_E2E__.getGitStatusCount());
  await expect.poll(statusCount).toBeGreaterThan(0);
  await appPage.clock.install();
  await appPage.evaluate(() => {
    window.dispatchEvent(new Event('blur'));
    window.dispatchEvent(new Event('focus'));
  });
  await appPage.clock.runFor(1500);
  const baseline = await statusCount();
  await appPage.evaluate(() => {
    for (let i = 0; i < 8; i++) window.dispatchEvent(new Event('focus'));
  });
  await appPage.clock.runFor(1500);
  expect(await statusCount()).toBe(baseline);

  await appPage.evaluate(() => {
    for (let i = 0; i < 8; i++) {
      window.dispatchEvent(new Event('blur'));
      window.dispatchEvent(new Event('focus'));
    }
  });
  await appPage.clock.runFor(1500);
  expect(await statusCount()).toBe(baseline + 1);
  await appPage.clock.runFor(5000);
  expect(await statusCount()).toBe(baseline + 1);

  await appPage.evaluate(() => {
    window.__AITER_E2E__.emitTauriEvent('git-status-changed', { projectRoot: '/closed/project' });
  });
  expect(await statusCount()).toBe(baseline + 1);
  await appPage.evaluate(() => {
    const bridge = window.__AITER_E2E__;
    bridge.emitTauriEvent('git-status-changed', {
      projectRoot: bridge.getSavedProjectConfig().path,
    });
  });
  await expect.poll(statusCount).toBe(baseline + 2);
});

test.describe('Git branch and worktree popover', () => {
  const worktrees = Array.from({ length: 20 }, (_, index) => ({
    path: `/workspace/worktree-${index}`,
    branch: `feature-${index}`,
    headShort: '97a36c0',
    isCurrent: false,
    isBare: false,
  }));
  test.use({
    viewport: { width: 820, height: 540 },
    seedOptions: {
      gitBranches: {
        currentBranch: 'main',
        branches: [
          { name: 'main', isCurrent: true, upstream: 'origin/main', lastCommitSubject: '' },
        ],
        worktrees,
      },
    },
  });

  test('fits the asynchronously loaded worktree list above the footer and scrolls to the last row', async ({
    appPage,
  }) => {
    const trigger = appPage.getByRole('button', { name: /^main$/ });
    await trigger.click();
    const menu = appPage.getByRole('menu', { name: '分支与 Worktree' });
    const lastRow = menu.getByRole('button', { name: /worktree-19/ });
    await expect(lastRow).toBeAttached();
    const triggerTop = await trigger.evaluate((el) => el.getBoundingClientRect().top);
    await expect
      .poll(() => menu.evaluate((el) => el.getBoundingClientRect().bottom))
      .toBeLessThanOrEqual(triggerTop);
    await lastRow.scrollIntoViewIfNeeded();
    await expect(lastRow).toBeInViewport({ ratio: 1 });
    await expect(menu).toBeInViewport({ ratio: 1 });
  });
});

test.describe('Git Smart Commit, Diverged Force-With-Lease, Stash & Search-Replace Flows', () => {
  test('completes unstaged smart commit via Cmd+Enter, push, amend divergence recovery, and branch creation', async ({
    appPage,
  }) => {
    const changesTab = appPage.getByRole('tab', { name: /变更/ });
    await changesTab.click();
    await expect(changesTab).toHaveAttribute('data-active', 'true');

    // Unstaged file exists; typing a commit message enables Smart Stage & Commit without manual '+'
    await expect(appPage.getByText('batch_resolve.go')).toBeVisible();
    const msgInput = appPage.getByPlaceholder(/输入提交说明/);
    await msgInput.fill('feat: smart stage commit');

    const commitBtn = appPage.getByRole('button', { name: '暂存并提交 (1)' });
    await expect(commitBtn).toBeEnabled();

    // Press Cmd+Enter inside commit message box -> stages all + commits cleanly
    await msgInput.press('Meta+Enter');
    await expect(appPage.getByText('无未提交变更')).toBeVisible();

    const pushBtn = appPage.getByRole('button', { name: /推送/ });
    await expect(pushBtn).toContainText('↑1');
    await pushBtn.click();
    await expect(pushBtn).not.toContainText('↑1');

    // Amend already-pushed commit -> prompts secondary confirmation before rewriting pushed history
    await appPage.getByRole('button', { name: 'Amend', exact: true }).click();
    await expect(msgInput).toHaveValue('feat: smart stage commit');
    await msgInput.fill('feat: smart stage commit (amended)');
    await appPage.getByRole('button', { name: '提交', exact: true }).click();
    await expect(appPage.getByText('改写已推送的提交？')).toBeVisible();
    await appPage.getByRole('button', { name: '继续 Amend' }).click();

    await expect(pushBtn).toContainText('↑1');
    await expect(appPage.getByRole('button', { name: /拉取/ })).toContainText('↓1');

    // Push hits non-fast-forward -> prompts safe --force-with-lease confirmation
    await pushBtn.click();
    await expect(appPage.getByText('远端分支已分叉，安全强推？')).toBeVisible();
    await appPage.getByRole('button', { name: '安全强推' }).click();

    await expect(pushBtn).not.toContainText('↑1');
    const syncHistory = await appPage.evaluate(() => window.__AITER_E2E__.getGitSyncHistory());
    expect(syncHistory).toEqual(['push', 'push', 'pushForceWithLease']);

    // Create & checkout a new branch from footer popover
    await appPage.getByRole('button', { name: /^main$/ }).click();
    const branchInput = appPage.getByPlaceholder('基于 HEAD 新建分支…');
    await branchInput.fill('feat/e2e-live');
    await appPage.getByRole('button', { name: '创建', exact: true }).click();
    await expect(appPage.getByRole('button', { name: /^feat\/e2e-live$/ })).toBeVisible();
  });

  test('runs global search & replace, stash save/pop, and commit history diff peek', async ({
    appPage,
  }) => {
    // Global search & batch replace
    await appPage.getByRole('tab', { name: '搜索' }).click();
    const searchInput = appPage.getByPlaceholder('全文搜索关键词或正则…');
    await searchInput.fill('CheckQuota');
    await expect(appPage.getByText('quota_guard.go')).toBeVisible();

    await appPage.getByRole('button', { name: '展开或收起替换栏' }).click();
    await appPage.getByPlaceholder('替换为…').fill('VerifyQuota');
    await appPage.getByRole('button', { name: '全部替换' }).click();
    await appPage.getByRole('dialog').getByRole('button', { name: '替换', exact: true }).click();

    // Switch to Changes tab -> verify both modified files appear -> stash save & pop
    await appPage.getByRole('tab', { name: /变更/ }).click();
    await expect(appPage.getByText('quota_guard.go')).toBeVisible();

    await appPage.getByRole('button', { name: '新建贮藏' }).click();
    const stashInput = appPage.getByPlaceholder('贮藏备注（可选）…');
    await stashInput.fill('wip-quota');
    await stashInput.press('Enter');
    await expect(appPage.getByText('wip-quota')).toBeVisible();
    await expect(appPage.getByText('无未提交变更')).toBeVisible();

    const stashRow = appPage.getByText('wip-quota').locator('..').locator('..');
    await stashRow.hover();
    await stashRow.getByRole('button', { name: '弹出' }).click();
    await expect(appPage.getByText('quota_guard.go')).toBeVisible();

    // Expand Recent Commits -> inspect commit diff in Glass Peek
    await appPage.getByRole('button', { name: '最近提交' }).click();
    await appPage.getByRole('button', { name: /97a36c0/ }).click();
    await appPage.getByRole('button', { name: /README\.md/ }).click();
    await expect(appPage.getByText('README.md').first()).toBeVisible();
  });
});
