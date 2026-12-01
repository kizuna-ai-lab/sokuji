// @vitest-environment node
/**
 * The TTS output conversion (ported from sidecar/tests/test_tts_engine.py) and the Python engine's own output
 * (test/golden/dsp_tts.json): the 24 kHz cases bit for bit; the resampled ones against soxr within 60 dB SNR, which
 * needs the addon's speexdsp resampler (SOKUJI_NATIVE_DIR).
 */
import '../test/env';
import { afterEach, describe, expect, it } from 'vitest';
import golden from '../test/golden/dsp_tts.json';
import { loadNative, setNativeForTests, useNative } from '../native';
import { StreamConverter, downmix, dspSeams, levelVoiceClip, restoreDspSeams, toInt16_24kMono } from './dsp';

const int16 = (bytes: Uint8Array) => Array.from(new Int16Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 2));
/** A stand-in resampler: linear interpolation to the right length (enough for lengths and plumbing). */
const linear = (pcm: Float32Array, _ch: number, from: number, to: number) => {
  const n = Math.round(pcm.length * to / from);
  return Float32Array.from({ length: n }, (_, i) => pcm[Math.min(pcm.length - 1, Math.floor(i * from / to))]);
};
const cases = golden.cases as Array<{ src_rate: number; channels: number; input: number[]; output: number[] }>;

afterEach(() => {
  restoreDspSeams();
  setNativeForTests(null);
});

describe('toInt16_24kMono', () => {
  it('24 kHz input equals the Python engine, bit for bit', () => {
    dspSeams.resample = () => { throw new Error('24 kHz needs no resampling'); };
    const at24k = cases.filter((c) => c.src_rate === 24000);
    expect(at24k.map((c) => c.channels)).toEqual([1, 2]);
    for (const c of at24k) expect(int16(toInt16_24kMono(Float32Array.from(c.input), c.channels, 24000))).toEqual(c.output);
  });

  it('48 kHz stereo → 24 kHz mono', () => {
    dspSeams.resample = linear;
    const out = int16(toInt16_24kMono(new Float32Array(96000).fill(1), 2, 48000));
    expect(Math.abs(out.length - 24000)).toBeLessThanOrEqual(2);
    expect(Math.max(...out)).toBeGreaterThan(30000);
  });

  it('16 kHz and 44.1 kHz mono → 24 000 samples a second', () => {
    dspSeams.resample = linear;
    expect(Math.abs(toInt16_24kMono(new Float32Array(16000), 1, 16000).length / 2 - 24000)).toBeLessThanOrEqual(2);
    expect(Math.abs(toInt16_24kMono(new Float32Array(44100), 1, 44100).length / 2 - 24000)).toBeLessThanOrEqual(2);
  });

  it('resamples through the resampler, once, mono, to 24 kHz', () => {
    const calls: unknown[] = [];
    dspSeams.resample = (pcm, ch, from, to) => { calls.push([pcm.length, ch, from, to]); return new Float32Array(to); };
    toInt16_24kMono(new Float32Array(88200), 2, 44100);
    expect(calls).toEqual([[44100, 1, 44100, 24000]]);
  });

  it('clips to ±1 and truncates toward zero, as astype(int16) does', () => {
    expect(int16(toInt16_24kMono(Float32Array.from([2, -2, 0.5, -0.5, 1e-5]), 1, 24000))).toEqual([32767, -32767, 16383, -16383, 0]);
  });

  it('a stereo clip of +1 and -1 downmixes to silence', () => {
    const lr = new Float32Array(48000);
    for (let i = 0; i < 24000; i++) { lr[2 * i] = 1; lr[2 * i + 1] = -1; }
    expect(new Set(int16(toInt16_24kMono(lr, 2, 24000)))).toEqual(new Set([0]));
    expect(downmix(Float32Array.from([1, 2, 3, 4, 5, 6]), 3)).toEqual(Float32Array.from([2, 5]));
  });

  it('empty audio stays empty without resampling', () => {
    dspSeams.resample = () => { throw new Error('nothing to resample'); };
    expect(toInt16_24kMono(new Float32Array(0), 1, 16000).length).toBe(0);
  });
});

/** A one-shot 48 → 24 kHz stand-in: every other frame (frame 0, 2, 4, ...). */
const decimate = (pcm: Float32Array) => Float32Array.from({ length: Math.ceil(pcm.length / 2) }, (_, i) => pcm[2 * i]);
/** The same decimator kept across calls, as the addon's Resampler is: an odd leftover carries to the next call. */
function statefulDecimator(log: unknown[], from: number, to: number) {
  log.push(['new', from, to]);
  let index = 0;
  return {
    process(pcm: Float32Array) {
      log.push(['process', pcm.length]);
      const out: number[] = [];
      for (let i = 0; i < pcm.length; i++, index++) if (index % 2 === 0) out.push(pcm[i]);
      return Float32Array.from(out);
    },
    flush() { log.push(['flush']); return new Float32Array(0); },
  };
}

describe('StreamConverter', () => {
  it('uneven stereo 48 kHz chunks equal the one-shot conversion of the whole (Review Focus 3)', () => {
    const log: unknown[] = [];
    dspSeams.resampler = (_ch, from, to) => statefulDecimator(log, from, to);
    dspSeams.resample = (pcm) => decimate(pcm);
    const frames = [1001, 3, 2400, 777, 5000];
    const whole = new Float32Array(frames.reduce((a, b) => a + b, 0) * 2);
    for (let i = 0; i < whole.length; i++) whole[i] = Math.sin(i / 37) * (i % 2 ? 0.3 : 0.9);
    const conv = new StreamConverter();
    const parts: Uint8Array[] = [];
    let at = 0;
    for (const n of frames) { parts.push(conv.push(whole.subarray(at * 2, (at + n) * 2), 2, 48000)); at += n; }
    parts.push(conv.flush());
    const joined = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
    let o = 0;
    for (const p of parts) { joined.set(p, o); o += p.length; }
    expect(int16(joined)).toEqual(int16(toInt16_24kMono(whole, 2, 48000)));
    expect(log.filter((e) => (e as unknown[])[0] === 'new')).toHaveLength(1);   // one resampler for the stream
  });

  it('24 kHz mono equals toInt16_24kMono bit for bit, with no resampler', () => {
    dspSeams.resampler = () => { throw new Error('24 kHz needs no resampler'); };
    const x = Float32Array.from({ length: 900 }, (_, i) => Math.cos(i / 11));
    const conv = new StreamConverter();
    const got = [...int16(conv.push(x.subarray(0, 400), 1, 24000)), ...int16(conv.push(x.subarray(400), 1, 24000)), ...int16(conv.flush())];
    expect(got).toEqual(int16(toInt16_24kMono(x, 1, 24000)));
  });

  it('a chunk at a new rate flushes the old resampler first', () => {
    const log: unknown[] = [];
    dspSeams.resampler = (_ch, from, to) => statefulDecimator(log, from, to);
    const conv = new StreamConverter();
    conv.push(new Float32Array(480), 1, 48000);
    conv.push(new Float32Array(480), 1, 48000);
    conv.push(new Float32Array(160), 1, 16000);
    expect(log).toEqual([['new', 48000, 24000], ['process', 480], ['process', 480], ['flush'], ['new', 16000, 24000], ['process', 160]]);
  });
});

/** SNR in dB of `got` against `want` over their common length. */
function snrDb(got: number[], want: number[]): number {
  const n = Math.min(got.length, want.length);
  let sig = 0;
  let err = 0;
  for (let i = 0; i < n; i++) {
    sig += want[i] * want[i];
    err += (got[i] - want[i]) ** 2;
  }
  return 10 * Math.log10(sig / Math.max(err, 1e-12));
}

describe.skipIf(!process.env.SOKUJI_NATIVE_DIR)('the addon resampler', () => {
  it('resamples like soxr within 60 dB SNR', () => {
    useNative(loadNative(process.env.SOKUJI_NATIVE_DIR!), process.env.SOKUJI_NATIVE_DIR!);
    for (const c of cases.filter((x) => x.src_rate !== 24000)) {
      const got = int16(toInt16_24kMono(Float32Array.from(c.input), c.channels, c.src_rate));
      expect([c.src_rate, c.channels, Math.abs(got.length - c.output.length) <= 1]).toEqual([c.src_rate, c.channels, true]);
      expect(snrDb(got, c.output)).toBeGreaterThan(60);        // measured 62.0–74.0 dB over the whole clip
    }
  });
});

// The clip's level as it reaches the library is pinned in backend.test.ts; the edges here.
describe('levelVoiceClip', () => {
  it('an empty clip is returned as it is', () => {
    const empty = new Float32Array(0);
    expect(levelVoiceClip(empty)).toBe(empty);
  });

  it('a clip already at -20 dBFS RMS stays there; the result is a new array', () => {
    const clip = Float32Array.from({ length: 4800 }, (_, i) => Math.SQRT2 * 0.1 * Math.sin((2 * Math.PI * 300 * i) / 24000));
    const out = levelVoiceClip(clip);
    expect(out).not.toBe(clip);
    for (let i = 0; i < clip.length; i += 97) expect(out[i]).toBeCloseTo(clip[i], 5);
  });

  it('a lone full-scale click in silence (-30 dBFS RMS) peaks at -1 dBFS, not +10', () => {
    const clip = new Float32Array(1000);
    clip[500] = 1;
    expect(levelVoiceClip(clip)[500]).toBeCloseTo(10 ** (-1 / 20), 6);
  });
});
