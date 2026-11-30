// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { replayEntry, replayTrace, type TraceSentence } from './replay';
import { DEFAULT_EXPECTED_CHUNK_S } from '../../src/providers/local_native/preBuffer';
import { COALESCE_S } from '../../electron/engine/tts/coalesce';
import { estimateSpeechSeconds } from '../../src/lib/local-inference/native/speechTiming';

const TEXT = 'a'.repeat(72);   // 12 chars/s: 6 s
const GROW = [80, 160, 320, 640, 960, 960, 960, 960, 960, 960];

/** 6 s of audio in Grow chunks, 0.3 s to the first one, then generated at `speed` x real time. */
function synthetic(speed: number): TraceSentence {
  let cum = 0;
  const chunks: [number, number][] = [];
  for (const d of GROW) { if (cum >= 6000) break; cum += d; chunks.push([300 + cum / speed, d]); }
  const wall = 300 + 6000 / speed;
  return { text: TEXT, wall_ms: wall, offline_wall_ms: wall, chunks };
}

describe('replay', () => {
  it('the test sentence is estimated at 6 s', () => {
    expect(estimateSpeechSeconds(TEXT)).toBeCloseTo(6, 6);
  });

  it('0.8x real time, rtf 1.25: clean, start about 4.25 s against 7.8 s', () => {
    const s = synthetic(0.8);
    expect(s.wall_ms).toBeCloseTo(7800, 0);
    const r = replayTrace(s, 1.25);
    expect(r.stalls).toBe(0);
    expect(Math.abs(r.startMs! - 4250)).toBeLessThanOrEqual(100);
  });

  it('rtf 0.01 makes the pacer start at once, and the replay sees stalls', () => {
    expect(replayTrace(synthetic(0.8), 0.01).stalls).toBeGreaterThan(0);
  });

  it('1.03x real time: stalls without a family, clean with qwen3_tts starting about 1.5 s against 6.13 s', () => {
    const s = synthetic(1.03);
    expect(s.wall_ms).toBeCloseTo(6125, 0);
    expect(replayTrace(s, 1 / 1.03).stalls).toBeGreaterThan(0);
    const q = replayTrace(s, 1 / 1.03, 'qwen3_tts');
    expect(q.stalls).toBe(0);
    expect(Math.abs(q.startMs! - 1500)).toBeLessThanOrEqual(100);
  });

  it('a one-chunk sentence starts at wall_ms with no stalls', () => {
    const r = replayTrace({ text: 'Hello.', wall_ms: 420, chunks: [[420, 1500]] }, 0.3);
    expect(r).toEqual({ startMs: 420, stalls: 0, stallMs: 0 });
  });

  it('19 clean of 20 passes, 18 fails', () => {
    const clean = synthetic(0.8);
    // a sentence that stalls whatever the start: a 7 s gap mid-sentence
    const stalling: TraceSentence = { text: TEXT, wall_ms: 9000, offline_wall_ms: 9000,
      chunks: [[300, 960], [400, 960], [8000, 960], [9000, 960]] };
    const mk = (nBad: number): TraceSentence[] => Array.from({ length: 20 }, (_, i) => (i < nBad ? stalling : clean));
    const entry = (n: number) => ({ rtf_load: 1.25, sentences: mk(n) });
    expect(replayEntry(entry(1)).clean).toBe(19);
    expect(replayEntry(entry(1)).pass).toBe(true);
    expect(replayEntry(entry(2)).clean).toBe(18);
    expect(replayEntry(entry(2)).pass).toBe(false);
  });

  it('a start later than offline + 50 ms fails the entry', () => {
    const late = { ...synthetic(0.8), offline_wall_ms: 3000 };
    expect(replayEntry({ rtf_load: 1.25, sentences: [late] }).pass).toBe(false);
  });

  it('DEFAULT_EXPECTED_CHUNK_S === COALESCE_S', () => {
    expect(DEFAULT_EXPECTED_CHUNK_S).toBe(COALESCE_S);
  });
});
