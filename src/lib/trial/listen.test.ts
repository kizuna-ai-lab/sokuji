import { describe, expect, it } from 'vitest';
import { SAMPLE_RATE } from '../contract/adapter';
import { mixForListening } from './listen';
import type { PlayedClip } from './silentGraph';

/** Samples per millisecond. */
const MS = SAMPLE_RATE / 1000;
/** -14 dB. */
const QUIET = 0.19952623;

const level = (ms: number, value: number) => new Int16Array(ms * MS).fill(value);
const clip = (atMs: number, pcm: Int16Array, feed: PlayedClip['feed'] = 'speaker'): PlayedClip => ({ feed, atMs, pcm });

describe('mixForListening', () => {
  it('puts a clip over the quiet recording at its time', () => {
    const mix = mixForListening(level(100, 10_000), 5000, [clip(5040, level(20, 8000))]);
    expect(mix.sampleRate).toBe(SAMPLE_RATE);
    expect(mix.audio).toHaveLength(100 * MS);
    const quiet = (10_000 * QUIET) / 32768;
    const both = quiet + 8000 / 32768;
    expect(mix.audio[0]).toBeCloseTo(quiet, 6);
    expect(mix.audio[40 * MS - 1]).toBeCloseTo(quiet, 6);
    expect(mix.audio[40 * MS]).toBeCloseTo(both, 6);
    expect(mix.audio[60 * MS - 1]).toBeCloseTo(both, 6);
    expect(mix.audio[60 * MS]).toBeCloseTo(quiet, 6);
  });

  it('lasts until the later end, with silence between', () => {
    const mix = mixForListening(level(100, 10_000), 0, [clip(250, level(50, 8000)), clip(150, level(20, 8000))]);
    expect(mix.audio).toHaveLength(300 * MS);
    expect(mix.audio[120 * MS]).toBe(0);
    expect(mix.audio[299 * MS]).toBeCloseTo(8000 / 32768, 6);
  });

  it('limits loud sums instead of wrapping around, once everything is added', () => {
    const loud = [level(10, 32767), level(10, 32767), level(10, -32768)];
    const over = mixForListening(level(10, 32767), 0, [clip(0, loud[0]), clip(0, loud[1], 'passthrough')]);
    expect(Math.max(...over.audio)).toBeCloseTo(32767 / 32768, 6);
    expect(Math.min(...over.audio)).toBeCloseTo(32767 / 32768, 6);
    const under = mixForListening(level(10, -32768), 0, [clip(0, loud[2])]);
    expect(Math.min(...under.audio)).toBe(-1);
    expect(Math.max(...under.audio)).toBe(-1);
    // A limit after each clip would lose the first two's excess.
    const even = mixForListening(new Int16Array(0), 0, loud.map((pcm) => clip(0, pcm)));
    expect(even.audio[0]).toBeCloseTo(32766 / 32768, 6);
  });

  it('leaves out what played before the recording began', () => {
    const pcm = level(30, 100);
    pcm.fill(8000, 20 * MS);
    const mix = mixForListening(level(50, 0), 1000, [clip(980, pcm), clip(900, level(20, 8000))]);
    expect(mix.audio).toHaveLength(50 * MS);
    expect(mix.audio[0]).toBeCloseTo(8000 / 32768, 6);
    expect(mix.audio[10 * MS]).toBe(0);
  });

  it('without clips it is the recording alone, and without either it is empty', () => {
    expect(mixForListening(level(10, 10_000), 0, []).audio).toHaveLength(10 * MS);
    expect(mixForListening(new Int16Array(0), 0, []).audio).toHaveLength(0);
  });
});
