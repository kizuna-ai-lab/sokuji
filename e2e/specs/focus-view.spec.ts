import { baseStorage, mainAction } from '../support/app';
import { expect, test } from '../support/test';

// The Focus view (spec 2026-12-09): picked on the Display page, the main window draws each exchange as one block, the
// original small above its translation big; caption mode shows the newest few, and keeps the newest one's end in the
// bar when that exchange alone is taller than the bar. On both, the view button steps to the next view.
test('the Focus view in the main window and in caption mode', async ({ launchApp }) => {
  const sokuji = await launchApp({
    seed: {
      storage: {
        ...baseStorage('fake'),
        // Caption mode in Focus, both lines at the largest size: in a narrow bar one exchange is taller than it.
        'settings.common.subtitle.view': 'focus',
        'settings.common.focusView.caption': JSON.stringify({ size: 64, smallScale: 100 }),
      },
    },
  });
  const { page } = sokuji;

  // The main window's view, chosen on the Display page; its preview draws the three sample exchanges as blocks.
  const settings = page.locator('[data-tour="settings-button"]');
  await expect(settings).toBeVisible({ timeout: 30_000 });
  await settings.click();
  await page.getByRole('navigation').getByRole('button', { name: /^Display/ }).click();
  await page.getByRole('radiogroup', { name: 'View' }).getByRole('radio', { name: 'Focus' }).click();
  await expect(page.locator('.display-preview .focus-ex')).toHaveCount(3);
  await page.keyboard.press('Escape');

  await expect(mainAction(page)).toBeEnabled({ timeout: 30_000 });
  await mainAction(page).click();
  const block = page.locator('.focus-list .focus-ex').first();
  await expect(block.locator('.focus-line--big')).toHaveText('こんにちは、お元気ですか？', { timeout: 30_000 });
  await expect(block.locator('.focus-head')).toBeVisible();
  await expect(block.locator('.focus-line--small')).toHaveText('Hello, how are you?');
  const small = (await block.locator('.focus-line--small').boundingBox())!;
  const big = (await block.locator('.focus-line--big').boundingBox())!;
  expect(small.y + small.height).toBeLessThanOrEqual(big.y + 1);

  // The toolbar's view button goes to the next view with one click: from Focus, back to Detailed.
  await page.getByRole('button', { name: 'View: Focus (click for Detailed)' }).click();
  await expect(page.locator('.focus-list')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'View: Detailed (click for Compact)' })).toBeVisible();

  // Caption mode, in its own Focus view: at most its two lines' exchanges.
  await page.getByRole('button', { name: 'Enter subtitle mode' }).click();
  const bar = page.locator('.focus-cap');
  await expect(bar.locator('.focus-ex--newest .focus-line--big')).toBeVisible({ timeout: 30_000 });
  // The fake's second exchange arrives; the newest block is then the taller-than-the-bar one.
  await expect(bar.locator('.focus-ex--newest .focus-line--big')).toHaveText('元気です。ありがとう。', { timeout: 30_000 });
  expect(await bar.locator('.focus-ex').count()).toBeLessThanOrEqual(2);
  // Narrowed, the bar wraps both lines: the newest exchange alone no longer fits its height.
  await sokuji.app.evaluate(({ BrowserWindow }, url) => {
    const win = BrowserWindow.getAllWindows().find((w) => w.webContents.getURL() === url)!;
    win.setSize(520, win.getSize()[1]);
  }, page.url());
  const flow = bar.locator('.focus-ex--newest .focus-flow');
  await expect.poll(() => flow.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);
  const box = (await bar.boundingBox())!;
  const last = (await bar.locator('.focus-ex--newest .focus-line').last().boundingBox())!;
  // The scene this checks: the newest exchange alone does not fit (its text is cut to the bar's height, above), and
  // its end is the part that shows.
  expect(last.y + last.height).toBeLessThanOrEqual(box.y + box.height + 1);
  expect(last.y).toBeGreaterThanOrEqual(box.y - 1);

  // The caption bar's own view button: one click leaves Focus for Detailed there too.
  await page.getByRole('button', { name: 'View: Focus (click for Detailed)' }).click();
  await expect(page.locator('.focus-cap')).toHaveCount(0);

  expect(sokuji.errors).toEqual([]);
  await sokuji.close();
});
