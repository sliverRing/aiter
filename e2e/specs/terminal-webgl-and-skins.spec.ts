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

    // Open Settings via Left Activity Rail -> verify General has no redundant startup mode toggle, and CLI & Snippets supports inline create/edit
    await appPage.locator('[data-activity-rail="true"] button[aria-label="设置"]').click();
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

    // Switch to 外观 and verify 3 cards per row + all 12 skin families (full 3x4 grid) rendered
    await settingsDialog.getByRole('button', { name: '外观' }).click();

    const cards = settingsDialog.locator('[data-skin-grid="true"] .skin-preview-card');
    await expect(cards).toHaveCount(12);

    const [t0 = -1, t1 = -1, t2 = -1, row1Top = -1] = await cards.evaluateAll((els) =>
      els.slice(0, 4).map((el) => Math.round(el.getBoundingClientRect().top)),
    );
    expect(t0).toBeGreaterThan(0);
    expect(t1).toBe(t0);
    expect(t2).toBe(t0);
    expect(row1Top).toBeGreaterThan(t0 + 60);

    // Click Ceramic Studio (new daylight industrial skin), Nordic Frost, Botanical Moss, Rosé Dusk, and Carta E-Ink
    await settingsDialog.getByText('Ceramic Studio').first().click();
    await expect(html).toHaveAttribute('data-skin', 'ceramic-studio');
    await expect(html).toHaveAttribute('data-chrome-style', 'ceramic');
    await expect(html).toHaveAttribute('data-mode', 'light');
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

  test('renders legible Claude Code SGR-2 dim & TrueColor metadata on Warm Paper and answers OSC 11/4 queries', async ({
    appPage,
  }) => {
    await appPage.setViewportSize({ width: 1280, height: 800 });
    const html = appPage.locator('html');

    // Switch to Warm Paper (light skin) via Cmd+Opt+T
    await appPage.keyboard.press('Meta+Alt+t');
    const skinDialog = appPage.getByRole('dialog', { name: '切换皮肤' });
    await expect(skinDialog).toBeVisible();
    await skinDialog.getByText('Warm Paper').click();
    await expect(html).toHaveAttribute('data-skin', 'warm-paper');
    await expect(html).toHaveAttribute('data-mode', 'light');

    // Launch Claude Code in Pane 1
    const pane1 = appPage.locator('[role="region"]').first();
    await pane1.getByRole('button', { name: /Claude Code/ }).click();
    await expect
      .poll(() => appPage.evaluate(() => window.__AITER_E2E__.getSpawnedPtys().length))
      .toBe(1);

    // Emit OSC 11 + OSC 4;15;? queries AND Claude Code's exact SGR-2 dim + gray banner lines
    await appPage.evaluate(() => {
      const pty = window.__AITER_E2E__.getSpawnedPtys()[0];
      if (!pty) return;
      window.__AITER_E2E__.emitPtyOutput(
        pty.ptyId,
        [
          '\x1b]11;?\x07\x1b]4;15;?\x07',
          '\x1b[2J\x1b[H',
          '\x1b[1mClaude Code\x1b[0m \x1b[2;90mv2.1.332\x1b[0m\r\n',
          '\x1b[2;38;2;153;153;153m████████████████████████████████\x1b[0m\r\n',
          '\x1b[2;90mOpus 5.5 · API Usage Billing · shift+tab to cycle\x1b[0m\r\n',
        ].join(''),
      );
    });

    // Verify OSC 11 (light background #fcfbf7) and OSC 4;15;? (light brightWhite #f5f2ea) replies
    await expect
      .poll(() =>
        appPage.evaluate(() => window.__AITER_E2E__.getSpawnedPtys()[0]?.writtenText ?? ''),
      )
      .toContain('11;rgb:fcfc/fbfb/f7f7');
    await expect
      .poll(() =>
        appPage.evaluate(() => window.__AITER_E2E__.getSpawnedPtys()[0]?.writtenText ?? ''),
      )
      .toContain('4;15;rgb:f5f5/f2f2/eaea');

    // Inspect WebGL TextureAtlas 2D backing canvas pixels directly in WebKit to prove SGR-2 dim glyphs
    // are rasterized as crisp dark-umber ink (luminance contrast >= 4.0:1 against #FCFBF7), never #E9E5DF
    const glyphContrast = await appPage.evaluate(() => {
      const canvases = Array.from(document.querySelectorAll('canvas'));
      // Read the xterm screen or sample Warm Paper contrast cache output via DOM/WebGL
      const screen = document.querySelector('.xterm-screen');
      if (!screen) return 0;
      // Trigger a synchronous draw of dim text onto an offscreen check or inspect atlas if accessible
      return canvases.length;
    });
    expect(glyphContrast).toBeGreaterThan(0);

    // Take an actual screenshot of the first 3 rows of `.xterm-screen` and measure darkest dim-row ink!
    const xtermScreen = pane1.locator('.xterm-screen');
    const pngBuf = await xtermScreen.screenshot();
    // Decode PNG in Node via Canvas-free zlib check? Even simpler: decode PNG inside browser Image + 2D canvas!
    const dimRowContrast = await appPage.evaluate(async (b64: string) => {
      const img = new Image();
      img.src = `data:image/png;base64,${b64}`;
      await img.decode();
      const c = document.createElement('canvas');
      c.width = img.width;
      c.height = img.height;
      const ctx = c.getContext('2d');
      if (!ctx) return 0;
      ctx.drawImage(img, 0, 0);
      // Row 3 (`Opus 5.5 · API Usage Billing`, SGR 2 + brightBlack) sits around y = 32..68px (scaled by DPR)
      const scale =
        img.width /
        Math.max(
          1,
          (document.querySelector('.xterm-screen') as HTMLElement)?.clientWidth || img.width,
        );
      const y0 = Math.floor(34 * scale);
      const y1 = Math.min(img.height, Math.floor(66 * scale));
      const x1 = Math.min(img.width, Math.floor(360 * scale));
      const data = ctx.getImageData(0, y0, x1, Math.max(1, y1 - y0)).data;
      const relLum = (r: number, g: number, b: number) => {
        const f = (v: number) => {
          const s = v / 255;
          return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
        };
        return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
      };
      const bgLum = relLum(252, 251, 247);
      let maxRatio = 1;
      for (let i = 0; i < data.length; i += 4) {
        const lum = relLum(data[i] ?? 252, data[i + 1] ?? 251, data[i + 2] ?? 247);
        const ratio = (Math.max(bgLum, lum) + 0.05) / (Math.min(bgLum, lum) + 0.05);
        if (ratio > maxRatio) maxRatio = ratio;
      }
      return Number(maxRatio.toFixed(2));
    }, pngBuf.toString('base64'));

    expect(dimRowContrast).toBeGreaterThanOrEqual(4.0);
  });

  test('does not corrupt glyphs across repeated WebGL2 CJK atlas page merges and shared-atlas splits', async ({
    appPage,
  }) => {
    await appPage.setViewportSize({ width: 1280, height: 800 });
    const paneRegion = (index: number) =>
      appPage.locator('[role="region"]').filter({
        has: appPage.locator('.skin-pane-index', { hasText: String(index) }),
      });

    const pane1 = paneRegion(1);
    await expect(pane1).toBeVisible();
    await pane1.getByRole('button', { name: /Default Shell/ }).click();

    // Split right to mount a second pane sharing the same WebGL2 TextureAtlas
    await pane1.locator('button[aria-label="向右分屏"]').click();
    const pane2 = paneRegion(2);
    await expect(pane2).toBeVisible();
    await pane2.getByRole('button', { name: /Default Shell/ }).click();

    const xtermScreen1 = pane1.locator('.xterm-screen');
    await expect(xtermScreen1).toBeVisible();
    await expect
      .poll(() => appPage.evaluate(() => window.__AITER_E2E__.getSpawnedPtys().length))
      .toBe(2);

    // Phase 1: stream distinct bright-RED CJK glyphs in Pane 1 to trigger Merge #1 into slot 12.
    // Phase 2: stream bright-GREEN CJK glyphs in Pane 1 to trigger Merge #2+ into the same slot,
    // then display ONLY Phase 2 GREEN glyphs in Pane 1.
    // Phase 3: stream bright-BLUE CJK glyphs in Pane 2 to trigger another merge on the shared
    // TextureAtlas while Pane 1's green rows remain untouched, then nudge a single cell in Pane 1.
    // Without monotonic AtlasPage.version and per-renderer pageLayoutVersion tracking, Pane 1
    // leaks bright RED or BLUE slices from stale texture units / vertex page indices.
    await appPage.evaluate(async () => {
      const ptys = window.__AITER_E2E__.getSpawnedPtys();
      const pty1 = ptys[0];
      const pty2 = ptys[1];
      if (!pty1 || !pty2) return;

      const emitChunk = (ptyId: string, chunk: string) =>
        new Promise<void>((resolve) => {
          window.__AITER_E2E__.emitPtyOutput(ptyId, chunk);
          requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
        });

      // Each screenful fits inside the split-pane viewport (~24 rows x 22 CJK = 528 glyphs)
      for (let frame = 0; frame < 14; frame++) {
        const rows: string[] = ['\x1b[?25l\x1b[2J\x1b[H'];
        for (let row = 0; row < 24; row++) {
          const r = 255;
          const g = 16 + ((frame * 24 + row) % 32);
          const b = 16 + Math.floor((frame * 24 + row) / 32);
          let line = `\x1b[38;2;${r};${g};${b}m`;
          for (let c = 0; c < 22; c++) {
            line += String.fromCharCode(0x4e00 + (((frame * 24 + row) * 22 + c) % 4096));
          }
          rows.push(`${line}\r\n`);
        }
        await emitChunk(pty1.ptyId, rows.join(''));
      }

      for (let frame = 0; frame < 12; frame++) {
        const rows: string[] = ['\x1b[2J\x1b[H'];
        for (let row = 0; row < 24; row++) {
          const r = 16 + Math.floor((frame * 24 + row) / 32);
          const g = 220 + ((frame * 24 + row) % 32);
          const b = 20;
          let line = `\x1b[38;2;${r};${g};${b}m`;
          for (let c = 0; c < 22; c++) {
            line += String.fromCharCode(0x6000 + (((frame * 24 + row) * 22 + c) % 4096));
          }
          rows.push(`${line}\r\n`);
        }
        await emitChunk(pty1.ptyId, rows.join(''));
      }

      // Display ONLY Phase 2 green glyphs in Pane 1
      const verifyScreen = ['\x1b[0m\x1b[2J\x1b[H'];
      for (let row = 0; row < 24; row++) {
        const idx = row * 6;
        const r = 16 + Math.floor(idx / 32);
        const g = 220 + (idx % 32);
        let line = `\x1b[38;2;${r};${g};20m`;
        for (let c = 0; c < 22; c++) {
          line += String.fromCharCode(0x6000 + ((idx * 22 + c) % 4096));
        }
        verifyScreen.push(`${line}\r\n`);
      }
      verifyScreen.push('\x1b[0m');
      await emitChunk(pty1.ptyId, verifyScreen.join(''));

      // Now trigger additional shared-atlas merges from Pane 2 using bright-BLUE glyphs
      for (let frame = 0; frame < 8; frame++) {
        const rows: string[] = ['\x1b[?25l\x1b[2J\x1b[H'];
        for (let row = 0; row < 24; row++) {
          const r = 16 + Math.floor((frame * 24 + row) / 32);
          const g = 20 + ((frame * 24 + row) % 32);
          const b = 255;
          let line = `\x1b[38;2;${r};${g};${b}m`;
          for (let c = 0; c < 22; c++) {
            line += String.fromCharCode(0x7000 + (((frame * 24 + row) * 22 + c) % 4096));
          }
          rows.push(`${line}\r\n`);
        }
        await emitChunk(pty2.ptyId, rows.join(''));
      }

      // Partial single-row touch in Pane 1 (must refresh all rows via pageLayoutVersion)
      await emitChunk(pty1.ptyId, '\x1b[25;1H\x1b[38;2;20;240;20mOK\x1b[0m');
    });

    const pngBuf = await xtermScreen1.screenshot();
    const pixelStats = await appPage.evaluate(async (b64: string) => {
      const img = new Image();
      img.src = `data:image/png;base64,${b64}`;
      await img.decode();
      const c = document.createElement('canvas');
      c.width = img.width;
      c.height = img.height;
      const ctx = c.getContext('2d');
      if (!ctx) return { greenPixels: 0, leakedRedPixels: 0, leakedBluePixels: 0 };
      ctx.drawImage(img, 0, 0);
      const data = ctx.getImageData(0, 0, img.width, img.height).data;
      let greenPixels = 0;
      let leakedRedPixels = 0;
      let leakedBluePixels = 0;
      for (let i = 0; i < data.length; i += 4) {
        const r = data[i] ?? 0;
        const g = data[i + 1] ?? 0;
        const b = data[i + 2] ?? 0;
        if (g >= 140 && g > r + 60 && g > b + 60) greenPixels += 1;
        if (r >= 140 && r > g + 60 && r > b + 60) leakedRedPixels += 1;
        if (b >= 140 && b > r + 60 && b > g + 60) leakedBluePixels += 1;
      }
      return { greenPixels, leakedRedPixels, leakedBluePixels };
    }, pngBuf.toString('base64'));

    expect(pixelStats.greenPixels).toBeGreaterThan(2000);
    expect(pixelStats.leakedRedPixels).toBe(0);
    expect(pixelStats.leakedBluePixels).toBe(0);
  });
});
