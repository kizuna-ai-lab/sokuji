// The facts the run hands playback with each clip (design §6.4): the per-sentence hint, fixed at a ref's first clip.
import { describe, expect, it, vi } from 'vitest';
import { SAMPLE_RATE, type HeardPiece } from '../contract/adapter';
import { createVirtualClock } from '../contract/clock';
import { eventsFrom } from '../contract/events';
import { Conversation } from '../conversation/Conversation';
import type { LegName } from '../conversation/types';
import { DEFAULT_MAX_SPEED } from '../audio/speed/constants';
import * as report from '../diagnostics/report';
import type { ClipReport } from '../audio/speed/stage';
import type { AdapterFrame } from '../contract/adapter';
import type { PlaybackSpeed } from '../audio/speed/setting';

const AUTO_15: PlaybackSpeed = { mode: 'auto', max: 1.5, fixed: 1 };
const FIXED_10: PlaybackSpeed = { mode: 'fixed', max: 1.5, fixed: 1 };
import { SpeedFacts } from './speedFacts';

/** `s` seconds of the contract's pcm. */
const pcm = (s: number) => new Int16Array(Math.round(s * SAMPLE_RATE));
/** A translation whose speech estimate is `s` seconds: Latin letters, 13 a second (`speechTiming.ts`). */
const textOf = (s: number) => 'a'.repeat(Math.round(s * 13));

interface Row {
  /** The translation's text. */
  text: string;
  /** The source's heard span on the run's clock, ms; null: the source states no pieces; absent: [0, 3000]. */
  heard?: [number, number] | null;
  /** The origin both segments state; null: the translation states none. */
  origin?: string | null;
}

function setup(o: { enabled?: () => boolean; cap?: () => number; speed?: () => PlaybackSpeed; speedLimit?: number; serverPaced?: (voice: LegName) => boolean; backlogS?: (voice: LegName) => number } = {}) {
  const frames: Array<[LegName, AdapterFrame]> = [];
  const clock = createVirtualClock(0);
  const conversations = new Map<LegName, Conversation>(
    (['speaker', 'participant'] as const).map((leg) => [leg, new Conversation({ leg, session: 's1', languages: { source: 'en', target: 'ja' }, clock })]),
  );
  const conversation = vi.fn((leg: LegName) => conversations.get(leg));
  const facts = new SpeedFacts({
    conversation,
    speed: o.speed ?? (() => ({ mode: (o.enabled ?? (() => true))() ? 'auto' : 'fixed', max: (o.cap ?? (() => DEFAULT_MAX_SPEED))(), fixed: 1 })),
    ...(o.speedLimit !== undefined ? { speedLimit: o.speedLimit } : {}),
    backlogS: o.backlogS ?? (() => 0),
    clock,
    frame: (leg, frame) => frames.push([leg, frame]),
    ...(o.serverPaced ? { serverPaced: o.serverPaced } : {}),
  });
  const events = (leg: LegName) => eventsFrom((e) => conversations.get(leg)!.apply(e));
  let refs = 0;
  let origins = 0;
  /** A source segment and its translation on `leg`: the translation's ref. */
  const row = (leg: LegName, r: Row): number => {
    const ev = events(leg);
    const origin = r.origin === null ? undefined : (r.origin ?? `u${++origins}`);
    const source = ++refs;
    const heard = r.heard === undefined ? [0, 3000] : r.heard;
    ev.segmentOpened({ ref: source, side: 'source', ...(origin ? { origin } : {}) });
    ev.segmentText({ ref: source, text: 'source words', ...(heard ? { heard: { pieces: [{ at: 0, len: 12, startAt: heard[0], endAt: heard[1] }], stableLen: 12 } } : {}) });
    ev.segmentClosed({ ref: source, ...(origin ? { origin } : {}) });
    const ref = ++refs;
    ev.segmentOpened({ ref, side: 'translation', ...(origin ? { origin } : {}) });
    ev.segmentText({ ref, text: r.text });
    return ref;
  };
  /** `n` refs on `leg`, each spoken in one clip of `spokenS` for a text estimated at `estimateS`; the last is finished by the next ref's first clip. */
  const spoken = (leg: LegName, n: number, estimateS: number, spokenS: number, voice: LegName = leg, engine?: number) => {
    for (let i = 0; i < n; i++) {
      const ref = row(leg, { text: textOf(estimateS) });
      if (engine !== undefined) facts.recordEngine(voice, leg, ref, engine);
      facts.facts(leg, ref, pcm(spokenS), voice);
    }
  };
  return { clock, conversations, conversation, facts, events, row, spoken, frames };
}

describe('SpeedFacts — the per-sentence hint (design §6.4)', () => {
  it("never exceeds the user's maximum", () => {
    const h = setup({ cap: () => 1.2 });
    const hints: Array<number | undefined> = [];
    for (let i = 0; i < 4; i++) {
      const ref = h.row('speaker', { text: textOf(6), heard: [0, 3000] });
      hints.push(h.facts.facts('speaker', ref, pcm(6), 'speaker').hint);
    }
    expect(hints[3]).toBe(1.2);
  });

  it('gives no hint before three refs of the leg have finished: a ref finishes when the next one’s first clip arrives', () => {
    const h = setup();
    const hints: Array<number | undefined> = [];
    for (let i = 0; i < 4; i++) {
      const ref = h.row('speaker', { text: textOf(6), heard: [0, 3000] });
      hints.push(h.facts.facts('speaker', ref, pcm(6), 'speaker').hint);
    }
    // The fourth ref's first clip finishes the third: three finished, so it gets one.
    expect(hints.slice(0, 3)).toEqual([undefined, undefined, undefined]);
    expect(hints[3]).toBe(DEFAULT_MAX_SPEED);
  });

  it('a 6 s translation of a 3 s source with κ 1 → 6 ÷ 3.6, capped at 1.5; of a 4 s source → 1.25; of a 5 s source → 1', () => {
    const h = setup();
    h.spoken('speaker', 3, 6, 6);
    const hintFor = (sourceS: number) => {
      const ref = h.row('speaker', { text: textOf(6), heard: [10_000, 10_000 + sourceS * 1000] });
      return h.facts.facts('speaker', ref, pcm(6), 'speaker').hint;
    };
    expect(hintFor(3)).toBe(1.5);
    expect(hintFor(4)).toBeCloseTo(1.25, 6);
    expect(hintFor(5)).toBeCloseTo(1, 6);
    // It never slows: a translation shorter than its source gets 1.
    expect(hintFor(20)).toBe(1);
  });

  it('S runs from the source’s first heard start to its last heard end, however its pieces split it', () => {
    const h = setup();
    h.spoken('speaker', 3, 6, 6);
    const ref = h.row('speaker', { text: textOf(6), heard: null });
    const pieces: HeardPiece[] = [{ at: 0, len: 6, startAt: 0, endAt: 1000 }, { at: 6, len: 1, startAt: 1000, endAt: 1500 }, { at: 7, len: 5, startAt: 1500, endAt: 4000 }];
    h.events('speaker').segmentText({ ref: ref - 1, text: 'source words', heard: { pieces, stableLen: 12 } });
    // 6 ÷ (1.2 × 4), as for one piece over the same 4 s.
    expect(h.facts.facts('speaker', ref, pcm(6), 'speaker').hint).toBeCloseTo(1.25, 6);
  });

  it('gives none for a source without heard pieces, one shorter than 1 s, or a translation without an origin', () => {
    const h = setup();
    h.spoken('speaker', 3, 6, 6);
    const hintOf = (r: Row) => {
      const ref = h.row('speaker', r);
      return h.facts.facts('speaker', ref, pcm(6), 'speaker');
    };
    expect(hintOf({ text: textOf(6), heard: null })).toEqual({});
    expect(hintOf({ text: textOf(6), heard: [0, 999] })).toEqual({});
    expect(hintOf({ text: textOf(6), origin: null })).toEqual({});
    // A source that states its text stable and no times (Local Native transcribing alone, until now).
    const ev = h.events('speaker');
    ev.segmentOpened({ ref: 900, side: 'source', origin: 'empty' });
    ev.segmentText({ ref: 900, text: 'source words', heard: { pieces: [], stableLen: 12 } });
    ev.segmentOpened({ ref: 901, side: 'translation', origin: 'empty' });
    ev.segmentText({ ref: 901, text: textOf(6) });
    expect(h.facts.facts('speaker', 901, pcm(6), 'speaker')).toEqual({});
    // And a clip that names no ref.
    expect(h.facts.facts('speaker', undefined, pcm(6), 'speaker')).toEqual({});
  });

  it('looks the hint up once per ref, at its first clip, and keeps it for the ref’s later clips', () => {
    const h = setup();
    h.spoken('speaker', 3, 6, 6);
    const ref = h.row('speaker', { text: textOf(6), heard: [0, 4000] });
    h.conversation.mockClear();
    const first = h.facts.facts('speaker', ref, pcm(1), 'speaker');
    expect(h.conversation).toHaveBeenCalledTimes(1);
    // The source grows and the translation changes after the first clip: the hint stays the one it was.
    h.events('speaker').segmentText({ ref: ref - 1, text: 'source words', heard: { pieces: [{ at: 0, len: 12, startAt: 0, endAt: 20_000 }], stableLen: 12 } });
    h.events('speaker').segmentText({ ref, text: textOf(1) });
    const later = [2, 3, 4, 5].map(() => h.facts.facts('speaker', ref, pcm(1), 'speaker'));
    expect(h.conversation).toHaveBeenCalledTimes(1);
    expect(first.hint).toBeCloseTo(1.25, 6);
    expect(later.map((f) => f.hint)).toEqual([first.hint, first.hint, first.hint, first.hint]);
  });

  it('κ is the EMA (α 0.3, from 1) of each finished ref’s pcm seconds over its estimate', () => {
    // Three refs each spoken twice as long as estimated: κ 1 → 1.3 → 1.51 → 1.657.
    const h = setup();
    h.spoken('speaker', 3, 1, 2);
    const ref = h.row('speaker', { text: textOf(1), heard: [0, 1200] });
    // T̂ = 1 s × 1.657; S = 1.2 s: 1.657 ÷ (1.2 × 1.2).
    expect(h.facts.facts('speaker', ref, pcm(1), 'speaker').hint).toBeCloseTo(1.657 / 1.44, 6);
  });

  it('κ sums a ref’s clips, and measures each at engine speed 1: pcm seconds × the engine factor its clips carried', () => {
    const plain = setup();
    plain.spoken('speaker', 3, 1, 2);
    // The same speech read by an engine at 2×: half the pcm, the same κ.
    const engine = setup();
    engine.spoken('speaker', 3, 1, 1, 'speaker', 2);
    // Two clips of one ref count as one ref's speech.
    const split = setup();
    for (let i = 0; i < 3; i++) {
      const ref = split.row('speaker', { text: textOf(1) });
      split.facts.facts('speaker', ref, pcm(0.5), 'speaker');
      split.facts.facts('speaker', ref, pcm(1.5), 'speaker');
    }
    const hints = [plain, engine, split].map((h) => {
      const ref = h.row('speaker', { text: textOf(1), heard: [0, 1200] });
      return h.facts.facts('speaker', ref, pcm(1), 'speaker').hint;
    });
    expect(hints[0]).toBeCloseTo(1.657 / 1.44, 6);
    expect(hints[1]).toBeCloseTo(hints[0]!, 9);
    expect(hints[2]).toBeCloseTo(hints[0]!, 9);
  });

  it('a ref’s clips carry the engine factor recorded for it; a ref with none carries none', () => {
    const h = setup();
    const ref = h.row('speaker', { text: textOf(1) });
    h.facts.recordEngine('speaker', 'speaker', ref, 1.3);
    expect(h.facts.facts('speaker', ref, pcm(1), 'speaker')).toEqual({ engine: 1.3 });
    const other = h.row('speaker', { text: textOf(1) });
    expect(h.facts.facts('speaker', other, pcm(1), 'speaker')).toEqual({});
  });

  it('a ref with no text does not move κ and does not count as finished', () => {
    const h = setup();
    h.spoken('speaker', 1, 6, 6);
    h.spoken('speaker', 1, 0, 6);
    h.spoken('speaker', 1, 6, 6);
    // Three refs before it, two of them measured.
    const fourth = h.row('speaker', { text: textOf(6) });
    expect(h.facts.facts('speaker', fourth, pcm(6), 'speaker').hint).toBeUndefined();
    const fifth = h.row('speaker', { text: textOf(6) });
    expect(h.facts.facts('speaker', fifth, pcm(6), 'speaker').hint).toBe(1.5);
  });
});

describe('SpeedFacts — off, and a voice that paces itself', () => {
  it('fixed speed: a clip’s facts are its rate alone, and nothing is looked up', () => {
    const h = setup({ enabled: () => false });
    h.spoken('speaker', 4, 6, 6);
    const ref = h.row('speaker', { text: textOf(6) });
    expect(h.facts.facts('speaker', ref, pcm(6), 'speaker')).toEqual({ rate: 1 });
    expect(h.conversation).not.toHaveBeenCalled();
  });

  it('a ref whose clips were partly heard while its voice was paced by its server is never measured: its κ would be short', () => {
    let paced = false;
    const h = setup({ serverPaced: () => paced });
    h.spoken('speaker', 2, 6, 6);
    const ref = h.row('speaker', { text: textOf(6) });
    h.facts.facts('speaker', ref, pcm(3), 'speaker');
    paced = true;
    h.facts.facts('speaker', ref, pcm(3), 'speaker');
    paced = false;
    // Two refs finished: the one cut by the switch is not the third.
    const fourth = h.row('speaker', { text: textOf(6) });
    expect(h.facts.facts('speaker', fourth, pcm(6), 'speaker').hint).toBeUndefined();
  });

  it('a voice that paces its own speech gets no facts, and costs the others nothing', () => {
    const h = setup({ serverPaced: (voice) => voice === 'participant' });
    h.spoken('speaker', 3, 6, 6);
    const paced = h.row('speaker', { text: textOf(6) });
    h.conversation.mockClear();
    expect(h.facts.facts('speaker', paced, pcm(6), 'participant')).toEqual({});
    expect(h.conversation).not.toHaveBeenCalled();
    // The third ref was whole when the paced clip came: it still finishes.
    const own = h.row('speaker', { text: textOf(6) });
    expect(h.facts.facts('speaker', own, pcm(6), 'speaker').hint).toBe(1.5);
  });
});

describe('SpeedFacts — two voices', () => {
  it('a row read in the other leg’s voice takes its hint and its κ from its own leg', () => {
    const h = setup();
    // The speaker's rows, read by the participant's voice (face-to-face).
    h.spoken('speaker', 3, 6, 6, 'participant');
    const ref = h.row('speaker', { text: textOf(6), heard: [0, 3000], origin: 'u77' });
    // The participant's own row with the same origin: a 12 s source would give 1.
    const ev = h.events('participant');
    ev.segmentOpened({ ref: 500, side: 'source', origin: 'u77' });
    ev.segmentText({ ref: 500, text: 'source words', heard: { pieces: [{ at: 0, len: 12, startAt: 0, endAt: 12_000 }], stableLen: 12 } });
    expect(h.facts.facts('speaker', ref, pcm(6), 'participant').hint).toBe(1.5);
    // The participant's leg has finished nothing of its own.
    const own = h.row('participant', { text: textOf(6) });
    expect(h.facts.facts('participant', own, pcm(6), 'participant').hint).toBeUndefined();
  });
});

describe('SpeedFacts.sourceEndAt', () => {
  it('is the latest heard end of the source the ref translates, as it grows', () => {
    const h = setup();
    const ref = h.row('speaker', { text: textOf(2), heard: [1000, 2500] });
    expect(h.facts.sourceEndAt('speaker', ref)).toBe(2500);
    const pieces: HeardPiece[] = [{ at: 0, len: 6, startAt: 1000, endAt: 2500 }, { at: 7, len: 5, startAt: 2600, endAt: 3100 }];
    h.events('speaker').segmentText({ ref: ref - 1, text: 'source words', heard: { pieces, stableLen: 12 } });
    expect(h.facts.sourceEndAt('speaker', ref)).toBe(3100);
  });

  it('is unknown without heard pieces, without an origin, for a ref of another leg, or for no such ref', () => {
    const h = setup();
    const silent = h.row('speaker', { text: textOf(2), heard: null });
    const orphan = h.row('speaker', { text: textOf(2), origin: null });
    const heard = h.row('speaker', { text: textOf(2) });
    expect(h.facts.sourceEndAt('speaker', silent)).toBeUndefined();
    expect(h.facts.sourceEndAt('speaker', orphan)).toBeUndefined();
    expect(h.facts.sourceEndAt('participant', heard)).toBeUndefined();
    expect(h.facts.sourceEndAt('speaker', 999)).toBeUndefined();
  });
});

describe('SpeedFacts.speedFor — the engine factor for a stream opened now (design §6.5)', () => {
  const ask = (h: ReturnType<typeof setup>, ref: number, o: { speed?: number; voice?: LegName; leg?: LegName } = {}) =>
    h.facts.speedFor({ voice: o.voice ?? 'speaker', leg: o.leg ?? 'speaker', ref, speed: o.speed ?? 1, min: 0.7, max: 1.3 });
  /** The clip facts of the ref's next clip. */
  const engineOf = (h: ReturnType<typeof setup>, ref: number, voice: LegName = 'speaker', leg: LegName = 'speaker') => h.facts.facts(leg, ref, pcm(1), voice).engine;

  it('the switch off, or a voice that paces itself: the user’s speed, nothing recorded', () => {
    let on = false;
    const h = setup({ enabled: () => on, serverPaced: (v) => v === 'participant' });
    const ref = h.row('speaker', { text: textOf(2), heard: [0, 3000] });
    h.clock.advance(53_000);
    expect(ask(h, ref, { speed: 1.1 })).toBe(1.1);
    on = true;
    expect(ask(h, ref, { speed: 1.1, voice: 'participant' })).toBe(1.1);
    expect(engineOf(h, ref)).toBeUndefined();
  });

  it("a lower maximum bounds the engine factor: cap 1.2 at a 100 s lag gives clamp(1 × 1.2, 0.7, 1.3)", () => {
    const h = setup({ cap: () => 1.2 });
    const ref = h.row('speaker', { text: textOf(2), heard: [0, 3000] });
    h.clock.advance(103_000);
    expect(ask(h, ref)).toBeCloseTo(1.2, 9);
    expect(engineOf(h, ref)).toBeCloseTo(1.2, 9);
  });

  it('a lag of 2 s: the user’s speed, an applied factor of 1', () => {
    const h = setup();
    const ref = h.row('speaker', { text: textOf(2), heard: [0, 3000] });
    h.clock.advance(5000);
    expect(ask(h, ref, { speed: 1 })).toBe(1);
    expect(engineOf(h, ref)).toBe(1);
  });

  it('a lag of 50 s at speed 1.0: 1.3, recorded as engine 1.3 on the ref’s next clips', () => {
    const h = setup();
    const ref = h.row('speaker', { text: textOf(2), heard: [0, 3000] });
    h.clock.advance(53_000);
    expect(ask(h, ref)).toBe(1.3);
    expect(engineOf(h, ref)).toBe(1.3);
  });

  it('at speed 1.2 the stream reaches 1.3 and the applied factor is 1.3 ÷ 1.2', () => {
    const h = setup();
    const ref = h.row('speaker', { text: textOf(2), heard: [0, 3000] });
    h.clock.advance(53_000);
    expect(ask(h, ref, { speed: 1.2 })).toBe(1.3);
    expect(engineOf(h, ref)).toBeCloseTo(1.3 / 1.2, 9);
  });

  it('a user speed below the provider’s minimum is raised as today: applied stays 1 at a low lag, and never passes the cap at a high one', () => {
    const h = setup();
    const ref = h.row('speaker', { text: textOf(2), heard: [0, 3000] });
    h.clock.advance(5000);
    expect(ask(h, ref, { speed: 0.4 })).toBe(0.7);
    expect(engineOf(h, ref)).toBe(1);
    h.clock.advance(50_000);
    const speed = ask(h, ref, { speed: 0.4 });
    expect(speed).toBeCloseTo(0.7 * 1.5, 9);
    expect(engineOf(h, ref)).toBeCloseTo(1.5, 9);
    expect(engineOf(h, ref)!).toBeLessThanOrEqual(DEFAULT_MAX_SPEED);
  });

  it('a user speed above the maximum is clamped as today: 1.3, applied 1', () => {
    const h = setup();
    const ref = h.row('speaker', { text: textOf(2), heard: [0, 3000] });
    h.clock.advance(53_000);
    expect(ask(h, ref, { speed: 1.6 })).toBe(1.3);
    expect(engineOf(h, ref)).toBe(1);
  });

  it('a later segment of the ref at a lower lag records the new factor', () => {
    const h = setup();
    const ref = h.row('speaker', { text: textOf(2), heard: [0, 3000] });
    h.clock.advance(53_000);
    ask(h, ref);
    expect(engineOf(h, ref)).toBe(1.3);
    // 3 s of heard source left unspoken, 1 more second of lag than the 3 s target: 1.1.
    h.events('speaker').segmentText({ ref: ref - 1, text: 'source words', heard: { pieces: [{ at: 0, len: 12, startAt: 0, endAt: 49_000 }], stableLen: 12 } });
    expect(ask(h, ref)).toBeCloseTo(1.1, 9);
    expect(engineOf(h, ref)).toBeCloseTo(1.1, 9);
  });

  it('a later segment of the ref that falls back to the user’s speed forgets the factor an earlier one recorded', () => {
    const warn = vi.spyOn(report, 'reportWarning').mockImplementation(() => {});
    let broken = false;
    const h = setup({ backlogS: () => { if (broken) throw new Error('port gone'); return 0; } });
    const ref = h.row('speaker', { text: textOf(2), heard: [0, 3000] });
    h.clock.advance(53_000);
    expect(ask(h, ref)).toBe(1.3);
    expect(engineOf(h, ref)).toBe(1.3);
    // The stream that follows opens at the user's speed: its clips are not counted at the old factor.
    broken = true;
    expect(ask(h, ref, { speed: 1.1 })).toBe(1.1);
    expect(engineOf(h, ref)).toBeUndefined();
    warn.mockRestore();
  });

  it('a failure inside it costs only the speed-up: the user’s speed, reported with a dedupeKey, never thrown', () => {
    const warn = vi.spyOn(report, 'reportWarning').mockImplementation(() => {});
    const h = setup({ backlogS: () => { throw new Error('port gone'); } });
    const ref = h.row('speaker', { text: textOf(2), heard: [0, 3000] });
    h.clock.advance(53_000);
    expect(ask(h, ref, { speed: 1.1 })).toBe(1.1);
    expect(warn).toHaveBeenCalledWith('SpeedFacts', expect.stringContaining('port gone'), expect.objectContaining({ dedupeKey: 'speed:speedFor' }));
    expect(engineOf(h, ref)).toBeUndefined();
    warn.mockRestore();
  });

  it('no heard source: the user’s speed, nothing recorded', () => {
    const h = setup();
    const silent = h.row('speaker', { text: textOf(2), heard: null });
    h.clock.advance(53_000);
    expect(ask(h, silent, { speed: 1.1 })).toBe(1.1);
    expect(engineOf(h, silent)).toBeUndefined();
  });

  it('the voice’s own backlog adds to the lag; a row of the other leg resolves its source at home, its backlog on the reading voice', () => {
    const backlog: Record<LegName, number> = { speaker: 0, participant: 10 };
    const h = setup({ backlogS: (v) => backlog[v] });
    const ref = h.row('participant', { text: textOf(2), heard: [0, 3000] });
    h.clock.advance(3000);
    // Read by the speaker's voice (empty): lag 0 → 1. Read by the participant's own voice (10 s queued): lag 10 → 1.7 → 1.3.
    expect(ask(h, ref, { voice: 'speaker', leg: 'participant' })).toBe(1);
    expect(ask(h, ref, { voice: 'participant', leg: 'participant' })).toBe(1.3);
    // The speaker's leg has no such ref: nothing heard.
    expect(ask(h, ref, { voice: 'speaker', leg: 'speaker', speed: 1.1 })).toBe(1.1);
    // What the reading voice made it at is what its clips carry.
    expect(engineOf(h, ref, 'speaker', 'participant')).toBe(1);
    expect(engineOf(h, ref, 'participant', 'participant')).toBe(1.3);
  });
});

/** A clip report as the stage makes one: 1 s in, 1 s out at 1×, unless `o` says otherwise. */
function clip(voice: LegName, leg: LegName, ref: number, index: number, o: Partial<ClipReport> = {}): ClipReport {
  return {
    voice, key: `${leg}:${ref}:${index}`, arrivedAt: 0, inS: 1, trimmedS: 1, outS: 1, stretchedS: 0, rateMean: 1, rateMax: 1, engine: 1,
    backlogS: 0, endAt: 1000, entries: 0, exits: 0, starved: 0, ...o,
  };
}

const summaryFrames = (h: ReturnType<typeof setup>) => h.frames.filter(([, f]) => f.type === 'playback.speed.summary');
const refFrames = (h: ReturnType<typeof setup>) => h.frames.filter(([, f]) => f.type === 'playback.speed');

describe('SpeedFacts — reports, frames and summaries (design §9)', () => {
  it('frames a ref when a later ref’s report arrives: its clips, seconds, rates, first backlog, and lag against the source’s heard end', () => {
    const h = setup();
    const a = h.row('speaker', { text: textOf(6), heard: [0, 3000] });
    const b = h.row('speaker', { text: textOf(6), heard: [3000, 6000] });
    h.facts.report(clip('speaker', 'speaker', a, 0, { inS: 4, trimmedS: 3.5, outS: 3.5, stretchedS: 3.5, rateMean: 1.2, rateMax: 1.4, backlogS: 2, endAt: 9000 }));
    h.facts.report(clip('speaker', 'speaker', a, 1, { inS: 2, trimmedS: 2, outS: 2, backlogS: 1, endAt: 11_000 }));
    expect(refFrames(h)).toEqual([]);
    h.facts.report(clip('speaker', 'speaker', b, 0));
    expect(refFrames(h)).toEqual([['speaker', {
      direction: 'in', type: 'playback.speed',
      payload: { voice: 'speaker', ref: a, clips: 2, in_s: 6, out_s: 5.5, trimmed_s: 0.5, rate_mean: 1.13, rate_max: 1.4, backlog_s: 2, lag_s: 8 },
    }]]);
  });

  it('carries the ref’s hint and engine factor when it had them, and no lag when its source has no heard pieces', () => {
    const h = setup();
    h.spoken('speaker', 3, 6, 6);
    const a = h.row('speaker', { text: textOf(6), heard: [0, 3000] });
    h.facts.recordEngine('speaker', 'speaker', a, 1.3);
    h.facts.facts('speaker', a, pcm(6), 'speaker');
    const b = h.row('speaker', { text: textOf(6), heard: null });
    h.facts.report(clip('speaker', 'speaker', a, 0, { engine: 1.3 }));
    h.facts.report(clip('speaker', 'speaker', b, 0));
    h.facts.report(clip('speaker', 'speaker', a + 100, 0));
    const [, frame] = refFrames(h)[0];
    expect(frame.payload).toMatchObject({ ref: a, hint: 1.5, engine: 1.3, lag_s: expect.any(Number) });
    h.facts.report(clip('speaker', 'speaker', b + 100, 0));
    const second = refFrames(h)[1][1].payload as Record<string, unknown>;
    expect(second.ref).toBe(b);
    expect(second).not.toHaveProperty('lag_s');
    expect(second).not.toHaveProperty('hint');
    expect(second).not.toHaveProperty('engine');
  });

  it('one voice reading both legs’ refs with the same number frames each apart, each lag from its own leg’s source', () => {
    const h = setup();
    const both: Array<[LegName, number]> = [['speaker', 3000], ['participant', 4000]];
    for (const [leg, endAt] of both) {
      const ev = h.events(leg);
      ev.segmentOpened({ ref: 4, side: 'source', origin: 'u' });
      ev.segmentText({ ref: 4, text: 'source words', heard: { pieces: [{ at: 0, len: 12, startAt: 0, endAt }], stableLen: 12 } });
      ev.segmentOpened({ ref: 5, side: 'translation', origin: 'u' });
      ev.segmentText({ ref: 5, text: textOf(6) });
    }
    h.facts.report(clip('participant', 'speaker', 5, 0, { endAt: 10_000 }));
    h.facts.report(clip('participant', 'participant', 5, 0, { endAt: 10_000 }));
    h.facts.emitSummaryFrames();
    expect(refFrames(h).map(([leg, f]) => [leg, (f.payload as { ref: number; lag_s: number }).ref, (f.payload as { lag_s: number }).lag_s])).toEqual([['speaker', 5, 7], ['participant', 5, 6]]);
    expect(summaryFrames(h)[0][1].payload).toMatchObject({ voice: 'participant', clips: 2, lag_refs: 2, lag_p50_ms: 6000, lag_max_ms: 7000 });
  });

  it('reports backlog percentiles (nearest rank) over the voice’s clips, in ms', () => {
    const h = setup();
    const a = h.row('speaker', { text: textOf(6) });
    for (let i = 1; i <= 10; i++) h.facts.report(clip('speaker', 'speaker', a, i, { backlogS: i }));
    const [s] = h.facts.summaries(AUTO_15);
    expect(s).toMatchObject({ backlog_p50_ms: 5000, backlog_p95_ms: 10_000, backlog_max_ms: 10_000 });
  });

  it('reports lag percentiles over refs that have a heard source, and counts them', () => {
    const h = setup();
    const lags = [1, 2, 3, 4];
    const refs = lags.map(() => h.row('speaker', { text: textOf(6), heard: [0, 3000] }));
    const bare = h.row('speaker', { text: textOf(6), heard: null });
    refs.forEach((ref, i) => h.facts.report(clip('speaker', 'speaker', ref, 0, { endAt: 3000 + lags[i] * 1000 })));
    h.facts.report(clip('speaker', 'speaker', bare, 0));
    const [s] = h.facts.summaries(AUTO_15);
    expect(s).toMatchObject({ lag_refs: 4, lag_p50_ms: 2000, lag_p95_ms: 4000, lag_max_ms: 4000 });
  });

  it('has no lag fields for a voice whose refs have no heard source', () => {
    const h = setup();
    const a = h.row('speaker', { text: textOf(6), heard: null });
    h.facts.report(clip('speaker', 'speaker', a, 0));
    const [s] = h.facts.summaries(AUTO_15);
    expect(s.lag_refs).toBe(0);
    expect(s).not.toHaveProperty('lag_p50_ms');
  });

  it('measures arrival: received seconds over the span of arrivals, and the busiest 5 s window', () => {
    const h = setup();
    const a = h.row('speaker', { text: textOf(6) });
    [0, 1000, 2000, 10_000].forEach((at, i) => h.facts.report(clip('speaker', 'speaker', a, i, { arrivedAt: at, inS: 2 })));
    const [s] = h.facts.summaries(AUTO_15);
    // 8 s over 10 s; the window ending at 2 s holds 6 s over 5 s.
    expect(s).toMatchObject({ received_s: 8, arrival_rate: 0.8, arrival_rate_max_5s: 1.2 });
  });

  it('weights the rates by the seconds each clip was, and rounds seconds to 0.01', () => {
    const h = setup();
    const a = h.row('speaker', { text: textOf(6) });
    h.facts.report(clip('speaker', 'speaker', a, 0, { inS: 3.333, trimmedS: 3, outS: 2.4, stretchedS: 3, rateMean: 1.25, rateMax: 1.5 }));
    h.facts.report(clip('speaker', 'speaker', a, 1, { inS: 1, trimmedS: 1, outS: 1 }));
    const [s] = h.facts.summaries(AUTO_15);
    expect(s).toMatchObject({ clips: 2, received_s: 4.33, played_s: 3.4, trimmed_s: 0.33, stretched_s: 3, rate_mean: 1.19, rate_max: 1.5 });
  });

  it('gives engine rates only to a voice that carried an engine factor', () => {
    const h = setup();
    const a = h.row('speaker', { text: textOf(6) });
    const b = h.row('participant', { text: textOf(6) });
    h.facts.recordEngine('speaker', 'speaker', a, 1.3);
    h.facts.report(clip('speaker', 'speaker', a, 0, { engine: 1.3 }));
    h.facts.report(clip('speaker', 'speaker', a, 1, { engine: 1.1 }));
    h.facts.report(clip('participant', 'participant', b, 0));
    const [speaker, participant] = h.facts.summaries(AUTO_15);
    expect(speaker).toMatchObject({ voice: 'speaker', engine_rate_mean: 1.2, engine_rate_max: 1.3 });
    expect(participant.voice).toBe('participant');
    expect(participant).not.toHaveProperty('engine_rate_mean');
    expect(participant).not.toHaveProperty('engine_rate_max');
  });

  it('frames cap_max per ref from its clips that carried an engine factor, not from the ref-wide rate_max', () => {
    const h = setup();
    const a = h.row('speaker', { text: textOf(6) });
    const b = h.row('speaker', { text: textOf(6) });
    h.facts.recordEngine('speaker', 'speaker', a, 1.3);
    h.facts.report(clip('speaker', 'speaker', a, 0, { rateMax: 1.24 })); // made before the factor: engine 1
    h.facts.report(clip('speaker', 'speaker', a, 1, { engine: 1.3, rateMax: 1.15 }));
    h.facts.report(clip('speaker', 'speaker', b, 0, { rateMax: 1.2 }));
    h.facts.report(clip('speaker', 'speaker', b + 100, 0));
    const [[, first], [, second]] = refFrames(h);
    // The product is framed to four decimals: a clip a hair over the cap shows, which two decimals would round away.
    expect(first.payload).toMatchObject({ rate_max: 1.24, engine: 1.3, cap_max: 1.495 });
    expect(second.payload).not.toHaveProperty('cap_max');
  });

  it('counts hinted refs, the stream counts from the last report, and fallbacks', () => {
    const h = setup();
    h.spoken('speaker', 3, 6, 6);
    const a = h.row('speaker', { text: textOf(6) });
    h.facts.facts('speaker', a, pcm(6), 'speaker');
    const b = h.row('speaker', { text: textOf(6) });
    h.facts.report(clip('speaker', 'speaker', a, 0, { entries: 1, exits: 0, starved: 0 }));
    h.facts.report(clip('speaker', 'speaker', b, 0, { entries: 2, exits: 2, starved: 1, fallback: true }));
    const [s] = h.facts.summaries(AUTO_15);
    expect(s).toMatchObject({ hinted_refs: 1, stretch_entries: 3, stretch_exits: 2, starved_flushes: 1, stretch_fallbacks: 1 });
  });

  it('gives one summary per voice that played, none for a voice that played nothing; speed_mode, speed_setting and server_paced as asked', () => {
    const h = setup({ serverPaced: (voice) => voice === 'participant' });
    const a = h.row('speaker', { text: textOf(6) });
    const b = h.row('participant', { text: textOf(6) });
    expect(h.facts.summaries(AUTO_15)).toEqual([]);
    h.facts.report(clip('participant', 'participant', b, 0));
    expect(h.facts.summaries(FIXED_10).map((s) => [s.voice, s.speed_mode, s.speed_setting, s.server_paced])).toEqual([['participant', 'fixed', 1, true]]);
    h.facts.report(clip('speaker', 'speaker', a, 0));
    expect(h.facts.summaries(AUTO_15).map((s) => [s.voice, s.speed_mode, s.speed_setting, s.server_paced])).toEqual([['speaker', 'auto', 1.5, false], ['participant', 'auto', 1.5, true]]);
  });

  it('is pure: asking twice gives the same summaries and frames nothing', () => {
    const h = setup();
    const a = h.row('speaker', { text: textOf(6) });
    h.facts.report(clip('speaker', 'speaker', a, 0));
    expect(h.facts.summaries(AUTO_15)).toEqual(h.facts.summaries(AUTO_15));
    expect(h.frames).toEqual([]);
  });

  it('at the run’s end frames the ref still open, then one summary per voice, once', () => {
    const h = setup();
    const a = h.row('speaker', { text: textOf(6) });
    h.facts.report(clip('speaker', 'speaker', a, 0, { endAt: 5000 }));
    h.facts.emitSummaryFrames();
    expect(h.frames.map(([leg, f]) => [leg, f.type])).toEqual([['speaker', 'playback.speed'], ['speaker', 'playback.speed.summary']]);
    expect(summaryFrames(h)[0][1].payload).toMatchObject({ voice: 'speaker', speed_mode: 'auto', speed_setting: 1.5, clips: 1, lag_p50_ms: 2000 });
    expect(summaryFrames(h)[0][1].direction).toBe('in');
    h.facts.emitSummaryFrames();
    expect(h.frames).toHaveLength(2);
  });

  it('frames the page’s stretch turning off once, on the first report that says so', () => {
    const h = setup();
    const a = h.row('speaker', { text: textOf(6) });
    h.facts.report(clip('speaker', 'speaker', a, 0));
    expect(h.frames).toEqual([]);
    h.facts.report(clip('speaker', 'speaker', a, 1, { stretchOff: true }));
    h.facts.report(clip('speaker', 'speaker', a, 2, { stretchOff: true }));
    expect(h.frames.filter(([, f]) => f.type === 'playback.speed.unavailable')).toEqual([['speaker', { direction: 'in', type: 'playback.speed.unavailable', payload: { voice: 'speaker' } }]]);
  });

  it('stretchOff(voice) frames the turn-off once, whichever it or a report saying so comes first', () => {
    const unavailable = (h: ReturnType<typeof setup>) => h.frames.filter(([, f]) => f.type === 'playback.speed.unavailable');
    const first = setup();
    first.facts.stretchOff('speaker');
    expect(unavailable(first)).toEqual([['speaker', { direction: 'in', type: 'playback.speed.unavailable', payload: { voice: 'speaker' } }]]);
    const a = first.row('speaker', { text: textOf(6) });
    first.facts.report(clip('speaker', 'speaker', a, 0, { stretchOff: true }));
    first.facts.stretchOff('speaker');
    expect(unavailable(first)).toHaveLength(1);
    const second = setup();
    const b = second.row('speaker', { text: textOf(6) });
    second.facts.report(clip('speaker', 'speaker', b, 0, { stretchOff: true }));
    second.facts.stretchOff('speaker');
    expect(unavailable(second)).toHaveLength(1);
  });

  it('reports in fixed speed too: speed_mode fixed, and a clip with no ref counts toward the voice only', () => {
    const h = setup({ enabled: () => false });
    h.facts.report({ ...clip('speaker', 'speaker', 1, 0), key: 'speaker:none:0' });
    h.facts.emitSummaryFrames();
    expect(refFrames(h)).toEqual([]);
    expect(summaryFrames(h)[0][1].payload).toMatchObject({ speed_mode: 'fixed', speed_setting: 1, clips: 1, rate_mean: 1, rate_max: 1 });
  });
});

describe('SpeedFacts — the summary says which speed mode ran', () => {
  it('has no enabled field, in the summary or its frame', () => {
    const h = setup();
    const a = h.row('speaker', { text: textOf(6) });
    h.facts.report(clip('speaker', 'speaker', a, 0));
    h.facts.emitSummaryFrames();
    expect(h.facts.summaries(AUTO_15)[0]).not.toHaveProperty('enabled');
    expect(summaryFrames(h)[0][1].payload).not.toHaveProperty('enabled');
    expect(summaryFrames(h)[0][1].payload).toMatchObject({ speed_mode: 'auto', speed_setting: 1.5 });
  });

  it('a fixed 0.8 run: speed_mode fixed, speed_setting 0.8, rate_mean about 0.8 over stretched clips', () => {
    const h = setup({ speed: () => ({ mode: 'fixed', max: 1.5, fixed: 0.8 }) });
    const a = h.row('speaker', { text: textOf(6) });
    h.facts.report(clip('speaker', 'speaker', a, 0, { inS: 2, trimmedS: 2, outS: 2.5, stretchedS: 2, rateMean: 0.8, rateMax: 0.8 }));
    h.facts.emitSummaryFrames();
    const payload = summaryFrames(h)[0][1].payload as Record<string, unknown>;
    expect(payload).toMatchObject({ speed_mode: 'fixed', speed_setting: 0.8 });
    expect(payload).not.toHaveProperty('enabled');
    expect(payload.rate_mean as number).toBeCloseTo(0.8, 2);
  });

  it('a run slowed to 0.8 reports rate_max 0.8, in the ref frame and in the summary: nothing floors it at 1', () => {
    const h = setup({ speed: () => ({ mode: 'fixed', max: 1.5, fixed: 0.8 }) });
    const a = h.row('speaker', { text: textOf(6) });
    h.facts.report(clip('speaker', 'speaker', a, 0, { inS: 2, trimmedS: 2, outS: 2.5, stretchedS: 2, rateMean: 0.8, rateMax: 0.8 }));
    h.facts.report(clip('speaker', 'speaker', a, 1, { inS: 1, trimmedS: 1, outS: 1.25, stretchedS: 1, rateMean: 0.8, rateMax: 0.8 }));
    h.facts.emitSummaryFrames();
    expect((refFrames(h)[0][1].payload as Record<string, unknown>).rate_max).toBe(0.8);
    expect((summaryFrames(h)[0][1].payload as Record<string, unknown>).rate_max).toBe(0.8);
  });

  it('a run that sped up still reports its fastest clip as rate_max, and a run at 1x reports 1', () => {
    const fast = setup({ speed: () => ({ mode: 'fixed', max: 1.5, fixed: 1.5 }) });
    const a = fast.row('speaker', { text: textOf(6) });
    fast.facts.report(clip('speaker', 'speaker', a, 0, { rateMean: 1, rateMax: 1 }));
    fast.facts.report(clip('speaker', 'speaker', a, 1, { rateMean: 1.4, rateMax: 1.5 }));
    fast.facts.emitSummaryFrames();
    expect((refFrames(fast)[0][1].payload as Record<string, unknown>).rate_max).toBe(1.5);
    expect((summaryFrames(fast)[0][1].payload as Record<string, unknown>).rate_max).toBe(1.5);
    const plain = setup({ speed: () => ({ mode: 'fixed', max: 1.5, fixed: 1 }) });
    const b = plain.row('speaker', { text: textOf(6) });
    plain.facts.report(clip('speaker', 'speaker', b, 0));
    plain.facts.emitSummaryFrames();
    expect((refFrames(plain)[0][1].payload as Record<string, unknown>).rate_max).toBe(1);
    expect((summaryFrames(plain)[0][1].payload as Record<string, unknown>).rate_max).toBe(1);
  });
});

describe('SpeedFacts — fixed speed: the client rate of every clip (design §4.3)', () => {
  const fixed = (u: number, speedLimit?: number) => setup({ speed: () => ({ mode: 'fixed', max: 1.5, fixed: u }), ...(speedLimit !== undefined ? { speedLimit } : {}) });

  it('is the fixed speed over the clip’s stated speed, with or without a ref', () => {
    const h = fixed(1.5);
    const ref = h.row('speaker', { text: textOf(4) });
    expect(h.facts.facts('speaker', ref, pcm(1), 'speaker', 1)).toEqual({ rate: 1.5 });
    expect(h.facts.facts('speaker', undefined, pcm(1), 'speaker')).toEqual({ rate: 1.5 });
  });

  it('divides by the speed the engine spoke it at, within the unit’s limit', () => {
    const h = fixed(2, 1.6);
    expect(h.facts.facts('speaker', undefined, pcm(1), 'speaker', 1.3)).toEqual({ rate: expect.closeTo(1.2308, 4) });
  });

  it('plays at the limit above it, and slows down below it, whatever the limit', () => {
    expect(fixed(1.5, 1).facts.facts('speaker', undefined, pcm(1), 'speaker')).toEqual({ rate: 1 });
    expect(fixed(0.7, 1).facts.facts('speaker', undefined, pcm(1), 'speaker')).toEqual({ rate: 0.7 });
  });

  it('makes no hint, no engine factor and no κ: nothing of auto’s state', () => {
    const h = fixed(1.5);
    h.spoken('speaker', 5, 6, 6);
    const ref = h.row('speaker', { text: textOf(6) });
    h.facts.recordEngine('speaker', 'speaker', ref, 1.3);
    expect(h.facts.facts('speaker', ref, pcm(6), 'speaker')).toEqual({ rate: 1.5 });
  });

  it('auto: no rate key', () => {
    const h = setup();
    const ref = h.row('speaker', { text: textOf(4) });
    expect(h.facts.facts('speaker', ref, pcm(1), 'speaker', 1.3)).not.toHaveProperty('rate');
  });
});
