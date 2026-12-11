import type { Page } from '@playwright/test';

import type { PeerLinkStatusSnapshot } from '../../src/core/contracts/generated';
import { expect, test } from '../harness/fixtures';

const status: PeerLinkStatusSnapshot = {
  enabled: true,
  nodeId: 'local',
  shortId: 'LOCAL',
  displayName: 'Mac',
  platform: 'macos',
  quicPort: 47501,
  localIps: [],
  quickConnectCode: null,
  discoveredPeers: [],
  recentBeams: [],
  activePairing: null,
  trustedPeers: [
    {
      nodeId: 'remote',
      shortId: 'PEER',
      displayName: 'Studio',
      platform: 'windows',
      connected: true,
      connectionState: 'live',
      signatureValid: true,
      scope: 'own-device',
      rttMs: 8,
      kvmEdge: 'right',
      kvmOffset: 0,
      kvmModifierProfile: 'mac-intuition',
      peerScreenWidth: 1920,
      peerScreenHeight: 1080,
      trustedAt: '',
      expiresAt: null,
      lastAddr: null,
    },
  ],
  kvm: {
    supported: true,
    accessibilityGranted: false,
    listenEventGranted: true,
    postEventGranted: true,
    enabled: false,
    daemonRunning: false,
    backendKind: 'macos',
    datagramFallbackActive: false,
    activeTargetNodeId: null,
    activeTargetName: null,
    cursorLocked: false,
    protectedCorners: [],
    localScreenWidth: 1920,
    localScreenHeight: 1080,
    captureIssue: null,
    edgeDwellMs: 40,
    highLatencyMode: false,
    autoClipboardSync: true,
    clipboardIncludeImage: true,
    scrollReverse: false,
    scrollScalePercent: 100,
  },
};

async function connectTestDevice(page: Page) {
  await expect(page.getByRole('button', { name: /多设备互联与无界键鼠/ })).toBeVisible();
  await page.evaluate((snapshot) => {
    const runtime = (
      window as unknown as {
        __TAURI_INTERNALS__: {
          invoke: (command: string, args: Record<string, unknown>) => Promise<unknown>;
        };
      }
    ).__TAURI_INTERNALS__;
    const previous = runtime.invoke;
    let loginEnabled = false;
    const sync = () =>
      window.__AITER_E2E__.emitTauriEvent('peer-link-updated', structuredClone(snapshot));
    runtime.invoke = async (command, args) => {
      switch (command) {
        case 'peer_link_get_status':
          return structuredClone(snapshot);
        case 'peer_link_set_protected_corner': {
          const corner = args.corner as (typeof snapshot.kvm.protectedCorners)[number];
          snapshot.kvm.protectedCorners = snapshot.kvm.protectedCorners.filter(
            (item) => item !== corner,
          );
          if (args.enabled) snapshot.kvm.protectedCorners.push(corner);
          sync();
          return structuredClone(snapshot.kvm);
        }
        case 'peer_link_panic_disconnect':
          sessionStorage.setItem('test-disconnected', 'true');
          throw new Error('Unexpected disconnect');
        case 'peer_link_check_accessibility':
          return {
            ...snapshot.kvm,
            accessibilityGranted: sessionStorage.getItem('grant-test-accessibility') === 'true',
          };
        case 'platform_get_login_startup':
          return loginEnabled ? 'enabled' : 'disabled';
        case 'platform_set_login_startup':
          loginEnabled = args.enabled === true;
          sessionStorage.setItem('set-test-login', String(loginEnabled));
          return loginEnabled ? 'enabled' : 'disabled';
        case 'platform_take_login_startup_offer':
          return true;
        default:
          return previous(command, args);
      }
    };
    sync();
  }, status);
}

for (const workspace of ['欢迎页', '项目页'] as const) {
  test.describe(workspace, () => {
    test.use({ seedOptions: { openProjectOnBoot: workspace === '项目页' } });
    test('clicking live latency opens Peer Link and keeps the device connected', async ({
      appPage,
    }) => {
      await connectTestDevice(appPage);
      const button = appPage.getByRole('button', { name: /1 台互联.*8 ms/ });
      await expect(button).toBeVisible();
      await expect(appPage.getByRole('button', { name: '断开', exact: true })).toHaveCount(0);
      await appPage.evaluate(() =>
        window.__AITER_E2E__.emitTauriEvent('peer-link-latency', { nodeId: 'remote', rttMs: 13 }),
      );
      await appPage.getByText('13 ms', { exact: true }).click();
      const dialog = appPage.getByRole('dialog');
      await expect(dialog).toBeVisible();
      expect(await appPage.evaluate(() => sessionStorage.getItem('test-disconnected'))).toBeNull();
      await expect(dialog.getByRole('button', { name: '断开全部连接' })).toBeVisible();
      await expect(appPage.getByRole('button', { name: '授权辅助功能' })).toBeVisible();
      await appPage.getByRole('button', { name: '授权辅助功能' }).click();
      await expect(appPage.getByText('等待辅助功能授权')).toBeVisible();
      await appPage.evaluate(() => {
        sessionStorage.setItem('grant-test-accessibility', 'true');
        window.dispatchEvent(new Event('focus'));
      });
      await expect(appPage.getByText('等待辅助功能授权')).toHaveCount(0);
    });
  });
}

test('display layout omits captions and beam devices align with the send cards', async ({
  appPage,
}) => {
  await connectTestDevice(appPage);
  await appPage.getByRole('button', { name: /1 台互联.*8 ms/ }).click();
  const dialog = appPage.getByRole('dialog');
  await expect(dialog.locator('[data-kvm-drop-edge="right"]')).toContainText('Studio');
  expect.soft(await dialog.getByText('多屏空间排列', { exact: true }).count()).toBe(0);
  expect.soft(await dialog.getByText(/长按屏幕拖动/).count()).toBe(0);

  await dialog.getByRole('button', { name: '跨机空投' }).click();
  const device = dialog.getByRole('button', { name: /Studio/ });
  const sendFiles = dialog.getByRole('button', { name: /发送本地文件/ });
  await expect(device).toBeVisible();
  await expect(sendFiles).toBeVisible();
  expect.soft(await dialog.getByText('投递目标', { exact: true }).count()).toBe(0);
  const [deviceLeft, cardLeft] = await Promise.all(
    [device, sendFiles].map((item) => item.evaluate((el) => el.getBoundingClientRect().left)),
  );
  expect(deviceLeft).toBe(cardLeft);
});

test('login startup is opt-in in the pairing panel and reflects the Advanced switch', async ({
  appPage,
}) => {
  await connectTestDevice(appPage);
  await appPage.evaluate(() =>
    window.__AITER_E2E__.emitTauriEvent('peer-link-paired', 'shared-pane'),
  );
  const offer = appPage.getByText('设备已连接，是否启用开机自启功能，保证下次登录后实时连接？');
  await expect(offer).toHaveCount(0);
  await appPage.evaluate(() =>
    window.__AITER_E2E__.emitTauriEvent('peer-link-paired', 'own-device'),
  );
  await expect(offer).toBeVisible();
  expect(await appPage.evaluate(() => sessionStorage.getItem('set-test-login'))).toBeNull();
  await appPage.getByRole('button', { name: '开启', exact: true }).click();
  await expect(offer).toHaveCount(0);
  await appPage.keyboard.press('Escape');
  await appPage.getByRole('button', { name: '设置', exact: true }).first().click();
  await appPage.getByRole('button', { name: '高级', exact: true }).click();
  const toggle = appPage.getByRole('switch', { name: '开机自启' });
  await expect(toggle).toBeChecked();
  await toggle.click();
  await expect(toggle).not.toBeChecked();
});

test('each local corner can be protected independently inside Peer Link', async ({ appPage }) => {
  await connectTestDevice(appPage);
  await appPage.getByRole('button', { name: /1 台互联.*8 ms/ }).click();
  const dialog = appPage.getByRole('dialog');
  const group = dialog.getByRole('group', { name: '禁止从本机这些角落跨屏' });
  await expect(group).toHaveCount(0);
  await dialog.getByRole('button', { name: '控制设置' }).click();
  await expect(group.getByRole('switch', { checked: false })).toHaveCount(4);
  const left = group.getByRole('switch', { name: '左下角' });
  await left.click();
  await expect(left).toBeChecked();
  await expect(group.getByRole('switch', { checked: false })).toHaveCount(3);
  await left.click();
  await expect(left).not.toBeChecked();
});
