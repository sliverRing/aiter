import { expect, test } from '../harness/fixtures';

test.describe('Omni Dialogue & Glass Review Bar Flows', () => {
  test('omits free-text input when allowFreeText is false and collapses review bar without losing draft comments', async ({
    appPage,
  }) => {
    await appPage.evaluate(() => {
      window.__AITER_E2E__.emitTauriEvent('omni-dialogue-prompt', {
        requestId: 'e2e-choice-no-free-text',
        paneId: null,
        windowLabel: 'main',
        title: 'Choose deploy action',
        body: 'Confirm before continuing',
        kind: 'choice',
        options: [
          { id: 'plan', label: 'Dry Run Only', description: null, destructive: false },
          { id: 'apply', label: 'Apply Now', description: 'Live step', destructive: true },
        ],
        defaultOptionId: 'plan',
        allowFreeText: false,
        isL2Gate: false,
        timeoutMs: 60_000,
      });
    });

    const dialogueCard = appPage.locator('[data-omni-dialogue="e2e-choice-no-free-text"]');
    await expect(dialogueCard).toBeVisible();
    await expect(dialogueCard.locator('input')).toHaveCount(0);
    await dialogueCard.getByRole('button', { name: /Dry Run Only/ }).click();
    await expect(dialogueCard).toHaveCount(0);

    await appPage.evaluate(() => {
      window.__AITER_E2E__.emitTauriEvent('omni-review-prompt', {
        requestId: 'e2e-review-collapse',
        windowLabel: 'main',
        path: 'batch_resolve.go',
        paths: ['batch_resolve.go'],
        scopeLabel: null,
        worktreeRoot: null,
        baseRef: 'HEAD',
        summary: 'Verify concurrency lock',
        diffMode: false,
        timeoutMs: 120_000,
      });
    });

    const reviewCard = appPage.locator('[data-omni-review="e2e-review-collapse"]');
    await expect(reviewCard).toHaveCount(1);
    await expect(reviewCard).toBeVisible();

    const summaryInput = reviewCard.getByPlaceholder(/审阅总结意见/);
    await summaryInput.fill('Check mutex release path');

    await reviewCard.getByRole('button', { name: '收起审阅条' }).click();
    await expect(reviewCard).toHaveAttribute('data-minimized', 'true');
    await expect(reviewCard.getByRole('button', { name: '展开审阅' })).toBeVisible();

    await reviewCard.getByRole('button', { name: '展开审阅' }).click();
    await expect(reviewCard.getByPlaceholder(/审阅总结意见/)).toHaveValue(
      'Check mutex release path',
    );

    // Escape collapses the review bar instead of discarding draft comments or closing Peek.
    await summaryInput.focus();
    await appPage.keyboard.press('Escape');
    await expect(reviewCard).toHaveAttribute('data-minimized', 'true');

    await reviewCard.getByRole('button', { name: '展开审阅' }).click();
    await expect(reviewCard.getByPlaceholder(/审阅总结意见/)).toHaveValue(
      'Check mutex release path',
    );
    await reviewCard.getByRole('button', { name: '通过', exact: true }).click();
    await expect(reviewCard).toHaveCount(0);
  });
});

test('multiline confirmation feedback and file drops go only to the pending reply', async ({
  appPage,
}) => {
  await expect(appPage.locator('[data-pane-id]').first()).toBeVisible();
  await appPage.evaluate(() => {
    const runtime = (
      window as unknown as {
        __TAURI_INTERNALS__: {
          invoke: (command: string, args: Record<string, unknown>) => Promise<unknown>;
        };
      }
    ).__TAURI_INTERNALS__;
    const previous = runtime.invoke;
    runtime.invoke = async (command, args) => {
      if (command === 'omni_dialogue_reply')
        sessionStorage.setItem('answer', JSON.stringify(args.reply));
      if (command === 'pty_write') sessionStorage.setItem('unexpectedPtyWrite', 'true');
      return previous(command, args);
    };
    window.__AITER_E2E__.emitTauriEvent('omni-dialogue-prompt', {
      requestId: 'e2e-dialogue',
      paneId: null,
      windowLabel: 'main',
      title: 'Apply changes?',
      body: '',
      kind: 'confirm',
      options: [],
      defaultOptionId: null,
      allowFreeText: true,
      isL2Gate: false,
      timeoutMs: 60_000,
    });
  });
  const card = appPage.locator('[data-omni-dialogue="e2e-dialogue"]');
  const editor = card.locator('textarea');
  await editor.fill('先别执行\n等我检查');
  await editor.evaluate((el: HTMLTextAreaElement) =>
    el.setSelectionRange(el.value.length, el.value.length),
  );
  await editor.press('Shift+Enter');
  await expect(editor).toHaveValue('先别执行\n等我检查\n');
  await editor.evaluate((node) => {
    const dataTransfer = new DataTransfer();
    dataTransfer.setData(
      'application/x-aiter-path',
      JSON.stringify({ absPath: '/workspace/demo-service/test.ts', relPath: 'test.ts' }),
    );
    node.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer }));
  });
  await expect(card.getByText('test.ts')).toBeVisible();
  await expect.poll(() => appPage.evaluate(() => sessionStorage.getItem('answer'))).toBeNull();
  await editor.press('Enter');
  await expect(card).toHaveCount(0);
  expect(await appPage.evaluate(() => sessionStorage.getItem('unexpectedPtyWrite'))).toBeNull();
  expect(
    await appPage.evaluate(() => JSON.parse(sessionStorage.getItem('answer') ?? 'null')),
  ).toMatchObject({
    text: '先别执行\n等我检查\n',
    approved: false,
    cancelled: false,
    selectedOptionId: null,
    attachments: [{ path: 'test.ts', scope: 'project' }],
  });
});
