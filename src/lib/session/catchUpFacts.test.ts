// The facts the run hands playback with each clip (design §6.4): the per-sentence hint, fixed at a ref's first clip.
import { describe, expect, it, vi } from 'vitest';
import { SAMPLE_RATE, type HeardPiece } from '../contract/adapter';
import { createVirtualClock } from '../contract/clock';
import { eventsFrom } from '../contract/events';
import { Conversation } from '../conversation/Conversation';
import type { LegName } from '../conversation/types';
import { MAX_CATCH_UP } from '../audio/catchUp/constants';
import * as report from '../diagnostics/report';
import { CatchUpFacts } from './catchUpFacts';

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

function setup(o: { enabled?: () => boolean; serverPaced?: (voice: LegName) => boolean; backlogS?: (voice: LegName) => number } = {}) {
  const clock = createVirtualClock(0);
  const conversations = new Map<LegName, Conversation>(
    (['speaker', 'participant'] as const).map((leg) => [leg, new Conversation({ leg, session: 's1', languages: { source: 'en', target: 'ja' }, clock })]),
  );
  const conversation = vi.fn((leg: LegName) => conversations.get(leg));
  const facts = new CatchUpFacts({
    conversation,
    enabled: o.enabled ?? (() => true),
    backlogS: o.backlogS ?? (() => 0),
    clock,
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
  return { clock, conversations, conversation, facts, events, row, spoken };
}

describe('CatchUpFacts — the per-sentence hint (design §6.4)', () => {
  it('gives no hint before three refs of the leg have finished: a ref finishes when the next one’s first clip arrives', () => {
    const h = setup();
    const hints: Array<number | undefined> = [];
    for (let i = 0; i < 4; i++) {
      const ref = h.row('speaker', { text: textOf(6), heard: [0, 3000] });
      hints.push(h.facts.facts('speaker', ref, pcm(6), 'speaker').hint);
    }
    // The fourth ref's first clip finishes the third: three finished, so it gets one.
    expect(hints.slice(0, 3)).toEqual([undefined, undefined, undefined]);
    expect(hints[3]).toBe(MAX_CATCH_UP);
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

describe('CatchUpFacts — off, and a voice that paces itself', () => {
  it('switched off: every clip’s facts are empty and nothing is looked up; read live, at each clip', () => {
    let on = false;
    const h = setup({ enabled: () => on });
    h.spoken('speaker', 4, 6, 6);
    const ref = h.row('speaker', { text: textOf(6) });
    expect(h.facts.facts('speaker', ref, pcm(6), 'speaker')).toEqual({});
    expect(h.conversation).not.toHaveBeenCalled();
    // On again: nothing was measured while off, so no hint until three refs finish with it on.
    on = true;
    h.spoken('speaker', 3, 6, 6);
    const next = h.row('speaker', { text: textOf(6) });
    expect(h.facts.facts('speaker', next, pcm(6), 'speaker').hint).toBe(1.5);
  });

  it('a ref whose clips were partly heard while off is never measured: its κ would be short', () => {
    let on = true;
    const h = setup({ enabled: () => on });
    h.spoken('speaker', 2, 6, 6);
    const ref = h.row('speaker', { text: textOf(6) });
    h.facts.facts('speaker', ref, pcm(3), 'speaker');
    on = false;
    h.facts.facts('speaker', ref, pcm(3), 'speaker');
    on = true;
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

describe('CatchUpFacts — two voices', () => {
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

describe('CatchUpFacts.sourceEndAt', () => {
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

describe('CatchUpFacts.speedFor — the engine factor for a stream opened now (design §6.5)', () => {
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
    expect(engineOf(h, ref)!).toBeLessThanOrEqual(MAX_CATCH_UP);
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

  it('a failure inside it costs only the catch-up: the user’s speed, reported with a dedupeKey, never thrown', () => {
    const warn = vi.spyOn(report, 'reportWarning').mockImplementation(() => {});
    const h = setup({ backlogS: () => { throw new Error('port gone'); } });
    const ref = h.row('speaker', { text: textOf(2), heard: [0, 3000] });
    h.clock.advance(53_000);
    expect(ask(h, ref, { speed: 1.1 })).toBe(1.1);
    expect(warn).toHaveBeenCalledWith('CatchUpFacts', expect.stringContaining('port gone'), expect.objectContaining({ dedupeKey: 'catchUp:speedFor' }));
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
