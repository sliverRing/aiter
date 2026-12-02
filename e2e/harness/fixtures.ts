import { test as base, expect, type Page } from '@playwright/test';

import { createDefaultMockSeed, type MockHarnessSeed } from './mockWorkspaceData';
import { installTauriHarness } from './tauriMockInit';

export interface AiterFixtures {
  seedOptions: Partial<MockHarnessSeed>;
  appPage: Page;
}

export const test = base.extend<AiterFixtures>({
  seedOptions: [{}, { option: true }],
  appPage: async ({ page, seedOptions }, use) => {
    const uncaughtErrors: string[] = [];
    page.on('pageerror', (err) => {
      uncaughtErrors.push(err.stack || err.message);
    });

    const seed = createDefaultMockSeed(seedOptions);
    await page.addInitScript(installTauriHarness, seed);
    await page.goto('/');

    await use(page);

    expect(uncaughtErrors, 'Uncaught runtime page errors detected during E2E test').toEqual([]);
  },
});

export { expect };
