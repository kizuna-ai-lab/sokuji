// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { bestWindow, chunkRecording, conservation, junctionExcess, lagStats, rateVariation, wavBytes, readWav } from './replayLib.mts';

describe('chunkRecording', () => {
  const pcm = Int16Array.from({ length: 12 }, (_, i) => i + 1);
  it('cuts the wav at the records\' byte counts and keeps arrival times in seconds', () => {
    const clips = chunkRecording([
      { t: 100, type: 'audio', bytes: 8, rms: 0.1 },
      { t: 250, type: 'audio', bytes: 16, rms: 0.1 },
    ], pcm);
    expect(clips.map((c) => c.at)).toEqual([0.1, 0.25]);
    expect([...clips[0].pcm]).toEqual([1, 2, 3, 4]);
    expect([...clips[1].pcm]).toEqual([5, 6, 7, 8, 9, 10, 11, 12]);
  });
  it('skips chunks below RMS 0.002 but still moves past their bytes; other record types are ignored', () => {
    const clips = chunkRecording([
      { t: 0, type: 'start' },
      { t: 100, type: 'audio', bytes: 8, rms: 0.0019 },
      { t: 200, type: 'audio', bytes: 8, rms: 0.002 },
    ], pcm);
    expect(clips).toHaveLength(1);
    expect(clips[0].at).toBe(0.2);
    expect([...clips[0].pcm]).toEqual([5, 6, 7, 8]);
  });
  it('orders clips by arrival, stably', () => {
    const clips = chunkRecording([
      { t: 300, type: 'audio', bytes: 4, rms: 1 },
      { t: 100, type: 'audio', bytes: 4, rms: 1 },
      { t: 100, type: 'audio', bytes: 4, rms: 1 },
    ], pcm);
    expect(clips.map((c) => c.pcm[0])).toEqual([3, 5, 1]);
  });
});

describe('lagStats', () => {
  it('reads end lag from the last end and peak backlog from end minus arrival', () => {
    const s = lagStats([{ arrival: 1, end: 3 }, { arrival: 2, end: 9 }, { arrival: 8, end: 10 }], 6);
    expect(s.endLag).toBe(4);
    expect(s.peakBacklog).toBe(7);
  });
  it('is zero for no clips', () => {
    expect(lagStats([], 5)).toEqual({ endLag: 0, peakBacklog: 0 });
  });
});

describe('rateVariation', () => {
  it('sums the absolute rate changes between successive blocks', () => {
    expect(rateVariation([1, 1, 1.03, 1.06, 1.03, 1])).toBeCloseTo(0.03 + 0.03 + 0.03 + 0.03, 9);
    expect(rateVariation([1])).toBe(0);
  });
});

describe('junctionExcess', () => {
  const ramp = (n: number, k: number) => Float32Array.from({ length: n }, (_, i) => i * k);
  it('is the largest step around the output position minus the largest source step around the input position', () => {
    const out = ramp(100, 0.01); out[50] += 0.2;                  // a 0.2 click at 50: steps 0.21 and 0.19
    const src = ramp(100, 0.02);                                  // source step 0.02
    expect(junctionExcess(out, 50, src, 50, 5)).toBeCloseTo(0.21 - 0.02, 6);
  });
  it('is negative when the output is smoother than the source', () => {
    expect(junctionExcess(ramp(100, 0.01), 50, ramp(100, 0.05), 50, 5)).toBeCloseTo(0.01 - 0.05, 6);
  });
  it('clamps windows at the stream ends', () => {
    expect(junctionExcess(ramp(10, 0.01), 0, ramp(10, 0.01), 9, 5)).toBeCloseTo(0, 6);
  });
});

describe('bestWindow', () => {
  it('finds the start of the window with the highest time-weighted mean rate', () => {
    const spans = [
      { at: 0, end: 10, rate: 1 }, { at: 10, end: 20, rate: 1.5 }, { at: 20, end: 30, rate: 1.5 }, { at: 30, end: 40, rate: 1 },
    ];
    const w = bestWindow(spans, 20, 1);
    expect(w.start).toBe(10);
    expect(w.meanRate).toBeCloseTo(1.5, 9);
  });
});

describe('wav', () => {
  it('round-trips 16-bit mono', () => {
    const x = Int16Array.from([0, 1, -1, 32767, -32768]);
    const { pcm, rate } = readWav(wavBytes(x, 24000));
    expect(rate).toBe(24000);
    expect([...pcm]).toEqual([...x]);
  });
});

describe('conservation', () => {
  const rows = [
    { inS: 2, trimmedS: 1.8, outS: 1.2, rateMean: 1.5 },
    { inS: 1, trimmedS: 1, outS: 1, rateMean: 1 },
  ];
  it('is exact when output times rate is the trimmed input and the run total matches the off-run', () => {
    const c = conservation(rows, 3);
    expect(c.worstClip).toBeCloseTo(0, 9);
    expect(c.total).toBeCloseTo(0, 9);
  });
  it('reports the worst per-clip error and the run total error', () => {
    const c = conservation([{ ...rows[0], outS: 1.0 }, rows[1]], 3);
    expect(c.worstClip).toBeCloseTo(0.3, 9);
    expect(c.total).toBeCloseTo(0.3, 9);
  });
  it('counts audio the on-run lost against the off-run total', () => {
    expect(conservation([rows[0]], 3).total).toBeCloseTo(1, 9);
  });
});
