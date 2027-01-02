import { describe, it, expect } from 'vitest';
import { SAMPLE_RATE } from '../contract/adapter';
import { soundSpans } from './speech';

/** Stretches of [ms, amplitude] as one 440 Hz tone that changes its loudness. */
function tones(...parts: [ms: number, amplitude: number][]): Int16Array {
  const samples: number[] = [];
  for (const [ms, amplitude] of parts) {
    const n = (ms * SAMPLE_RATE) / 1000;
    for (let i = 0; i < n; i++) samples.push(Math.round(amplitude * Math.sin((2 * Math.PI * 440 * i) / SAMPLE_RATE)));
  }
  return Int16Array.from(samples);
}

/** Repeatable white noise. */
function noise(ms: number, amplitude: number): Int16Array {
  let seed = 1;
  return Int16Array.from({ length: (ms * SAMPLE_RATE) / 1000 }, () => {
    seed = (seed * 48271) % 2147483647;
    return Math.round(((seed / 2147483647) * 2 - 1) * amplitude);
  });
}

describe('soundSpans', () => {
  it('finds two tones with a second of silence between them', () => {
    const spans = soundSpans(tones([510, 0], [800, 8000], [1000, 0], [700, 8000], [300, 0]));
    expect(spans).toHaveLength(2);
    const edges = spans.flatMap((s) => [s.startMs, s.endMs]);
    [510, 1310, 2310, 3010].forEach((ms, i) => expect(Math.abs(edges[i] - ms)).toBeLessThanOrEqual(20));
  });

  it('finds nothing in an all-zero or an empty buffer', () => {
    expect(soundSpans(new Int16Array(SAMPLE_RATE))).toEqual([]);
    expect(soundSpans(new Int16Array(0))).toEqual([]);
  });

  it('finds nothing in steady low noise', () => {
    // About -40 dBFS: over the fixed level, so only the level taken from the recording leaves it out.
    expect(soundSpans(noise(3000, 560))).toEqual([]);
  });

  it('finds speech over that noise', () => {
    const pcm = noise(3000, 560);
    pcm.set(tones([500, 8000]), SAMPLE_RATE);
    expect(soundSpans(pcm)).toEqual([{ startMs: 1000, endMs: 1500 }]);
  });

  it('finds the quieter words of dense speech, with little background in it', () => {
    // 15 % background, and a fifth of it all at a quarter of the loud words.
    const pcm = tones([1300, 8000], [300, 30], [800, 2000], [300, 30], [1300, 8000]);
    expect(soundSpans(pcm)).toEqual([
      { startMs: 0, endMs: 1300 },
      { startMs: 1600, endMs: 2400 },
      { startMs: 2700, endMs: 4000 },
    ]);
  });

  it('closes gaps under 200 ms and keeps one of 200 ms', () => {
    expect(soundSpans(tones([500, 0], [200, 8000], [180, 0], [200, 8000], [500, 0]))).toEqual([{ startMs: 500, endMs: 1080 }]);
    expect(soundSpans(tones([500, 0], [200, 8000], [200, 0], [200, 8000], [500, 0]))).toHaveLength(2);
  });

  it('drops spans under 60 ms and keeps one of 60 ms', () => {
    expect(soundSpans(tones([500, 0], [40, 8000], [500, 0]))).toEqual([]);
    expect(soundSpans(tones([500, 0], [60, 8000], [500, 0]))).toEqual([{ startMs: 500, endMs: 560 }]);
  });

  it('ends a last span at the end of the recording, not of its frame', () => {
    expect(soundSpans(tones([500, 0], [110, 8000]))).toEqual([{ startMs: 500, endMs: 610 }]);
  });
});
