// @vitest-environment node
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, it, expect } from 'vitest';
import { BLOCK_MS, DEFAULT_MAX_SPEED, RATE_SLEW_PER_S } from '../constants';
import type { StretchClip, StretchedClip, StretchReply } from '../stage';
import { StreamingStretch, STRETCH_SAMPLE_RATE } from './streamingStretch';
import { VoiceStretcher } from './voiceStretcher';

const SR = STRETCH_SAMPLE_RATE;
const BLOCK = (SR * BLOCK_MS) / 1000;
const CLIP = (SR * 40) / 1000;
const SLEW_PER_BLOCK = (RATE_SLEW_PER_S * BLOCK_MS) / 1000;
/** The fixture is 9.7 s; at the default slew a glide 1.5 -> 1 alone takes 16.7 s of output. */
const FAST_SLEW_FOR_SHORT_FIXTURE = 0.5;
/** More blocks than any test here produces (the 48 s tone needs about 3500). */
const RUNAWAY_BLOCKS = 20000;
/** `outputLatency` and the pipeline's whole latency (`inputLatency` + `outputLatency`) at 24 kHz, pinned by streamingStretch.test.ts. */
const OUTPUT_LATENCY = 1440;
const LATENCY = 2880;

/** 24 kHz mono 16-bit speech (3.73 s), digital silence (to 5.90 s), speech (to 9.58 s). */
function readWav(path: string): Float32Array {
  const b = readFileSync(path);
  for (let off = 12; off + 8 <= b.length; ) {
    const size = b.readUInt32LE(off + 4);
    if (b.toString('ascii', off, off + 4) === 'data') {
      const x = new Float32Array(size / 2);
      for (let i = 0; i < x.length; i++) x[i] = b.readInt16LE(off + 8 + 2 * i) / 32768;
      return x;
    }
    off += 8 + size + (size & 1);
  }
  throw new Error(`no data chunk in ${path}`);
}
const FIXTURE = readWav(fileURLToPath(new URL('../../../../../benchmark/test-speech-silence-speech.wav', import.meta.url)));
const PAUSE = { from: 3.73, to: 5.9 };

let nextId = 1;
function clipsOf(x: Float32Array, size = CLIP, facts: { hint?: number; engine?: number; cap?: number; rate?: number } = {}): StretchClip[] {
  const clips: StretchClip[] = [];
  for (let i = 0; i < x.length; i += size) {
    const clip: StretchClip = { id: nextId++, samples: x.slice(i, i + size), hint: facts.hint ?? 0, engine: facts.engine ?? 1, cap: facts.cap ?? DEFAULT_MAX_SPEED };
    if (facts.rate !== undefined) clip.rate = facts.rate;
    clips.push(clip);
  }
  return clips;
}

function tone(seconds: number, hz = 200, amp = 0.3): Float32Array {
  const x = new Float32Array(Math.round(seconds * SR));
  for (let i = 0; i < x.length; i++) x[i] = amp * Math.sin((2 * Math.PI * hz * i) / SR);
  return x;
}

/** A tone whose every second ends in 0.3 s of digital silence. */
function gappedTone(seconds: number): Float32Array {
  const x = tone(seconds);
  for (let s = 1; s <= Math.ceil(seconds); s++) x.fill(0, Math.round((s - 0.3) * SR), Math.round(s * SR));
  return x;
}

/** Each returned clip's output, counted at its mean rate, is its input (the tolerance of the tests above). */
function conserved(got: readonly StretchedClip[], sent: readonly StretchClip[]): boolean {
  return got.every((g, i) => Math.abs(g.samples.length * g.rateMean - sent[i].samples.length) - 0.004 * g.samples.length <= 4);
}

function concat(parts: readonly Float32Array[]): Float32Array {
  const all = new Float32Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    all.set(p, o);
    o += p.length;
  }
  return all;
}

function same(a: Float32Array, b: Float32Array): boolean {
  return a.length === b.length && Buffer.from(a.buffer, a.byteOffset, a.byteLength).equals(Buffer.from(b.buffer, b.byteOffset, b.byteLength));
}

function rms(x: Float32Array, from = 0, to = x.length): number {
  let s = 0;
  for (let i = from; i < to; i++) s += x[i] * x[i];
  return Math.sqrt(s / (to - from));
}

/** Largest |x[i] - x[i-1]| for i in [from, to). */
function maxStep(x: Float32Array, from: number, to: number): number {
  let m = 0;
  for (let i = Math.max(1, from); i < Math.min(x.length, to); i++) m = Math.max(m, Math.abs(x[i] - x[i - 1]));
  return m;
}

function maxAdjacentChange(rates: readonly number[]): number {
  let m = 0;
  for (let i = 1; i < rates.length; i++) m = Math.max(m, Math.abs(rates[i] - rates[i - 1]));
  return m;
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
  const best = Math.max(...corr);
  return SR / (minLag + corr.findIndex((c) => c >= 0.99 * best));
}

/** A voice's stream with every reply's clips collected in order, and its applied rate per stretched block. */
class Voice {
  readonly got: StretchedClip[] = [];
  readonly rates: number[] = [];
  readonly vs: VoiceStretcher;
  last!: StretchReply;

  constructor(engine: StreamingStretch, slewPerS?: number) {
    this.vs = new VoiceStretcher(engine, {
      slewPerS,
      onBlock: (r) => {
        this.rates.push(r);
        // A stream that stops consuming input would spin inside one push; fail instead of hanging the run.
        if (this.rates.length > RUNAWAY_BLOCKS) throw new Error(`runaway stream: ${this.rates.length} blocks, rate ${r}`);
      },
    });
  }

  static async create(slewPerS?: number): Promise<Voice> {
    return new Voice(await StreamingStretch.create(), slewPerS);
  }

  push(clips: readonly StretchClip[], aheadS: number, atS?: number): StretchReply {
    return this.take(this.vs.push(clips, aheadS, atS));
  }

  /** One clip per push, as chunked audio arrives. */
  pushEach(clips: readonly StretchClip[], aheadS: number | ((inputPos: number) => number), atS?: number): void {
    let pos = 0;
    for (const c of clips) {
      this.push([c], typeof aheadS === 'number' ? aheadS : aheadS(pos), atS);
      pos += c.samples.length;
    }
  }

  flush(atS?: number): StretchReply {
    return this.take(this.vs.flush(atS));
  }

  output(): Float32Array {
    return concat(this.got.map((c) => c.samples));
  }

  private take(r: StretchReply): StretchReply {
    this.got.push(...r.clips);
    this.last = r;
    return r;
  }
}

  /** Stretches a tone at the default slew until it holds DEFAULT_MAX_SPEED, then flushes at run time `at`. */
  async function flushedAtCap(at: number) {
    const v = await Voice.create();
    v.pushEach(clipsOf(tone(25)), 10, 0);
    expect(v.rates[v.rates.length - 1]).toBe(DEFAULT_MAX_SPEED);
    v.flush(at);
    expect([v.last.exits, v.last.starved]).toEqual([1, 1]);
    v.rates.length = 0;
    return v;
  }

describe('VoiceStretcher (real Signalsmith module)', () => {
  it('passes the input through sample for sample, with no latency, at aheadS 0', async () => {
    const v = await Voice.create();
    for (const c of clipsOf(FIXTURE)) {
      const r = v.push([c], 0);
      expect(r.clips.map((x) => x.id)).toEqual([c.id]);
      expect(same(r.clips[0].samples, c.samples)).toBe(true);
      expect([r.clips[0].rateMean, r.clips[0].rateMax]).toEqual([1, 1]);
      expect([r.holding, r.stretching]).toEqual([false, false]);
    }
    expect([v.last.entries, v.last.exits, v.last.starved]).toEqual([0, 0, 0]);
    expect(v.rates).toEqual([]);
  });

  describe('counts', () => {
    it('returns every clip once, in order, with output matching its input at its mean rate, over random pushes and flushes', async () => {
      const vs = new VoiceStretcher(await StreamingStretch.create());
      let seed = 12345;
      const rand = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
      const sent: StretchClip[] = [];
      const got: StretchedClip[] = [];
      let pos = 0;
      for (let step = 0; step < 250; step++) {
        if (rand() < 0.08) {
          got.push(...vs.flush().clips);
          continue;
        }
        const clips: StretchClip[] = [];
        for (let k = 1 + Math.floor(rand() * 3); k > 0; k--) {
          const len = rand() < 0.1 ? 0 : Math.floor(rand() * 4800);
          const samples = new Float32Array(len);
          for (let i = 0; i < len; i++) samples[i] = FIXTURE[(pos + i) % FIXTURE.length];
          pos += len;
          clips.push({ id: nextId++, samples, hint: rand() < 0.3 ? 1.4 : 0, engine: 1, cap: DEFAULT_MAX_SPEED });
        }
        sent.push(...clips);
        got.push(...vs.push(clips, [0, 0.3, 1, 2.5, 3, 10][Math.floor(rand() * 6)]).clips);
      }
      const last = vs.flush();
      got.push(...last.clips);

      expect(last.entries).toBeGreaterThan(2);
      expect([last.holding, last.stretching]).toEqual([false, false]);
      expect(got.map((c) => c.id)).toEqual(sent.map((c) => c.id));
      // Every output sample stands for input of exactly one clip: a clip's output times its rate is its input.
      const worst = Math.max(
        ...got.map((c, i) => Math.abs(c.samples.length * c.rateMean - sent[i].samples.length) - 0.004 * c.samples.length),
      );
      expect(worst).toBeLessThanOrEqual(4);
      for (const c of got) expect(c.rateMax).toBeGreaterThanOrEqual(c.rateMean - 1e-12);
    });

    it('holds a stretched clip until the next clip carries its tail out, or a flush', async () => {
      const a = await Voice.create();
      const [c1] = clipsOf(FIXTURE.subarray(0, SR), SR);
      let r = a.push([c1], 3);
      expect([r.clips.length, r.holding, r.stretching]).toEqual([0, true, true]);
      const [c2] = clipsOf(FIXTURE.subarray(SR, SR + 1200), 1200); // 50 ms: short of the pipeline's latency
      r = a.push([c2], 3);
      expect(r.clips).toEqual([]);
      const [c3] = clipsOf(FIXTURE.subarray(SR + 1200, SR + 6000), 4800); // 200 ms
      r = a.push([c3], 3);
      expect(r.clips.map((c) => c.id)).toEqual([c1.id, c2.id]);
      r = a.flush();
      expect(r.clips.map((c) => c.id)).toEqual([c3.id]);

      const b = await Voice.create();
      const [d1] = clipsOf(FIXTURE.subarray(0, SR), SR);
      expect(b.push([d1], 3).clips).toEqual([]);
      expect(b.flush().clips.map((c) => c.id)).toEqual([d1.id]);
    });
  });

  describe('entry', () => {
    it.each([0.52, 1.0, 2.4, 6.4])('enters inside speech at %s s with no gap and no click', async (at) => {
      const e = Math.round(at * SR);
      const v = await Voice.create();
      v.pushEach(clipsOf(FIXTURE.subarray(0, e)), 0);
      expect(v.last.stretching).toBe(false);
      v.pushEach(clipsOf(FIXTURE.subarray(e, e + SR)), 3);
      expect(v.last.stretching).toBe(true);
      v.flush();
      expect(v.last.entries).toBe(1);

      const out = v.output();
      expect(same(out.subarray(0, e), FIXTURE.subarray(0, e))).toBe(true);
      let err = 0;
      for (let i = e; i < e + BLOCK; i++) err += (out[i] - FIXTURE[i]) ** 2;
      const errDb = 20 * Math.log10(Math.sqrt(err / BLOCK) / rms(FIXTURE, e, e + BLOCK));
      expect(errDb).toBeLessThanOrEqual(-30);
      expect(maxStep(out, e - BLOCK, e + BLOCK)).toBeLessThanOrEqual(maxStep(FIXTURE, e - BLOCK, e + BLOCK));
    });

    it('counts in the backlog the output earlier in the same call and the output held for incomplete clips', async () => {
      const v = await Voice.create();
      const [long] = clipsOf(FIXTURE.subarray(0, 4 * SR), 4 * SR);
      v.push([long], 0);
      // At aheadS 0 the backlog passes 2 s after 200 blocks of this call's output: the 201st block enters.
      const e = 201 * BLOCK;
      expect([v.last.clips.length, v.last.entries, v.last.holding]).toEqual([0, 1, true]);
      const r0 = v.rates[v.rates.length - 1];
      // aheadS 0 again, but nearly 4 s of the long clip's output is held: the target stays above 1.
      v.push(clipsOf(FIXTURE.subarray(4 * SR, 5 * SR), SR), 0);
      expect(v.rates[v.rates.length - 1]).toBeGreaterThan(r0);
      v.flush();
      const out = v.output();
      expect(same(out.subarray(0, e), FIXTURE.subarray(0, e))).toBe(true);
      expect(same(out.subarray(0, e + BLOCK), FIXTURE.subarray(0, e + BLOCK))).toBe(false);
    });

    it('a hint of 1.4 enters at aheadS 1 with a 1 s clip, not at aheadS 0.1 with a 40 ms clip', async () => {
      const a = await Voice.create();
      a.push(clipsOf(FIXTURE.subarray(0, SR), SR, { hint: 1.4 }), 1);
      expect([a.last.stretching, a.last.entries]).toEqual([true, 1]);

      const b = await Voice.create();
      const [c] = clipsOf(FIXTURE.subarray(0, CLIP), CLIP, { hint: 1.4 });
      const r = b.push([c], 0.1);
      expect([r.stretching, r.holding, r.entries]).toEqual([false, false, 0]);
      expect(same(r.clips[0].samples, c.samples)).toBe(true);

      // The clip in hand alone may carry the entry.
      const d = await Voice.create();
      d.push(clipsOf(FIXTURE.subarray(0, SR), SR, { hint: 1.4 }), 0.1);
      expect([d.last.stretching, d.last.entries]).toEqual([true, 1]);
    });
  });

  describe('stretch', () => {
    it('glides at the slew to DEFAULT_MAX_SPEED / engine and holds it there (engine 1.3, the whole fixture)', async () => {
      const v = await Voice.create();
      v.pushEach(clipsOf(FIXTURE, CLIP, { engine: 1.3 }), 10);
      v.flush();
      const cap = DEFAULT_MAX_SPEED / 1.3;
      expect(v.rates[0] - 1).toBeLessThanOrEqual(SLEW_PER_BLOCK + 1e-12);
      expect(maxAdjacentChange(v.rates)).toBeLessThanOrEqual(SLEW_PER_BLOCK + 1e-12);
      expect(Math.max(...v.rates)).toBe(cap);
      const reachedS = (v.rates.indexOf(cap) * BLOCK_MS) / 1000;
      expect(reachedS).toBeGreaterThan(5.0);
      expect(reachedS).toBeLessThan(5.2);
      expect(v.rates[v.rates.length - 1]).toBe(cap);
      expect(v.got[v.got.length - 1].rateMax).toBe(cap);
    });

    it('at a constant aheadS 10 the output is the input over the mean rate, within one block, once the pipeline lag is counted', async () => {
      const v = await Voice.create();
      v.pushEach(clipsOf(FIXTURE), 10);
      v.flush();
      const out = v.output();
      const meanRate = v.got.reduce((s, c) => s + c.samples.length * c.rateMean, 0) / out.length;
      const rEnd = v.rates[v.rates.length - 1];
      expect(meanRate).toBeGreaterThan(1.1);
      expect(rEnd).toBeGreaterThan(1.2);
      // The pipeline lags its input by inputLatency + r·outputLatency: entered at rate 1 and flushed at rEnd, the
      // output counted at its applied rates stands for OUTPUT_LATENCY·(rEnd − 1) input samples more than it consumed.
      const input = FIXTURE.length + OUTPUT_LATENCY * (rEnd - 1);
      expect(Math.abs(out.length - input / meanRate)).toBeLessThanOrEqual(BLOCK);
    });

    it('drops to DEFAULT_MAX_SPEED / engine at once when the clip at the input position carries a higher engine factor', async () => {
      const v = await Voice.create(FAST_SLEW_FOR_SHORT_FIXTURE);
      v.pushEach(clipsOf(FIXTURE.subarray(0, 2 * SR)), 10);
      expect(v.rates[v.rates.length - 1]).toBe(DEFAULT_MAX_SPEED);
      const before = v.rates.length;
      v.pushEach(clipsOf(FIXTURE.subarray(2 * SR, 3 * SR), CLIP, { engine: 1.3 }), 10);
      const after = v.rates.slice(before);
      // The first block may still start in the last engine-1 clip; every later one is capped.
      expect(after.slice(1).every((r) => r === DEFAULT_MAX_SPEED / 1.3)).toBe(true);
    });

    it('holds DEFAULT_MAX_SPEED / engine for a clip still in the pipeline when the next clips carry a lower engine factor', async () => {
      const v = await Voice.create();
      const sent = [...clipsOf(tone(7), CLIP, { engine: 1.3 }), ...clipsOf(tone(4), CLIP, { engine: 1 })];
      v.pushEach(sent, 10);
      v.flush();
      const engineOf = new Map(sent.map((c) => [c.id, c.engine]));
      expect(v.got.map((c) => c.id)).toEqual(sent.map((c) => c.id));
      const worst = Math.max(...v.got.map((c) => (engineOf.get(c.id) ?? 1) * c.rateMax));
      expect(worst).toBeLessThanOrEqual(DEFAULT_MAX_SPEED + 1e-9);
      // Engine 1.3 reached its cap; once the pipeline holds engine-1 input only, the rate rises past it at the slew.
      const cap = DEFAULT_MAX_SPEED / 1.3;
      expect(v.rates).toContain(cap);
      expect(v.rates[v.rates.length - 1]).toBeGreaterThan(cap + 0.05);
      expect(maxAdjacentChange(v.rates)).toBeLessThanOrEqual(SLEW_PER_BLOCK + 1e-12);

      // A higher-engine clip left short of a block is released by the flush under its own cap.
      const w = await Voice.create(FAST_SLEW_FOR_SHORT_FIXTURE);
      w.pushEach(clipsOf(tone(3)), 10);
      expect(w.rates[w.rates.length - 1]).toBe(DEFAULT_MAX_SPEED);
      const blockIn = DEFAULT_MAX_SPEED * BLOCK;
      const held = 3 * SR - (LATENCY + w.rates.reduce((n, r) => n + Math.round(r * BLOCK), 0));
      w.push(clipsOf(tone(1).subarray(0, blockIn - held), blockIn), 10); // one more block at 1.5: nothing held after it
      expect(w.rates[w.rates.length - 1]).toBe(DEFAULT_MAX_SPEED);
      const [last] = clipsOf(tone(1).subarray(0, 200), 200, { engine: 1.3 }); // short of a block even at the 1.3 cap
      const blocks = w.rates.length;
      w.push([last], 10);
      expect(w.rates.length).toBe(blocks);
      w.flush();
      const back = w.got[w.got.length - 1];
      expect(back.id).toBe(last.id);
      expect(back.samples.length).toBeGreaterThan(100);
      expect(1.3 * back.rateMax).toBeLessThanOrEqual(DEFAULT_MAX_SPEED + 1e-9);
    });

    it("rises past the default maximum to the clips' own cap, and never above it (cap 2, a 20 s backlog)", async () => {
      const v = await Voice.create(FAST_SLEW_FOR_SHORT_FIXTURE);
      v.pushEach(clipsOf(tone(12), CLIP, { cap: 2 }), 20);
      v.flush();
      expect(Math.max(...v.rates)).toBeGreaterThan(DEFAULT_MAX_SPEED + 0.1);
      expect(Math.max(...v.rates)).toBeLessThanOrEqual(2 + 1e-9);
      expect(Math.max(...v.got.map((c) => c.rateMax))).toBeLessThanOrEqual(2 + 1e-9);
    });

    it('holds engine × rate within each clip’s cap (engine 1.3, cap 1.5)', async () => {
      const v = await Voice.create(FAST_SLEW_FOR_SHORT_FIXTURE);
      v.pushEach(clipsOf(tone(12), CLIP, { engine: 1.3, cap: 1.5 }), 20);
      v.flush();
      expect(Math.max(...v.rates)).toBe(1.5 / 1.3);
      for (const c of v.got) expect(1.3 * c.rateMax).toBeLessThanOrEqual(1.5 + 1e-9);
    });

    it('reads a missing or non-finite cap as DEFAULT_MAX_SPEED', async () => {
      for (const cap of [undefined, NaN, Infinity]) {
        const v = await Voice.create(FAST_SLEW_FOR_SHORT_FIXTURE);
        v.pushEach(clipsOf(tone(12)).map((c) => ({ ...c, cap: cap as number })), 20);
        v.flush();
        expect(Math.max(...v.rates)).toBe(DEFAULT_MAX_SPEED);
      }
    });

    it('keeps the pitch of a tone', async () => {
      const v = await Voice.create(FAST_SLEW_FOR_SHORT_FIXTURE);
      v.pushEach(clipsOf(tone(4)), 10);
      v.flush();
      expect(Math.max(...v.rates)).toBe(DEFAULT_MAX_SPEED);
      expect(Math.abs(dominantHz(v.output()) - 200) / 200).toBeLessThan(0.02);
    });
  });

  describe('carry across a starvation flush', () => {
    const SECOND = () => clipsOf(tone(3));

    it('(a) a clip pushed 2 s later enters at the carried rate less the glide, 1.5 - 0.06', async () => {
      const v = await flushedAtCap(100);
      v.push(SECOND(), 10, 102);
      expect(v.last.entries).toBe(2);
      expect(Math.abs(v.rates[0] - (DEFAULT_MAX_SPEED - 2 * RATE_SLEW_PER_S))).toBeLessThanOrEqual(SLEW_PER_BLOCK + 1e-9);
    });

    it('(b) 30 s later it enters at 1', async () => {
      const v = await flushedAtCap(100);
      v.push(SECOND(), 10, 130);
      expect(v.rates[0] - 1).toBeLessThanOrEqual(SLEW_PER_BLOCK + 1e-9);
    });

    it('(c) after reset() it enters at 1; with no time given there is no carry either', async () => {
      const v = await flushedAtCap(100);
      v.vs.reset();
      v.push(SECOND(), 10, 101);
      expect(v.rates[0] - 1).toBeLessThanOrEqual(SLEW_PER_BLOCK + 1e-9);
      const w = await flushedAtCap(100);
      w.push(SECOND(), 10);
      expect(w.rates[0] - 1).toBeLessThanOrEqual(SLEW_PER_BLOCK + 1e-9);
    });

    it('does not enter on a carried rate alone: with the target at 1 the next clip passes', async () => {
      const v = await flushedAtCap(100);
      const [c] = SECOND();
      const r = v.push([c], 0, 101);
      expect([r.stretching, r.entries]).toEqual([false, 1]);
      expect(same(r.clips[0].samples, c.samples)).toBe(true);
    });

    it('(d) an entry at 1.44 keeps every output sample with exactly one clip and joins without a click', async () => {
      const long = concat([FIXTURE, FIXTURE, FIXTURE, FIXTURE]);
      const a = Math.round(26 * SR);
      const v = await Voice.create();
      const first = clipsOf(long.subarray(0, a));
      v.pushEach(first, 10, 0);
      expect(v.rates[v.rates.length - 1]).toBe(DEFAULT_MAX_SPEED);
      v.flush(0);
      const e = v.output().length;
      v.rates.length = 0;
      const second = clipsOf(long.subarray(a, Math.round(33 * SR)));
      v.pushEach(second, 10, 2);
      v.flush(2);
      expect(v.last.entries).toBe(2);
      expect(Math.abs(v.rates[0] - (DEFAULT_MAX_SPEED - 2 * RATE_SLEW_PER_S))).toBeLessThanOrEqual(SLEW_PER_BLOCK + 1e-9);

      const sent = [...first, ...second];
      expect(v.got.map((c) => c.id)).toEqual(sent.map((c) => c.id));
      const worst = Math.max(
        ...v.got.map((c, i) => Math.abs(c.samples.length * c.rateMean - sent[i].samples.length) - 0.004 * c.samples.length),
      );
      expect(worst).toBeLessThanOrEqual(4);
      const out = v.output();
      expect(maxStep(out, e - BLOCK, e + BLOCK)).toBeLessThanOrEqual(maxStep(long, a - BLOCK, a + BLOCK) + 0.01);
    });
  });

  describe('an entry waiting for its pre-roll', () => {
    it('is re-planned under the cap of a clip with a higher engine factor that arrives while it waits', async () => {
      const v = await flushedAtCap(100);
      const e = v.output().length;
      const first = clipsOf(tone(0.04), CLIP, { engine: 1 });
      // The carry (1.5) starts the entry; a 40 ms clip cannot fill its pre-roll yet.
      v.push(first, 10, 100);
      expect(v.last.stretching).toBe(true);
      const second = clipsOf(tone(2), SR, { engine: 1.5 });
      v.pushEach(second, 10, 100);
      v.flush(100);
      const sent = [...first, ...second];
      const got = v.got.slice(-sent.length);
      expect(got.map((c) => c.id)).toEqual(sent.map((c) => c.id));
      // Every clip's output, at its mean rate, is its input: the first one is not cut to a part of itself.
      sent.forEach((c, i) => {
        const g = got[i];
        expect(Math.abs(g.samples.length * g.rateMean - c.samples.length) - 0.004 * g.samples.length).toBeLessThanOrEqual(4);
      });
      expect(v.output().length).toBeGreaterThan(e);
      // And nothing runs above the cap over the engine factor.
      for (const g of got.slice(1)) expect(g.rateMax * 1.5).toBeLessThanOrEqual(DEFAULT_MAX_SPEED + 0.05);
    });
  });

  describe('a flush of an entry still waiting for its pre-roll', () => {
    it('drops the carried rate when it releases speech at 1, so the next sentence does not start above 1 on the old rate', async () => {
      const v = await flushedAtCap(100);
      v.push(clipsOf(tone(0.04)), 10, 100);
      expect(v.last.stretching).toBe(true);
      v.flush(100.1);
      expect(v.last.carrying).toBe(false);
      v.rates.length = 0;
      v.push(clipsOf(tone(3)), 10, 100.2);
      expect(v.rates[0] - 1).toBeLessThanOrEqual(SLEW_PER_BLOCK + 1e-9);
    });

    it('keeps the carry when the pre-roll it releases is silent', async () => {
      const v = await flushedAtCap(100);
      v.push(clipsOf(new Float32Array(Math.round(0.04 * SR))), 10, 100);
      v.flush(100.1);
      expect(v.last.carrying).toBe(true);
    });
  });

  describe("carry under the stage's conditions (a small queue right after a flush, chunked delivery)", () => {
    const W = 48;
    /** Every emitted rate (pass included) from now on. */
    function recordEmits(v: Voice): number[] {
      const emits: number[] = [];
      const host = v.vs as unknown as { emitTo: (...a: unknown[]) => unknown };
      const orig = host.emitTo.bind(v.vs);
      host.emitTo = (...a: unknown[]) => { emits.push(a[2] as number); return orig(...a); };
      return emits;
    }
    const one = (samples: Float32Array) => clipsOf(samples, samples.length);
    /** Seconds of the rate-1 prefix, and the first emitted rate above 1 after it (NaN when there is none). */
    function afterPass(emits: readonly number[]) {
      const i = emits.findIndex((r) => r > 1);
      return { before: i < 0 ? emits.length : i, first: i < 0 ? NaN : emits[i], prev: i > 0 ? emits[i - 1] : NaN };
    }

    it('a whole sentence pushed with a small queue enters at its start at the carried rate: nothing passes at 1 first', async () => {
      const v = await flushedAtCap(100);
      const emits = recordEmits(v);
      v.push(one(FIXTURE.subarray(0, Math.round(3.7 * SR))), 0.2, 100.5);
      const a = afterPass(emits);
      expect(a.before).toBe(0);
      expect(v.last.entries).toBe(2);
      expect(Math.abs(v.rates[0] - (DEFAULT_MAX_SPEED - 0.5 * RATE_SLEW_PER_S))).toBeLessThanOrEqual(SLEW_PER_BLOCK + 1e-9);
    });

    it('chunked delivery at 4x: speech passes at 1 before the queue reaches the entry rule, so the carry is gone and the entry starts at 1', async () => {
      const v = await flushedAtCap(100);
      const emits = recordEmits(v);
      let t = 100.5;
      let ahead = 0;
      for (const c of clipsOf(FIXTURE.subarray(0, Math.round(3.7 * SR)), Math.round(0.04 * SR))) {
        v.push([c], ahead, t);
        ahead += c.samples.length / SR - 0.01;
        t += 0.01;
      }
      const a = afterPass(emits);
      expect(a.before).toBeGreaterThan(0);
      expect(v.last.entries).toBe(2);
      expect(a.first - a.prev).toBeLessThanOrEqual(SLEW_PER_BLOCK + 1e-9);
      expect(a.first).toBeLessThan(1 + 2 * SLEW_PER_BLOCK);
    });

    it('silent blocks passing at 1 keep the carry', async () => {
      const v = await flushedAtCap(100);
      const emits = recordEmits(v);
      v.push(one(new Float32Array(Math.round(0.3 * SR))), 0.2, 100.1);
      expect(emits.every((r) => r === 1)).toBe(true);
      v.push(one(tone(3)), 0.2, 100.5);
      expect(Math.abs(v.rates[0] - (DEFAULT_MAX_SPEED - 0.5 * RATE_SLEW_PER_S))).toBeLessThanOrEqual(SLEW_PER_BLOCK + 1e-9);
    });

    it('a speech block passing at 1 drops the carry', async () => {
      const v = await flushedAtCap(100);
      v.push(one(tone(0.2)), 0.2, 100.1);
      v.push(one(tone(3)), 0.2, 100.5);
      expect(v.last.entries).toBe(2);
      expect(v.rates[0] - 1).toBeLessThanOrEqual(SLEW_PER_BLOCK + 1e-9);
    });

    it.each([0.3, 0.6, 0.9, 6.0, 6.4])('the entry join keeps the step within the source step + 0.01 FS (speech from %s s)', async (from) => {
      const v = await flushedAtCap(100);
      const e = v.output().length;
      const sent = FIXTURE.slice(Math.round(from * SR), Math.round((from + 3) * SR));
      v.push(one(sent), 0.2, 100.5);
      v.flush(104);
      expect(v.last.entries).toBe(2);
      expect(maxStep(v.output(), e - W, e + W) - maxStep(sent, 0, W)).toBeLessThanOrEqual(0.01);
    });

    it('after a real gap (aheadS 0) the join fades from the input and does not step toward the last flushed sample', async () => {
      const first = async (ahead: number) => {
        const v = await flushedAtCap(100);
        const e = v.output().length;
        const sent = FIXTURE.slice(Math.round(0.9 * SR), Math.round(3.9 * SR));
        v.push(one(sent), ahead, 100.5);
        v.flush(104);
        return { out0: v.output()[e], in0: sent[0], last: v.output()[e - 1] };
      };
      const gap = await first(0);
      const live = await first(0.2);
      expect(Math.abs(gap.out0 - gap.in0)).toBeLessThan(Math.abs(live.out0 - live.in0));
      expect(Math.abs(live.out0 - live.last)).toBeLessThan(Math.abs(gap.out0 - gap.last));
    });

    it('a flush before the first stretched block still joins the entry', async () => {
      const v = await flushedAtCap(100);
      const e = v.output().length;
      const sent = FIXTURE.slice(Math.round(0.3 * SR), Math.round(0.8 * SR));
      const preRoll = (v.vs as unknown as { stretch: StreamingStretch }).stretch.outputSeekLength(DEFAULT_MAX_SPEED - 0.015);
      v.push(one(sent.subarray(0, preRoll + 100)), 0.6, 100.5);
      expect(v.rates).toEqual([]);
      v.flush(100.6);
      expect(v.last.entries).toBe(2);
      expect(maxStep(v.output(), e - W, e + W) - maxStep(sent, 0, W)).toBeLessThanOrEqual(0.01);
    });

    it('a non-finite atS means no carry: the voice neither stalls nor drops clips', async () => {
      for (const bad of ['flush', 'push'] as const) {
        const v = await Voice.create();
        v.pushEach(clipsOf(tone(25)), 10, 0);
        v.flush(bad === 'flush' ? NaN : 100);
        v.rates.length = 0;
        const sent = clipsOf(tone(3));
        v.pushEach(sent, 10, bad === 'push' ? NaN : 101);
        v.flush(102);
        expect(v.rates.length).toBeGreaterThan(100);
        expect(v.rates[0] - 1).toBeLessThanOrEqual(SLEW_PER_BLOCK + 1e-9);
        expect(v.got.map((c) => c.id).slice(-sent.length)).toEqual(sent.map((c) => c.id));
      }
    });
  });

  describe('exit', () => {
    it('glides back to 1 when aheadS falls, exits in the pause with no click, then passes 1:1', async () => {
      const v = await Voice.create(FAST_SLEW_FOR_SHORT_FIXTURE);
      const fall = Math.round(2.64 * SR);
      v.pushEach(clipsOf(FIXTURE), (pos) => (pos < fall ? 10 : 1));
      v.flush();
      expect([v.last.entries, v.last.exits, v.last.starved]).toEqual([1, 1, 0]);
      expect(Math.max(...v.rates)).toBe(DEFAULT_MAX_SPEED);
      expect(v.rates[v.rates.length - 1]).toBe(1);
      expect(maxAdjacentChange(v.rates)).toBeLessThanOrEqual((FAST_SLEW_FOR_SHORT_FIXTURE * BLOCK_MS) / 1000 + 1e-12);

      // Entered at 0: the stretched blocks, then the exit's flush of the pipeline, then pass.
      const out = v.output();
      const x = v.rates.length * BLOCK + LATENCY;
      const resume = FIXTURE.length - (out.length - x);
      expect(resume / SR).toBeGreaterThan(PAUSE.from);
      expect(resume / SR).toBeLessThan(PAUSE.to);
      expect(same(out.subarray(x), FIXTURE.subarray(resume))).toBe(true);
      expect(maxStep(out, x - BLOCK, x + BLOCK)).toBeLessThanOrEqual(maxStep(FIXTURE, resume - BLOCK, resume + BLOCK) + 0.01);
    });

    it('at the default slew 1.5 -> 1 takes about 16.7 s of output (a 48 s tone with silent gaps)', async () => {
      const gapped = tone(48);
      for (let s = 2; s < 48; s += 2) gapped.fill(0, Math.round((s - 0.3) * SR), Math.round(s * SR));
      const v = await Voice.create();
      v.pushEach(clipsOf(gapped), () => (v.rates.length < 1700 ? 10 : 1));
      v.flush();
      expect([v.last.entries, v.last.exits, v.last.starved]).toEqual([1, 1, 0]);
      expect(maxAdjacentChange(v.rates)).toBeLessThanOrEqual(SLEW_PER_BLOCK + 1e-12);
      const top = v.rates.indexOf(DEFAULT_MAX_SPEED);
      const lastTop = v.rates.lastIndexOf(DEFAULT_MAX_SPEED);
      const down = v.rates.indexOf(1, lastTop);
      const glideS = (n: number) => (n * BLOCK_MS) / 1000;
      expect(Math.abs(glideS(top + 1) - 0.5 / RATE_SLEW_PER_S)).toBeLessThan(0.02);
      expect(Math.abs(glideS(down - lastTop) - 0.5 / RATE_SLEW_PER_S)).toBeLessThan(0.02);

      // The rate is back to 1 inside a tone; the exit waits for the next gap.
      expect(v.rates.length - 1 - down).toBeGreaterThan(10);
      const out = v.output();
      const x = v.rates.length * BLOCK + LATENCY;
      const resume = gapped.length - (out.length - x);
      expect((resume / SR) % 2).toBeGreaterThanOrEqual(1.7);
      expect(maxStep(out, x - BLOCK, x + BLOCK)).toBeLessThanOrEqual(maxStep(gapped, resume - BLOCK, resume + BLOCK) + 0.01);
      expect(same(out.subarray(x), gapped.subarray(resume))).toBe(true);
      expect(out.length - x).toBeGreaterThan(SR); // the stream exited well before its end
    });
  });

  describe('non-finite inputs', () => {
    /** Enters on 1 s of speech at aheadS 10, then pushes 1 s more at `later` and flushes. */
    async function stretchThen(later: number, slewPerS?: number) {
      const v = await Voice.create(slewPerS);
      const sent = clipsOf(FIXTURE.subarray(0, SR));
      v.pushEach(sent, 10);
      expect(v.last.stretching).toBe(true);
      const more = clipsOf(FIXTURE.subarray(SR, 2 * SR));
      v.pushEach(more, later);
      v.flush();
      expect(v.got.map((c) => c.id)).toEqual([...sent, ...more].map((c) => c.id));
      return v;
    }

    it.each([NaN, Infinity])('an aheadS of %s while stretching counts as 0 and returns promptly', async (bad) => {
      const v = await stretchThen(bad);
      const zero = await stretchThen(0);
      expect(v.rates).toEqual(zero.rates);
      expect(same(v.output(), zero.output())).toBe(true);
    });

    it('a NaN slewPerS behaves as the default', async () => {
      const v = await stretchThen(3, NaN);
      const dflt = await stretchThen(3);
      expect(v.rates).toEqual(dflt.rates);
      expect(same(v.output(), dflt.output())).toBe(true);
    });
  });

  describe('flush', () => {
    it('returns held pre-roll 1:1', async () => {
      const v = await Voice.create();
      const [c] = clipsOf(FIXTURE.subarray(SR, SR + 1200), 1200);
      let r = v.push([c], 3);
      expect([r.clips.length, r.holding, r.stretching, r.entries]).toEqual([0, true, true, 0]);
      r = v.flush();
      expect(r.clips.map((x) => x.id)).toEqual([c.id]);
      expect(same(r.clips[0].samples, c.samples)).toBe(true);
      expect([r.holding, r.stretching, r.entries, r.exits, r.starved]).toEqual([false, false, 0, 0, 1]);
    });

    it('while stretching returns everything held, counts the exit as starved, then passes 1:1', async () => {
      const v = await Voice.create();
      const clips = clipsOf(FIXTURE.subarray(0, SR));
      v.pushEach(clips, 3);
      expect([v.last.holding, v.last.stretching]).toEqual([true, true]);
      const r = v.flush();
      expect(r.clips.length).toBeGreaterThan(0);
      expect(v.got.map((c) => c.id)).toEqual(clips.map((c) => c.id));
      expect([r.holding, r.stretching, r.entries, r.exits, r.starved]).toEqual([false, false, 1, 1, 1]);
      const [after] = clipsOf(FIXTURE.subarray(SR, SR + CLIP));
      const p = v.push([after], 0);
      expect(same(p.clips[0].samples, after.samples)).toBe(true);
      expect(v.vs.flush().clips).toEqual([]);
    });

    it('counts entries and exits, a silence exit and a starvation flush alike', async () => {
      const v = await Voice.create(FAST_SLEW_FOR_SHORT_FIXTURE);
      const fall = Math.round(2.64 * SR);
      const again = Math.round(6.4 * SR);
      v.pushEach(clipsOf(FIXTURE), (pos) => (pos < fall || pos >= again ? 10 : 1));
      expect([v.last.entries, v.last.exits, v.last.starved, v.last.stretching]).toEqual([2, 1, 0, true]);
      v.flush();
      expect([v.last.entries, v.last.exits, v.last.starved, v.last.stretching]).toEqual([2, 2, 1, false]);
    });
  });

  describe('fixed rate (a clip that states its rate)', () => {
    // Rate 2 is above the clips' cap (DEFAULT_MAX_SPEED): a fixed clip is not held to it.
    it.each([
      [1.5, 2],
      [0.5, 6],
      [2, 1.5],
    ])('a 3 s clip at rate %s, pushed at aheadS 0 and flushed, plays %s s, every output sample at its rate', async (rate, seconds) => {
      const v = await Voice.create();
      const [c] = clipsOf(gappedTone(3), 3 * SR, { rate });
      const r = v.push([c], 0);
      expect([r.stretching, r.entries]).toEqual([true, 1]);
      v.flush();
      expect(v.got.map((g) => g.id)).toEqual([c.id]);
      const [g] = v.got;
      expect(Math.abs(g.samples.length - seconds * SR)).toBeLessThanOrEqual(BLOCK);
      // Nothing of it was passed through at 1: every block, and the flush, ran at its rate (the join fade is inside the first block).
      expect(g.rateMean).toBeCloseTo(rate, 12);
      expect(g.rateMax).toBe(rate);
      expect(v.rates.length).toBeGreaterThan(100);
      expect(v.rates.every((x) => x === rate)).toBe(true);
      expect([v.last.stretching, v.last.exits, v.last.starved]).toEqual([false, 1, 1]);
    });

    it.each([1.5, 0.5])('a clip at rate %s with 1 s of silence in its middle stays in stretch: no exit until flush()', async (rate) => {
      const v = await Voice.create();
      const [c] = clipsOf(concat([tone(1), new Float32Array(SR), tone(1)]), 3 * SR, { rate });
      v.push([c], 0);
      expect([v.last.stretching, v.last.entries, v.last.exits]).toEqual([true, 1, 0]);
      // Entered at its start (a pre-roll of inputLatency + rate·outputLatency) and held its rate through the silence.
      const preRoll = LATENCY - OUTPUT_LATENCY + rate * OUTPUT_LATENCY;
      expect(v.rates.length).toBe(Math.floor((3 * SR - preRoll) / (rate * BLOCK)));
      expect(v.rates.every((r) => r === rate)).toBe(true);
      v.flush();
      expect([v.last.stretching, v.last.entries, v.last.exits]).toEqual([false, 1, 1]);
    });

    it('a flush() from a fixed stretch leaves no carry: a 1 s tone without a rate at aheadS 0 then passes 1:1', async () => {
      const v = await Voice.create();
      v.push(clipsOf(tone(3), 3 * SR, { rate: 1.5 }), 0, 100);
      expect([v.last.stretching, v.last.entries]).toEqual([true, 1]);
      v.flush(100);
      expect([v.last.carrying, v.last.stretching]).toEqual([false, false]);
      const [c] = clipsOf(tone(1), SR);
      const r = v.push([c], 0, 100.1);
      expect([r.carrying, r.stretching, r.entries]).toEqual([false, false, 1]);
      expect(same(r.clips[0].samples, c.samples)).toBe(true);
    });

    it('a 50 ms clip at rate 1.5 waits for its pre-roll (entering); a 500 ms clip completes the entry; both come out whole, in order', async () => {
      const v = await Voice.create();
      const x = tone(0.55);
      const [a] = clipsOf(x.subarray(0, 1200), 1200, { rate: 1.5 });
      let r = v.push([a], 0);
      expect([r.holding, r.entering, r.stretching, r.entries, r.clips.length]).toEqual([true, true, true, 0, 0]);
      const [b] = clipsOf(x.subarray(1200), SR, { rate: 1.5 });
      r = v.push([b], 0);
      expect([r.entering, r.stretching, r.entries]).toEqual([false, true, 1]);
      v.flush();
      expect(v.got.map((g) => g.id)).toEqual([a.id, b.id]);
      expect(conserved(v.got, [a, b])).toBe(true);
      expect(v.got.map((g) => g.rateMax)).toEqual([1.5, 1.5]);
    });

    it('returns every clip once, in order, whole, across fixed 1.5, fixed 1.5, auto, fixed 1.5', async () => {
      const v = await Voice.create();
      const x = gappedTone(4);
      const sent = [
        ...clipsOf(x.subarray(0, SR), SR, { rate: 1.5 }),
        ...clipsOf(x.subarray(SR, 2 * SR), SR, { rate: 1.5 }),
        ...clipsOf(x.subarray(2 * SR, 3 * SR), SR),
        ...clipsOf(x.subarray(3 * SR), SR, { rate: 1.5 }),
      ];
      v.pushEach(sent, 0);
      expect([v.last.stretching, v.last.entries, v.last.exits]).toEqual([true, 1, 0]);
      v.flush();
      expect(v.got.map((g) => g.id)).toEqual(sent.map((c) => c.id));
      expect(conserved(v.got, sent)).toBe(true);
      expect([v.got[0].rateMax, v.got[1].rateMax, v.got[3].rateMax]).toEqual([1.5, 1.5, 1.5]);
      expect(v.got[2].rateMax).toBeLessThanOrEqual(1.5);
    });

    it('after a fixed 0.5 stretch clips without a rate take the auto rules: they glide to 1 at the slew and exit at silence', async () => {
      // At the default slew 0.5 -> 1 takes 16.7 s of output, about 12.5 s of input.
      const v = await Voice.create();
      const fixed = clipsOf(tone(0.3), CLIP, { rate: 0.5 });
      v.pushEach(fixed, 0);
      const atFixed = v.rates.length;
      expect(atFixed).toBeGreaterThan(0);
      expect(v.rates.every((r) => r === 0.5)).toBe(true);
      const auto = clipsOf(gappedTone(15));
      v.pushEach(auto, 0);
      expect([v.last.stretching, v.last.entries, v.last.exits, v.last.starved]).toEqual([false, 1, 1, 0]);
      const glide = v.rates.slice(atFixed - 1);
      expect(glide[glide.length - 1]).toBe(1);
      expect(Math.abs((glide.indexOf(1) * BLOCK_MS) / 1000 - 0.5 / RATE_SLEW_PER_S)).toBeLessThan(0.02);
      expect(maxAdjacentChange(glide)).toBeLessThanOrEqual(SLEW_PER_BLOCK + 1e-12);
      v.flush();
      const sent = [...fixed, ...auto];
      expect(v.got.map((g) => g.id)).toEqual(sent.map((c) => c.id));
      expect(conserved(v.got, sent)).toBe(true);
    });

    it.each([NaN, Infinity, 0, -1])('reads a rate of %s as none: after a fixed clip the stream takes it under the auto rules, neither stalling nor dropping it', async (rate) => {
      const v = await Voice.create();
      const sent = [...clipsOf(tone(1), SR, { rate: 1.5 }), ...clipsOf(tone(1), SR, { rate })];
      v.pushEach(sent, 0);
      // The fixed clip alone fills about 57 blocks; the second clip's input is consumed too.
      expect(v.rates.length).toBeGreaterThan(100);
      expect(v.rates.every((r) => Number.isFinite(r) && r >= 1)).toBe(true);
      v.flush();
      expect(v.got.map((g) => g.id)).toEqual(sent.map((c) => c.id));
    });
  });

  it('reset forgets held input and returns to pass; a run after it repeats a fresh run exactly', async () => {
    const run = (v: Voice): Float32Array => {
      const from = v.got.length;
      v.pushEach(clipsOf(FIXTURE.subarray(0, 2 * SR)), 10);
      v.flush();
      return concat(v.got.slice(from).map((c) => c.samples));
    };
    const fresh = run(await Voice.create());

    const v = await Voice.create();
    const forgotten = clipsOf(FIXTURE.subarray(0, SR / 2));
    v.pushEach(forgotten, 10);
    expect(v.last.holding).toBe(true);
    const atReset = v.got.length;
    v.vs.reset();
    const [c] = clipsOf(FIXTURE.subarray(SR, SR + CLIP));
    const r = v.push([c], 0);
    expect(r.clips.map((x) => x.id)).toEqual([c.id]);
    expect(same(r.clips[0].samples, c.samples)).toBe(true);
    expect([r.holding, r.stretching]).toEqual([false, false]);
    expect(v.flush().clips).toEqual([]);

    const again = run(v);
    expect(same(again, fresh)).toBe(true);
    const forgottenIds = new Set(forgotten.map((f) => f.id));
    expect(v.got.slice(atReset).filter((g) => forgottenIds.has(g.id))).toEqual([]);
  });
});
