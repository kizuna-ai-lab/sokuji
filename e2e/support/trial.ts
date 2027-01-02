import path from 'node:path';
import type { Page } from '@playwright/test';
import type { HeardClip, Press, TraceEntry, Try } from '../../src/lib/trial/types';
import { expect } from './test';

/** A try as the tab keeps it, without the samples of its sound. */
export interface ReadTry extends Omit<Try, 'played' | 'trace' | 'heard'> {
  trace: TraceEntry[];
  heard: HeardClip[];
  played: { feed: string; atMs: number; samples: number }[] | null;
}

export interface ReadTrial {
  phase: string;
  problem: string | null;
  tries: ReadTry[];
  /** Oldest first; `pcm` is 16-bit samples as base64. */
  recordings: { id: number; side: 'speaker' | 'participant'; pcm: string; presses: Press[]; turnMode: string; stamp: string }[];
}

/**
 * What the page's trial holds, which the app keeps in memory only and shows nowhere in full: read from the state the
 * tab's own components were drawn from. The Trial tab must be open.
 */
export async function readTrial(page: Page): Promise<ReadTrial> {
  return page.evaluate(() => {
    interface Hook { memoizedState: unknown; next: Hook | null }
    interface Fiber { memoizedState: Hook | null; return: Fiber | null; child: Fiber | null; sibling: Fiber | null; stateNode: unknown }
    const el = document.querySelector('.trial-controls');
    const key = el && Object.keys(el).find((k) => k.startsWith('__reactFiber$'));
    if (!key) throw new Error('The Trial tab is not open.');
    const base64 = (pcm: Int16Array) => {
      const bytes = new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength);
      let text = '';
      for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
      return btoa(text);
    };
    // React keeps two trees and the element may point into the older one: go down from the root's current tree instead.
    let top = (el as unknown as Record<string, Fiber>)[key];
    while (top.return) top = top.return;
    const left: (Fiber | null)[] = [(top.stateNode as { current: Fiber }).current];
    while (left.length > 0) {
      const fiber = left.pop();
      if (!fiber) continue;
      left.push(fiber.sibling, fiber.child);
      for (let hook = fiber.memoizedState; hook && typeof hook === 'object' && 'next' in hook; hook = hook.next) {
        const s = hook.memoizedState as { phase?: string; problem?: string | null; tries?: never[]; recordings?: never[] } | null;
        if (!s || typeof s !== 'object' || !Array.isArray(s.tries) || !Array.isArray(s.recordings)) continue;
        return {
          phase: s.phase!, problem: s.problem ?? null,
          tries: s.tries.map((t: any) => ({ ...t, played: t.played?.map((c: any) => ({ feed: c.feed, atMs: c.atMs, samples: c.pcm.length })) ?? null })),
          recordings: s.recordings.map((r: any) => ({ ...r, pcm: base64(r.pcm) })),
        };
      }
    }
    throw new Error("The trial's state was not found in the page.");
  }) as Promise<ReadTrial>;
}

/** Settings, Session and audio, Trial. */
export async function openTrial(page: Page): Promise<void> {
  await page.locator('[data-tour="settings-button"]').click();
  await page.getByRole('navigation').getByRole('button', { name: /^Session and audio/ }).click();
  await page.getByRole('tab', { name: 'Trial' }).click();
}

const status = (page: Page) => page.locator('.trial-status');

/** Presses Record and waits until it records. */
export async function record(page: Page): Promise<void> {
  const button = page.getByRole('button', { name: /^Record( again)?$/ }).first();
  await expect(button).toBeEnabled({ timeout: 60_000 });
  await button.click();
  await expect(status(page)).toContainText('Recording', { timeout: 60_000 });
}

/** Waits until the try that runs is over and the app is free again, and answers it. */
export async function tryOver(page: Page, timeout = 90_000): Promise<ReadTry> {
  await expect(status(page)).toHaveCount(0, { timeout });
  const { tries } = await readTrial(page);
  expect(tries.length, 'a try was kept').toBeGreaterThan(0);
  return tries[tries.length - 1];
}

/** Runs the same recording again. */
export async function again(page: Page): Promise<ReadTry> {
  const button = page.getByRole('button', { name: 'Try again, same recording' }).first();
  await expect(button).toBeEnabled({ timeout: 30_000 });
  await button.click();
  await expect(status(page)).toBeVisible();
  return tryOver(page, 120_000);
}

/** The samples of a recording read with `readTrial`. */
export function samplesOf(pcm: string): Int16Array {
  const bytes = Buffer.from(pcm, 'base64');
  return new Int16Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
}

/** Listens to the page's audio outputs from now on, which loads the page once more. */
export async function watchOutputs(page: Page): Promise<void> {
  await page.context().addInitScript({ path: path.join(__dirname, 'page/outputs.js') });
  await page.reload();
  await page.waitForLoadState('domcontentloaded');
}

/** The loudest sound sent to each audio output since `watchOutputs`, from 0 to 1; an output that was never made is not in it. */
export const outputs = (page: Page): Promise<{ sink: string; peak: number }[]> =>
  page.evaluate(() => (window as unknown as { __e2eOutputs(): { sink: string; peak: number }[] }).__e2eOutputs());
