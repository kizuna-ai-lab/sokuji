import fs from 'node:fs';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import type { Route } from '@playwright/test';
import { REPO, baseStorage, mainAction, newUserData } from '../support/app';
import { expect, test } from '../support/test';

// Japanese readings (spec 2026-10-15 §3, Mecari since 2026-12): switched on in Display, the reading model is
// downloaded once from sokuji.kizuna.ai and kept; the Japanese rows' kanji then carry their readings, and a restart
// reads the kept model without downloading it again. The download is answered here, from a local copy of the model:
// E2E_READING_MODEL (the file the site serves, gzip, or the model itself), or else the copy the vitest
// src/lib/reading/ja/furigana.mecari.test.ts keeps after its first run.
const MODEL_URL = 'https://sokuji.kizuna.ai/models/reading-ja/mecari-20261212/mecari_readings.bin.gz';
const CACHED = path.join(REPO, 'node_modules/.cache/sokuji-reading/mecari_readings-20261212.bin');
const MODEL_FILE = process.env.E2E_READING_MODEL || (fs.existsSync(CACHED) ? CACHED : '');

/** What the site serves: the gzip file as it is, a bare model gzipped as the site's is. */
function served(): Buffer {
  const file = fs.readFileSync(MODEL_FILE);
  return file[0] === 0x1f && file[1] === 0x8b ? file : gzipSync(file, { level: 9 });
}

test('Japanese readings: downloaded once when switched on, drawn over the kanji, kept across a restart', async ({ launchApp }) => {
  test.skip(!MODEL_FILE, 'no local reading model: set E2E_READING_MODEL, or run src/lib/reading/ja/furigana.mecari.test.ts once');
  test.setTimeout(240_000);
  const body = served();
  const userData = newUserData();
  let downloads = 0;
  const answer = async (route: Route) => {
    downloads++;
    await route.fulfill({ status: 200, body, headers: { 'Content-Type': 'application/gzip', 'Access-Control-Allow-Origin': '*' } });
  };

  // English to Japanese with the fake services: the translations are Japanese with kanji (元気).
  const storage = { ...baseStorage('fake'), 'settings.common.sourceLanguage': 'en', 'settings.common.targetLanguage': 'ja' };
  const first = await launchApp({ userData, seed: { storage } });
  await first.app.context().route(MODEL_URL, answer);
  const { page } = first;
  const settings = page.locator('[data-tour="settings-button"]');
  await expect(settings).toBeVisible({ timeout: 30_000 });
  await settings.click();
  await page.getByRole('navigation').getByRole('button', { name: /^Display/ }).click();
  const readings = page.getByRole('switch', { name: /^Show Japanese readings/ });
  await expect(readings).not.toBeChecked();
  await readings.click();
  await expect(readings).toBeChecked();
  // The preview's Japanese sample gets its readings once the model is in: 来週 is らいしゅう.
  await expect(page.locator('.display-preview ruby', { hasText: '来週' }).locator('rt')).toHaveText('らいしゅう', { timeout: 60_000 });
  expect(downloads).toBe(1);

  // The Models page lists the kept model with its size.
  await page.getByRole('navigation').getByRole('button', { name: /^Local models and storage/ }).click();
  await expect(page.getByText('Readings dictionary (Japanese)')).toBeVisible();
  await expect(page.getByText('16.5 MB').first()).toBeVisible();
  await page.keyboard.press('Escape');

  // A session's Japanese row: the fake's answer 元気です。ありがとう。, with げんき over 元気.
  await expect(mainAction(page)).toBeEnabled({ timeout: 30_000 });
  await mainAction(page).click();
  await expect(page.locator('ruby', { hasText: '元気' }).locator('rt').first()).toHaveText('げんき', { timeout: 30_000 });
  await mainAction(page).click();
  await expect(mainAction(page)).toBeEnabled({ timeout: 30_000 });
  expect(first.errors).toEqual([]);
  await first.kill();

  // Restarted on the same profile: the switch is still on and the readings come from the kept model.
  const second = await launchApp({ userData });
  await second.app.context().route(MODEL_URL, answer);
  await expect(second.page.locator('[data-tour="settings-button"]')).toBeVisible({ timeout: 30_000 });
  await second.page.locator('[data-tour="settings-button"]').click();
  await second.page.getByRole('navigation').getByRole('button', { name: /^Display/ }).click();
  await expect(second.page.getByRole('switch', { name: /^Show Japanese readings/ })).toBeChecked();
  await expect(second.page.locator('.display-preview ruby', { hasText: '来週' }).locator('rt')).toHaveText('らいしゅう', { timeout: 60_000 });
  expect(downloads).toBe(1);
  expect(second.errors).toEqual([]);
});
