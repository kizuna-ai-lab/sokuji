import type { ElectronApplication, Page } from '@playwright/test';
import { baseStorage, mainAction } from '../support/app';
import { expect, test } from '../support/test';

// The advanced footer's layout (session presets spec §6.3), swept across the main panel's width from 320 to 1400 px:
// at most two rows, Start always in row one, row one never wrapping among itself, nothing past the footer's edge, the
// clock never cut, the preset button never narrower than a few letters, "…" and its chevron, and the language pair
// giving way with "…" and its full text on hover. The layout is chosen by the width alone: every state at a width has
// the same number of rows. States: no preset button / "Meeting" / a 30-character name; idle, running with automatic
// turns, running with push-to-talk; Japanese → English and Auto Detect → English; and the longest pair a line-up here
// offers, Auto Detect → Brazilian Portuguese (OpenAI's, with no key: idle only).

const LONG = 'Weekly product sync with Osaka'; // 30 characters, the kind of name the spec's long-name rule is about
const WIDTHS = Array.from({ length: (1400 - 320) / 10 + 1 }, (_, i) => 320 + i * 10);

/** Two presets, the named one current: the footer shows its button. Null: no presets, no button. */
function presets(current: 'Meeting' | typeof LONG | null): string | null {
  if (current === null) return null;
  return JSON.stringify({
    version: 1,
    current: current === 'Meeting' ? 'preset-meeting' : 'preset-long',
    presets: [
      { id: 'preset-meeting', name: 'Meeting', values: {} },
      { id: 'preset-long', name: LONG, values: {} },
    ],
  });
}

type Pair = 'ja-en' | 'auto-en' | 'auto-pt-BR';
type Turns = 'auto' | 'push-to-talk';
interface Setup { preset: 'Meeting' | typeof LONG | null; pair: Pair; turns: Turns }

/** The settings a state needs; the fake service runs every stage, except for the long pair (OpenAI's line-up, no key). */
function settings({ preset, pair, turns }: Setup): Record<string, string | null> {
  const [source, ...rest] = pair === 'auto-pt-BR' ? ['auto', 'pt-BR'] : pair.split('-');
  const provider = pair === 'auto-pt-BR' ? 'openai' : 'fake';
  const base = baseStorage(provider);
  return {
    'settings.common.provider': base['settings.common.provider'],
    'settings.lineup': base['settings.lineup'],
    'settings.common.sourceLanguage': source,
    'settings.common.targetLanguage': rest.join('-'),
    'settings.common.turnMode': turns,
    'settings.sessionPresets': presets(preset),
  };
}

/** Writes the settings and loads the page again: the app reads them at start. */
async function apply(page: Page, setup: Setup) {
  await page.evaluate((entries) => {
    for (const [key, value] of Object.entries(entries)) {
      if (value === null) localStorage.removeItem(key);
      else localStorage.setItem(key, value);
    }
  }, settings(setup));
  await page.reload();
  await expect(mainAction(page)).toBeVisible({ timeout: 30_000 });
  await expect(page.locator('.control-footer.advanced .language-pair')).not.toBeEmpty();
  await expect(page.locator('.preset-footer-button')).toHaveCount(setup.preset ? 1 : 0);
  if (setup.preset) await expect(page.locator('.preset-footer-button')).toContainText(setup.preset);
}

async function start(page: Page, turns: Turns) {
  await expect(mainAction(page)).toBeEnabled({ timeout: 30_000 });
  await mainAction(page).click();
  await expect(mainAction(page)).toContainText('End Session', { timeout: 30_000 });
  await expect(page.locator('.control-footer .session-duration')).toBeVisible({ timeout: 15_000 });
  if (turns === 'push-to-talk') await expect(page.locator('.control-footer .push-to-talk-button')).toBeVisible();
}
async function stop(page: Page) {
  await mainAction(page).click();
  await expect(page.locator('.control-footer .session-duration')).toBeHidden({ timeout: 30_000 });
  await expect(mainAction(page)).toContainText('Start Session', { timeout: 30_000 });
}

/** The window's page this wide (and 760 high), once the page has it. */
async function widthTo(app: ElectronApplication, page: Page, width: number) {
  await app.evaluate(({ BrowserWindow }, w) => BrowserWindow.getAllWindows()[0].setContentSize(w, 760), width);
  await page.waitForFunction((w) => window.innerWidth === w, width);
}

/**
 * The footer's layout once it has settled (source text: run in the page): the mode picker's segments and the hold
 * button animate their padding when a width crosses a breakpoint, so their transitions are waited for.
 */
const MEASURE = `async () => {
  const frame = () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  await frame();
  const footer = document.querySelector('.control-footer.advanced');
  const moving = footer.getAnimations({ subtree: true }).filter((a) => a instanceof CSSTransition);
  if (moving.length) { await Promise.all(moving.map((a) => a.finished.catch(() => undefined))); await frame(); }
  const fb = footer.getBoundingClientRect();
  const fs = getComputedStyle(footer);
  const contentLeft = fb.left + parseFloat(fs.borderLeftWidth) + parseFloat(fs.paddingLeft);
  const contentRight = fb.right - parseFloat(fs.borderRightWidth) - parseFloat(fs.paddingRight);
  const items = [...footer.children].filter((el) => el.getClientRects().length > 0).map((el) => {
    const b = el.getBoundingClientRect();
    return { name: String(el.className).split(' ')[0], left: b.left, right: b.right, top: b.top, bottom: b.bottom, height: b.height };
  });
  // Flex lines: an item joins a line when it starts above that line's bottom. The spacers, no height, are left out.
  const rows = [];
  for (const item of items.filter((i) => i.height > 0).sort((a, b) => a.top - b.top)) {
    const row = rows[rows.length - 1];
    if (row && item.top < row.bottom - 1) { row.names.push(item.name); row.bottom = Math.max(row.bottom, item.bottom); }
    else rows.push({ bottom: item.bottom, names: [item.name] });
  }
  const outside = items
    .filter((i) => i.right > contentRight + 0.5 || i.left < contentLeft - 0.5)
    .map((i) => i.name + ' ' + (i.right > contentRight + 0.5 ? '+' + (i.right - contentRight).toFixed(1) : (i.left - contentLeft).toFixed(1)));
  const clockEl = footer.querySelector('.session-duration');
  const clock = clockEl && { cut: clockEl.scrollWidth > clockEl.clientWidth + 0.5 || clockEl.getBoundingClientRect().right > contentRight + 0.5 };
  const presetEl = footer.querySelector('.preset-footer-button');
  const preset = presetEl && { width: presetEl.getBoundingClientRect().width };
  const pairEl = footer.querySelector('.language-pair');
  let pair = null;
  if (pairEl) {
    const ps = getComputedStyle(pairEl);
    const text = pairEl.textContent.replace(/\\s+/g, ' ').trim();
    const ctx = document.createElement('canvas').getContext('2d');
    ctx.font = ps.font;
    const names = [...pairEl.querySelectorAll('bdi')].map((b) => b.textContent);
    pair = {
      cut: pairEl.scrollWidth > pairEl.clientWidth + 0.5,
      shown: pairEl.clientWidth - parseFloat(ps.paddingLeft) - parseFloat(ps.paddingRight),
      // About six letters and the "…".
      sixLetters: ctx.measureText(text.slice(0, 6) + '\\u2026').width,
      titled: names.length > 0 && names.every((n) => (pairEl.getAttribute('title') || '').includes(n)),
    };
  }
  return { footer: fb.width, clientWidth: footer.clientWidth, scrollWidth: footer.scrollWidth, rows: rows.map((r) => r.names), outside, clock, preset, pair };
}`;
type Layout = {
  footer: number; clientWidth: number; scrollWidth: number; rows: string[][]; outside: string[];
  clock: { cut: boolean } | null; preset: { width: number } | null;
  pair: { cut: boolean; shown: number; sixLetters: number; titled: boolean } | null;
};

/** What breaks the rules at one width, in words. */
function broken(l: Layout): string[] {
  const out: string[] = [];
  if (l.rows.length > 2) out.push(`${l.rows.length} rows`);
  const startRow = l.rows.findIndex((r) => r.includes('action-cluster'));
  if (startRow !== 0) out.push(`Start in row ${startRow + 1}`);
  const wrapped = l.rows.slice(1).flat().filter((name) => name !== 'footer-metadata');
  if (wrapped.length) out.push(`row one wraps: ${wrapped.join(', ')}`);
  if (l.scrollWidth > l.clientWidth) out.push(`scrollWidth ${l.scrollWidth} > clientWidth ${l.clientWidth}`);
  if (l.outside.length) out.push(`past the content box: ${l.outside.join(', ')}`);
  if (l.clock?.cut) out.push('clock cut');
  if (l.preset && l.preset.width < 71.5) out.push(`preset button ${l.preset.width.toFixed(1)}px`);
  if (l.preset && l.preset.width > 180.5) out.push(`preset button wider than 180px`);
  if (l.pair?.cut && !l.pair.titled) out.push('pair cut, its full text not in its title');
  if (l.pair?.cut && l.pair.shown < l.pair.sixLetters - 1) out.push(`pair shows ${l.pair.shown.toFixed(0)}px, under six letters (${l.pair.sixLetters.toFixed(0)}px)`);
  return out;
}

/** Each width's layout for one state; the widths where a rule breaks, with what breaks. */
async function sweep(app: ElectronApplication, page: Page, label: string, rowsAt: Map<number, Map<string, number>>, problems: string[]) {
  for (const width of WIDTHS) {
    await widthTo(app, page, width);
    const layout = await page.evaluate(`(${MEASURE})()`) as Layout;
    const at = rowsAt.get(width) ?? new Map<string, number>();
    at.set(label, layout.rows.length);
    rowsAt.set(width, at);
    const why = broken(layout);
    if (why.length) problems.push(`${label} ${width}px (footer ${layout.footer.toFixed(0)}): ${why.join('; ')}`);
  }
}

/** The widths where states differ in their number of rows: the layout followed the content, not the width. */
function contentChosen(rowsAt: Map<number, Map<string, number>>): string[] {
  const out: string[] = [];
  for (const [width, byState] of rowsAt) {
    if (new Set(byState.values()).size > 1) out.push(`${width}px: ${[...byState].map(([s, n]) => `${s}=${n}`).join(' ')}`);
  }
  return out;
}

/** Where the footer goes from one row to two, for the report. */
function twoRowsBelow(rowsAt: Map<number, Map<string, number>>): string {
  const one = [...rowsAt].filter(([, s]) => [...s.values()].every((n) => n === 1)).map(([w]) => w);
  return one.length ? `one row from ${Math.min(...one)}px` : 'never one row';
}

for (const group of [
  { name: 'without a preset button', presets: [null] as Setup['preset'][] },
  { name: 'with a preset button, a short and a 30-character name', presets: ['Meeting', LONG] as Setup['preset'][] },
]) {
  test(`the footer keeps to two rows, Start in row one and nothing cut, from 320 to 1400 px, ${group.name}`, async ({ launchApp }) => {
    test.setTimeout(900_000);
    const sokuji = await launchApp({ seed: { storage: baseStorage('fake') } });
    const { app, page } = sokuji;
    await widthTo(app, page, 1200);
    const rowsAt = new Map<number, Map<string, number>>();
    const problems: string[] = [];

    for (const preset of group.presets) {
      const name = preset === null ? 'no preset' : preset === LONG ? '30-char preset' : 'Meeting';
      for (const pair of ['ja-en', 'auto-en'] as const) {
        await apply(page, { preset, pair, turns: 'auto' });
        await sweep(app, page, `${name}, ${pair}, idle`, rowsAt, problems);
        await widthTo(app, page, 1200);
        await start(page, 'auto');
        await sweep(app, page, `${name}, ${pair}, running`, rowsAt, problems);
        await widthTo(app, page, 1200);
        await stop(page);

        await apply(page, { preset, pair, turns: 'push-to-talk' });
        await start(page, 'push-to-talk');
        await sweep(app, page, `${name}, ${pair}, push-to-talk running`, rowsAt, problems);
        await widthTo(app, page, 1200);
        await stop(page);
      }
      // The longest pair a line-up offers here: OpenAI's, which has no key, so idle only.
      await apply(page, { preset, pair: 'auto-pt-BR', turns: 'auto' });
      await expect(page.locator('.control-footer .language-pair')).toContainText('Brazilian Portuguese');
      await sweep(app, page, `${name}, auto-pt-BR, idle`, rowsAt, problems);
      await widthTo(app, page, 1200);
    }

    test.info().annotations.push({ type: 'layout', description: twoRowsBelow(rowsAt) });
    expect(problems).toEqual([]);
    expect(contentChosen(rowsAt)).toEqual([]);
  });
}

// Below 1010px the hold and session buttons are drawn as icons: their words are hidden from view only, and stay their
// names for a screen reader.
test('the hold and session buttons keep their names where they are drawn as icons', async ({ launchApp }) => {
  const { app, page } = await launchApp({ seed: { storage: baseStorage('fake') } });
  await apply(page, { preset: null, pair: 'ja-en', turns: 'push-to-talk' });
  for (const width of [900, 400]) {
    await widthTo(app, page, width);
    const words = page.locator('.control-footer.advanced .session-button > span');
    expect((await words.boundingBox())?.width ?? 0).toBeLessThanOrEqual(1);
    await expect(page.getByRole('button', { name: 'Start Session' })).toBeVisible();
  }
  await widthTo(app, page, 1200);
  await start(page, 'push-to-talk');
  for (const width of [900, 400]) {
    await widthTo(app, page, width);
    await expect(page.getByRole('button', { name: 'End Session' })).toBeVisible();
    await expect(page.getByRole('button', { name: /^Push-to-Talk/ })).toBeVisible();
  }
  await widthTo(app, page, 1200);
  await stop(page);
});
