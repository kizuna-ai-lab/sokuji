// The run hands playback each clip's speed facts (design §6.4), switched by the `speed` port, read once at the run's start.
import { describe, expect, it, vi } from 'vitest';
import { SAMPLE_RATE, type AdapterEvents, type AdapterSession, type StartRequest } from '../contract/adapter';
import type { ClipFacts, ClipReport } from '../audio/speed/stage';
import { DEFAULT_MAX_SPEED } from '../audio/speed/constants';
import { createPlayback } from '../audio/playback';
import type { AudioGraph } from '../audio/graph';
import { createPcmTap } from '../audio/pcmTap';
import type { RoutingSettings } from '../audio/routes';
import { createInlineStretch } from '../audio/speed/stretch/inlineStretch';
import { StreamingStretch } from '../audio/speed/stretch/streamingStretch';
import { createVirtualClock } from '../contract/clock';
import { SpeedFacts } from './speedFacts';
import type { LegName } from '../conversation/types';
import { shapeWith, withWhole } from '../plan/testing';
import { FAKE_WHOLE, fakeProvider } from '../../providers/fake/provider';
import { createFakeSource } from '../../providers/fake/source';
import { FAKE_DEFAULTS } from '../../providers/fake/settings';
import type { RunnerDeps } from './ports';
import { SPEED_OFF, type PlaybackSpeed } from '../audio/speed/setting';
import { buildFake } from '../../providers/fake/provider';
import type { FakeSettings } from '../../providers/fake/settings';
import type { SessionContext } from '../contract/adapter';
import type { SharedSettings } from '../run/types';
import { createRunner } from './runner';
import type { RunShape } from './types';

const reportErrorSpy = vi.hoisted(() => vi.fn());
const reportWarningSpy = vi.hoisted(() => vi.fn());
vi.mock('../diagnostics/report', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../diagnostics/report')>();
  return { ...actual, reportError: reportErrorSpy, reportWarning: reportWarningSpy };
});

/** A run over sessions that only keep their events: the test speaks for each leg by hand. */
const speedOf = (mode: PlaybackSpeed['mode'], max = 1.5, fixed = 1): NonNullable<RunnerDeps['speed']> => ({ read: () => ({ mode, max, fixed }) });

function setup(o: { legs?: RunShape['legs']; speed?: RunnerDeps['speed']; built?: Array<SharedSettings['speed']>; speedLimit?: number } = {}) {
  const clock = createVirtualClock(0);
  const kept: Partial<Record<LegName, AdapterEvents>> = {};
  const requests: Array<StartRequest<unknown, unknown>> = [];
  const start = async (request: StartRequest<unknown, unknown>, events: AdapterEvents): Promise<AdapterSession> => {
    requests.push(request);
    kept[request.context.direction.source === 'en' ? 'speaker' : 'participant'] = events;
    return { info: { transport: 'fake' }, appendAudio: () => {}, appendText: () => {}, beginTurn: () => {}, endTurn: () => {}, cancelTurn: () => {}, stop: async () => {} };
  };
  const shape: RunShape = shapeWith(withWhole(fakeProvider, FAKE_WHOLE, { ...(o.speedLimit !== undefined ? { speedLimit: o.speedLimit } : {}), start, build: (context: SessionContext, settings: FakeSettings, shared: SharedSettings) => { o.built?.push(shared.speed); return buildFake(context, settings, shared); } }), {
    settings: FAKE_DEFAULTS,
    credentials: { apiKey: '' },
    pair: { source: 'en', target: 'ja' },
    legs: o.legs ?? ['speaker'],
    turnMode: 'auto',
    textOnly: false,
    participantSpeech: false,
    keepReplayAudio: true,
    shared: {
      pauses: { sourceSeconds: 1, translationSeconds: 1 },
      reversed: () => false,
      segmentation: { mode: 'off', sentencesPerRow: 0 },
    },
    auth: { signedIn: false, getToken: async () => null },
  });
  const played: Array<{ leg: LegName; ref: number | undefined; voice?: LegName; facts?: ClipFacts }> = [];
  const reportListeners = new Set<(r: ClipReport) => void>();
  const offListeners = new Set<(voice: LegName) => void>();
  const frames: Array<{ leg: LegName; type: string }> = [];
  const runner = createRunner({
    clock,
    platform: 'electron',
    readShape: () => shape,
    ensureReady: async () => ({ state: 'ready', models: [] }),
    persistIfUnchanged: () => {},
    openSource: async () => createFakeSource(clock),
    playback: {
      audio: (leg, ref, _pcm, voice, facts) => { played.push({ leg, ref, ...(voice ? { voice } : {}), facts }); return []; },
      held: () => {},
      clear: () => {},
      live: () => {},
      onClipReport: (listener) => { reportListeners.add(listener); return () => { reportListeners.delete(listener); }; },
      onStretchOff: (listener) => { offListeners.add(listener); return () => { offListeners.delete(listener); }; },
    },
    frames: { frame: (leg, frame) => { frames.push({ leg, type: frame.type }); } },
    analytics: { track: () => {} },
    ...(o.speed ? { speed: o.speed } : {}),
    newSessionId: () => 'run1',
    timeoutMs: 1000,
  });
  const clipReport = (): ClipReport => ({
    voice: 'speaker', key: 'speaker:1:0', arrivedAt: 0, inS: 1, trimmedS: 1, outS: 1, stretchedS: 0, rateMean: 1, rateMax: 1,
    engine: 1, backlogS: 0, endAt: 1000, entries: 0, exits: 0, starved: 0,
  });
  return { runner, clock, requests, events: (leg: LegName = 'speaker') => kept[leg]!, played, frames, stretchOff: (voice: LegName = 'speaker') => { for (const l of [...offListeners]) l(voice); }, report: () => { for (const l of [...reportListeners]) l(clipReport()); } };
}

/**
 * Exchange `n` of a leg: a source heard over 3 s and its translation, estimated at 6 s (78 letters,
 * `speechTiming.ts`), spoken in one 6 s clip. From the fourth on, each lags its source: 6 ÷ (1.2 × 3), capped at 1.5.
 */
function exchange(events: AdapterEvents, n: number, voice?: LegName) {
  const source = 2 * n - 1;
  const ref = 2 * n;
  const origin = `u${n}`;
  events.segmentOpened({ ref: source, side: 'source', origin });
  events.segmentText({ ref: source, text: 'source words', heard: { pieces: [{ at: 0, len: 12, startAt: 0, endAt: 3000 }], stableLen: 12 } });
  events.segmentClosed({ ref: source, origin });
  events.segmentOpened({ ref, side: 'translation', origin });
  events.segmentText({ ref, text: 'a'.repeat(78) });
  events.audio({ ref, pcm: new Int16Array(6 * SAMPLE_RATE), ...(voice ? { voice } : {}) });
}

describe('run — speed facts with each clip (design §6.4)', () => {
  it('hands playback each clip’s facts: from the fourth sentence of a lagging leg, its hint', async () => {
    const h = setup({ speed: speedOf('auto') });
    await h.runner.start();
    for (let n = 1; n <= 4; n++) exchange(h.events(), n);
    expect(h.played.map((p) => [p.leg, p.ref, p.facts])).toEqual([
      ['speaker', 2, {}], ['speaker', 4, {}], ['speaker', 6, {}], ['speaker', 8, { hint: 1.5 }],
    ]);
  });

  it('with fixed speed, or with no speed port, every clip’s facts are its rate alone: no hint, no engine factor', async () => {
    const off = setup({ speed: speedOf('fixed') });
    const none = setup();
    for (const h of [off, none]) {
      await h.runner.start();
      for (let n = 1; n <= 4; n++) exchange(h.events(), n);
      expect(h.played.map((p) => p.facts)).toEqual([{ rate: 1 }, { rate: 1 }, { rate: 1 }, { rate: 1 }]);
    }
  });

  it('fixed speed: a unit declaring a speed limit of 1 plays every clip at rate 1; the next run, on a unit without a limit, at the fixed speed', async () => {
    const limited = setup({ speed: speedOf('fixed', 1.5, 1.5), speedLimit: 1 });
    await limited.runner.start();
    for (let n = 1; n <= 2; n++) exchange(limited.events(), n);
    expect(limited.played.map((p) => p.facts)).toEqual([{ rate: 1 }, { rate: 1 }]);
    await limited.runner.stop();
    const open = setup({ speed: speedOf('fixed', 1.5, 1.5) });
    await open.runner.start();
    for (let n = 1; n <= 2; n++) exchange(open.events(), n);
    expect(open.played.map((p) => p.facts)).toEqual([{ rate: 1.5 }, { rate: 1.5 }]);
  });

  it('fixed speed: a clip’s rate is the fixed speed over the speed its audio states; a clip with no ref has one too', async () => {
    const h = setup({ speed: speedOf('fixed', 1.5, 1.8), speedLimit: 1.6 });
    await h.runner.start();
    h.events().audio({ pcm: new Int16Array(SAMPLE_RATE), speed: 1.3 });
    h.events().audio({ ref: 2, pcm: new Int16Array(SAMPLE_RATE) });
    expect(h.played.map((p) => p.facts)).toEqual([{ rate: expect.closeTo(1.6 / 1.3, 6) }, { rate: 1.6 }]);
  });

  it('reads the speed port once, at its own start: a flip mid-run does not move it, and the next run reads it afresh', async () => {
    let mode: PlaybackSpeed['mode'] = 'auto';
    const built: Array<SharedSettings['speed']> = [];
    const live = setup({ speed: { read: () => ({ mode, max: 1.5, fixed: 1 }) }, built });
    await live.runner.start();
    for (let n = 1; n <= 4; n++) exchange(live.events(), n);
    mode = 'fixed';
    exchange(live.events(), 5);
    expect(live.played.map((p) => p.facts)).toEqual([{}, {}, {}, { hint: 1.5 }, { hint: 1.5 }]);
    expect(built).toEqual([{ mode: 'auto', max: 1.5, fixed: 1 }]);
    await live.runner.stop();
    const next = setup({ speed: { read: () => ({ mode, max: 1.5, fixed: 1 }) }, built });
    await next.runner.start();
    expect(built[1]).toEqual({ mode: 'fixed', max: 1.5, fixed: 1 });
  });

  it('hands the builders the speed the port read, whatever the shape carried; with no port, SPEED_OFF', async () => {
    const built: Array<SharedSettings['speed']> = [];
    const set = { mode: 'fixed' as const, max: 1.8, fixed: 1.2 };
    await setup({ speed: { read: () => set }, built }).runner.start();
    await setup({ built }).runner.start();
    expect(built).toEqual([set, SPEED_OFF]);
  });

  it('a row read in the other leg’s voice: playback hears that voice, and the hint is the row’s own leg’s', async () => {
    const h = setup({ legs: ['speaker', 'participant'], speed: speedOf('auto') });
    await h.runner.start();
    for (let n = 1; n <= 4; n++) exchange(h.events('speaker'), n, 'participant');
    expect(h.played.map((p) => [p.leg, p.voice, p.facts])).toEqual([
      ['speaker', 'participant', {}], ['speaker', 'participant', {}], ['speaker', 'participant', {}], ['speaker', 'participant', { hint: 1.5 }],
    ]);
  });

  it('hands each adapter the run’s pacing: a stream opened for a lagging ref is faster, and that ref’s next clips carry the factor', async () => {
    const h = setup({ speed: speedOf('auto') });
    await h.runner.start();
    const events = h.events();
    exchange(events, 1);
    h.clock.advance(53_000);
    const pacing = h.requests[0].pacing!;
    expect(pacing.speedFor({ voice: 'speaker', leg: 'speaker', ref: 2, speed: 1, min: 0.7, max: 1.3 })).toBe(1.3);
    events.audio({ ref: 2, pcm: new Int16Array(SAMPLE_RATE) });
    expect(h.played[h.played.length - 1]?.facts).toEqual({ engine: 1.3 });
  });

  it('with fixed speed the pacing answers the user’s speed and records nothing', async () => {
    const h = setup({ speed: speedOf('fixed') });
    await h.runner.start();
    exchange(h.events(), 1);
    h.clock.advance(53_000);
    expect(h.requests[0].pacing!.speedFor({ voice: 'speaker', leg: 'speaker', ref: 2, speed: 1.1, min: 0.7, max: 1.3 })).toBe(1.1);
    h.events().audio({ ref: 2, pcm: new Int16Array(SAMPLE_RATE) });
    expect(h.played[h.played.length - 1]?.facts).toEqual({ rate: 1 });
  });

  it('a speed port that throws reads as off: the clip still plays, and it is reported once', async () => {
    reportErrorSpy.mockClear();
    const h = setup({ speed: { read: () => { throw new Error('store gone'); } } });
    await h.runner.start();
    for (let n = 1; n <= 4; n++) exchange(h.events(), n);
    expect(h.played.map((p) => p.facts)).toEqual([{ rate: 1 }, { rate: 1 }, { rate: 1 }, { rate: 1 }]);
    const reports = reportErrorSpy.mock.calls.filter(([, , options]) => (options as { dedupeKey?: string } | undefined)?.dedupeKey === 'port:speed');
    expect(reports).toHaveLength(1);
  });

  it('facts that cannot be made lose the speed-up, not the speech: the clip still plays, with no stretch added on top, and a streak of failures is reported once', async () => {
    reportWarningSpy.mockClear();
    const spy = vi.spyOn(SpeedFacts.prototype, 'facts').mockImplementation(() => { throw new Error('facts broke'); });
    try {
      const h = setup({ speed: speedOf('auto') });
      await h.runner.start();
      for (let n = 1; n <= 3; n++) exchange(h.events(), n);
      // Its engine factor is unknown, so it is taken at the cap: no stretch on top of it, and the 1.5 limit holds.
      expect(h.played.map((p) => [p.ref, p.facts])).toEqual([[2, { engine: DEFAULT_MAX_SPEED }], [4, { engine: DEFAULT_MAX_SPEED }], [6, { engine: DEFAULT_MAX_SPEED }]]);
      const reports = () => reportWarningSpy.mock.calls.filter(([, , options]) => (options as { dedupeKey?: string } | undefined)?.dedupeKey === 'speed:facts');
      expect(reports()).toHaveLength(1);
      expect(reports()[0][1]).toContain('facts broke');
      // It works again, then breaks again: the next streak is reported, once.
      spy.mockImplementation(() => ({}));
      exchange(h.events(), 4);
      spy.mockImplementation(() => { throw new Error('facts broke again'); });
      exchange(h.events(), 5);
      exchange(h.events(), 6);
      expect(reports()).toHaveLength(2);
      expect(reports()[1][1]).toContain('facts broke again');
    } finally {
      spy.mockRestore();
    }
  });

  it('a playback that says stretching is off leads to one unavailable frame, with no clip report', async () => {
    const h = setup({ speed: speedOf('auto') });
    await h.runner.start();
    h.stretchOff('speaker');
    h.stretchOff('speaker');
    expect(h.frames.filter((f) => f.type === 'playback.speed.unavailable')).toEqual([{ leg: 'speaker', type: 'playback.speed.unavailable' }]);
  });

  it('a clip report that cannot be recorded does not lose the speech, and a streak of them is reported once', async () => {
    reportWarningSpy.mockClear();
    const spy = vi.spyOn(SpeedFacts.prototype, 'report').mockImplementation(() => { throw new Error('record broke'); });
    try {
      const h = setup({ speed: speedOf('auto') });
      await h.runner.start();
      for (let n = 1; n <= 3; n++) h.report();
      const reports = () => reportWarningSpy.mock.calls.filter(([, , options]) => (options as { dedupeKey?: string } | undefined)?.dedupeKey === 'speed:record');
      expect(reports()).toHaveLength(1);
      spy.mockImplementation(() => {});
      h.report();
      spy.mockImplementation(() => { throw new Error('record broke again'); });
      h.report();
      h.report();
      expect(reports()).toHaveLength(2);
    } finally {
      spy.mockRestore();
    }
  });
});

// The whole path on a virtual clock (design §6): the fake's `flood` through the runner, the real playback on a fake
// graph, and the in-process stretcher (the worker's own handler, real WASM). Speech arrives at 1.3 times real time.
describe('run — the flood script through the runner, playback and the stretcher', () => {
  /** A graph whose one timeline the test moves with the virtual clock; it keeps what was played, and tells playback when it ended. */
  function movingGraph() {
    let now = 0;
    const plays: Array<{ feed: string; pcm: Int16Array; at: number; onEnded: () => void; done: boolean }> = [];
    const graph: AudioGraph = {
      timeline: (feed) => ({
        now: () => now,
        play(pcm, at, onEnded) {
          const play = { feed, pcm, at, onEnded, done: false };
          plays.push(play);
          return () => { if (!play.done) { play.done = true; onEnded(); } };
        },
      }),
      playOnce: () => ({ ended: Promise.resolve(), playedS: () => 0, stop: () => {} }),
      route: () => {},
      setSinks: async () => {},
      ttsTap: createPcmTap(),
      meter: () => null,
      resume: async () => {},
      suspend: async () => {},
      close: async () => {},
      onReset: () => () => {},
    };
    return {
      graph,
      plays,
      advance(seconds: number) {
        now += seconds;
        for (const play of plays) {
          if (!play.done && play.at + play.pcm.length / SAMPLE_RATE <= now) { play.done = true; play.onEnded(); }
        }
      },
    };
  }

  const ROUTING: RoutingSettings = {
    meeting: false, faceToFace: false,
    speak: { other: true, me: true, them: true },
    passthrough: { on: false, ratio: 0 },
    sinks: { other: {}, me: {}, them: {} },
  };

  /** The flood to its end and past it, with auto speed on or off; what the run framed and tracked, and the backlog as it was sampled. */
  async function flood(on: boolean) {
    const clock = createVirtualClock(0);
    const { graph, advance } = movingGraph();
    const stretcher = createInlineStretch(() => StreamingStretch.create());
    // The run's calls to the stretcher in flight: a step waits for them, as the real worker's replies would arrive in time.
    const outstanding = new Set<Promise<unknown>>();
    const track = <T>(p: Promise<T>): Promise<T> => { outstanding.add(p); const done = () => { outstanding.delete(p); }; p.then(done, done); return p; };
    const playback = createPlayback(graph, { get: () => ROUTING, subscribe: () => () => {} }, clock, {
      speed: () => (on ? { mode: 'auto', max: 1.5, fixed: 1 } as const : SPEED_OFF),
      stretcher: {
        push: (voice, clips, aheadS, atS) => track(stretcher.push(voice, clips, aheadS, atS)),
        flush: (voice, atS) => track(stretcher.flush(voice, atS)),
        reset: (voice) => stretcher.reset(voice),
        dispose: () => stretcher.dispose(),
      },
    });
    const frames: Array<{ leg: LegName; type: string; payload: Record<string, number | boolean | string> }> = [];
    const tracked: Array<{ event: string; properties: Record<string, unknown> }> = [];
    const shape: RunShape = shapeWith(fakeProvider, {
      settings: { ...FAKE_DEFAULTS, script: 'flood' },
      credentials: { apiKey: '' },
      pair: { source: 'en', target: 'ja' },
      legs: ['speaker'],
      turnMode: 'auto',
      textOnly: false,
      participantSpeech: false,
      keepReplayAudio: true,
      shared: { pauses: { sourceSeconds: 1, translationSeconds: 1 }, reversed: () => false, segmentation: { mode: 'off', sentencesPerRow: 0 } },
      auth: { signedIn: false, getToken: async () => null },
    });
    const runner = createRunner({
      clock,
      platform: 'electron',
      readShape: () => shape,
      ensureReady: async () => ({ state: 'ready', models: [] }),
      persistIfUnchanged: () => {},
      openSource: async () => createFakeSource(clock),
      playback,
      frames: { frame: (leg, frame) => { frames.push({ leg, type: frame.type, payload: frame.payload as Record<string, number | boolean | string> }); } },
      analytics: { track: (event, properties) => { tracked.push({ event, properties: properties as Record<string, unknown> }); } },
      speed: speedOf(on ? 'auto' : 'fixed'),
      newSessionId: () => 'flood',
      timeoutMs: 1000,
    });
    await runner.start();
    const backlog: Array<{ at: number; s: number }> = [];
    const STEP_MS = 50;
    for (let t = 0; t < 165_000; t += STEP_MS) {
      clock.advance(STEP_MS);
      advance(STEP_MS / 1000);
      while (outstanding.size > 0) { await Promise.allSettled([...outstanding]); await new Promise((r) => setTimeout(r, 0)); }
      if (t % 500 === 0) backlog.push({ at: t, s: playback.backlogS('speaker') });
    }
    await runner.stop();
    return { frames, tracked, backlog };
  }

  it('with auto speed on, the voice stays within seconds of the speaker: trimmed, stretched, and summarised once', async () => {
    const r = await flood(true);
    const summaries = r.frames.filter((f) => f.type === 'playback.speed.summary');
    expect(summaries).toHaveLength(1);
    const [summary] = summaries;
    expect(r.frames.some((f) => f.type === 'playback.speed.unavailable')).toBe(false);
    // 60 clips of 2.6 s arrive over two minutes.
    expect(summary.payload.clips).toBe(60);
    expect(summary.payload.received_s).toBeCloseTo(156, 0);
    expect(summary.payload.arrival_rate).toBeGreaterThan(1.2);
    expect(summary.payload.rate_max).toBeGreaterThan(1);
    expect(summary.payload.trimmed_s).toBeGreaterThan(0);
    expect(summary.payload.stretched_s).toBeGreaterThan(0);
    expect(summary.payload.stretch_fallbacks).toBe(0);
    // The backlog at an arrival peaks (1.84 s measured) while the rate climbs at its 0.03/s slew toward the flood's needs, then falls; bounded with a second to spare. The lag over the heard source (3.9 s at most) likewise.
    expect(summary.payload.backlog_p95_ms).toBeLessThan(BACKLOG_BOUND_MS);
    expect(summary.payload.backlog_max_ms).toBeLessThan(BACKLOG_BOUND_MS);
    expect(summary.payload.lag_max_ms).toBeLessThan(LAG_BOUND_MS);
    // The lag over the heard source: a per-ref frame each, whose lag stays inside the same sort of bound.
    const refs = r.frames.filter((f) => f.type === 'playback.speed');
    expect(refs).toHaveLength(60);
    expect(refs.some((f) => Number(f.payload.rate_max) > 1)).toBe(true);
    expect(refs.some((f) => Number(f.payload.trimmed_s) > 0)).toBe(true);
    // One `playback_speed` per voice, carrying the same figures.
    const events = r.tracked.filter((t) => t.event === 'playback_speed');
    expect(events).toHaveLength(1);
    expect(events[0].properties).toMatchObject({ session_id: 'flood', channel: 'speaker', speed_mode: 'auto', clips: 60 });
    expect(events[0].properties.backlog_p95_ms).toBe(summary.payload.backlog_p95_ms);
  });

  it('with fixed speed, nothing is trimmed or stretched, and the backlog only grows', async () => {
    const r = await flood(false);
    const [summary] = r.frames.filter((f) => f.type === 'playback.speed.summary');
    expect(summary).toBeDefined();
    expect(summary.payload.speed_mode).toBe('fixed');
    expect(summary.payload).not.toHaveProperty('enabled');
    expect(summary.payload.rate_max).toBe(1);
    expect(summary.payload.trimmed_s).toBe(0);
    expect(summary.payload.stretched_s).toBe(0);
    expect(r.frames.filter((f) => f.type === 'playback.speed').every((f) => f.payload.rate_max === 1)).toBe(true);
    // 0.6 s more arrives than plays in every 2 s: after two minutes the voice is far behind.
    const atEnd = r.backlog.find((b) => b.at >= 120_000)!;
    expect(atEnd.s).toBeGreaterThan(10);
    expect(Number(summary.payload.backlog_max_ms)).toBeGreaterThan(10_000);
  });
});

/** The virtual-clock run's measured peaks (backlog at an arrival 1842 ms, lag 3892 ms), plus one second each. */
const BACKLOG_BOUND_MS = 2850;
const LAG_BOUND_MS = 4900;
