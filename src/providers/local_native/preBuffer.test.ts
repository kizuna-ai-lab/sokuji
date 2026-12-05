/** The pre-buffer rule for streamed speech (streaming design §5.4): hold a sentence only as long as generation needs. */
import { describe, expect, it } from 'vitest';
import { LEAD_S } from '../../lib/audio/clipQueue';
import {
  DEFAULT_EXPECTED_CHUNK_S, MIN_RATE_SPAN_MS, SpeechPacer, expectedChunkS, generationRate, projectPlayback, shouldStart, type HoldInputs,
} from './preBuffer';

const RATE = 24000;
const chunk = (seconds: number) => new Int16Array(Math.round(seconds * RATE));
const base = (over: Partial<HoldInputs>): HoldInputs => ({
  estimateS: 4, rtf: 1, previousRate: null, expectedChunkS: 0.25, arrivals: [], heldS: 0, aheadS: 0, ...over,
});

describe('generationRate', () => {
  it('one arrival: 1/rtf', () => {
    expect(generationRate(base({ rtf: 0.5, arrivals: [{ atMs: 0, durS: 0.08 }] }))).toBeCloseTo(2, 10);
  });

  it('no rtf: the slow default, never fast (Review Focus 4)', () => {
    expect(generationRate(base({ rtf: 0, arrivals: [{ atMs: 0, durS: 0.08 }] }))).toBeCloseTo(1 / 8, 10);
  });

  it("the last sentence's rate beats the load-time rtf", () => {
    expect(generationRate(base({ rtf: 0.5, previousRate: 1.5, arrivals: [{ atMs: 0, durS: 0.08 }] }))).toBe(1.5);
  });

  it('from two arrivals on: the audio after the first over the time since it', () => {
    const arrivals = [{ atMs: 0, durS: 0.08 }, { atMs: 100, durS: 0.16 }, { atMs: 300, durS: 0.32 }];
    expect(generationRate(base({ arrivals }))).toBeCloseTo(1.6, 10);
  });

  it('two arrivals in the same millisecond are not a rate: the fallback, never Infinity', () => {
    const arrivals = [{ atMs: 1000, durS: 0.32 }, { atMs: 1000, durS: 0.32 }];
    expect(generationRate(base({ rtf: 4, arrivals }))).toBeCloseTo(0.25, 10);
    expect(generationRate(base({ rtf: 4, previousRate: 0.3, arrivals }))).toBe(0.3);
  });

  it(`arrivals closer together than ${MIN_RATE_SPAN_MS} ms, or a clock step backwards, use the fallback`, () => {
    const bunched = [{ atMs: 0, durS: 0.32 }, { atMs: MIN_RATE_SPAN_MS - 1, durS: 0.32 }];
    expect(generationRate(base({ rtf: 2, arrivals: bunched }))).toBeCloseTo(0.5, 10);
    const backwards = [{ atMs: 500, durS: 0.32 }, { atMs: 200, durS: 0.32 }];
    expect(generationRate(base({ rtf: 2, arrivals: backwards }))).toBeCloseTo(0.5, 10);
    const enough = [{ atMs: 0, durS: 0.32 }, { atMs: MIN_RATE_SPAN_MS, durS: 0.32 }];
    expect(generationRate(base({ rtf: 2, arrivals: enough }))).toBeCloseTo(0.32 / (MIN_RATE_SPAN_MS / 1000), 10);
  });
});

describe('shouldStart', () => {
  const first = [{ atMs: 0, durS: 0.08 }];

  it('a card ten times faster than real time plays its first 80 ms at once', () => {
    expect(shouldStart(base({ rtf: 0.1, arrivals: first, heldS: 0.08 }))).toBe(true);
  });

  it('a card near real time waits for one expected chunk plus the lead', () => {
    expect(shouldStart(base({ rtf: 0.97, arrivals: first, heldS: 0.08 }))).toBe(false);
    const gap = 0.25 / (1 / 0.97);
    expect(shouldStart(base({ rtf: 0.97, arrivals: first, heldS: gap + LEAD_S + 1e-9 }))).toBe(true);
  });

  it('a slow card waits, unless the sentence before still has enough queued (Review Focus 2)', () => {
    expect(shouldStart(base({ rtf: 2, arrivals: first, heldS: 0.08 }))).toBe(false);
    expect(shouldStart(base({ rtf: 2, arrivals: first, heldS: 0.08, aheadS: 4.5 }))).toBe(true);
  });

  it('audio past the estimate leaves nothing to wait for but the next chunk (Review Focus 5)', () => {
    const arrivals = [{ atMs: 0, durS: 3 }, { atMs: 3000, durS: 3 }];
    const gap = 3 / (3 / 3);
    expect(shouldStart(base({ arrivals, heldS: 0.5 }))).toBe(false);
    expect(shouldStart(base({ arrivals, heldS: gap + LEAD_S + 1e-9 }))).toBe(true);
  });
});

describe('playbackRate', () => {
  it('a faster client rate shrinks the audio still to come, so a card at 1.2x real time must hold longer', () => {
    const arrivals = [{ atMs: 0, durS: 0.08 }, { atMs: 100, durS: 0.12 }];   // 1.2 s of audio per wall second
    const input = base({ estimateS: 6, arrivals, heldS: 0.2, expectedChunkS: 0.25 });
    // Rate 1.2, 5.8 s to come: at the client's 1x the audio outlasts generation; at 1.5x it is played faster than made.
    const heldS = (rate: number) => {
      let held = 0;
      while (!shouldStart({ ...input, heldS: held, playbackRate: rate }) && held < 60) held += 0.01;
      return held;
    };
    expect(heldS(1.5)).toBeGreaterThan(heldS(1));
    expect(shouldStart({ ...input, heldS: 0, playbackRate: 1 })).toBe(shouldStart({ ...input, heldS: 0 }));
  });
});

describe('expectedChunkS', () => {
  it('a family that grows its chunks has its own size; others the coalescing block', () => {
    expect(expectedChunkS('qwen3_tts')).toBe(0.96);
    // The batch-3 families that stream (BigBlack round 5): 80 ms frames coalesce to 0.32 s; Sopro's blocks reach 1.07 s.
    expect(expectedChunkS('gradium_phonon')).toBe(0.32);
    expect(expectedChunkS('pocket_tts_small')).toBe(0.32);
    expect(expectedChunkS('sopro_tts')).toBe(1.07);
    // The batch-4 families that stream (BigBlack, same method). ZipVoice has no entry: its later blocks are whole text chunks.
    expect(expectedChunkS('breeze_tts')).toBe(1.28);
    expect(expectedChunkS('fish_audio')).toBe(0.28);
    expect(expectedChunkS('voxtral_tts')).toBe(2.0);
    expect(expectedChunkS('zipvoice')).toBe(DEFAULT_EXPECTED_CHUNK_S);
    expect(expectedChunkS(undefined)).toBe(DEFAULT_EXPECTED_CHUNK_S);
    expect(DEFAULT_EXPECTED_CHUNK_S).toBe(0.25);
  });
});

describe('projectPlayback', () => {
  it('back-to-back releases do not stall', () => {
    expect(projectPlayback([{ atMs: 0, durS: 1 }, { atMs: 500, durS: 1 }])).toMatchObject({ stalls: 0, stallMs: 0 });
  });

  it('a release 200 ms after the tail is one stall of 250 ms (200 plus the lead)', () => {
    const r = projectPlayback([{ atMs: 0, durS: 1 }, { atMs: 1250, durS: 1 }]);
    expect(r.stalls).toBe(1);
    expect(r.stallMs).toBeCloseTo(250, 6);
  });
});

describe('SpeechPacer', () => {
  /** A pacer on a virtual clock; `released` records each release with the clock time. */
  const pacer = (rtf: number, family?: string, speed?: number) => {
    let t = 0;
    const released: Array<{ at: number; n: number }> = [];
    const p = new SpeechPacer({ rtf, family, speed, now: () => t, release: (pcm) => released.push({ at: t, n: pcm.length }) });
    return { p, released, advance: (ms: number) => { t += ms; } };
  };

  it('estimates the sentence at the speed a family honours, and at 1x for one that ignores it', () => {
    const scaled = pacer(1.0, 'supertonic', 0.5);
    const plain = pacer(1.0, 'qwen3_tts', 0.5);
    const one = pacer(1.0, 'supertonic', 1);
    const estimateOf = (x: { p: SpeechPacer }) => (x.p as unknown as { estimateS: number }).estimateS;
    for (const x of [scaled, plain, one]) x.p.begin('The train to the airport leaves in ten minutes.');
    expect(estimateOf(plain)).toBeCloseTo(estimateOf(one), 10);
    expect(estimateOf(scaled)).toBeCloseTo(2 * estimateOf(one), 10);
  });

  describe('with a client that plays faster than the engine speaks', () => {
    /** Generation at `speedOfGeneration` x real time: a 0.1 s chunk every 0.1 / x s, for a sentence of `totalS`. Returns each release (wall ms) and when the last chunk arrived. */
    const run = (playbackRate: number, speedOfGeneration: number, totalS: number) => {
      let t = 0;
      const released: Array<{ atMs: number; durS: number }> = [];
      const p = new SpeechPacer({ rtf: 1 / speedOfGeneration, playbackRate, now: () => t, release: (pcm) => released.push({ atMs: t, durS: pcm.length / RATE }) });
      p.begin('x'.repeat(Math.round(totalS * 13)));    // estimate: totalS seconds at 13 chars per second
      const step = 0.1;
      let lastArrival = 0;
      for (let made = 0; made < totalS - 1e-9; made += step) {
        t += (step / speedOfGeneration) * 1000;
        lastArrival = t;
        p.push(chunk(step));
      }
      p.end();
      return { released, lastArrival };
    };

    it('holds the sentence longer than a client at 1x would', () => {
      const first = (playbackRate: number) => run(playbackRate, 1.2, 6).released[0].atMs;
      expect(first(1.5)).toBeGreaterThan(first(1));
    });

    it('never lets playback at that rate run dry before the sentence is all in', () => {
      const rate = 1.5;
      const { released, lastArrival } = run(rate, 1.2, 6);
      // The client plays what was released, each clip after the one before it, at `rate`x.
      let playedUntil = 0;
      for (const r of released) {
        if (r.atMs > lastArrival) break;
        if (playedUntil === 0) playedUntil = r.atMs + LEAD_S * 1000;          // the first clip starts one lead after its release
        expect(r.atMs, `ran dry at ${r.atMs} ms (played until ${playedUntil})`).toBeLessThanOrEqual(playedUntil + 1);   // 1 ms: float noise at a just-in-time boundary
        playedUntil += (r.durS / rate) * 1000;
      }
    });
  });

  it('a fast card releases its first chunk at once', () => {
    const { p, released } = pacer(0.1);
    p.begin('The train to the airport leaves in ten minutes.');
    p.push(chunk(0.08));
    expect(released).toHaveLength(1);
  });

  it('a slow card holds, then releases in arrival order on the push that starts it', () => {
    const { p, released, advance } = pacer(1.0);
    p.begin('Short.');                                              // ~0.5 s of speech
    p.push(chunk(0.08));
    expect(released).toHaveLength(0);
    advance(80);
    p.push(chunk(0.1));
    advance(100);
    p.push(chunk(0.2));
    expect(released.map((r) => r.n)).toEqual([0.08 * RATE, 0.1 * RATE, 0.2 * RATE]);
    expect(new Set(released.map((r) => r.at)).size).toBe(1);        // all at once, when it started
  });

  it('a short sentence on a slow card releases nothing before end(), then everything in order', () => {
    const { p, released, advance } = pacer(4.0);
    p.begin('Hi.');
    p.push(chunk(0.08));
    advance(400);
    p.push(chunk(0.08));
    expect(released).toHaveLength(0);
    const report = p.end();
    expect(released.map((r) => r.n)).toEqual([0.08 * RATE, 0.08 * RATE]);
    expect(report.chunks).toBe(2);
    expect(report.waitMs).toBe(400);
  });

  it('drop() releases nothing of the cancelled sentence (Review Focus 1)', () => {
    const { p, released } = pacer(4.0);
    p.begin('Hello there.');
    p.push(chunk(0.08));
    p.drop();
    expect(released).toHaveLength(0);
    p.begin('Next.');
    expect(released).toHaveLength(0);
  });

  it("a second sentence counts the first's queued audio as ahead", () => {
    const { p, released, advance } = pacer(2.0);
    p.begin('Hi.');
    p.push(chunk(3));
    p.end();                                                         // 3 s released at t = 0
    advance(100);
    p.begin('The train to the airport leaves in ten minutes.');
    p.push(chunk(0.08));
    // ~3.9 s estimate at rate 0.5: deficit ≈ 3.8 s, gap 0.5 s; 2.95 s ahead + 0.08 held is not enough yet.
    expect(released).toHaveLength(1);
  });

  it('an unknown rtf holds a fast-arriving first chunk (Review Focus 4)', () => {
    const { p, released } = pacer(0);
    p.begin('The train to the airport leaves in ten minutes.');
    p.push(chunk(0.08));
    expect(released).toHaveLength(0);
  });
});
