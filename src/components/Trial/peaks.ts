/**
 * Sound as bars: the loudest sample of each 100 ms. A recording that grows is read on from where it was, never again
 * from its start.
 */
import { SAMPLE_RATE } from '../../lib/contract/adapter';
import type { Recording, Try } from '../../lib/trial/types';

export const BAR_MS = 100;
const BAR = (SAMPLE_RATE * BAR_MS) / 1000;

function loudest(pcm: Int16Array, from: number, to: number): number {
  let peak = 0;
  for (let i = from; i < to; i++) {
    const level = Math.abs(pcm[i]);
    if (level > peak) peak = level;
  }
  return peak / 32768;
}

/** Bars of whole 100 ms, by the buffer they were read from: a recording under way is a new view of one buffer each time. */
const known = new WeakMap<ArrayBufferLike, number[]>();

export function peaksOf({ pcm }: Pick<Recording, 'pcm'>): readonly number[] {
  let whole = known.get(pcm.buffer);
  if (!whole) known.set(pcm.buffer, (whole = []));
  const count = Math.floor(pcm.length / BAR);
  for (let bar = whole.length; bar < count; bar++) whole.push(loudest(pcm, bar * BAR, (bar + 1) * BAR));
  const rest = pcm.length - count * BAR;
  return rest > 0 ? [...whole.slice(0, count), loudest(pcm, count * BAR, pcm.length)] : whole.slice(0, count);
}

export interface HeardPeaks {
  translated: readonly number[];
  /** The user's own voice, which push-to-translate sends between the holds. */
  original: readonly number[];
}

const heard = new WeakMap<Try, HeardPeaks | null>();

/** What was heard, on the try's timeline; null for a try without its sound: one that still runs, or whose sound was let go. */
export function heardPeaks(t: Try): HeardPeaks | null {
  const hit = heard.get(t);
  if (hit !== undefined) return hit;
  const out = { translated: [] as number[], original: [] as number[] };
  for (const { feed, atMs, pcm } of t.played ?? []) {
    const bars = feed === 'passthrough' ? out.original : out.translated;
    // In samples of the timeline: a clip begins anywhere inside a bar.
    const start = Math.round(((atMs - t.startedAt + t.chunkMs) * SAMPLE_RATE) / 1000);
    for (let bar = Math.max(0, Math.floor(start / BAR)); bar * BAR < start + pcm.length; bar++) {
      while (bars.length <= bar) bars.push(0);
      bars[bar] = Math.max(bars[bar], loudest(pcm, Math.max(0, bar * BAR - start), Math.min(pcm.length, (bar + 1) * BAR - start)));
    }
  }
  const result = t.played?.length ? out : null;
  heard.set(t, result);
  return result;
}
