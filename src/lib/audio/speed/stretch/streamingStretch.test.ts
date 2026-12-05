// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { STRETCH_PRE_ROLL_S } from '../constants';
import { FIXED_SPEED_RANGE } from '../setting';
import { StreamingStretch, STRETCH_SAMPLE_RATE } from './streamingStretch';

const SR = STRETCH_SAMPLE_RATE;
const BLOCK = SR / 100; // 10 ms of output

function tone(seconds: number, hz = 200, amp = 0.5): Float32Array {
  const n = Math.round(seconds * SR);
  const x = new Float32Array(n);
  for (let i = 0; i < n; i++) x[i] = amp * Math.sin((2 * Math.PI * hz * i) / SR);
  return x;
}

function rms(x: Float32Array, from = 0, to = x.length): number {
  let s = 0;
  for (let i = from; i < to; i++) s += x[i] * x[i];
  return Math.sqrt(s / (to - from));
}

/** Frequency of the first autocorrelation peak (lags for 50..1000 Hz) in a window from the middle. */
function dominantHz(x: Float32Array): number {
  const start = Math.floor(x.length / 2) - 2400;
  const len = 4800;
  const minLag = Math.floor(SR / 1000);
  const maxLag = Math.floor(SR / 50);
  const corr: number[] = [];
  for (let lag = minLag; lag <= maxLag; lag++) {
    let c = 0;
    for (let i = 0; i < len; i++) c += x[start + i] * x[start + i + lag];
    corr.push(c);
  }
  // Multiples of the period correlate alike, so take the shortest lag within 1 % of the best.
  const best = Math.max(...corr);
  return SR / (minLag + corr.findIndex((c) => c >= 0.99 * best));
}

/** Streams `input` at a constant rate: outputSeek pre-roll, 10 ms blocks, then flush. */
function streamConstant(s: StreamingStretch, input: Float32Array, rate: number): Float32Array {
  const seekLen = s.outputSeekLength(rate);
  s.outputSeek(input.subarray(0, seekLen));
  const out: Float32Array[] = [];
  let pos = seekLen;
  let produced = 0;
  const inPerBlock = Math.round(rate * BLOCK);
  while (pos + inPerBlock <= input.length) {
    out.push(s.process(input.subarray(pos, pos + inPerBlock), BLOCK));
    pos += inPerBlock;
    produced += BLOCK;
  }
  out.push(s.flush(s.outputLatency, rate));
  produced += s.outputLatency;
  const all = new Float32Array(produced);
  let o = 0;
  for (const b of out) {
    all.set(b, o);
    o += b.length;
  }
  return all;
}

describe('StreamingStretch (real Signalsmith module)', () => {
  it('reports latencies and seek lengths for 24 kHz', async () => {
    const s = await StreamingStretch.create();
    expect(s.inputLatency).toBe(1440);
    expect(s.outputLatency).toBe(1440);
    expect(s.outputSeekLength(1.0)).toBe(2880);
    expect(s.outputSeekLength(1.5)).toBe(3600);
    s.dispose();
  });

  it('gathers at most STRETCH_PRE_ROLL_S of input before its output starts, over the fixed speeds, and that much at the fastest', async () => {
    const s = await StreamingStretch.create();
    const preRollS = (rate: number) => s.outputSeekLength(rate) / SR;
    for (let rate = FIXED_SPEED_RANGE.min; rate <= FIXED_SPEED_RANGE.max + 1e-9; rate += 0.05) expect(preRollS(rate)).toBeLessThanOrEqual(STRETCH_PRE_ROLL_S + 1e-9);
    expect(preRollS(FIXED_SPEED_RANGE.max)).toBeCloseTo(STRETCH_PRE_ROLL_S, 6);
    s.dispose();
  });

  it('keeps pitch and level of a 3 s 200 Hz tone at a constant 1.25', async () => {
    const s = await StreamingStretch.create();
    const input = tone(3);
    const out = streamConstant(s, input, 1.25);
    s.dispose();
    const hz = dominantHz(out);
    expect(Math.abs(hz - 200) / 200).toBeLessThan(0.02);
    const db = 20 * Math.log10(rms(out, 2400, out.length - 2400) / rms(input));
    expect(Math.abs(db)).toBeLessThan(1.5);
  });

  it('gives identical output from two instances', async () => {
    const a = await StreamingStretch.create();
    const b = await StreamingStretch.create();
    const input = tone(1);
    const oa = streamConstant(a, input, 1.25);
    const ob = streamConstant(b, input, 1.25);
    a.dispose();
    b.dispose();
    expect(oa.length).toBe(ob.length);
    expect(Buffer.from(oa.buffer).equals(Buffer.from(ob.buffer))).toBe(true);
  });

  it('process returns a copy, not a view of the heap', async () => {
    const s = await StreamingStretch.create();
    const input = tone(1);
    const first = s.process(input.subarray(0, 2400), 2400);
    const snapshot = Float32Array.from(first);
    s.process(input.subarray(2400, 4800), 2400);
    expect(Array.from(first)).toEqual(Array.from(snapshot));
    expect(first.length).toBe(2400);
    s.dispose();
  });

  it('reads a 300 s input (past the initial heap) in one process call', async () => {
    const s = await StreamingStretch.create();
    const input = tone(300);
    const outLen = Math.round(input.length / 1.25);
    const out = s.process(input, outLen);
    s.dispose();
    expect(out.length).toBe(outLen);
    expect(Math.abs(dominantHz(out) - 200) / 200).toBeLessThan(0.02);
    const tailFrom = outLen - 24000 * 5;
    const db = 20 * Math.log10(rms(out, tailFrom, outLen) / rms(input));
    expect(Math.abs(db)).toBeLessThan(1.5);
  });

  it('stretches 10 s at 1.5 in 10 ms blocks well inside a debug-build budget', async () => {
    const s = await StreamingStretch.create();
    const input = tone(10, 200);
    const seekLen = s.outputSeekLength(1.5);
    const inPerBlock = Math.round(1.5 * BLOCK);
    const run = () => {
      s.reset();
      const t0 = performance.now();
      s.outputSeek(input.subarray(0, seekLen));
      for (let pos = seekLen; pos + inPerBlock <= input.length; pos += inPerBlock) {
        s.process(input.subarray(pos, pos + inPerBlock), BLOCK);
      }
      return performance.now() - t0;
    };
    run(); // warm-up
    const times = Array.from({ length: 5 }, run).sort((x, y) => x - y);
    console.log(`stretch 10 s @1.5, 10 ms blocks: runs ${times.map((t) => t.toFixed(1)).join(', ')} ms; median ${times[2].toFixed(1)} ms`);
    s.dispose();
    expect(times[0]).toBeLessThan(500);
  });
});
