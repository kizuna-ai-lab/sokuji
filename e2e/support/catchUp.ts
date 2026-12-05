import type { Page } from '@playwright/test';
import type { Sokuji } from './app';

/** One line of the Logs panel's copied NDJSON that is a catch-up frame: its type, and the payload the run framed. */
export interface CatchUpFrame { type: string; atMs: number; data: Record<string, number | boolean | string> }

/**
 * Opens the Logs panel (diagnostic logs must be on), copies its lines to the clipboard, and returns the frames whose type `wanted` accepts, oldest first.
 * The store writes a line up to 150 ms after it is logged, so a copy can miss the newest ones: with `until`, the copy is repeated
 * (clipboard cleared each time) until a frame of that type is in it, for a few seconds, and what the last copy held is returned.
 */
export async function loggedFrames(sokuji: Sokuji, wanted: (type: string) => boolean, until?: string): Promise<CatchUpFrame[]> {
  const { page, app } = sokuji;
  await openLogs(page);
  let frames: CatchUpFrame[] = [];
  for (let attempt = 0; attempt < 10; attempt++) {
    await app.evaluate(({ clipboard }) => clipboard.writeText(''));
    await page.locator('.copy-logs-button').click();
    const text = await pollClipboard(sokuji);
    frames = [];
    for (const line of text.split('\n')) {
      if (!line.startsWith('{')) continue;
      const event = JSON.parse(line) as { type?: string; atMs?: number; data?: CatchUpFrame['data'] };
      if (event.type !== undefined && wanted(event.type)) frames.push({ type: event.type, atMs: event.atMs ?? 0, data: event.data ?? {} });
    }
    if (until === undefined || frames.some((f) => f.type === until)) return frames;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  return frames;
}

/** The catch-up frames (`playback.catch_up`, `.summary`, `.unavailable`) of the Logs panel; `until`: see {@link loggedFrames}. */
export const catchUpFrames = (sokuji: Sokuji, until?: string): Promise<CatchUpFrame[]> => loggedFrames(sokuji, (type) => type.startsWith('playback.catch_up'), until);

async function openLogs(page: Page): Promise<void> {
  if (!(await page.locator('.logs-panel').isVisible())) await page.locator('.logs-button').click();
  await page.locator('.logs-panel').waitFor();
}

async function pollClipboard({ app }: Sokuji): Promise<string> {
  for (let i = 0; i < 20; i++) {
    const text = await app.evaluate(({ clipboard }) => clipboard.readText());
    if (text) return text;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  return '';
}
