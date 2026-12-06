// @vitest-environment node
/** The pre-buffer rule for streamed speech (streaming design §5.4): hold a sentence only as long as generation needs. */
import { describe, expect, it } from 'vitest';
import { ClipQueue, LEAD_S, type AudioTimeline } from '../../lib/audio/clipQueue';
import type { ClipKey } from '../../lib/audio/clipKey';
import { FIXED_STARVE_MARGIN_S, STRETCH_PRE_ROLL_S } from '../../lib/audio/speed/constants';
import { SpeedStage, type ClipReport, type StretchPort, type StretchReply } from '../../lib/audio/speed/stage';
import { createInlineStretch } from '../../lib/audio/speed/stretch/inlineStretch';
import { StreamingStretch } from '../../lib/audio/speed/stretch/streamingStretch';
import { createVirtualClock } from '../../lib/contract/clock';
import {
  DEFAULT_EXPECTED_CHUNK_S, MIN_RATE_SPAN_MS, SpeechPacer, expectedChunkS, generationRate, projectPlayback, shouldStart, stageLeadS, type HoldInputs,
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

  it('a client that stretches also needs what the speed stage keeps out of its queue: the last chunk or the pre-roll, and the flush margin', () => {
    // One chunk of `chunkS` that is the whole estimate (no deficit), at rtf 0.5 (rate 2); `aheadS` is what decides.
    const need = (play: number, chunkS: number) => {
      const input = base({ estimateS: chunkS, rtf: 0.5, arrivals: [{ atMs: 0, durS: chunkS }], heldS: chunkS, expectedChunkS: 0.1, playbackRate: play });
      const at = (aheadS: number) => shouldStart({ ...input, aheadS });
      const threshold = chunkS / 2 + LEAD_S + (Math.abs(play - 1) < 0.001 ? 0 : Math.max(chunkS, STRETCH_PRE_ROLL_S) / play + FIXED_STARVE_MARGIN_S) - chunkS / play;
      return { below: at(threshold - 1e-9), at: at(threshold + 1e-9) };
    };
    // The last chunk, longer than the pre-roll; then a chunk shorter than it; sped up and slowed down.
    for (const [play, chunkS] of [[1.5, 0.5], [1.5, 0.1], [0.8, 0.5], [2, 0.96]] as const) expect(need(play, chunkS)).toEqual({ below: false, at: true });
    // At 1, and within RATE_EPSILON of it, the stage passes the audio straight to the queue: nothing more is needed.
    for (const play of [1, 1.0004]) expect(need(play, 0.5)).toEqual({ below: false, at: true });
    expect(stageLeadS(1.0004, 0.5)).toBe(0);
    expect(stageLeadS(1.5, 0.5)).toBeCloseTo(0.5 / 1.5 + FIXED_STARVE_MARGIN_S, 12);
    expect(stageLeadS(1.5, 0.1)).toBeCloseTo(STRETCH_PRE_ROLL_S / 1.5 + FIXED_STARVE_MARGIN_S, 12);
  });

  it('audio past the estimate leaves nothing to wait for but the next chunk (Review Focus 5)', () => {
    const arrivals = [{ atMs: 0, durS: 3 }, { atMs: 3000, durS: 3 }];
    const gap = 3 / (3 / 3);
    expect(shouldStart(base({ arrivals, heldS: 0.5 }))).toBe(false);
    expect(shouldStart(base({ arrivals, heldS: gap + LEAD_S + 1e-9 }))).toBe(true);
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
  });

  describe('through the speed stage, at a fixed speed the voice ignores (Review Focus 5)', () => {
    /**
     * One sentence of `totalS`, generated at `generation` × real time in chunks of `chunkS`, through a pacer whose client
     * plays at `q`, into the real speed stage in fixed mode with the real stretcher, on a virtual clock (5 ms steps).
     * Returns the starvation flushes before the last chunk arrived, the silence between clips while it played, the
     * clips' rates, and how many clips were reported and how many the timeline was given to play.
     */
    const throughStage = async (o: { q: number; generation: number; chunkS: number; totalS: number }) => {
      let now = 0;
      const clock = createVirtualClock(0);
      const sounding: Array<{ end: number; onEnded: () => void; done: boolean }> = [];
      const played: Array<{ at: number; end: number }> = [];
      const timeline: AudioTimeline = {
        now: () => now,
        play(pcm, at, onEnded) {
          const clip = { end: at + pcm.length / RATE, onEnded, done: false };
          sounding.push(clip);
          played.push({ at, end: clip.end });
          return () => { if (!clip.done) { clip.done = true; onEnded(); } };
        },
      };
      const inline = createInlineStretch(() => StreamingStretch.create());
      const out = new Set<Promise<StretchReply>>();
      const track = (p: Promise<StretchReply>) => { out.add(p); const done = () => { out.delete(p); }; p.then(done, done); return p; };
      const port: StretchPort = { ...inline, push: (...a) => track(inline.push(...a)), flush: (...a) => track(inline.flush(...a)) };
      const settled = async () => {
        while (out.size > 0) {
          await Promise.allSettled([...out]);
          await new Promise<void>((resolve) => setImmediate(resolve));
        }
      };
      const queues = { speaker: new ClipQueue<ClipKey>(timeline), participant: new ClipQueue<ClipKey>(timeline) };
      const stage = new SpeedStage(queues, { speed: () => ({ mode: 'fixed', max: 1.5, fixed: o.q }), stretcher: port }, clock);
      // The stage owns the stretcher: disposing it frees the stretcher's WASM memory, whatever the case's outcome.
      try {
        const reports: ClipReport[] = [];
        stage.onReport((r) => reports.push(r));
        const step = async (seconds: number) => {
          now += seconds;
          clock.advance(seconds * 1000);
          for (const c of sounding) if (!c.done && c.end <= now + 1e-9) { c.done = true; c.onEnded(); }
          await settled();
        };
        const until = async (ms: number) => { while (clock.now() < ms - 1e-6) await step(Math.min(0.005, (ms - clock.now()) / 1000)); };

        let k = 0;
        const voiced = (seconds: number) => {
          const x = new Int16Array(Math.round(seconds * RATE));
          for (let i = 0; i < x.length; i++) x[i] = Math.round(6000 * Math.sin((2 * Math.PI * 220 * k++) / RATE));
          return x;
        };
        let n = 0;
        let firstReleaseMs: number | undefined;
        const pacer = new SpeechPacer({
          rtf: 1 / o.generation, playbackRate: o.q, now: () => clock.now(),
          release: (pcm) => { firstReleaseMs ??= clock.now(); stage.push('speaker', `speaker:1:${n++}`, pcm, { rate: o.q }); },
        });
        pacer.begin('x'.repeat(Math.round(o.totalS * 13)));                // estimate: totalS seconds at 13 chars per second
        const count = Math.round(o.totalS / o.chunkS);
        for (let i = 1; i <= count; i++) {
          await until(((i * o.chunkS) / o.generation) * 1000);
          pacer.push(voiced(o.chunkS));
          await settled();
        }
        const starvedBeforeLast = reports.reduce((sum, r) => sum + r.starved, 0);
        pacer.end();
        await until(clock.now() + (o.totalS / o.q) * 1000 + 3000);
        let gapS = 0;
        for (let i = 1; i < played.length; i++) gapS += Math.max(0, played[i].at - played[i - 1].end);
        const seconds = reports.reduce((sum, r) => sum + r.trimmedS, 0);
        return {
          starvedBeforeLast, gapS, clips: reports.length, scheduled: played.length, firstReleaseMs,
          at1xS: reports.filter((r) => r.rateMax === 1).reduce((sum, r) => sum + r.trimmedS, 0),
          rateMean: reports.reduce((sum, r) => sum + r.rateMean * r.trimmedS, 0) / seconds,
        };
      } finally {
        stage.dispose();
      }
    };

    // Generation comfortably faster than the client plays (1.2 and 2 times q), sped up and slowed down, in the chunk sizes
    // of the families that ignore speed: the coalescing block (0.25 s) and below, neutts (0.5 s), qwen3_tts (0.96 s).
    for (const q of [1.5, 0.8]) for (const ahead of [1.2, 2]) for (const chunkS of [0.1, 0.25, 0.5, 0.96]) {
      const generation = ahead * q;
      it(`client at ${q}x, generation at ${ahead} times that, ${chunkS * 1000} ms chunks: the stretch never starves or stops before the sentence is all in`, async () => {
        const m = await throughStage({ q, generation, chunkS, totalS: 6 });
        const said = `starved before the last chunk ${m.starvedBeforeLast}, gaps ${m.gapS.toFixed(3)} s, at 1x ${m.at1xS.toFixed(2)} s, rate ${m.rateMean.toFixed(3)}, first release ${m.firstReleaseMs} ms`;
        expect(m.clips).toBe(Math.round(6 / chunkS));
        // Reports are made even for a clip the queue refused: count what the timeline was given to play.
        expect(m.scheduled).toBe(Math.round(6 / chunkS));
        expect(m.starvedBeforeLast, said).toBe(0);
        expect(m.gapS, said).toBeLessThan(0.001);
        expect(m.at1xS, said).toBe(0);
        expect(m.rateMean, said).toBeCloseTo(q, 2);
      }, 120_000);
    }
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
