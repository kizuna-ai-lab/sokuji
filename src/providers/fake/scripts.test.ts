import { describe, it, expect } from 'vitest';
import { SAMPLE_RATE, type AdapterEvents, type SessionContext, type StartRequest } from '../../lib/contract/adapter';
import { createVirtualClock } from '../../lib/contract/clock';
import { driveAdapter } from '../../lib/contract/testing/drive';
import { eventsFrom, type AdapterEvent } from '../../lib/contract/events';
import { Conversation } from '../../lib/conversation/Conversation';
import { startComposite } from '../../lib/plan/composite';
import { planOf } from '../../lib/plan/testing';
import type { PlanConfigs, PlannedUnit } from '../../lib/plan/types';
import { createProjector, DEFAULT_PROJECTION } from '../../lib/projection/project';
import { createFakeAdapter } from './adapter';
import { reflessStreamScript } from './generate';
import { fakeProvider } from './provider';
import { FAKE_SCRIPT_NAMES, fakeScript, SENTENCES_SOURCE, SENTENCES_TRANSLATIONS, type FakeScriptName } from './scripts';

const auto: SessionContext = { direction: { source: 'ja', target: 'en' }, speech: true, turns: 'auto' };
const play = (name: FakeScriptName) => driveAdapter(createFakeAdapter(), { context: auto, config: { script: fakeScript(name) }, credentials: {}, steps: [{ advance: 40_000 }] });

describe('the fake\'s scripts', () => {
  it("offers the thirteen scripts, and every one plays conformant through the kit's driver", async () => {
    const ALL = ['exchange', 'cjk', 'rewrite', 'long', 'notices', 'refless-stream', 'framed', 'rangeless', 'reconnect', 'late-ranges', 'proximity', 'flood', 'sentences'] as const;
    expect(FAKE_SCRIPT_NAMES).toEqual(ALL);
    for (const name of ALL) {
      const result = await play(name);
      expect(result.violations).toEqual([]);
      expect(result.startError).toBeUndefined();
    }
  });

  it("plays every script conformant through the composite adapter over the fake's plan, as through its own adapter", async () => {
    const plan = planOf(fakeProvider);
    const [unit] = plan.units;
    const composite = { start: (request: StartRequest<PlanConfigs, (u: PlannedUnit) => unknown>, events: AdapterEvents) => startComposite(plan, request, events) };
    for (const name of FAKE_SCRIPT_NAMES) {
      const result = await driveAdapter(composite, { context: auto, config: new Map([[unit, { script: fakeScript(name) }]]), credentials: () => ({}), steps: [{ advance: 40_000 }] });
      expect(result.violations).toEqual([]);
      expect(result.startError).toBeUndefined();
    }
  });

  it('refless-stream: one continuous stream that names no segment, beside text with stated origins and a revision', async () => {
    const result = await play('refless-stream');
    const audioEvents = result.log.filter((e): e is Extract<AdapterEvent, { kind: 'audio' }> => e.kind === 'audio');
    for (const e of audioEvents) {
      expect(e.payload.ref).toBeUndefined();
      expect(e.payload.range).toBeUndefined();
    }
    const totalSamples = audioEvents.reduce((sum, e) => sum + e.payload.pcm.length, 0);
    expect(totalSamples).toBeGreaterThanOrEqual(24_000 * 30);

    const opens = result.log.filter((e): e is Extract<AdapterEvent, { kind: 'segmentOpened' }> => e.kind === 'segmentOpened');
    for (const e of opens) expect(e.payload.origin).toBeDefined();

    // A revision: some translation ref gets a segmentText after its own segmentClosed.
    const closedAt = new Map<number, number>();
    result.log.forEach((e, i) => {
      if (e.kind === 'segmentClosed' && !closedAt.has(e.payload.ref)) closedAt.set(e.payload.ref, i);
    });
    let revised = false;
    result.log.forEach((e, i) => {
      if (e.kind === 'segmentText' && closedAt.has(e.payload.ref) && i > closedAt.get(e.payload.ref)!) revised = true;
    });
    expect(revised).toBe(true);
  });

  it('refless-stream: paced in real time — jitter within 20 ms for 15 s, then a stall every 20 chunks, the chunks behind it arriving with it', () => {
    // Indexed rather than `.at(-1)`: the project's `lib` target predates it.
    const blocks = reflessStreamScript().blocks;
    const steps = blocks[blocks.length - 1].steps;
    let t = 0;
    let prevAt = -Infinity;
    let sawHiccup = false;
    for (const step of steps) {
      if (!('audio' in step)) continue;
      expect(step.at).toBeGreaterThanOrEqual(prevAt);
      prevAt = step.at;
      const lateness = step.at - t;
      if (t < 15_000) {
        expect(lateness).toBeGreaterThanOrEqual(0);
        expect(lateness).toBeLessThanOrEqual(20);
      }
      if (t >= 15_000 && lateness >= 100) sawHiccup = true;
      t += step.audio.ms;
    }
    expect(sawHiccup).toBe(true);
  });

  it('refless-stream: its chunks join without a click', async () => {
    const clock = createVirtualClock();
    const log: AdapterEvent[] = [];
    const events = eventsFrom((e) => log.push(e));
    await createFakeAdapter().start(
      { context: auto, config: { script: fakeScript('refless-stream') }, credentials: {}, clock, signal: new AbortController().signal },
      events,
    );
    clock.advance(31_000);
    const chunks = log.filter((e): e is Extract<AdapterEvent, { kind: 'audio' }> => e.kind === 'audio').map((e) => e.payload.pcm);
    for (let i = 1; i < chunks.length; i++) {
      const prev = chunks[i - 1];
      const next = chunks[i];
      expect(Math.abs(prev[prev.length - 1] - next[0])).toBeLessThan(1000);
    }
  });

  it('framed: no stated origin, a range on every audio frame, and the projection pairs by timing', async () => {
    const clock = createVirtualClock();
    const conv = new Conversation({ leg: 'speaker', session: 'framed', languages: auto.direction, clock });
    const log: AdapterEvent[] = [];
    const events = eventsFrom((e) => { log.push(e); conv.apply(e); });
    await createFakeAdapter().start(
      { context: auto, config: { script: fakeScript('framed') }, credentials: {}, clock, signal: new AbortController().signal },
      events,
    );
    clock.advance(40_000);

    for (const e of log) {
      if (e.kind === 'segmentOpened') expect(e.payload.origin).toBeUndefined();
      if (e.kind === 'audio') {
        expect(e.payload.ref).toBeDefined();
        expect(e.payload.range).toBeDefined();
      }
    }

    const entries = createProjector().project([conv.snapshot()], { ...DEFAULT_PROJECTION, mode: 'sentences', sentencesPerRow: 1 });
    const exchanges = entries.filter((e) => e.kind === 'exchange');
    expect(exchanges.length).toBe(3);
    for (const ex of exchanges) { if (ex.kind === 'exchange') expect(ex.pairing).toBe('inferred'); }
  });

  it('rangeless: audio with a segment, never a range; origins stated', async () => {
    const clock = createVirtualClock();
    const conv = new Conversation({ leg: 'speaker', session: 'rangeless', languages: auto.direction, clock });
    const log: AdapterEvent[] = [];
    const events = eventsFrom((e) => { log.push(e); conv.apply(e); });
    await createFakeAdapter().start(
      { context: auto, config: { script: fakeScript('rangeless') }, credentials: {}, clock, signal: new AbortController().signal },
      events,
    );
    clock.advance(20_000);
    for (const e of log) {
      if (e.kind === 'audio') {
        expect(e.payload.ref).toBeDefined();
        expect(e.payload.range).toBeUndefined();
      }
    }
    const entries = createProjector().project([conv.snapshot()], { ...DEFAULT_PROJECTION, mode: 'sentences', sentencesPerRow: 1 });
    const exchanges = entries.filter((e) => e.kind === 'exchange');
    expect(exchanges.length).toBeGreaterThan(0);
    for (const ex of exchanges) { if (ex.kind === 'exchange') expect(ex.pairing).toBe('stated'); }
  });

  it('sentences: one source carries a translation per sentence, all under its origin', async () => {
    const clock = createVirtualClock();
    const conv = new Conversation({ leg: 'speaker', session: 'sentences', languages: auto.direction, clock });
    const events = eventsFrom((e) => conv.apply(e));
    await createFakeAdapter().start(
      { context: auto, config: { script: fakeScript('sentences') }, credentials: {}, clock, signal: new AbortController().signal },
      events,
    );
    clock.advance(4_000);
    const segments = conv.snapshot().segments.filter((s) => s.origin === 'p1');
    expect(segments.filter((s) => s.side === 'source').map((s) => s.text)).toEqual([SENTENCES_SOURCE.join(' ')]);
    expect(segments.filter((s) => s.side === 'translation').map((s) => s.text)).toEqual([...SENTENCES_TRANSLATIONS]);
    expect(segments.every((s) => s.final)).toBe(true);
  });

  it('late-ranges: rangeless audio on a closed translation, then its ranges filled in', async () => {
    const clock = createVirtualClock();
    const conv = new Conversation({ leg: 'speaker', session: 'late-ranges', languages: auto.direction, clock });
    const events = eventsFrom((e) => conv.apply(e));
    await createFakeAdapter().start(
      { context: auto, config: { script: fakeScript('late-ranges') }, credentials: {}, clock, signal: new AbortController().signal },
      events,
    );
    const translation = () => conv.snapshot().segments.find((s) => s.ref === 2);
    clock.advance(1_200);
    expect(translation()?.final).toBe(true);
    expect(translation()?.speech.map((s) => s.range)).toEqual([undefined, undefined]);
    clock.advance(200);
    expect(translation()?.speech.map((s) => s.range)).toEqual([[0, 6], [6, 13]]);
  });

  it('late-ranges with speech off emits neither audio nor ranges', async () => {
    const result = await driveAdapter(createFakeAdapter(), { context: { ...auto, speech: false }, config: { script: fakeScript('late-ranges') }, credentials: {}, steps: [{ advance: 40_000 }] });
    expect(result.startError).toBeUndefined();
    const kinds = result.log.map((e) => e.kind);
    expect(kinds).toContain('segmentClosed'); // the script played its text
    expect(kinds).not.toContain('audio');
    expect(kinds).not.toContain('speechRanges');
    expect(result.violations).toEqual([]);
  });

  it('proximity: no origin, no timing, one rangeless clip per spoken sentence after its translation closed, and the projection pairs by proximity', async () => {
    const clock = createVirtualClock();
    const conv = new Conversation({ leg: 'speaker', session: 'proximity', languages: auto.direction, clock });
    const log: AdapterEvent[] = [];
    const events = eventsFrom((e) => { log.push(e); conv.apply(e); });
    await createFakeAdapter().start(
      { context: auto, config: { script: fakeScript('proximity') }, credentials: {}, clock, signal: new AbortController().signal },
      events,
    );
    clock.advance(20_000);

    for (const e of log) {
      if (e.kind === 'segmentOpened' || e.kind === 'segmentClosed') expect(e.payload.origin).toBeUndefined();
      if (e.kind === 'segmentText') expect(e.payload.timing).toBeUndefined();
      if (e.kind === 'audio') {
        expect(e.payload.ref).toBeDefined();
        expect(e.payload.range).toBeUndefined();
      }
    }
    // Every clip lands after its translation closed.
    const closedAt = new Map<number, number>();
    log.forEach((e, i) => { if (e.kind === 'segmentClosed') closedAt.set(e.payload.ref, i); });
    log.forEach((e, i) => { if (e.kind === 'audio') expect(i).toBeGreaterThan(closedAt.get(e.payload.ref!)!); });

    const entries = createProjector().project([conv.snapshot()], { ...DEFAULT_PROJECTION, mode: 'off', sentencesPerRow: 0 });
    const exchanges = entries.filter((e) => e.kind === 'exchange');
    expect(exchanges.length).toBe(2);
    for (const ex of exchanges) { if (ex.kind === 'exchange') expect(ex.pairing).toBe('inferred'); }
  });

  it('reconnect: drops and comes back between two exchanges, refs never reused', async () => {
    const result = await play('reconnect');
    const kinds = result.log.map((e) => e.kind);
    const at = kinds.indexOf('reconnecting');
    expect(at).toBeGreaterThanOrEqual(0);
    expect(kinds.indexOf('reconnected', at)).toBeGreaterThan(at);
    const refs = result.log
      .filter((e): e is Extract<AdapterEvent, { kind: 'segmentOpened' }> => e.kind === 'segmentOpened')
      .map((e) => e.payload.ref);
    expect(new Set(refs).size).toBe(refs.length);
  });

  it('flood: for two minutes an exchange every two seconds whose 2.6 s of speech holds a 0.6 s silence, so speech arrives at 1.3 times real time', async () => {
    const result = await driveAdapter(createFakeAdapter(), { context: auto, config: { script: fakeScript('flood') }, credentials: {}, steps: [{ advance: 125_000 }] });
    expect(result.violations).toEqual([]);
    const audio = result.log.filter((e): e is Extract<AdapterEvent, { kind: 'audio' }> => e.kind === 'audio');
    expect(audio).toHaveLength(60);
    const seconds = audio.reduce((sum, e) => sum + e.payload.pcm.length / SAMPLE_RATE, 0);
    expect(seconds).toBeCloseTo(60 * 2.6, 6);
    // Faster than it is spoken: more than the 120 s the exchanges span, at 1.3 times.
    expect(seconds / 120).toBeCloseTo(1.3, 6);
    for (const e of audio) {
      expect(e.payload.ref).toBeDefined();
      // A silence inside the tone: 600 ms of exact zeros, with tone on both sides.
      const pcm = e.payload.pcm;
      let longest = 0;
      let run = 0;
      for (const x of pcm) { run = x === 0 ? run + 1 : 0; longest = Math.max(longest, run); }
      expect(longest / SAMPLE_RATE).toBeGreaterThanOrEqual(0.6);
      expect(longest / SAMPLE_RATE).toBeLessThan(0.62);
      expect(pcm[0] === 0 && pcm[1] === 0).toBe(false);
      expect(Math.max(...pcm.subarray(pcm.length - 100))).toBeGreaterThan(0);
    }
  });

  it('flood: stated origins, and a heard source timing on each source that ends before its speech arrives', async () => {
    const clock = createVirtualClock();
    const conv = new Conversation({ leg: 'speaker', session: 'flood', languages: auto.direction, clock });
    const log: AdapterEvent[] = [];
    const events = eventsFrom((e) => { log.push(e); conv.apply(e); });
    await createFakeAdapter().start(
      { context: auto, config: { script: fakeScript('flood') }, credentials: {}, clock, signal: new AbortController().signal },
      events,
    );
    clock.advance(125_000);
    for (const e of log) if (e.kind === 'segmentOpened') expect(e.payload.origin).toBeDefined();
    const segments = conv.snapshot().segments;
    const sources = segments.filter((s) => s.side === 'source');
    const translations = segments.filter((s) => s.side === 'translation');
    expect(sources).toHaveLength(60);
    expect(translations).toHaveLength(60);
    sources.forEach((source, i) => {
      const pieces = source.heard?.pieces ?? [];
      expect(pieces.length).toBeGreaterThan(0);
      // Heard on the run's clock, in step with the exchange's place in the script, over 1.5 s.
      expect(pieces[0].startAt).toBe(500 + i * 2000);
      expect(pieces[pieces.length - 1].endAt - pieces[0].startAt).toBe(1500);
    });
    for (const [i, t] of translations.entries()) expect(t.origin).toBe(sources[i].origin);
  });

  it('flood: a run that starts late on the clock hears its sources late too — the heard times are on the run’s clock, not the script’s', async () => {
    const clock = createVirtualClock(10_000);
    const conv = new Conversation({ leg: 'speaker', session: 'flood', languages: auto.direction, clock });
    const events = eventsFrom((e) => { conv.apply(e); });
    await createFakeAdapter().start(
      { context: auto, config: { script: fakeScript('flood') }, credentials: {}, clock, signal: new AbortController().signal },
      events,
    );
    clock.advance(10_000);
    const sources = conv.snapshot().segments.filter((s) => s.side === 'source');
    expect(sources.length).toBeGreaterThan(3);
    sources.forEach((source, i) => {
      const pieces = source.heard?.pieces ?? [];
      expect(pieces[0].startAt).toBe(10_000 + 500 + i * 2000);
      expect(pieces[pieces.length - 1].endAt - pieces[0].startAt).toBe(1500);
    });
  });
});
