import type { Page } from '@playwright/test';
import { baseStorage } from '../support/app';
import { expect, test } from '../support/test';

// A service with no key is not offered in Languages and line-up (owner, 2026-12-08); the list's last line says where the
// others come from. Accounts and keys gives a row a button only where there is something to do.
// This device, Bing and Edge need no key, so the app opens on them; Gemini's text model has no key here.

const seed = {
  storage: {
    ...baseStorage('local_inference'),
    'settings.lineup': JSON.stringify({ version: 2, stages: { transcription: 'local_inference', translation: 'bing', speech: 'edge', summarisation: null } }),
    // A translator of its own takes no automatic source.
    'settings.common.sourceLanguage': 'en',
    'settings.common.targetLanguage': 'ja',
  },
};

async function openSettings(page: Page, category: RegExp): Promise<void> {
  await expect(page.locator('[data-tour="settings-button"]')).toBeVisible({ timeout: 30_000 });
  await page.locator('[data-tour="settings-button"]').click();
  await page.getByRole('navigation').getByRole('button', { name: category }).click();
}

test('a service with no key is not offered, and the list says where the others come from', async ({ launchApp }) => {
  const sokuji = await launchApp({ seed });
  const { page } = sokuji;
  await openSettings(page, /^Languages and line-up/);

  const translation = page.getByRole('combobox', { name: 'Translation', exact: true });
  // Gemini's text model has no key here (owner, 2026-12-08): it is not a choice, nor is it kept as a half-choice.
  await expect(translation.locator('option[value="gemini_text"]')).toHaveCount(0);
  // The services that need nothing are, and the list ends with where the rest appear.
  await expect(translation.locator('option[value="bing"]')).toBeEnabled();
  const footer = translation.locator('option').last();
  await expect(footer).toHaveText('Other services appear here once set up in Accounts and keys.');
  await expect(footer).toBeDisabled();
  await sokuji.close();
});

test("Accounts and keys: Bing and Edge have no button, and each engine's row goes to its library in Local models and storage", async ({ launchApp }) => {
  const sokuji = await launchApp({ seed });
  const { page } = sokuji;
  await openSettings(page, /^Accounts and keys/);

  for (const name of ['Bing', 'Edge']) await expect(page.getByRole('group', { name, exact: true }).getByRole('button')).toHaveCount(0);
  // The desktop offers both local engines, one row each (#888): each row's button opens its own engine's tab.
  for (const [row, tab] of [['This device (Native)', 'Native engine'], ['This device (WASM/WebGPU)', 'WASM/WebGPU engine']] as const) {
    await page.getByRole('navigation').getByRole('button', { name: /^Accounts and keys/ }).click();
    await page.getByRole('group', { name: row, exact: true }).getByRole('button', { name: 'Manage models' }).click();
    await expect(page.getByRole('heading', { name: 'Local models and storage' })).toBeVisible();
    await expect(page.getByRole('tab', { name: tab })).toHaveAttribute('aria-selected', 'true');
  }
  await sokuji.close();
});
