import { expect, test } from '../harness/fixtures';

test.describe('Horizontal Tab Strip Real-Viewport Geometry & Wheel UX', () => {
  test('Glass Peek code tabs support vertical mouse-wheel horizontal scroll and click auto-reveal', async ({
    appPage,
  }) => {
    await appPage.setViewportSize({ width: 1080, height: 760 });

    const treeRow = (label: string) =>
      appPage.locator('button.skin-tree-row').filter({ hasText: label }).first();

    await expect(treeRow('internal')).toBeVisible();
    await treeRow('internal').click();
    await treeRow('attendance').click();
    await treeRow('attendance.go').click();

    await treeRow('service').click();
    const serviceFiles = [
      'alarm.go',
      'audit_log.go',
      'batch_resolve.go',
      'current_user.go',
      'delete.go',
      'export_csv.go',
      'quota_guard.go',
      'session_sync.go',
      'webhook_dispatch.go',
    ];
    for (const fileName of serviceFiles) {
      await treeRow(fileName).click();
    }

    await treeRow('api').click();
    await treeRow('v1').click();
    await treeRow('approval.go').click();
    await appPage
      .locator('button.skin-tree-row')
      .filter({ hasText: 'attendance.go' })
      .first()
      .click();

    const peekStrip = appPage.locator('.tab-strip-scroll').filter({
      has: appPage.locator('[data-tab-item="true"]'),
    });
    await expect(peekStrip).toBeVisible();
    await expect(peekStrip.locator('[data-tab-item="true"]')).toHaveCount(12);

    // Duplicate basename disambiguation ("v1/attendance.go" vs "attendance/attendance.go")
    await expect(peekStrip.getByText('v1/attendance.go')).toBeVisible();

    // Real CSS layout engine must report genuine horizontal overflow
    const metricsAfterOpen = await peekStrip.evaluate((el) => ({
      clientWidth: el.clientWidth,
      scrollWidth: el.scrollWidth,
      scrollLeft: el.scrollLeft,
      overflowAttr: el.getAttribute('data-overflow'),
    }));
    expect(metricsAfterOpen.clientWidth).toBeGreaterThan(150);
    expect(metricsAfterOpen.scrollWidth).toBeGreaterThan(metricsAfterOpen.clientWidth + 120);

    // Active last-opened tab should smoothly scroll completely into view
    const activeTab = peekStrip.locator('[data-tab-item="true"][data-active="true"]');
    await expect
      .poll(async () => {
        const sBox = await peekStrip.boundingBox();
        const aBox = await activeTab.boundingBox();
        if (!sBox || !aBox) return false;
        return aBox.x >= sBox.x - 2 && aBox.x + aBox.width <= sBox.x + sBox.width + 2;
      })
      .toBe(true);
    const stripBox = await peekStrip.boundingBox();
    expect(stripBox).not.toBeNull();

    // Hover over Peek tab strip and use desktop vertical mouse wheel (deltaX=0, deltaY=-2200 / +260)
    if (stripBox) {
      await appPage.mouse.move(stripBox.x + stripBox.width / 2, stripBox.y + stripBox.height / 2);
    }
    await appPage.mouse.wheel(0, -2200);
    await expect.poll(() => peekStrip.evaluate((el) => el.scrollLeft)).toBeLessThan(20);
    await expect(peekStrip).toHaveAttribute('data-overflow', 'right');

    await appPage.mouse.wheel(0, 260);
    const midScrollLeft = await peekStrip.evaluate((el) => el.scrollLeft);
    expect(midScrollLeft).toBeGreaterThan(100);
    await expect(peekStrip).toHaveAttribute('data-overflow', /^(both|left)$/);

    // Scroll back to 0 so the last tab is clipped off-screen, then activate it from FileSidebar
    await peekStrip.evaluate((el) => {
      el.scrollLeft = 0;
    });
    await expect.poll(() => peekStrip.evaluate((el) => el.scrollLeft)).toBe(0);

    await treeRow('webhook_dispatch.go').click();
    await expect.poll(() => peekStrip.evaluate((el) => el.scrollLeft)).toBeGreaterThan(80);

    const revealedTab = peekStrip
      .locator('[data-tab-item="true"]')
      .filter({ hasText: 'webhook_dispatch.go' });
    await expect
      .poll(async () => {
        const rBox = await revealedTab.boundingBox();
        const sBox = await peekStrip.boundingBox();
        if (!rBox || !sBox) return false;
        return rBox.x >= sBox.x - 2 && rBox.x + rBox.width <= sBox.x + sBox.width + 4;
      })
      .toBe(true);
  });

  test('Titlebar terminal tabs support overflow fade, vertical mouse-wheel scroll, and keep New Tab button reachable', async ({
    appPage,
  }) => {
    await appPage.setViewportSize({ width: 1024, height: 720 });

    const newTabBtn = appPage.locator('header button[aria-label="新建视图"]');
    await expect(newTabBtn).toBeVisible();

    for (let i = 0; i < 12; i += 1) {
      await newTabBtn.click();
    }

    const titlebarStrip = appPage.locator('header .tab-strip-scroll');
    const tabItems = titlebarStrip.locator('[data-strip-item]');
    await expect(tabItems).toHaveCount(13);

    // New Tab (+) button must never be pushed outside the window viewport
    const plusBox = await newTabBtn.boundingBox();
    expect(plusBox).not.toBeNull();
    if (plusBox) {
      expect(plusBox.x + plusBox.width).toBeLessThanOrEqual(1024);
    }

    const geom = await titlebarStrip.evaluate((el) => ({
      clientWidth: el.clientWidth,
      scrollWidth: el.scrollWidth,
      scrollLeft: el.scrollLeft,
    }));
    expect(geom.scrollWidth).toBeGreaterThan(geom.clientWidth + 100);
    expect(geom.scrollLeft).toBeGreaterThan(50);

    const stripBox = await titlebarStrip.boundingBox();
    expect(stripBox).not.toBeNull();
    if (stripBox) {
      await appPage.mouse.move(stripBox.x + stripBox.width / 2, stripBox.y + stripBox.height / 2);
    }

    // Wheel up (negative deltaY) scrolls left toward the first tab
    await appPage.mouse.wheel(0, -800);
    await expect.poll(() => titlebarStrip.evaluate((el) => el.scrollLeft)).toBeLessThan(15);
    await expect(titlebarStrip).toHaveAttribute('data-overflow', 'right');

    // Wheel down (positive deltaY) scrolls right toward later tabs
    await appPage.mouse.wheel(0, 320);
    await expect.poll(() => titlebarStrip.evaluate((el) => el.scrollLeft)).toBeGreaterThan(120);
  });
});
