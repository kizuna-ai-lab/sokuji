import { describe, expect, it, vi } from 'vitest';
import { argmax, detectTokenRepetition, f16ToF32, f32ToF16, f32ToF16Fallback, greedyDecode, type DecodeDeps, type RunnableSession, type RunnableTensor } from './qwen3-asr-decode';

const HIDDEN = 4;
const VOCAB = 10;
const EOS = 9;

function logitsFor(tokenId: number): RunnableTensor {
  const data = new Float32Array(VOCAB);
  data[tokenId] = 5;
  return { data, dims: [1, 1, VOCAB], type: 'float32' };
}

function kv(tag: string) {
  const mk = () => ({ data: new Float32Array(1), dims: [28, 1, 8, 1, 128], type: 'float32', dispose: vi.fn(), tag });
  return { keys: mk(), values: mk() };
}

function makeDeps(sequence: number[], embType = 'float32') {
  const initRun = vi.fn(async () => {
    const k = kv('init');
    return { logits: logitsFor(sequence[0]), present_keys: k.keys, present_values: k.values };
  });
  let stepIdx = 0;
  const stepRun = vi.fn(async () => {
    stepIdx++;
    const k = kv(`step${stepIdx}`);
    return { logits: logitsFor(sequence[stepIdx]), present_keys: k.keys, present_values: k.values };
  });
  const init: RunnableSession = { run: initRun, inputTypes: { input_embeds: embType, position_ids: 'int64' } };
  const step: RunnableSession = { run: stepRun, inputTypes: { input_embeds: embType, position_ids: 'int64', past_keys: embType, past_values: embType } };
  const makeTensor = vi.fn((type: string, data: Float32Array | Uint16Array | BigInt64Array, dims: number[]) => ({ type, data, dims }));
  const embedRow = vi.fn((id: number) => Float32Array.from({ length: HIDDEN }, () => id));
  const deps: DecodeDeps = { init, step, makeTensor, embedRow };
  return { deps, initRun, stepRun, makeTensor, embedRow };
}

describe('greedyDecode', () => {
  it('prefills once, steps until eos, and returns the generated ids including eos', async () => {
    const { deps, initRun, stepRun, embedRow } = makeDeps([7, 8, EOS]);
    const r = await greedyDecode(deps, new Float32Array(3 * HIDDEN), 3, HIDDEN, new Set([EOS]), 32);
    expect(r.ids).toEqual([7, 8, EOS]);
    expect(r.steps).toBe(2);
    expect(initRun).toHaveBeenCalledTimes(1);
    expect(stepRun).toHaveBeenCalledTimes(2);
    expect(embedRow.mock.calls.map((c) => c[0])).toEqual([7, 8]);
  });

  it('feeds consecutive position ids continuing after the prompt', async () => {
    const { deps, initRun, stepRun } = makeDeps([1, 2, EOS]);
    await greedyDecode(deps, new Float32Array(5 * HIDDEN), 5, HIDDEN, new Set([EOS]), 32);
    const initPos = (initRun.mock.results[0].value && (initRun.mock.calls[0] as unknown[])[0]) as { position_ids: { data: BigInt64Array; dims: number[] } };
    expect(Array.from(initPos.position_ids.data)).toEqual([0n, 1n, 2n, 3n, 4n]);
    expect(initPos.position_ids.dims).toEqual([1, 5]);
    const stepPos = stepRun.mock.calls.map((c) => Array.from(((c as unknown[])[0] as { position_ids: { data: BigInt64Array } }).position_ids.data));
    expect(stepPos).toEqual([[5n], [6n]]);
  });

  it('passes the previous KV back and disposes every superseded pair, then the last one', async () => {
    const { deps, stepRun } = makeDeps([1, 2, 3, EOS]);
    await greedyDecode(deps, new Float32Array(HIDDEN), 1, HIDDEN, new Set([EOS]), 32);
    type Kv = { tag: string; dispose: ReturnType<typeof vi.fn> };
    const feeds = stepRun.mock.calls.map((c) => (c as unknown[])[0] as { past_keys: Kv; past_values: Kv });
    expect(feeds.map((f) => f.past_keys.tag)).toEqual(['init', 'step1', 'step2']);
    for (const f of feeds) {
      expect(f.past_keys.dispose).toHaveBeenCalledTimes(1);
      expect(f.past_values.dispose).toHaveBeenCalledTimes(1);
    }
    const last = (await stepRun.mock.results[2].value) as { present_keys: Kv; present_values: Kv };
    expect(last.present_keys.dispose).toHaveBeenCalledTimes(1);
    expect(last.present_values.dispose).toHaveBeenCalledTimes(1);
  });

  it('stops at maxTokens without eos', async () => {
    const { deps } = makeDeps([1, 2, 3, 4, 5, 6]);
    const r = await greedyDecode(deps, new Float32Array(HIDDEN), 1, HIDDEN, new Set([EOS]), 3);
    expect(r.ids).toEqual([1, 2, 3]);
  });

  it('routes float16 sessions through the half-precision converter', async () => {
    const { deps, makeTensor } = makeDeps([EOS], 'float16');
    await greedyDecode(deps, new Float32Array([0.5, -1, 2, 0]), 1, HIDDEN, new Set([EOS]), 8);
    const call = makeTensor.mock.calls.find((c) => c[0] === 'float16');
    expect(call).toBeDefined();
    expect(call![1]).toBeInstanceOf(Uint16Array);
    expect(Array.from(f16ToF32(call![1] as Uint16Array))).toEqual([0.5, -1, 2, 0]);
  });

  it('aborts runaway token repetition loops after 8 repeats, trims duplicates, and disposes KV cache', async () => {
    // Prefix [1, 2], then degenerate 2-token loop [3, 4] repeated 30 times.
    const seq = [1, 2, ...Array.from({ length: 60 }, (_, i) => (i % 2 === 0 ? 3 : 4))];
    const { deps, stepRun } = makeDeps(seq);
    const r = await greedyDecode(deps, new Float32Array(HIDDEN), 1, HIDDEN, new Set([EOS]), 128);
    // Stops after 8 copies of [3, 4] (18 tokens total), keeping only one [3, 4].
    expect(r.ids).toEqual([1, 2, 3, 4]);
    expect(stepRun).toHaveBeenCalledTimes(17);
    const last = (await stepRun.mock.results[16].value) as { present_keys: { dispose: ReturnType<typeof vi.fn> }; present_values: { dispose: ReturnType<typeof vi.fn> } };
    expect(last.present_keys.dispose).toHaveBeenCalledTimes(1);
    expect(last.present_values.dispose).toHaveBeenCalledTimes(1);
  });

  it('skips loop termination when stopOnRepetition is false', async () => {
    const seq = [1, 2, ...Array.from({ length: 20 }, (_, i) => (i % 2 === 0 ? 3 : 4)), EOS];
    const { deps } = makeDeps(seq);
    const r = await greedyDecode(deps, new Float32Array(HIDDEN), 1, HIDDEN, new Set([EOS]), 64, false);
    expect(r.ids).toEqual(seq);
  });

  it('detects 1-gram (16 repeats) and 2–12 token loops (8 repeats) at the exact boundaries', () => {
    // Digit-split numbers repeat one token legitimately: 100000000 is "1" and eight "0" tokens, and a
    // run of zeros must not pass as a multi-token unit ("00" x 8) either. Sixteen identical tokens is a loop.
    expect(detectTokenRepetition([1, ...Array<number>(8).fill(0)])).toBeNull();
    expect(detectTokenRepetition([1, ...Array<number>(15).fill(0)])).toBeNull();
    expect(detectTokenRepetition([1, ...Array<number>(16).fill(0)])).toBe(2);
    // 2-token unit: 7 repeats is kept, 8 repeats stops and keeps 1 copy.
    const pair = [3, 4];
    expect(detectTokenRepetition([1, ...Array.from({ length: 7 }, () => pair).flat()])).toBeNull();
    expect(detectTokenRepetition([1, ...Array.from({ length: 8 }, () => pair).flat()])).toBe(3);
    // 5-token phrase: 7 repeats is kept, 8 repeats stops and keeps 1 copy.
    const phrase = [1, 2, 3, 4, 5];
    expect(detectTokenRepetition([7, ...Array.from({ length: 7 }, () => phrase).flat()])).toBeNull();
    expect(detectTokenRepetition([7, ...Array.from({ length: 8 }, () => phrase).flat()])).toBe(6);
    // Respects startIndex so prefix tokens are excluded.
    const fives = Array<number>(16).fill(5);
    expect(detectTokenRepetition(fives)).toBe(1);
    expect(detectTokenRepetition(fives, 1)).toBeNull();
  });
});

describe('float16 helpers and argmax', () => {
  it('round-trips representable values', () => {
    const src = new Float32Array([0, 1, -1, 0.5, 65504, 1e-4, -3.25]);
    const back = f16ToF32(f32ToF16(src));
    for (let i = 0; i < src.length; i++) expect(back[i]).toBeCloseTo(src[i], src[i] > 1000 ? -2 : 3);
  });

  // The portable fallback must be bit-identical to the engine's Float16Array (present in
  // Node ≥ 22 and Chromium ≥ 135) so q4f16 tensors do not depend on which path built them.
  const F16 = (globalThis as unknown as { Float16Array?: new (a: ArrayLike<number>) => { buffer: ArrayBuffer } }).Float16Array;
  const nativeBits = (v: number[]) => new Uint16Array(new F16!(v).buffer);
  const fallbackBits = (v: number[]) => f32ToF16Fallback(Float32Array.from(v));

  it.skipIf(!F16)('fallback matches Float16Array bit-for-bit: rounding (nearest-even), subnormals, NaN, Inf, overflow, signed zero', () => {
    const values = [
      0, -0, 1, -1, 0.5, 3.25, 65504, -65504,
      65520,                      // rounds up past max → Inf
      1.00048828125,              // exactly between two halves (1 + 2^-11) → ties-to-even
      1.00146484375,              // 1 + 3·2^-11 → ties-to-even the other way
      1.0009765625 + 1e-7,        // just above a halfway point → rounds up
      6.103515625e-5,             // smallest half normal (2^-14)
      6.0975551605224609375e-5,   // largest half subnormal
      5.960464477539063e-8,       // smallest half subnormal (2^-24)
      2.980232238769531e-8,       // exactly half of the smallest subnormal → ties-to-even → 0
      2.98023e-8 * 1.5,           // above that halfway → smallest subnormal
      1e-9,                       // far below → signed zero
      -1e-9,
      NaN, Infinity, -Infinity,
      0.1, 0.2, 0.3, 123.456, -0.000123,
    ];
    const a = fallbackBits(values);
    const b = nativeBits(values);
    for (let i = 0; i < values.length; i++) {
      // NaN payloads may differ between engines; only require both to be NaN.
      if (Number.isNaN(values[i])) {
        expect((a[i] & 0x7c00) === 0x7c00 && (a[i] & 0x3ff) !== 0).toBe(true);
        expect((b[i] & 0x7c00) === 0x7c00 && (b[i] & 0x3ff) !== 0).toBe(true);
        continue;
      }
      expect(a[i], `value ${values[i]} (index ${i})`).toBe(b[i]);
    }
  });

  it('fallback encodes the documented corner cases even without Float16Array', () => {
    const bits = fallbackBits([65520, 5.960464477539063e-8, 6.103515625e-5, 1e-9, -1e-9, NaN, -Infinity]);
    expect(bits[0]).toBe(0x7c00);       // overflow → +Inf
    expect(bits[1]).toBe(0x0001);       // smallest subnormal, not flushed to zero
    expect(bits[2]).toBe(0x0400);       // smallest normal
    expect(bits[3]).toBe(0x0000);       // +0
    expect(bits[4]).toBe(0x8000);       // -0 keeps its sign
    expect(bits[5] & 0x7fff).toBeGreaterThan(0x7c00); // NaN, not Inf
    expect(bits[6]).toBe(0xfc00);       // -Inf
  });
  it('argmax returns the first maximum', () => {
    expect(argmax([1, 3, 3, 2])).toBe(1);
    expect(argmax(new Float32Array([-2, -1]))).toBe(1);
  });
});
